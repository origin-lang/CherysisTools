import * as fs from "fs";
import { buildStoreZip } from "./zipStore.js";
import * as path from "path";
import * as XLSX from "xlsx";
import { Workbook } from "exceljs";
import sharp from "sharp";
import { Handler, HandlerCtx } from "./types.js";
import { getDB, Product } from "../db.js";
import { net } from "../salesModel.js";
import { fileStamp } from "../pricing.js";
import { PRODUCT_FIELD_ORDER, IMPORTABLE_FIELD_ORDER } from "../productFields.js";
import { firstImageFile, listImageFiles } from "../images.js";
import { DEFAULT_PARAMS, WmParams, normParams, applyWatermark, MODE_LABELS } from "../../watermarkTool/engine.js";
import { putDownload } from "../../../server/dlStore.js";

/**
 * 表格水印的放大倍数（2026-11-23 老板定：**改回 1×**）。
 * 之前试过 3×（怕 88px 格子里看不见），结果「在工具里调小了、导出还是老大」——
 * 所见即所得更重要，现在导出 = 预览看到的样子。以后想整体放大就改这一个数。
 */
const WM_TABLE_SCALE = 1;
/**
 * 网页版【多款】批量导出水印的长边上限（2026-11-29 老板拍板 A 档）。
 * 手机原图 3000~4000px，不缩的话一张 ~1.8MB、100 张就 180MB，撞 80MB 闸门。
 * 压到 1600/q85 后实测一张 ~0.55MB（原图 30%），100 张 ~55MB，速度也快约 4 倍。
 * ⚠️ 只勾 1 款时不压（2026-12-02 老板拍板）：保原尺寸 + 默认 q95/4:4:4。
 *    压缩的两个收益（撞闸门、提速）在单款时都不成立，白损画质。
 */
const WM_EXPORT_MAX_SIDE = 1600;
/** 和水印小工具共用同一个配置键（改一边等于两边都改，这是有意的） */
const PREFS_KEY = "wmTool.params";

/**
 * 图片格子的显示边长（px，2026-11-22 老板：88 太糊，试 176）。
 * 只决定「Excel 里画多大」：嵌进去的还是原分辨率，行高/列宽跟着一起放大。
 * 88=一屏十几行；132=行高105pt；176=行高138pt，一屏六七行。
 */
const IMG_BOX = 176;

// 读取原图嵌入 Excel：jpg/jpeg/png/gif 直接用原文件（不缩小），其它格式转 png 兜底
//
// ⚠️ 这是**商品清单导出**那条路的口径（原图直嵌）。进货单「导出 Excel」**故意不用它**：
//    老板的货是手机拍的（原图 1~3MB/张），原图直嵌 5 款就 7MB、40 款 50MB+，微信发不出去 ——
//    那边自己缩到 320px/jpeg（见 handlers/purchase.ts 里那段注释）。两条路的体积差别是有意的。
// 注意：本函数只负责「读字节」，**不管 EXIF 方向**（jpg/png/gif 原样返回）。
//    摆正是调用方（exportProducts）按 orientation 决定的：有方向标记才重编码，没有就原样直嵌。
async function readImageForExcel(
  fp: string,
): Promise<{ buffer: Buffer; extension: "jpeg" | "png" | "gif" }> {
  const ext = path.extname(fp).toLowerCase();
  const buf = await fs.promises.readFile(fp);
  if (ext === ".jpg" || ext === ".jpeg") {
    return { buffer: buf, extension: "jpeg" };
  }
  if (ext === ".png") {
    return { buffer: buf, extension: "png" };
  }
  if (ext === ".gif") {
    return { buffer: buf, extension: "gif" };
  }
  // gif/bmp/webp 转 png 嵌 Excel：顺手 auto-orient（无 EXIF 方向时是 no-op），
  // 别把带方向的图转完 png（EXIF 丢失）在 Excel 里歪着显示
  const png = await sharp(buf).rotate().png().toBuffer();
  return { buffer: png, extension: "png" };
}

