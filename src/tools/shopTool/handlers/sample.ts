// ===== 样品清单（2026-12-05，工具箱独立屏 · 电脑浏览器为主）=====
//
// 供应商给的样品，一行一件，四列：名称 / 图片 / 提供日期 / 备注。
// 图片落 <imageDir>/_样品清单/ 独立子夹 —— **绝不进任何商品夹**，
// 不混进商品清单/买家秀；表里只存文件名。整张清单当一份用，没有多张清单。
//
// 三条口径（老板拍板）：
//   · 行顺序 = sort 字段，手柄拖拽排完后端**整表替换**重排（跟进货单一个套路）
//   · 清单要"下次打开还在" → 落 sample_item 表 + 图片落盘，不是纯内存
//   · 导出 Excel 图片列**嵌图**（exceljs addImage，跟商品清单导出同一套）
//
// 想整体摘掉：删本文件 + index.ts 里 sampleHandlers 注册行 + WRITE_ACTIONS 四条，
// 再删 db.ts 里带「样品清单」标记的建表/接口/预编译/实现，
// 以及手机端 samplelist.js/.css + index.html 里那一屏 + toolkit.js 那张卡。
import * as fs from "fs";
import * as path from "path";
import sharp from "sharp";
import { Workbook } from "exceljs";
import { Handler, HandlerCtx } from "./types.js";
import { SampleRow } from "../db.js";

/** 图片落在商品图片根目录下的这个独立子夹（不碰任何商品夹） */
const SAMPLE_DIRNAME = "_样品清单";
const MAX_IMG_BYTES = 25 * 1024 * 1024;
/** Excel 里普通图片的显示边长（px），跟商品清单导出的 IMG_BOX=176 同口径（2026-12-05 老板嫌糊） */
const IMG_BOX = 176;
/** 长图（高≥宽2倍）单独放大：显示高度上限 480px（老板 2026-12-05 给的 400~600 区间取中间） */
const LONG_IMG_BOX = 480;

/**
 * 图片在 Excel 里的显示尺寸：等比、只算显示框（嵌进去的还是原分辨率）。
 * 横图/普通竖图贴 176；高>宽2倍的长图放大到高 480，不然长截图在单元格里是一条细线。
 */
export function imgDisplaySize(w?: number, h?: number): { dw: number; dh: number } {
  let dw = IMG_BOX;
  let dh = IMG_BOX;
  if (w && h) {
    if (w >= h) {
      dh = Math.max(1, Math.round((h / w) * IMG_BOX));
    } else if (h > w * 2) {
      dh = LONG_IMG_BOX;
      dw = Math.max(1, Math.round((w / h) * LONG_IMG_BOX));
    } else {
      dw = Math.max(1, Math.round((w / h) * IMG_BOX));
    }
  }
  return { dw, dh };
}

/** 文件名只认纯文件名，挡住 ../../ 逃出子夹 */
const isPlainName = (n: string): boolean =>
  !!n && n !== "." && n !== ".." && !/[\\/]/.test(n) && !n.startsWith(".");

/**
 * 备注多行时 Excel 行高要撑开，否则写死的行高会把第 2 行以后切掉。
 * 列宽 40 ≈ 一行 27 个中文；按显式换行 + 超长自动折行算需要几行，每行 18pt。
 */
export function noteRowHeight(note: string, minHeight: number): number {
  const lines = String(note || "")
    .split(/\r?\n/)
    .reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 26)), 0);
  return lines <= 1 ? minHeight : Math.max(minHeight, lines * 18 + 6);
}

/** 时间戳 + 随机后缀，避免同一毫秒多张撞名 */
function sampleFileName(ext: string): string {
  return `s_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`;
}

/** 从前端 dataURL 里抠出图片的字节和扩展名；只认图片、限 25MB */
function decodeDataUrl(dataUrl: string): { buffer: Buffer; ext: string } | null {
  const m = /^data:image\/(png|jpe?g|gif|webp|bmp);base64,([\s\S]+)$/i.exec(String(dataUrl || ""));
  if (!m) {
    return null;
  }
  const ext = "." + (m[1].toLowerCase() === "jpeg" ? "jpg" : m[1].toLowerCase());
  const buffer = Buffer.from(m[2], "base64");
  if (!buffer.length || buffer.length > MAX_IMG_BYTES) {
    return null;
  }
  return { buffer, ext };
}

