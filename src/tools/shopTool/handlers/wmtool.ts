// 手机工具箱「图片水印」后端（2026-11-30 老板要的）。
//
// 跟 VSCode 端水印小工具共用同一套内核（watermarkTool/engine.ts 的 applyWatermark + normParams），
// 参数存在**网页版自己的** prefs（wmTool.params，跟 VSCode 那份独立 —— 见前端注释）。
// 老板拍板：只做「逐张长按存相册」、保持原图尺寸，不做打包。
//
// 为什么逐张传而不是一次传多张：原图 base64 一张就几 MB，一次塞多张进 invoke 请求会很大；
// 逐张传每张请求体可控、还能实时看到进度。每张打完存在 dlStore（可重复取），回一个
// inline 图片直链，手机端 <img src> 显示 → 长按 → 系统存相册。
//
// 纯读：不写库、不写共享盘（prefs 是本机文件），不进 WRITE_ACTIONS。
import { Handler, HandlerCtx } from "./types.js";
import {
  WmParams,
  DEFAULT_PARAMS,
  normParams,
  applyWatermark,
} from "../../watermarkTool/engine.js";
import { putDownload } from "../../../server/dlStore.js";

const PREFS_KEY = "wmTool.params";
const IMG_EXT = new Set([".jpg", ".jpeg", ".png", ".gif", ".bmp", ".webp"]);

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
     * 收 { b64, name }；b64 可带 data: 前缀。保持原图尺寸（不传 sizeScale/maxSide）。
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
        // follow 跟随源格式（png 进→png 出，手机长按存相册所见即所得）；保持原图尺寸
        // （不传 sizeScale/maxSide）。注意 mime 必须跟 r.ext 对齐，别写死 jpeg。
        const r = await applyWatermark(buf, params, "follow", "." + ext);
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
        });
      } catch (err: any) {
        log(`❌水印失败（${rawName}）：${err?.message ?? err}`);
        postMe({ type: "wmUploadDone", name: rawName, error: "这张图水印失败" });
      }
    },
  };
}
