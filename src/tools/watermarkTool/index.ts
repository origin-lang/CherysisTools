// 图片水印小工具（2026-11-22）
//
// 来源：老板有一份 Python/PIL 的水印脚本（AOTD轻奢 小星标文字水印），参数已经调好了——
// 斜 30° 平铺、透明度 45%、单元 120、间距 240、黑体 18px、细线小星标压在文字上方。
// 这里用 sharp + SVG 等价复刻（pattern + patternTransform 一条顶 PIL 那个双层循环），
// 默认参数就是脚本里那套；做成独立工具而不是塞进图片批量工具箱，因为水印必须有
// 实时预览区，而工具箱是"文件整理"形态、没有画面（讨论定案见当日工作记录）。
//
// ⚠️ 和商品清单导出（impexp.ts）同一个血教训：**先按 EXIF 摆正再处理**。
//    手机竖拍的图存储是横的，不摆正的话水印层尺寸/位置全错。
import * as fs from "fs";
import * as path from "path";
import sharp from "sharp";
import { ToolDefinition } from "../../core/toolRegistry.js";
import { LogCallback } from "../../core/toolContext.js";
import {
  WmParams,
  DEFAULT_PARAMS,
  MODE_LABELS,
  normParams,
  unitContent,
  watermarkLayerSvg,
  applyWatermark,
} from "./engine.js";

const IMG_SUFFIX = new Set([".jpg", ".jpeg", ".png", ".gif", ".bmp", ".webp"]);
const PREFS_KEY = "wmTool.params";
const OUT_KEY = "wmTool.outDir";
const CODES_KEY = "wmTool.codes";

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function listImages(folder: string): string[] {
  try {
    return fs
      .readdirSync(folder, { withFileTypes: true })
      .filter((e) => e.isFile() && IMG_SUFFIX.has(path.extname(e.name).toLowerCase()))
      .map((e) => path.join(folder, e.name))
      .sort();
  } catch {
    return [];
  }
}

/** 从消息里还原图片清单：folder = 全量枚举；files = 原样用 */
function resolveSource(source: any): string[] {
  if (Array.isArray(source?.files) && source.files.length) {
    return (source.files as unknown[]).map(String).filter((f) => fs.existsSync(f));
  }
  if (source?.folder && fs.existsSync(String(source.folder))) {
    return listImages(String(source.folder));
  }
  return [];
}

/**
 * 九宫格编号清单：缩略图在后端压成长边 320 的 jpeg base64 直接回传。
 * 为什么不走 ctx.imageUrl 的资源 URI：webview 的 localResourceRoots 白名单是面板创建时
 * 按当时的图片根目录收集的，用户任选的文件夹/文件不在里面 → <img> 全破（2026-12-04 实测）。
 * 长边 320（不是 240）：格子小但编号字要看得清，320 比 240 清晰一档，单张仍只 ~25KB。
 * 单张读挂了不拖累整批（thumb 留空，前端显示文件名占位）。
 */
async function listForGrid(files: string[]): Promise<Array<{ name: string; thumb: string }>> {
  return Promise.all(
    files.map(async (fp) => {
      try {
        const buf = await sharp(await fs.promises.readFile(fp), { limitInputPixels: false })
          .rotate()
          .resize({ width: 320, height: 320, fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: 80 })
          .toBuffer();
        return { name: path.basename(fp), thumb: `data:image/jpeg;base64,${buf.toString("base64")}` };
      } catch {
        return { name: path.basename(fp), thumb: "" };
      }
    }),
  );
}