// 导入导出域：商品/销售/月报/排品清单导出、数据库备份与恢复、文件定位
export function impexpHandlers(h: HandlerCtx): Record<string, Handler> {
  const { db, log, post } = h;
  const ctx = h.ctx;

  return {
    /**
     * 导出对话框里那行「水印摘要」：只读，值直接取「图片水印」小工具保存的那套，
     * 导出这边不放第二份参数（2026-11-22 定案：一份设置，两处入口）。
     */
    wmInfo() {
      const p = normParams((ctx.prefs.get(PREFS_KEY) as any) ?? DEFAULT_PARAMS);
      post({
        type: "wmInfo",
        // 文字可能是两行（textarea），摘要压成一行展示
        summary: `${(p.text || "仅图标").split(/\r?\n/).filter(Boolean).join(" / ") || "仅图标"} · ${MODE_LABELS[p.mode] || p.mode} · ${p.opacity}%`,
        scale: WM_TABLE_SCALE,
      });
    },

    /**
     * 手机/网页版「导入导出」屏的初始数据（2026-11-25）：可导的列、上次勾过的列、可导入的字段、
     * 上次的导入模式。**全取服务端这份设置**（跟电脑端同一份），网页版不另存一套 ——
     * 在电脑上勾了什么列，手机打开就是同一份。
     */
    ieInfo() {
      const parseList = (raw: unknown): string[] => {
        try {
          const arr = JSON.parse(String(raw || "[]"));
          return Array.isArray(arr) ? arr.map(String) : [];
        } catch {
          return [];
        }
      };
      const expSaved = parseList(h.getSetting("export_fields"));
      const visSaved = parseList(h.getSetting("col_visible_list"));
      post({
        type: "ieInfo",
        fields: PRODUCT_FIELD_ORDER,
        saved: expSaved.length ? expSaved : visSaved,
        savedFrom: expSaved.length ? "export" : "visible",
        importFields: IMPORTABLE_FIELD_ORDER,
        importSaved: parseList(h.getSetting("import_fields")),
        importMode: String(h.getSetting("import_mode") || "both"),
      });
    },

    async exportProducts(msg) {
      // 网页版（2026-11-25）：浏览器不允许「选服务器目录」，ctx.selectFolder 会直接返回空 →
      // 前端带 inline:1 进来，跳过目录那一步，xlsx 在内存里生成完以 base64 回传，由浏览器下载
      // （跟批量导出水印 zip 同一条路）。
      const inline = !!msg.inline;
      let dir = "";
      if (!inline) {
        dir = (await ctx.selectFolder("选择导出目录")) || "";
        if (!dir) {
          post({ type: "exportCancelled" });
          return;
        }
      }
      try {
        const all = db.getProductsWithTotals();
        let list: typeof all = all;
        if (Array.isArray(msg.codes) && msg.codes.length) {
          const byCode = new Map(all.map((p) => [p.code, p]));
          list = (msg.codes as string[])
            .map((code) => byCode.get(code))
            .filter((p): p is (typeof all)[number] => !!p);
        }
        const gradeLabel = new Map(
          db.getRules().map((r) => [String(r.grade), r.label || `等级${r.grade}`]),
        );
        let cols: Array<{ key: string; label: string }>;
        const want =
          Array.isArray(msg.fields) && msg.fields.length
            ? new Set<string>(msg.fields.map(String))
            : null;
        if (want) {
          want.add("code");
          const wantImage = want.has("_image");
          cols = PRODUCT_FIELD_ORDER.filter((f) => want.has(f.key));
          const savedFields = cols.map((c) => c.key);
          if (wantImage) {
            savedFields.push("_image");
          }
          // 导出勾了哪些列是各人习惯，落本机不写共享库（只读模式下也能改）
          await h.setSetting("export_fields", JSON.stringify(savedFields));
        } else {
          let rawVis: unknown;
          try {
            rawVis = JSON.parse(String(h.getSetting("col_visible_list") || "[]"));
          } catch {
            rawVis = [];
          }
          const vis = new Set<string>(Array.isArray(rawVis) ? (rawVis as string[]) : []);
          cols = PRODUCT_FIELD_ORDER.filter((f) => vis.has(f.key));
        }
        if (cols.length === 0) {
          cols = [{ key: "code", label: "编号" }];
        }
        const valOf = (p: Product, key: string): any => {
          switch (key) {
            case "grade":
              // 自定义（0 号等级 / price_manual=1）导出成「自定义」，
              // 导入侧 parseGradeCell 认这个词，往返才对得上。
              // 不要退化成「等级0」：没有这条规则，看着像等级名其实不是。
              return p.price_manual === 1 || p.grade === 0
                ? "自定义"
                : gradeLabel.get(String(p.grade)) || `等级${p.grade}`;
            case "status":
              return p.status === 1 ? "已下架" : "在售";
            case "netTotal":
              return net((p as any).soldTotal, (p as any).refundTotal);
            case "stockTotal":
              return (p as any).stockTotal;
            case "soldTotal":
              return (p as any).soldTotal;
            case "cost_price":
            case "sale_price":
              return Number((p as any)[key] ?? 0);
            default:
              return (p as any)[key] ?? "";
          }
        };
        const withImages = !!(
          Array.isArray(msg.fields) &&
          (msg.fields as string[]).includes("_image")
        );
        // 1:1 居中裁剪（2026-11-22 老板要的选项）：勾了之后图片一律**按原分辨率**居中裁成
        // 正方形（只裁不缩，别拿 88px 缩小版糊弄 —— 老板第一版被否了）；
        // 不勾照旧按原比例塞进 88px 盒子（老口径，别动）
        const square = !!msg.square;
        // 加水印（2026-11-22）：勾了就吃「图片水印」小工具里保存的那套设置（同一份 prefs，
        // 不在导出这边另做一套参数）。只影响嵌进表格的这份图，**原图文件不动**。
        // 顺序固定：摆正 → 1:1 裁剪 → 加水印（先裁后加，否则水印会被裁掉半边）。
        const wmOn = !!msg.watermark;
        const wmParams: WmParams | null = wmOn
          ? normParams((ctx.prefs.get(PREFS_KEY) as any) ?? DEFAULT_PARAMS)
          : null;
        const outName = `商品清单_${fileStamp()}.xlsx`;
        const outFile = dir ? path.join(dir, outName) : outName;
        let outBuf: Buffer = Buffer.alloc(0);
        if (withImages) {
          const imageDir = h.imageDir();
          const stIdx = cols.findIndex((c) => c.key === "status");
          const plIdx = cols.findIndex((c) => c.key === "purchase_link");
          const imgColIdx =
            stIdx >= 0 ? stIdx : plIdx >= 0 ? plIdx : cols.length;
          const displayCols = cols.slice();
          displayCols.splice(imgColIdx, 0, { key: "_image", label: "图片" });
          const wb = new Workbook();
          const ws = wb.addWorksheet("商品清单");
          displayCols.forEach((c, ci) => {
            const cell = ws.getCell(1, ci + 1);
            cell.value = c.label;
            cell.font = { bold: true };
            cell.alignment = { horizontal: "center", vertical: "middle" };
          });
          displayCols.forEach((_, i) => {
            ws.getColumn(i + 1).width =
              i === imgColIdx ? Math.ceil((IMG_BOX + 12) / 7) : 13; // Excel 列宽单位≈7px
          });
          let embedded = 0;
          let failed = 0;
          let wmDone = 0;
          for (let i = 0; i < list.length; i++) {
            const p = list[i];
            const rowIndex = i + 2;
            for (let c = 0; c < displayCols.length; c++) {
              if (displayCols[c].key !== "_image") {
                const cell = ws.getCell(rowIndex, c + 1);
                cell.value = valOf(p, displayCols[c].key);
                cell.alignment = { vertical: "middle" };
              }
            }
            const fp = firstImageFile(imageDir, p.code);
            if (!fp) {
              ws.getRow(rowIndex).height = 22;
              continue;
            }
            try {
              const { buffer, extension } = await readImageForExcel(fp);
              let buf: Buffer = buffer;
              let ext: "jpeg" | "png" | "gif" = extension;
              let dw = IMG_BOX;
              let dh = IMG_BOX;
              // ⚠️ Excel 不认 EXIF 方向：手机竖拍的原图直接塞进 xlsx 会**躺着显示**。
              //    2026-11-22 老板实测：不勾 1:1 时图歪、勾了反而正 —— 因为裁剪那条路了有
              //    rotate()，而"原图直嵌"这条老路一直是裸的（这里原来只读尺寸、从不摆正）。
              //    所以统一先读一次方向：要转的（orientation ≥ 2）才重编码，
              //    本来就没方向标记的照旧原样直嵌（零重编码、零损失）。
              const meta = await sharp(buffer).metadata();
              // 5~8 = 旋转 90°/270°，摆正后宽高互换；2~4 是镜像，同样需要摆正
              const turned = !!meta.orientation && meta.orientation >= 5;
              const needOrient = !!meta.orientation && meta.orientation >= 2;
              const w = turned ? meta.height || 0 : meta.width || 0;
              const h = turned ? meta.width || 0 : meta.height || 0;
              if (square) {
                // 1:1 居中裁剪（老板口径 2026-11-22：**只裁不缩，保持原分辨率**）：
                // 边长取短边，多出来的长边两边各切掉一半 —— 就是「裁一刀」的效果，不重采样。
                // 先按 EXIF 摆正再裁（rotate() 无参 = auto-orient；竖直手机照不摆正会按横的裁偏）。
                // 已经正方形且方向正常的不动它，原图直嵌（免得白白重编码掉一次画质）。
                const side = Math.min(w, h);
                if (!side) {
                  throw new Error("读不到图片尺寸");
                }
                if (w !== h || needOrient) {
                  buf = await sharp(buffer)
                    .rotate()
                    .extract({
                      left: Math.floor((w - side) / 2),
                      top: Math.floor((h - side) / 2),
                      width: side,
                      height: side,
                    })
                    // quality 95：重编码基本看不出损失（老板嫌糊，别压狠了）
                    .jpeg({ quality: 95 })
                    .toBuffer();
                  ext = "jpeg";
                }
              } else {
                const box = IMG_BOX;
                if (w && h) {
                  // 尺寸按**摆正后**的宽高算，否则竖图会被算成横的格子比例
                  if (w >= h) {
                    dh = Math.max(1, Math.round((h / w) * box));
                  } else {
                    dw = Math.max(1, Math.round((w / h) * box));
                  }
                }
                if (needOrient) {
                  // 只摆正、不缩放（仍是原分辨率），q90 出来体积与原图基本相当
                  buf = await sharp(buffer)
                    .rotate()
                    .jpeg({ quality: 90 })
                    .toBuffer();
                  ext = "jpeg";
                }
              }
              // 加水印：作用在「已经摆正 / 已经裁过」的这份字节上（见上方 wmParams 注释）。
              // applyWatermark 自己会再读一次 EXIF 方向，所以这里传原图字节也安全。
              if (wmParams) {
                const wm = await applyWatermark(buf, wmParams, "follow", `.${ext}`, {
                  sizeScale: WM_TABLE_SCALE,
                  jpegQuality: 92, // ≈原图体积；q95/4:4:4 会让每张胖 30%（40 款就多几十 MB）
                  badgeText: p.code, // 编号角标（2026-12-02），表格里随 sizeScale 放大才看得见
                });
                buf = wm.buf;
                ext = wm.ext === "png" ? "png" : "jpeg";
                wmDone++;
              }
              const imgId = wb.addImage({ buffer: buf as any, extension: ext });
              ws.addImage(imgId, {
                tl: { col: imgColIdx, row: rowIndex - 1 },
                ext: { width: dw, height: dh },
                editAs: "oneCell",
              });
              ws.getRow(rowIndex).height = Math.ceil((dh * 72) / 96) + 6;
              embedded++;
            } catch {
              failed++;
              ws.getRow(rowIndex).height = 22;
            }
          }
          if (!imageDir) {
            log("‼导出勾选了图片，但「规则与设置」中未设置图片目录，所有图片列留空");
          } else if (embedded === 0) {
            log(`‼导出未嵌入任何图片：图片目录「${imageDir}」下找不到匹配商品文件夹的第一张图`);
          } else if (failed > 0) {
            log(`⚠${list.length} 行中有 ${failed} 行图片读取失败已留空，成功嵌入 ${embedded} 行`);
          }
          if (wmParams) {
            const scaleTag = WM_TABLE_SCALE > 1 ? ` · ${WM_TABLE_SCALE}×` : "";
            log(
              wmDone > 0
                ? `✅已给 ${wmDone} 张图打上水印（${MODE_LABELS[wmParams.mode] || wmParams.mode}${scaleTag}，参数来自「图片水印」小工具）`
                : "‼勾了加水印，但没有一张图处理成功",
            );
          }
          const raw = (await wb.xlsx.writeBuffer()) as unknown as Uint8Array;
          outBuf = Buffer.from(raw);
        } else {
          const aoa: any[][] = [cols.map((c) => c.label)];
          for (const p of list) {
            aoa.push(cols.map((c) => valOf(p, c.key)));
          }
          const ws = XLSX.utils.aoa_to_sheet(aoa);
          const wb = XLSX.utils.book_new();
          XLSX.utils.book_append_sheet(wb, ws, "商品清单");
          outBuf = XLSX.write(wb, { bookType: "xlsx", type: "buffer" }) as Buffer;
        }
        // 网页版：不落盘，直接回传（浏览器那头 a[download]）
        if (inline) {
          // 通道是一条 SSE 消息，几十 MB 的 base64 会把整条流拖死：超 40MB 就让他回电脑上导
          if (outBuf.length > 40 * 1024 * 1024) {
            throw new Error(
              `这一份 ${Math.round(outBuf.length / 1048576)}MB，超过网页版 40MB 上限：少勾点图、缩小范围，或回电脑上导`,
            );
          }
          log(
            `✅商品清单已导出（${list.length}条${withImages ? "，含图" : ""}）：${outName}（${Math.round(outBuf.length / 1024)}KB，浏览器下载）`,
          );
          post({
            type: "exportFile",
            b64: outBuf.toString("base64"),
            name: outName,
            count: list.length,
            withImages: withImages ? 1 : 0,
          });
          return;
        }
        await fs.promises.writeFile(outFile, outBuf);
        log(`✅商品清单已导出（${list.length}条${withImages ? "，含图" : ""}）：${outFile}`);
        post({
          type: "exportDone",
          kind: "products",
          path: outFile,
          count: list.length,
          filtered: msg.filtered ? 1 : 0,
        });
      } catch (err: any) {
        log(`❌导出商品清单失败：${err.message}`);
        post({ type: "dbOpError", message: `导出商品失败：${err.message}` });
      }
    },

    async salesExportPreview(msg) {
      const from = String(msg.dateFrom || "");
      const to = String(msg.dateTo || "");
      const rows = from && to ? db.getSalesRange(from, to) : [];
      post({ type: "salesExportPreviewLoaded", from, to, rows });
    },

    async exportSales(msg) {
      const dir = await ctx.selectFolder("选择导出目录");
      if (!dir) {
        post({ type: "exportCancelled" });
        return;
      }
      try {
        const from = String(msg.dateFrom || "");
        const to = String(msg.dateTo || "");
        const rows = from && to ? db.getSalesRange(from, to) : [];
        const aoa: any[][] = [
          ["日期", "编号", "名称", "销量", "退款", "净售", "成本", "备注"],
        ];
        let sold = 0;
        let refund = 0;
        for (const r of rows) {
          sold += r.sold_qty;
          refund += r.refund_qty;
          aoa.push([
            r.date,
            r.code ?? "",
            r.name ?? "",
            r.sold_qty,
            r.refund_qty,
            r.sold_qty - r.refund_qty,
            r.cost_price,
            r.note || "",
          ]);
        }
        const ws = XLSX.utils.aoa_to_sheet(aoa);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "销售流水");
        const outFile = path.join(dir, `销售流水_${from}_${to}.xlsx`);
        await fs.promises.writeFile(outFile, XLSX.write(wb, { bookType: "xlsx", type: "buffer" }));
        log(`✅销售流水已导出（${rows.length}条，${from} ~ ${to}）：${outFile}`);
        post({
          type: "exportDone",
          kind: "sales",
          path: outFile,
          count: rows.length,
        });
      } catch (err: any) {
        log(`❌导出销售流水失败：${err.message}`);
        post({ type: "dbOpError", message: `导出销售失败：${err.message}` });
      }
    },

    async exportSettles() {
      const dir = await ctx.selectFolder("选择导出目录");
      if (!dir) {
        post({ type: "exportCancelled" });
        return;
      }
      try {
        const settles = db.getSettleMonths();
        const aoa: any[][] = [
          ["月份", "到账收入", "本月进货支出", "杂项支出", "期初库存", "期末库存", "净利润", "净售件数", "已锁定", "更新时间"],
        ];
        for (const s of settles) {
          aoa.push([
            s.month,
            s.income_amount,
            s.purchase_cost ?? 0,
            s.extra_expense,
            s.start_stock ?? 0,
            s.end_stock ?? 0,
            s.profit,
            (s.sold_total ?? 0) - (s.refund_total ?? 0),
            s.locked === 1 ? "是" : "否",
            s.updated_at,
          ]);
        }
        const ws = XLSX.utils.aoa_to_sheet(aoa);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "月度结算");
        const outFile = path.join(dir, `月度结算_${fileStamp()}.xlsx`);
        await fs.promises.writeFile(outFile, XLSX.write(wb, { bookType: "xlsx", type: "buffer" }));
        log(`✅月度结算已导出（${settles.length}个月）：${outFile}`);
        post({
          type: "exportDone",
          kind: "settles",
          path: outFile,
          count: settles.length,
        });
      } catch (err: any) {
        log(`❌导出月度结算失败：${err.message}`);
        post({ type: "dbOpError", message: `导出月报失败：${err.message}` });
      }
    },

    async exportLivePlan() {
      const dir = await ctx.selectFolder("选择导出目录");
      if (!dir) {
        post({ type: "exportCancelled" });
        return;
      }
      try {
        const plan = db
          .getLivePlan()
          .filter((r) => r.code)
          .sort((a, b) => a.group_no - b.group_no || a.slot_no - b.slot_no);
        // 2026-10-18 老板：组号/号数要带字（1组 / 1号，跟九宫格图上的叫法对上），
        // 再加「售价 / 库存」两列 —— 取商品档案的 sale_price / stock_manual
        // （stock_manual 就是界面「库存」列那个数 stockTotal）。库里没有的编号照旧只写编号，
        // 名称/售价/库存留空。
        const aoa: any[][] = [["组号", "号数", "编号", "名称", "售价", "库存"]];
        for (const r of plan) {
          const p = db.getProductByCode(r.code);
          aoa.push([
            `${r.group_no}组`,
            `${(r.group_no - 1) * 9 + r.slot_no}号`,
            r.code,
            p ? p.name : "",
            p ? p.sale_price : "",
            p ? p.stock_manual : "",
          ]);
        }
        const ws = XLSX.utils.aoa_to_sheet(aoa);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, "排品清单");
        const outFile = path.join(dir, `排品清单_${fileStamp()}.xlsx`);
        await fs.promises.writeFile(outFile, XLSX.write(wb, { bookType: "xlsx", type: "buffer" }));
        log(`✅排品清单已导出（${plan.length}款）：${outFile}`);
        post({
          type: "exportDone",
          kind: "live",
          path: outFile,
          count: plan.length,
        });
      } catch (err: any) {
        log(`❌导出排品清单失败：${err.message}`);
        post({ type: "dbOpError", message: `导出排品失败：${err.message}` });
      }
    },

    async exportDB() {
      const dir = await ctx.selectFolder("选择数据库备份目录");
      if (!dir) {
        return;
      }
      const outFile = path.join(dir, `商品数据_${fileStamp()}.db`);
      try {
        await db.backupDB(outFile);
        log(`✅数据库已备份：${outFile}`);
        post({ type: "toast", text: "数据库备份完成" });
      } catch (err: any) {
        log(`❌备份数据库失败：${err.message}`);
        post({ type: "toast", text: `备份失败：${err.message}` });
      }
    },

    async importDB() {
      const fp = await ctx.selectFile({ 数据库: ["db"] });
      if (!fp) {
        return;
      }
      try {
        await h.preOpBackup();
        db.restoreDB(fp, ctx.storageDir);
        // 恢复后整库被换：封面内存缓存按 mtime 也能自愈，但换个库就清一次更稳，
        // 免得别台机器的同名编号夹 mtime 恰好对上而吐出旧版 base64
        h.coverCache.clear();
        h.setDB(getDB());
        h.resetUndo();
        log("✅数据库已恢复，数据已替换为所选备份");
        post({ type: "toast", text: "数据库恢复完成" });
        h.loadAll();
        h.postLiveState();
      } catch (err: any) {
        log(`❌恢复数据库失败：${err.message}`);
        post({ type: "toast", text: `恢复失败：${err.message}` });
        try {
          h.setDB(getDB());
          h.resetUndo();
          h.loadAll();
        } catch {
          /* 忽略 */
        }
      }
    },

    /**
     * 批量导出水印图片（2026-11-23 老板加的）：勾选的商品 → 选一个文件夹 →
     * 每款图片夹里的**全部卖家图**（买家秀子夹不算）打上水印，平铺放进所选文件夹，
     * 文件名 = 原图名_水印.jpg，重名自动排 -2/-3，绝不覆盖。
     * 参数 = 「图片水印」小工具那套，1× 所见即所得（跟导出表格加水印同一口径）。
     */
    async exportWmImages(msg) {
      const codes = Array.isArray(msg.codes)
        ? (msg.codes as unknown[]).map(String).filter(Boolean)
        : [];
      if (!codes.length) {
        post({ type: "toast", text: "先勾选商品再导出水印图片" });
        return;
      }
      const dir = await ctx.selectFolder("选择水印图片存放目录");
      if (!dir) {
        return;
      }
      try {
        const imageDir = h.imageDir();
        if (!imageDir) {
          log("‼未设置图片目录，导不出图");
          return;
        }
        const square = msg.square === true;
        const wmParams = normParams((ctx.prefs.get(PREFS_KEY) as any) ?? DEFAULT_PARAMS);
        let done = 0;
        let fail = 0;
        let total = 0;
        for (const code of codes) {
          const folder = path.join(imageDir, code);
          // 命名 = 编号_水印.jpg 这种（2026-11-23 老板定）：一款多图按加入顺序排
          // A001_水印.jpg / A001_水印2.jpg / A001_水印3.jpg（第 1 张就是封面）
          let idx = 0;
          for (const name of listImageFiles(folder)) {
            total++;
            idx++;
            try {
              const fp = path.join(folder, name);
              const buf = await fs.promises.readFile(fp);
              const stem = square ? `${code}_水印方` : `${code}_水印`;
              const r = await applyWatermark(buf, wmParams, "follow", path.extname(fp), {
                square,
                badgeText: code, // 编号角标（2026-12-02）
              });
              const base = idx === 1 ? `${stem}.${r.ext}` : `${stem}${idx}.${r.ext}`;
              // 同一文件夹里已经有同名（比如导过一次）就排 -2/-3，绝不覆盖
              let target = path.join(dir, base);
              let n = 2;
              while (fs.existsSync(target)) {
                target = path.join(dir, `${stem}-${n}.${r.ext}`);
                n++;
              }
              await fs.promises.writeFile(target, r.buf);
              done++;
              // 12MP 一张约 0.3s，几十张时给个进度，别让它看起来像卡死
              if (done % 10 === 0) {
                log(`⏳水印图片已处理 ${done} 张…`);
              }
            } catch {
              fail++;
            }
          }
        }
        if (total === 0) {
          log(`‼勾选的 ${codes.length} 款里一张图都没找到（图片目录「${imageDir}」）`);
        } else {
          log(
            `✅水印图片已导出 ${done} 张${fail ? `，失败 ${fail} 张` : ""} → ${dir}`,
          );
        }
        post({ type: "exportDone", kind: "wmImages", count: done, path: dir });
      } catch (err: any) {
        log(`❌导出水印图片失败：${err.message}`);
      }
    },

    /**
     * 批量导出水印图片 → 打成一个 zip（手机网页端用，2026-11-24）。
     *
     * 电脑端的 exportWmImages 要弹「选文件夹」，手机网页没有这个能力 ——
     * 这里**不落盘**：每张打完水印攒进内存，store 模式打包（JPEG 已压缩，不再压），
     * base64 随本次回包带回手机一次下载。单张 0.2~0.3s，几十张要几秒。
     * ⚠️ 单款保原尺寸（约 1.8MB/张）、多款压到 1600/q85（约 0.55MB/张）。
     *    多款 100 张约 55MB —— 正常用量撞不到闸门；万一几百张仍超 80MB，直接拒（提示分批）。
     * ⚠️ zip 不回 base64，存进 dlStore 只回下载 key（见 D 方案注释）。
     */
    async watermarkImagesZip(msg) {
      const codes = Array.isArray(msg.codes) ? (msg.codes as unknown[]).map(String).filter(Boolean) : [];
      if (!codes.length) {
        post({ type: "toast", text: "先勾选商品再导出水印" });
        return;
      }
      try {
        const imageDir = h.imageDir();
        if (!imageDir) {
          log("‼未设置图片目录，导不出图");
          post({ type: "toast", text: "没设置图片目录，导不出水印图", bad: true });
          return;
        }
        const square = msg.square === true;
        // 只勾 1 款 → 保原尺寸、不压缩（老板 2026-12-02 拍板）：
        // 不传 maxSide 就不缩、不传 jpegQuality 走默认 q95/4:4:4（比 q85 画质更好）。
        // 多款才压 1600/q85 —— 那套是为了批量不撞 80MB 闸门 + 提速，单款用不上。
        const single = codes.length === 1;
        const wmParams = normParams((ctx.prefs.get(PREFS_KEY) as any) ?? DEFAULT_PARAMS);
        const entries: { name: string; data: Buffer }[] = [];
        let total = 0;
        for (const code of codes) {
          const folder = path.join(imageDir, code);
          const files = listImageFiles(folder);
          if (!files.length) {
            log(`‼${code} 没有图片，跳过`);
            continue;
          }
          let idx = 0;
          for (const f of files) {
            idx++;
            const buf = await fs.promises.readFile(path.join(folder, f));
            const r = await applyWatermark(buf, wmParams, "follow", path.extname(f), {
              sizeScale: WM_TABLE_SCALE,
              // 单款不传压缩参数 → 原尺寸 + 默认 q95；多款才压 1600/q85
              ...(single
                ? {}
                : { jpegQuality: 85, maxSide: WM_EXPORT_MAX_SIDE }),
              square,
              badgeText: code, // 编号角标（2026-12-02），字号按当时图宽自适应（原图/缩图都对）
            });
            // 命名同电脑端导出：第 1 张 = 编号_水印.jpg（1:1 版 = 编号_水印方.jpg），之后 …2.jpg…
            const stem = square ? `${code}_水印方` : `${code}_水印`;
            entries.push({
              name: idx === 1 ? `${stem}.${r.ext}` : `${stem}${idx}.${r.ext}`,
              data: r.buf,
            });
            total += r.buf.length;
            if (entries.length % 10 === 0) {
              log(`⏳水印已处理 ${entries.length} 张…`);
            }
          }
        }
        if (!entries.length) {
          post({ type: "toast", text: "勾选的商品里一张图都没有", bad: true });
          return;
        }
        if (total > 80 * 1024 * 1024) {
          post({ type: "toast", text: `图片总共 ${Math.round(total / 1048576)}MB，太大了 —— 少勾几款分两次导`, bad: true });
          return;
        }
        // A 档（2026-12-02 老板拍板）：只勾 1 款且就 1 张图 → 不打包，直接把那张图当附件下载，
        // 省掉解压。一款有多张 / 多款 → 照旧打包 zip。
        // 下载链路跟 zip 完全同一条（putDownload → 一次性 key → a.download），只是名和 MIME 换成图片。
        if (single && entries.length === 1) {
          const only = entries[0];
          const mime =
            only.name.toLowerCase().endsWith(".png") ? "image/png" :
            only.name.toLowerCase().endsWith(".webp") ? "image/webp" :
            "image/jpeg";
          const key = putDownload(only.data, only.name, mime);
          post({ type: "wmZip", url: "/api/dl?key=" + key, name: only.name, count: 1, single: true });
          log(`✅单张水印图已生成：${only.name} / ${Math.round(only.data.length / 1024)}KB（下载链接已发，未打包）`);
          return;
        }
        const zip = buildStoreZip(entries);
        const name = square ? `水印方图_${codes.length}款.zip` : `水印图片_${codes.length}款.zip`;
        // D：不再把 zip 转 base64 塞进 invoke 回包（几十 MB 的字符串手机端接不住），
        // 改成服务端暂存、只回一个下载 key，浏览器直接 GET 文件。取走即删。
        const key = putDownload(zip, name);
        post({ type: "wmZip", url: "/api/dl?key=" + key, name, count: entries.length });
        log(`✅水印包已生成：${entries.length} 张 / ${codes.length} 款 / ${Math.round(zip.length / 1048576)}MB（下载链接已发）`);
      } catch (err: any) {
        log(`❌生成水印包失败：${err.message}`);
        post({ type: "toast", text: "生成水印包失败", bad: true });
      }
    },
    /**
     * 单张原图加水印（手机端详情页长按封面「保存水印」，2026-11-23 老板要的）。
     *
     * 只收编号 + 文件名（文件名不传/对不上 = 夹里第一张，跟封面同口径）；
     * 水印参数读 wmTool.params（跟水印工具、导出表格同一份），1× 所见即所得。
     * 不落盘：内存里出结果，base64 随本次 /api/invoke 回包带回手机（单张 0.2~0.3s，
     * 不用挂 SSE）；文件名 = 编号_水印.jpg，手机那边直接当下载名用。
     */
    async watermarkImage(msg) {
      const code = String(msg.code ?? "").trim();
      if (!code) {
        post({ type: "toast", text: "没拿到商品编号，保存不了水印", bad: true });
        return;
      }
      try {
        const imageDir = h.imageDir();
        if (!imageDir) {
          log("‼未设置图片目录，生成不了水印图");
          post({ type: "toast", text: "没设置图片目录，生成不了水印图", bad: true });
          return;
        }
        const folder = path.join(imageDir, code);
        // 只认夹里真实存在的文件名（顺带把路径穿越挡在外面：不是清单里的名字一律回第一张）
        const want = String(msg.name ?? "").trim();
        const names = listImageFiles(folder);
        const use = want && names.indexOf(want) >= 0 ? want : names[0];
        if (!use) {
          post({ type: "toast", text: "这个商品还没有图片", bad: true });
          return;
        }
        const fp = path.join(folder, use);
        const buf = await fs.promises.readFile(fp);
        const wmParams = normParams((ctx.prefs.get(PREFS_KEY) as any) ?? DEFAULT_PARAMS);
        const r = await applyWatermark(buf, wmParams, "follow", path.extname(fp), {
          sizeScale: WM_TABLE_SCALE,
          badgeText: code, // 编号角标（2026-12-02）
        });
        post({
          type: "wmImage",
          b64: r.buf.toString("base64"),
          name: `${code}_水印.${r.ext}`,
          src: use,
        });
      } catch (err: any) {
        log(`❌生成水印图失败：${err.message}`);
        post({ type: "toast", text: "生成水印图失败", bad: true });
      }
    },

    async revealFile(msg) {
      try {
        const fp = String(msg.path ?? "");
        if (fp) {
          await ctx.revealInOS(fp);
        }
      } catch (err: any) {
        log(`❌定位文件失败：${err.message}`);
      }
    },
  };
}