/** 落盘目录（不存在就建）；只做一次 mkdir，避免每张图都 stat */
function sampleDir(h: HandlerCtx): string {
  const dir = path.join(h.imageDir(), SAMPLE_DIRNAME);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function sampleHandlers(h: HandlerCtx): Record<string, Handler> {
  const { db, log, post } = h;

  /** 把当前清单推给前端（进屏、每次改动之后）。echo=这次保存的回声号：发起端用来忽略自己的广播 */
  const postList = (echo?: number) => {
    post({ type: "sampleState", rows: db.listSamples(), echo: Number(echo) || 0 });
  };

  return {
    /** 读整张清单 */
    sampleList() {
      postList();
    },

    /**
     * 把图片 dataURL 落盘、回文件名。前端拿到文件名后再拼进 sampleSave 的行里 ——
     * 拆成两步是为了让"上传图片"和"保存一行"各管各的：选一批图先全落盘，
     * 用户填完名称/日期/备注再整表保存，中途关掉也不会丢已落的图。
     */
    async sampleUploadImage(msg) {
      const decoded = decodeDataUrl(msg && msg.data);
      if (!decoded) {
        log("❌样品图片：不是有效图片或超过 25MB");
        post({ type: "sampleUploaded", ok: false, toRequester: true });
        return;
      }
      try {
        const dir = sampleDir(h);
        const name = sampleFileName(decoded.ext);
        fs.writeFileSync(path.join(dir, name), decoded.buffer);
        post({
          type: "sampleUploaded",
          ok: true,
          name,
          seq: Number(msg && msg.seq) || 0,
          toRequester: true,
        });
      } catch (e: any) {
        log(`❌样品图片保存失败：${e?.message ?? e}`);
        post({ type: "sampleUploaded", ok: false, toRequester: true });
      }
    },

    /**
     * 整张清单替换（新增 / 删行 / 改名改日期 / 手柄拖拽排序，全走这一条）。
     * 前端把当前**所有**行按顺序发来，后端一个事务删旧插新。
     */
    sampleSave(msg) {
      const raw = (msg && msg.rows) || [];
      if (!Array.isArray(raw)) {
        return;
      }
      const rows = raw.map((r: any, i: number) => ({
        name: String(r?.name ?? "").trim(),
        image: String(r?.image ?? "").trim(),
        provided: String(r?.provided ?? "").trim(),
        note: String(r?.note ?? "").trim(),
        sort: Number.isInteger(r?.sort) ? r.sort : i,
      }));
      const n = db.replaceSamples(rows);
      log(`📋样品清单已保存：${n} 行`);
      post({ type: "sampleSaved", count: n });
      // 带回声号广播：别的页面收到直接重画，发起端在 samplelist.js 里按 saveSeq 忽略
      postList(Number(msg?.saveSeq) || 0);
    },

    /** 删一张图文件（删行时调用；只删 _样品清单/ 子夹里的纯文件名） */
    sampleDeleteImage(msg) {
      const name = String((msg && msg.name) || "").trim();
      if (!isPlainName(name)) {
        return;
      }
      const fp = path.join(h.imageDir(), SAMPLE_DIRNAME, name);
      try {
        if (fs.existsSync(fp)) {
          fs.unlinkSync(fp);
        }
      } catch (e: any) {
        log(`⚠样品图片删除失败（不影响清单）：${e?.message ?? e}`);
      }
    },

    /**
     * 一键清空（2026-12-05 老板：一行行删太麻烦）：事务清表 + 删掉 _样品清单/
     * 子夹里的所有图片文件。前端已二次确认，这里不再问。
     */
    sampleClear(msg?: any) {
      const dir = path.join(h.imageDir(), SAMPLE_DIRNAME);
      const removed = db.replaceSamples([]); // 整表清，一个事务
      let files = 0;
      let failed = 0;
      if (fs.existsSync(dir)) {
        for (const name of fs.readdirSync(dir)) {
          if (!isPlainName(name)) {
            continue; // 只删自己认的纯文件名，别碰夹里别的东西
          }
          try {
            fs.unlinkSync(path.join(dir, name));
            files++;
          } catch {
            failed++;
          }
        }
      }
      log(`🧹样品清单已清空：${removed} 行 / ${files} 张图${failed ? `（${failed} 张删不掉）` : ""}`);
      post({ type: "sampleSaved", count: 0 });
      postList(Number(msg?.saveSeq) || 0);
    },

    /**
     * 导出 Excel：读表 + 读图 → exceljs 嵌图 → base64 回给请求的那一端下载。
     * 不落盘（网页版浏览器只能下载；VS Code 面板也走同一条，不弹保存框）。
     */
    async sampleExportB64() {
      const rows = db.listSamples();
      if (!rows.length) {
        log("⚠样品清单是空的，没东西可导");
        post({ type: "sampleExportFailed", toRequester: true });
        return;
      }
      const wb = new Workbook();
      const ws = wb.addWorksheet("样品清单");
      const headers = ["序号", "名称", "图片", "提供日期", "备注"];
      headers.forEach((label, i) => {
        const cell = ws.getCell(1, i + 1);
        cell.value = label;
        cell.font = { bold: true };
        cell.alignment = { horizontal: "center", vertical: "middle" };
      });
      ws.getColumn(1).width = 6;
      ws.getColumn(2).width = 24;
      ws.getColumn(3).width = Math.ceil((IMG_BOX + 12) / 7); // Excel 列宽≈7px
      ws.getColumn(4).width = 16;
      ws.getColumn(5).width = 40;
      ws.getRow(1).height = 24;

      const dir = path.join(h.imageDir(), SAMPLE_DIRNAME);
      let embedded = 0;
      let failed = 0;
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const rowIndex = i + 2;
        const photoCell = ws.getCell(rowIndex, 3);
        photoCell.value = r.image ? "（图）" : "";
        ws.getCell(rowIndex, 1).value = i + 1; // 序号按当前顺序自动排
        ws.getCell(rowIndex, 2).value = r.name;
        ws.getCell(rowIndex, 4).value = r.provided;
        ws.getCell(rowIndex, 5).value = r.note;
        ws.getCell(rowIndex, 1).alignment = { vertical: "middle", horizontal: "center" };
        ws.getCell(rowIndex, 2).alignment = { vertical: "middle" };
        ws.getCell(rowIndex, 4).alignment = { vertical: "middle", horizontal: "center" };
        ws.getCell(rowIndex, 5).alignment = { vertical: "top", wrapText: true };
        // 行高 = max(图片显示高度, 备注换行需要的高度)。备注老板会写多行（2026-12-05），
        // 写死 22 会把第 2 行以后切掉 —— 算法抽成 noteRowHeight 纯函数，断言可单独测。
        const noteHeight = noteRowHeight(r.note, 22);
        let imgHeight = 0;
        if (r.image && isPlainName(r.image)) {
          try {
            const fp = path.join(dir, r.image);
            const ext = path.extname(r.image).toLowerCase();
            let buf: Buffer = await fs.promises.readFile(fp);
            let imageExt: "jpeg" | "png" | "gif" =
              ext === ".png" ? "png" : ext === ".gif" ? "gif" : "jpeg";
            // Excel 不认 EXIF 方向：有方向标记的先摆正（q90，跟商品清单导出同款）
            // ⚠️ 只摆正、**不缩放** —— 老板 2026-12-05 嫌糊：原来压到 88px 再嵌，
            //    单元格里看着就是马赛克。原分辨率嵌进去、显示尺寸交给 addImage 的 ext 控制，
            //    放大看也清楚（体积由下面 40MB 上限兜底）。
            const meta = await sharp(buf).metadata();
            if (meta.orientation && meta.orientation >= 2) {
              buf = await sharp(buf).rotate().jpeg({ quality: 90 }).toBuffer();
              imageExt = "jpeg";
            }
            // 摆正后的宽高比 → 单元格里等比显示，别把竖图拉成方的；长图放大到 480 高
            const size = imgDisplaySize(
              meta.orientation && meta.orientation >= 5 ? meta.height : meta.width,
              meta.orientation && meta.orientation >= 5 ? meta.width : meta.height,
            );
            const dw = size.dw;
            const dh = size.dh;
            const imgId = wb.addImage({ buffer: buf as any, extension: imageExt });
            ws.addImage(imgId, {
              // 加了「序号」列后图片列是第 3 列（A=1 序号 / B=2 名称 / C=3 图片），
              // exceljs 的 col 是 0 起，所以这里必须是 2 —— 之前漏改成 1，图跑到名称列去了。
              tl: { col: 2, row: rowIndex - 1 },
              ext: { width: dw, height: dh },
              editAs: "oneCell",
            });
            imgHeight = Math.ceil((dh * 72) / 96) + 6;
            embedded++;
          } catch {
            failed++;
            photoCell.value = "（图片丢失）";
          }
        }
        ws.getRow(rowIndex).height = Math.max(22, imgHeight, noteHeight);
      }
      const buf = (await wb.xlsx.writeBuffer()) as unknown as Buffer;
      if (buf.length > 40 * 1024 * 1024) {
        log(`❌样品清单导出太大（${Math.round(buf.length / 1048576)}MB），中止`);
        post({ type: "sampleExportFailed", toRequester: true });
        return;
      }
      const now = new Date();
      const dateStamp = [
        now.getFullYear(),
        String(now.getMonth() + 1).padStart(2, "0"),
        String(now.getDate()).padStart(2, "0"),
      ].join("-");
      post({
        type: "sampleExportFile",
        b64: buf.toString("base64"),
        name: `甜甜的样品清单_${dateStamp}.xlsx`,
        count: rows.length,
        embedded,
        failed,
        toRequester: true,
      });
      log(`✅样品清单导出：${rows.length} 行 / 嵌图 ${embedded}（失败 ${failed}）`);
    },
  };
}

/** 给 check-server-units 用的纯函数出口（不需要 handler 上下文即可测） */
export const __sampleTest = { decodeDataUrl, isPlainName, sampleFileName };
