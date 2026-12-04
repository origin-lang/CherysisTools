// 手机工具箱「图片水印」后端（2026-11-30 老板要的）。
//
// 跟 VSCode 端水印小工具共用同一套内核（watermarkTool/engine.ts 的 applyWatermark + normParams），
// 参数存在**网页版自己的** prefs（wmTool.params，跟 VSCode 那份独立 —— 见前端注释）。
// 老板拍板：逐张长按存相册、保持原图尺寸；2026-12-03 再加一条「按当前结果打包 ZIP」——
// 手机上想一次把结果交给电脑，压缩包比逐张传省事。打包只合已生成的图，不重跑水印。
//
// 为什么逐张传而不是一次传多张：原图 base64 一张就几 MB，一次塞多张进 invoke 请求会很大；
// 逐张传每张请求体可控、还能实时看到进度。每张打完存在 dlStore（可重复取），回一个
// inline 图片直链，手机端 <img src> 显示 → 长按 → 系统存相册。
//
// 纯读：不写库、不写共享盘（prefs 是本机文件），不进 WRITE_ACTIONS。
import * as path from "path";
import sharp from "sharp";
import { Handler, HandlerCtx } from "./types.js";
import {
  WmParams,
  DEFAULT_PARAMS,
  normParams,
  applyWatermark,
} from "../../watermarkTool/engine.js";
import { putDownload, peekDownload } from "../../../server/dlStore.js";
import { buildStoreZip } from "./zipStore.js";

const PREFS_KEY = "wmTool.params";
const IMG_EXT = new Set([".jpg", ".jpeg", ".png", ".gif", ".bmp", ".webp"]);

/** 打包总体积闸门（跟 impexp / 排品九宫格同一条线） */
const ZIP_LIMIT = 80 * 1024 * 1024;
/**
 * 超闸门时的降档表（2026-12-04 老板：打包提示「图片太大了」）——
 * 手机上传是**保原尺寸**的（一张 1~2MB），几十张就撞 80MB。照 impexp「多款导出」的
 * 老办法压：第一档 1600/q85（跟那边选同一档，画质他认），还不够再降到 1200/q72。
 */
const SHRINK_STEPS = [
  { maxSide: 1600, quality: 85 },
  { maxSide: 1200, quality: 72 },
];

/**
 * 简单并发池：limit 路并行跑 fn，结果按输入顺序返回（2026-12-04 提速）。
 * 打包时 sharp 单张重编码 ~200ms，100 张串行要 20 多秒；4 路并行降到 6~8 秒。
 */