export const watermarkTool: ToolDefinition = {
  toolName: "watermarkTool",
  category: "utility",
  title: "🖼️图片水印",
  fragmentPath: "tools/watermarkTool/fragment.html",
  clientScriptPath: "tools/watermarkTool/client.js",
  async handleMessage(msg, ctx) {
    switch (msg.type) {
      case "wmInit": {
        // 把上次的参数 + 编号映射发回去（存本机 prefs，不进共享盘）
        const saved = ctx.prefs.get(PREFS_KEY);
        ctx.postToWebview({
          type: "wmPrefs",
          params: saved ?? DEFAULT_PARAMS,
          outDir: ctx.prefs.get(OUT_KEY),
          codes: ctx.prefs.get(CODES_KEY) ?? {},
          mode: ctx.prefs.get("wmTool.mode") ?? "plain",
          paramsOpen: ctx.prefs.get("wmTool.paramsOpen") ?? true,
        });
        break;
      }
      case "wmSaveParams": {
        await ctx.prefs.update(PREFS_KEY, normParams(msg.params));
        await ctx.prefs.update(OUT_KEY, String(msg.outDir || "").trim());
        break;
      }
      case "wmSaveCodes": {
        // 编号按文件名存本机（关掉面板再回来还在）；只留非空值，文件名一律去空
        const codes: Record<string, string> = {};
        const raw = msg.codes && typeof msg.codes === "object" ? msg.codes : {};
        for (const k of Object.keys(raw)) {
          const v = String(raw[k] || "").trim();
          if (v) codes[String(k).trim()] = v;
        }
        await ctx.prefs.update(CODES_KEY, codes);
        break;
      }
      case "wmSaveMode": {
        await ctx.prefs.update("wmTool.mode", msg.mode === "codes" ? "codes" : "plain");
        if (typeof msg.paramsOpen === "boolean") {
          await ctx.prefs.update("wmTool.paramsOpen", msg.paramsOpen);
        }
        break;
      }
      case "wmPickOutFolder": {
        // 面板「选输出目录」：选完回填输入框（空=走默认规则）
        const folder = await ctx.selectFolder("选择输出目录（留空默认则按源位置规则）");
        if (folder) {
          ctx.postToWebview({ type: "wmPickedOutFolder", folder });
        }
        break;
      }
      case "wmPickFolder": {
        const folder = await ctx.selectFolder("选择图片文件夹");
        if (folder) {
          ctx.postToWebview({ type: "wmPickedFolder", folder });
          ctx.postToWebview({ type: "wmImageList", items: await listForGrid(resolveSource({ folder })) });
        }
        break;
      }
      case "wmPickFiles": {
        const files = await ctx.selectFiles({ 图片: ["jpg", "jpeg", "png", "gif", "bmp", "webp"] });
        if (files.length) {
          ctx.postToWebview({ type: "wmPickedFiles", files });
          ctx.postToWebview({ type: "wmImageList", items: await listForGrid(files) });
        }
        break;
      }
      case "openTargetFolder": {
        // 通用 data-action 发来的（打开源目录）
        const p = msg.targetPath;
        if (!p || !fs.existsSync(p)) {
          ctx.log(`⚠️目录不存在：${p || "(空)"}`);
          break;
        }
        try {
          await ctx.revealInOS(p);
        } catch (e: any) {
          ctx.log(`[错误]打开文件夹失败：${e.message}`);
        }
        break;
      }
      case "wmPreview": {
        const p = normParams(msg.params);
        const files = resolveSource(msg.source);
        if (!files.length) {
          ctx.postToWebview({ type: "wmPreviewError", text: "没有可预览的图片" });
          break;
        }
        // 多张时可左右翻看（2026-11-22 老板要的）：index 由前端给，越界一律夹到界内
        const idx = Math.max(0, Math.min(files.length - 1, Number(msg.index) || 0));
        try {
          // ⚠️ 先缩到长边 720 **再**加水印（2026-11-22 性能实测）：
          //    原尺寸合成再缩小的话，4000px 图一次预览要 22 秒；先缩后合成只要 0.4 秒，
          //    而且因为水印尺寸按图宽等比缩放，缩图上合成的效果与成品视觉一致。
          const small = await sharp(await fs.promises.readFile(files[idx]), { limitInputPixels: false })
            .rotate()
            .resize({ width: 720, height: 720, fit: "inside", withoutEnlargement: true })
            .jpeg({ quality: 92 })
            .toBuffer();
          const { buf } = await applyWatermark(small, p, "jpeg", ".jpg");
          ctx.postToWebview({
            type: "wmPreviewDone",
            seq: Number(msg.seq) || 0,
            b64: `data:image/jpeg;base64,${buf.toString("base64")}`,
            name: path.basename(files[idx]),
            index: idx,
            total: files.length,
          });
        } catch (e: any) {
          ctx.postToWebview({ type: "wmPreviewError", text: `预览失败：${e.message}` });
        }
        break;
      }
      case "wmOpenOutDir": {
        // 生成完成后「📂打开输出目录」按钮：直接在系统资源管理器里打开那个子夹
        const dir = String(msg.outDir || "");
        if (!dir || !fs.existsSync(dir)) {
          ctx.log("⚠️输出目录不存在，先生成一次再打开");
          break;
        }
        try {
          await ctx.revealInOS(dir);
        } catch (e: any) {
          ctx.log(`[错误]打开文件夹失败：${e.message}`);
        }
        break;
      }
      case "wmRun": {
        const p = normParams(msg.params);
        const fmtRaw = String(msg.outFmt || "follow");
        const fmt: "follow" | "png" | "jpeg" =
          fmtRaw === "png" || fmtRaw === "jpeg" ? fmtRaw : "follow";
        const files = resolveSource(msg.source);
        if (!files.length) {
          ctx.log("❌请先选择图片文件夹或图片");
          break;
        }
        // 「水印+编号」模式：msg.codes 按文件名取编号叠角标。**VS Code 端只落盘、不打包**
        // （打包是浏览器端的事，2026-12-04 老板定）。仅水印模式 codes 为空，行为跟以前一字不差。
        const codes: Record<string, string> =
          msg.codes && typeof msg.codes === "object" ? msg.codes : {};
        const badgeOf = (name: string): string => String(codes[name] || "").trim();
        const baseDir = msg.source?.folder
          ? path.resolve(String(msg.source.folder))
          : path.dirname(files[0]);
        const modeLabel = MODE_LABELS[p.mode] || p.mode;
        const fmtLabel = fmt === "png" ? "PNG 无损" : fmt === "jpeg" ? "JPG q95" : "跟随源文件";
        // 输出规则（2026-11-22 定稿）：按**入口**分，不按张数分——
        //   选文件夹（整批）= 在目标下新建「水印_时间戳」子夹放进去
        //   选图片（挑图）   = 直接放进目标目录，文件名加「_水印」后缀（防覆盖，重名再排 _2）
        //   目标 = 面板配置的输出目录；没配 = 源位置（文件夹=源文件夹，挑图=源图所在位置）
        const fromFolder = !!msg.source?.folder;
        const configuredRaw = String(msg.outDir || "").trim();
        let outRoot = baseDir;
        if (configuredRaw) {
          // 配置的目录不存在就当场建（别悄悄退回默认，行为要跟界面说的一致）
          outRoot = path.resolve(configuredRaw);
          fs.mkdirSync(outRoot, { recursive: true });
        }
        const destText = fromFolder
          ? `新建「水印_时间戳」子夹：${outRoot}`
          : `直接放入：${outRoot}（文件名加 _水印 后缀）`;
        // 输出位置在执行那一刻由老板定（2026-11-22 定稿的流程）：
        //   就放这里 = 按上面的规则开跑
        //   更换目录 = 选一个目录当目标（选文件夹=建子夹，挑图=直接放），并把所选回填到面板记住
        const pick = await ctx.chooseAction(
          fromFolder
            ? `将新建「水印_时间戳」子夹（共 ${files.length} 张图）`
            : `将直接放入目标目录、文件名加 _水印（共 ${files.length} 张图）`,
          `${destText}\n水印方式：${modeLabel} ｜ 输出格式：${fmtLabel}\n点「更换目录」可临时改目标 —— 面板上的「输出目录」也会跟着记住`,
          ["就放这里", "更换目录", "取消"],
        );
        if (!pick || pick === "取消") {
          ctx.log("ℹ️已取消，未生成");
          ctx.postToWebview({ type: "wmRunCancelled" });
          break;
        }
        let outRootFinal = outRoot;
        if (pick === "更换目录") {
          const picked = await ctx.selectFolder(
            fromFolder
              ? "选择输出文件夹（会在其中新建「水印_时间戳」子夹）"
              : "选择输出文件夹（会直接放入，文件名加 _水印 后缀）",
          );
          if (!picked) {
            ctx.log("⚠️未选择目录，已取消");
            ctx.postToWebview({ type: "wmRunCancelled" });
            break;
          }
          outRootFinal = path.resolve(picked);
          // 临时换的目录回填面板记住，下次不用重选
          ctx.postToWebview({ type: "wmOutDirPicked", folder: outRootFinal });
        }
        let outDir = outRootFinal;
        if (fromFolder) {
          outDir = path.join(outRootFinal, `水印_${stamp()}`);
          for (let i = 2; fs.existsSync(outDir); i++) {
            outDir = path.join(outRootFinal, `水印_${stamp()}_${i}`);
          }
          fs.mkdirSync(outDir, { recursive: true });
        }
        const suffix = fromFolder ? "" : "_水印";
        const filled = files.filter((fp) => badgeOf(path.basename(fp))).length;
        ctx.log(`【源】${files.length} 张图${filled ? `（已填编号 ${filled} 张）` : ""}`);
        ctx.log(`【输出】${outDir}${fromFolder ? "" : "（直接放入）"}`);
        ctx.log(`【参数】"${p.text}" ｜ ${modeLabel} ｜ 角度${p.angle}° 透明度${p.opacity}% 间距${p.spacing} 单元${p.unit}`);
        ctx.log(`【格式】${fmtLabel}`);
        ctx.log("--------------------------------------------------");
        const run = async () => {
          let ok = 0;
          let fail = 0;
          for (const fp of files) {
            const name = path.basename(fp);
            try {
              const src = await fs.promises.readFile(fp);
              const badge = badgeOf(name);
              const { buf, ext } = await applyWatermark(
                src,
                p,
                fmt,
                path.extname(fp),
                badge ? { badgeText: badge } : undefined,
              );
              let out = path.join(outDir, name.replace(/\.[^.]+$/, "") + suffix + "." + ext);
              for (let i = 2; fs.existsSync(out); i++) {
                out = path.join(outDir, name.replace(/\.[^.]+$/, "") + suffix + "_" + i + "." + ext);
              }
              await fs.promises.writeFile(out, buf);
              ok += 1;
              ctx.log(`✔ ${name}${badge ? " → " + badge : ""}（${(buf.length / 1024).toFixed(0)}KB）`);
            } catch (e: any) {
              fail += 1;
              ctx.log(`[失败] ${name} ｜ ${String(e.message)}`);
            }
          }
          ctx.log("\n========================================");
          ctx.log(`✅加水印完成 | 成功:${ok}  失败:${fail}  输出目录:${outDir}`);
          ctx.postToWebview({ type: "wmDone", outDir, ok, fail });
        };
        // 批量是长活儿：走宿主接缝（网页版会进服务端队列，不堵别人的消息）
        if (ctx.longTask) {
          void ctx.longTask("加水印", run);
        } else {
          void run().catch((e: any) => ctx.log(`❌加水印失败：${e.message}`));
        }
        break;
      }
    }
  },
};

// 供探针/单测直接调内核（不经过面板）
export const __internals = { normParams, unitContent, watermarkLayerSvg, applyWatermark };