async function mapLimit<T, R>(items: T[], limit: number, fn: (it: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return out;
}

/**
 * 把一张已打好水印的图重编码变小（**不再走 applyWatermark**，否则水印会叠两遍）。
 * follow 模式下结果图只可能是 jpg 或 png（webp/gif/bmp 都落 png），所以只分这两种。
 */
async function shrinkImg(name: string, data: Buffer, maxSide: number, quality: number): Promise<Buffer> {
  const isPng = path.extname(name).toLowerCase() === ".png";
  const pipe = sharp(data, { limitInputPixels: false }).resize({
    width: maxSide,
    height: maxSide,
    fit: "inside",
    withoutEnlargement: true,
  });
  return isPng
    ? // PNG 走调色板量化（保透明通道），纯无损压对照片类 PNG 几乎不降体积
      pipe.png({ compressionLevel: 9, palette: true, quality }).toBuffer()
    : pipe.jpeg({ quality, chromaSubsampling: "4:2:0" }).toBuffer();
}

export function wmToolHandlers(h: HandlerCtx): Record<string, Handler> {
  const { log, post } = h;
  const postMe = (m: any) => post(m, { toRequester: true });

  return {
    /** 读网页版水印参数（没存过 = 默认那套；参数结构与 VSCode 端完全一致） */
    wmParamsGet() {
      const saved = h.ctx.prefs.get(PREFS_KEY);
      const params: WmParams = normParams(saved ?? DEFAULT_PARAMS);
      postMe({ type: "wmParams", params });
    },

    /** 存网页版水印参数（本机偏好，不碰共享盘） */
    async wmSaveParams(msg) {
      const params = normParams(msg.params);
      await h.ctx.prefs.update(PREFS_KEY, params);
      log("💾水印设置已保存（本机，网页版水印通用）");
      postMe({ type: "wmParamsSaved", params });
    },

    /**
     * 单张上传 → 打水印 → 回 inline 图片直链。
     * 收 { b64, name, code? }；b64 可带 data: 前缀。保持原图尺寸（不传 sizeScale/maxSide）。
     * code = 手填编号（2026-12-04 手机版加编号）：非空就在图片中央底部叠角标（复用
     * engine 的 badgeText，跟 VS Code 端同一套效果）；留空 = 只加水印不标。
     * 文件名沿用原名去后缀 + "_水印.jpg"（水印输出一律 jpeg）。
     * 结果图存 dlStore（peek 可重复取、TTL 15min），回 key + inline url。
     */
    async watermarkUpload(msg) {
      const raw = String(msg.b64 ?? "").replace(/^data:[^;]*;base64,/, "");
      const rawName = String(msg.name || "图片.jpg");
      if (!raw) {
        postMe({ type: "wmUploadDone", error: "没读到图片内容" });
        return;
      }
      const buf = Buffer.from(raw, "base64");
      if (!buf.length) {
        postMe({ type: "wmUploadDone", error: "图片是空的" });
        return;
      }
      if (buf.length > 30 * 1024 * 1024) {
        postMe({ type: "wmUploadDone", error: "单张超过 30MB，换小一点的图" });
        return;
      }
      const ext = (rawName.match(/\.([A-Za-z0-9]+)$/)?.[1] || "").toLowerCase();
      if (!IMG_EXT.has("." + ext)) {
        postMe({ type: "wmUploadDone", error: "只认 jpg/png/gif/bmp/webp 图片" });
        return;
      }
      try {
        const saved = h.ctx.prefs.get(PREFS_KEY);
        const params = normParams(saved ?? DEFAULT_PARAMS);
        // 手填编号（2026-12-04）：非空才叠中央底部角标；留空保持原样
        const code = String(msg.code || "").trim();
        // follow 跟随源格式（png 进→png 出，手机长按存相册所见即所得）；保持原图尺寸
        // （不传 sizeScale/maxSide）。注意 mime 必须跟 r.ext 对齐，别写死 jpeg。
        const r = await applyWatermark(buf, params, "follow", "." + ext, code ? { badgeText: code } : undefined);
        const stem = rawName.replace(/\.[A-Za-z0-9]+$/, "") || "图片";
        const name = `${stem}_水印.${r.ext}`;
        const mime =
          r.ext === "png" ? "image/png" : r.ext === "webp" ? "image/webp" : "image/jpeg";
        const key = putDownload(r.buf, name, mime);
        postMe({
          type: "wmUploadDone",
          name,
          url: `/api/dl?key=${key}&inline=1`,
          size: r.buf.length,
          ext: r.ext,
          // 手机端并发 3 张会乱序回来，原样带回请求里的 seq 让它排回选图顺序
          seq: Number(msg.seq) || 0,
        });
      } catch (err: any) {
        log(`❌水印失败（${rawName}）：${err?.message ?? err}`);
        postMe({
          type: "wmUploadDone",
          name: rawName,
          error: "这张图水印失败",
          seq: Number(msg.seq) || 0,
        });
      }
    },

    /**
     * 把「当前这批结果图」合成一个 zip（2026-12-03 老板要的：手机生成、电脑收压缩包）。
     * 收 { keys: string[] } —— key 就是每张结果图 url 里的 dlStore key，前端自己带着。
     * peek 而不是 take：图片还要继续长按存相册；zip 自己另存一份一次性下载 key。
     * 结果图 TTL 15min，过期的只跳过并报个数；全过期就给一句人话让人重新生成。
     * 体积：**多张一律压**（1600/q85，跟 impexp 导出水印同口径；单张保原画质），
     * 压完仍超 80MB 再降 1200/q72，还超才拒。回包带 shrink 让前端说明压过多少。
     */
    async wmZipResults(msg) {
      const keys = Array.isArray(msg.keys)
        ? (msg.keys as unknown[]).map(String).filter(Boolean)
        : [];
      if (!keys.length) {
        postMe({ type: "wmZipDone", error: "没有可打包的结果图" });
        return;
      }
      const entries: { name: string; data: Buffer }[] = [];
      let total = 0;
      let missing = 0;
      for (const key of keys) {
        const it = peekDownload(key);
        if (!it) {
          missing++;
          continue;
        }
        entries.push({ name: it.name, data: it.buf });
        total += it.buf.length;
      }
      if (!entries.length) {
        postMe({ type: "wmZipDone", error: "结果图已过期，请重新生成后再打包" });
        return;
      }
      // 体积：跟 impexp「导出水印」同一口径 —— **单张不压**（存相册要原画质），
      // 多张一律按 1600/q85 压一档（2026-12-04 老板：多张要有缩小体积的办法，
      // 原先是超过 80MB 直接拒，太憋屈）。压完仍超 80MB 再降到 1200/q72，还超才拒。
      const before = total;
      let shrunkAt = 0;
      if (entries.length > 1) {
        for (const step of SHRINK_STEPS) {
          let next: { name: string; data: Buffer }[];
          try {
            next = await mapLimit(entries, 4, async (e) => ({
              name: e.name,
              data: await shrinkImg(e.name, e.data, step.maxSide, step.quality),
            }));
          } catch (err: any) {
            log(`‼压缩失败（${Math.round(step.maxSide)}px 档）：${err?.message ?? err}`);
            break;
          }
          entries.length = 0;
          entries.push(...next);
          total = entries.reduce((s, e) => s + e.data.length, 0);
          shrunkAt = step.maxSide;
          if (total <= ZIP_LIMIT) break;
        }
      }
      if (total > ZIP_LIMIT) {
        postMe({
          type: "wmZipDone",
          error: `${entries.length} 张压到 ${shrunkAt || "原尺寸"} 仍有 ${Math.round(
            total / 1048576,
          )}MB —— 分两次打包吧`,
        });
        return;
      }
      try {
        const zip = buildStoreZip(entries);
        const name = `水印图片_${entries.length}张.zip`;
        const key = putDownload(zip, name);
        postMe({
          type: "wmZipDone",
          url: "/api/dl?key=" + key,
          name,
          count: entries.length,
          missing,
          // 压过就告诉前端一声（toast 里说明「已压到 1600px，比相册里的原图小」）
          shrink: shrunkAt
            ? { maxSide: shrunkAt, beforeMb: Math.round((before / 1048576) * 10) / 10, afterMb: Math.round((total / 1048576) * 10) / 10 }
            : null,
        });
        log(
          `✅水印结果已打包：${entries.length} 张 / ${Math.round(zip.length / 1048576)}MB` +
            `${shrunkAt ? `（多张打包已压到 ${shrunkAt}px：${Math.round(before / 1048576)}MB → ${Math.round(total / 1048576)}MB）` : ""}` +
            `${missing ? `（${missing} 张已过期跳过）` : ""}（下载链接已发）`,
        );
      } catch (err: any) {
        log(`❌水印结果打包失败：${err?.message ?? err}`);
        postMe({ type: "wmZipDone", error: "打包失败，稍后再试" });
      }
    },
  };
}
