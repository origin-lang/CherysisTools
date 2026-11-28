import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as XLSX from "xlsx";
import { Handler, HandlerCtx } from "./types.js";
import { extractCodeToken } from "../pricing.js";

// ===== 每日销售 · 订单统计 =====
// 场景：直播后把平台导出的订单 Excel（子订单编号/选购商品/商家编码/商品数量）拖进来，
// 拆出每个商品编号卖了几件。口径 2026-11-18 与老板逐条聊定：
//   ① **只看两列**：名称列(X) + 数量列(Y)（他明确要求保留 X/Y 两列、别摆三个下拉误导人；
//      编码列砍掉 —— 编码列里的编号名称末段全都提得到，是名称列的子集）；
//   ② 名称列按 `;` 拆段（一行多商品），每段从「最后一个 - 的末段」提编号：
//      -(A842) 取括号内、-A638克罗 取开头 —— 只看末段，名称中间的 (A800-A899) 号段
//      区间永远不会被误抓；
//   ③ 提不到的（默认款/闪购/见面礼/L159 在倒数第二段这类不规范写法）→ 无编号，
//      **订单名称原文整段亮出来**（表格里省略号、悬浮看全文），人工看得懂就行；
//   ④ 数量按数量列加权；一行多商品时每段 1 件（数量列跟段数对不上会日志提醒）；
//   ⑤ 纯统计 + 导出，**不写今日销售**（老板 2026-11-18 明确说暂时不用）。

/** 单个品项（聚合并查库之前） */
export interface OrderStatItem {
  /** 归一后的编号；空串 = 无编号（orderName 才是主体） */
  code: string;
  /** 订单名称原文（该品项第一次出现的那段） */
  orderName: string;
  /** 同编号出现过的**全部不同原文**（去重，按出现顺序）——
   *  平台会把同一款写成几种样子（多打/少打空格、规格写法不同），老板 2026-11-18
   *  点名要看得见这种"可能打错了"的现象：一行聚合，但写法要全部亮出来。 */
  names: string[];
  count: number;
}

export interface OrderStatParsed {
  items: OrderStatItem[];
  /** 订单数据行数（聚合前） */
  lineCount: number;
  /** 总件数（数量列加权） */
  totalQty: number;
  /** 无编号的订单行数 / 件数 */
  noCodeCount: number;
  noCodeQty: number;
  /** 「商品数量」跟拆出的段数对不上的行数 */
  qtyMismatch: number;
}

/** 解析规则（2026-11-21 老板要的「规则上界面 + 可编辑」）：
 *  把原来写死的四条口径变成参数，默认值就是 2026-11-18 聊定的那套 —— 单测钉着默认行为不许变。 */
export interface OrderStatRule {
  /** 一行多商品的段分隔符（";" 同时认全角"；"；"," 认"，"） */
  seg: string;
  /** 编号来源分隔符（分段后用它切） */
  tail: string;
  /** 取哪一段：tail=最后一个分隔符之后（默认）/ first=第一个之前?不，第一个之后 / all=整段 */
  pos: "tail" | "first" | "all";
  /** 编号数字位数上限（1~len 位） */
  codeLen: number;
  /** 必须以这个字母开头（空串 = 任意字母） */
  prefix: string;
  /** 认 -(A842) 括号形态 */
  paren: boolean;
}

export const OST_RULE_DEFAULT: OrderStatRule = {
  seg: ";",
  tail: "-",
  pos: "tail",
  codeLen: 4,
  prefix: "",
  paren: true,
};

const SEG_ALTS: Record<string, string[]> = {
  ";": [";", "；"],
  "、": ["、"],
  ",": [",", "，"],
};

/** 外来的规则一律过一遍白名单：字段缺了用默认、非法值打回默认 —— 前端传什么都不能把解析搞哑 */
export function normOrderStatRule(raw: unknown): OrderStatRule {
  const r = (raw ?? {}) as Partial<OrderStatRule>;
  const seg = r.seg && SEG_ALTS[String(r.seg)] ? String(r.seg) : OST_RULE_DEFAULT.seg;
  const pos = r.pos === "first" || r.pos === "all" ? r.pos : OST_RULE_DEFAULT.pos;
  const codeLen = r.codeLen === 6 ? 6 : OST_RULE_DEFAULT.codeLen;
  const prefix = /^[A-Za-z]$/.test(String(r.prefix ?? "")) ? String(r.prefix).toUpperCase() : "";
  return {
    seg,
    tail: typeof r.tail === "string" && r.tail.length > 0 ? r.tail.slice(0, 3) : OST_RULE_DEFAULT.tail,
    pos,
    codeLen,
    prefix,
    paren: r.paren !== false,
  };
}

/** 编号正文正则：字母（或指定开头字母）+ 1~len 位数字，后面不能再跟字母数字（A6380 不当 A638）。
 *  ⚠️ 编号本体必须套捕获组（m[1] 是调用方取编号的出口），丢组 = 永远提不到（单测抓过） */
function ostCodeRe(rule: OrderStatRule): RegExp {
  const letter = rule.prefix
    ? `[${rule.prefix}${rule.prefix.toLowerCase()}]`
    : "[A-Za-z]";
  return new RegExp(`^(${letter}\\d{1,${rule.codeLen}})(?![0-9A-Za-z])`);
}

/** 按规则把一行名称拆成段（seg 分隔符按白名单映射成半角+全角一组） */
function ostSplitSegs(nameRaw: string, rule: OrderStatRule): string[] {
  const alts = SEG_ALTS[rule.seg] || [rule.seg];
  const re = new RegExp(alts.map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"));
  return nameRaw
    ? nameRaw
        .split(re)
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    : [];
}

/** 编号归一：默认（≤4 位）走 extractCodeToken（canonicalCode 那套：大写+补零）。
 *  codeLen=6 时绕开它 —— canonicalCode 写死「最多 4 位」会把 6 位编号拒掉，
 *  这条分支只在大改规则时才会走到，自己按同口径归一（大写字母 + 数字补零到 3 位）。 */
function ostToken(code: string, rule: OrderStatRule): string | null {
  if (rule.codeLen !== 6) {
    return extractCodeToken(code);
  }
  const m = code.match(/^([A-Za-z])(\d+)$/);
  return m ? `${m[1].toUpperCase()}${String(Number(m[2])).padStart(3, "0")}` : null;
}

/** 从名称末段提编号：`-(A842)` → A842；`-A638克罗锆石戒指` → A638；提不到 → null */
export function codeFromNameTail(raw: unknown, rule: OrderStatRule = OST_RULE_DEFAULT): string | null {
  const s = String(raw ?? "").trim();
  if (!s) {
    return null;
  }
  let tail = s;
  if (rule.pos !== "all") {
    const idx = rule.pos === "first" ? s.indexOf(rule.tail) : s.lastIndexOf(rule.tail);
    if (idx < 0) {
      return null;
    }
    tail = s.slice(idx + rule.tail.length).trim();
  }
  if (!tail) {
    return null;
  }
  const re = ostCodeRe(rule);
  // 形态一：整段就是一层括号包着编号（有规格时平台写成 -(A842)）
  if (rule.paren) {
    const paren = tail.match(new RegExp(`^[（(]\\s*([A-Za-z]\\d{1,${rule.codeLen}})\\s*[)）]$`));
    if (paren) {
      return ostToken(paren[1], rule);
    }
  }
  // 形态二：末段以编号开头，后面跟中文规格名（A638克罗锆石戒指）。
  // lookahead 排除「编号后面直接跟数字/字母」的误抓（比如 A6380 不是 A638）。
  const m = tail.match(re);
  if (m) {
    return ostToken(m[1], rule);
  }
  return null;
}

/** 按表头关键词猜两列：名称列(X) + 数量列(Y)。名称列猜不到返回 null（界面上手动选） */
export function guessOrderColumns(
  headers: string[],
): { nameCol: string; qtyCol: string } | null {
  const find = (...keys: string[]): string => {
    for (const k of keys) {
      const hit = headers.find((hd) => String(hd).includes(k));
      if (hit) {
        return hit;
      }
    }
    return "";
  };
  const nameCol = find("选购商品", "商品名称", "商品", "名称");
  const qtyCol = find("商品数量", "数量");
  if (!nameCol) {
    return null;
  }
  return { nameCol, qtyCol };
}

/** 核心解析：名称列拆段 → 按规则提编号 → 聚合（不碰数据库；查库在 handler 里做，单测不用真库） */
export function parseOrderStat(
  rows: Record<string, unknown>[],
  cols: { nameCol: string; qtyCol: string },
  rule: OrderStatRule = OST_RULE_DEFAULT,
): OrderStatParsed {
  const flat: OrderStatItem[] = [];
  let totalQty = 0;
  let noCodeCount = 0;
  let noCodeQty = 0;
  let qtyMismatch = 0;
  for (const row of rows) {
    const nameRaw = String(row[cols.nameCol] ?? "").trim();
    const qtyRaw = String(row[cols.qtyCol] ?? "").trim();
    const qty = Math.max(1, Math.floor(Number(qtyRaw) || 1));
    totalQty += qty;
    // 一行多商品：名称按规则里的分隔符拆段（平台用 `;` 分隔，段与段一一对应不同商品）
    const nameParts = ostSplitSegs(nameRaw, rule);
    const segCount = Math.max(nameParts.length, 1);
    // 多商品行每段 1 件（数量列应等于段数）；单商品行数量列就是件数
    const perSeg = segCount > 1 ? 1 : qty;
    if (segCount > 1 && qty !== segCount) {
      qtyMismatch++;
    }
    for (let i = 0; i < segCount; i++) {
      const nameSeg = nameParts[i] ?? nameRaw;
      const code = codeFromNameTail(nameSeg, rule) || "";
      if (!code) {
        noCodeCount++;
        noCodeQty += perSeg;
      }
      flat.push({
        code,
        orderName: nameSeg,
        names: [nameSeg],
        count: perSeg,
      });
    }
  }
  // 聚合：提得到编号按编号；无编号按名称原文（同名闪购合并成一条，件数累加）。
  // 原文全部收进 names（去重）—— 同编号几种写法必须看得见，不能只留第一次的。
  const map = new Map<string, OrderStatItem>();
  for (const it of flat) {
    const key = it.code || `__name__${it.orderName}`;
    const cur = map.get(key);
    if (cur) {
      cur.count += it.count;
      if (!cur.names.includes(it.orderName)) {
        cur.names.push(it.orderName);
      }
    } else {
      map.set(key, {
        code: it.code,
        orderName: it.orderName,
        names: [it.orderName],
        count: it.count,
      });
    }
  }
  return {
    items: [...map.values()],
    lineCount: rows.length,
    totalQty,
    noCodeCount,
    noCodeQty,
    qtyMismatch,
  };
}

function genTimestamp(): string {
  return new Date()
    .toISOString()
    .replace(/[:.]/g, "-")
    .replace("T", "_")
    .slice(0, 19);
}

/** 统计结果 → 导出表格内容（落盘版和网页版 base64 共用同一份口径） */
function buildStatAoa(rows: any[]): (string | number)[][] {
  const aoa: (string | number)[][] = [["编号", "订单名称", "数量", "状态"]];
  let sum = 0;
  for (const r of rows) {
    // 多种写法全部带上（" / " 连接），落库留痕
    const names = (r.names || []).length > 1 ? r.names.join(" / ") : r.orderName || "";
    aoa.push([
      r.code || "（无编号）",
      names,
      Math.floor(Number(r.count) || 0),
      r.code ? (r.known ? (r.onSale ? "在售" : "已下架") : "库里没有") : "无编号",
    ]);
    sum += Math.floor(Number(r.count) || 0);
  }
  aoa.push(["合计", "", sum, `${rows.length} 个品项`]);
  return aoa;
}

function statWorkbook(rows: any[]): XLSX.WorkBook {
  const ws = XLSX.utils.aoa_to_sheet(buildStatAoa(rows));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "订单品项统计");
  return wb;
}

export function orderStatHandlers(h: HandlerCtx): Record<string, Handler> {
  const { log, post, ctx, db } = h;

  /** 读第一个工作表：表头 trim 归一（平台导出的表头常带空格/换行） */
  function readSheet(fp: string): {
    headers: string[];
    rows: Record<string, unknown>[];
  } | null {
    try {
      const wb = XLSX.readFile(fp);
      const ws = wb.Sheets[wb.SheetNames[0]];
      if (!ws) {
        log(`❌文件里没有工作表：${fp}`);
        return null;
      }
      const raw = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, {
        defval: "",
        raw: false,
      });
      if (!raw.length) {
        log(`❌文件里没有数据行：${fp}`);
        return null;
      }
      const rows = raw.map((r) => {
        const o: Record<string, unknown> = {};
        for (const k of Object.keys(r)) {
          o[String(k).trim()] = r[k];
        }
        return o;
      });
      const headers = Object.keys(rows[0]);
      return { headers, rows };
    } catch (err: any) {
      log(`❌读不了订单文件：${err.message}`);
      return null;
    }
  }

  return {
    /** 选订单文件：只读表头 + 猜列，统计等用户确认三列后再跑（orderStatRun） */
    async orderStatPick() {
      const fp = await ctx.selectFile({ 订单Excel: ["xlsx", "xls", "csv"] });
      if (!fp) {
        log("ℹ已取消：没有选订单文件");
        return;
      }
      log(`ℹ订单统计：读取 ${fp}`);
      const sheet = readSheet(fp);
      if (!sheet) {
        return;
      }
      const guess = guessOrderColumns(sheet.headers);
      log(`ℹ共 ${sheet.rows.length} 行数据；列：${sheet.headers.join(" / ")}`);
      if (!guess) {
        log("⚠没认出「选购商品」这类表头，请在界面上手动选名称列");
      } else {
        log(
          `ℹ自动选列：名称列(X)=${guess.nameCol} 数量列(Y)=${guess.qtyCol || "（无，每行记 1 件）"}`,
        );
      }
      post({
        type: "orderStatLoaded",
        path: fp,
        columns: sheet.headers,
        guess,
        rowCount: sheet.rows.length,
      });
    },

    /** 按选定的两列跑统计（每次都重读文件：文件可能刚被重新导出过）。
     *  msg.rule 可带自定义解析规则（界面上「解析规则」折叠块编辑的）；不带 = 默认口径 */
    orderStatRun(msg) {
      const rule = normOrderStatRule(msg.rule);
      const isCustom = JSON.stringify(rule) !== JSON.stringify(OST_RULE_DEFAULT);
      const fp = String(msg.path ?? "");
      const cols = {
        nameCol: String(msg.nameCol ?? "").trim(),
        qtyCol: String(msg.qtyCol ?? "").trim(),
      };
      if (!fp) {
        log("❌还没有选订单文件");
        return;
      }
      if (!cols.nameCol) {
        log("❌名称列(X)必须选，编号是从它末段提的");
        return;
      }
      log(
        `ℹ开始统计：名称列(X)=${cols.nameCol} 数量列(Y)=${cols.qtyCol || "（无，每行记 1 件）"}`,
      );
      const sheet = readSheet(fp);
      if (!sheet) {
        return;
      }
      if (isCustom) {
        log(
          `ℹ使用自定义解析规则：段分隔=${rule.seg} 编号取「${rule.tail}」${rule.pos === "tail" ? "之后" : rule.pos === "first" ? "之后（第一个）" : "整段"}、字母=${rule.prefix || "任意"}、位数≤${rule.codeLen}${rule.paren ? "、认括号" : ""}`,
        );
      }
      const parsed = parseOrderStat(sheet.rows, cols, rule);
      // 查库：库里有没有 / 在不在售 / 库内名称（无编号行不带库信息）
      const rows = parsed.items.map((it) => {
        if (!it.code) {
          return {
            code: "",
            orderName: it.orderName,
            names: it.names,
            count: it.count,
            dbName: "",
            onSale: false,
            known: false,
          };
        }
        const p = db.getProductByCode(it.code);
        return {
          code: it.code,
          orderName: it.orderName,
          names: it.names,
          count: it.count,
          dbName: p ? String(p.name ?? "") : "",
          onSale: !!p && Number(p.status) === 0,
          known: !!p,
        };
      });
      const unknown = rows.filter((r) => r.code && !r.known).map((r) => r.code);
      log(
        `✅统计完成：${parsed.lineCount} 行订单 → ${rows.length} 个品项、共 ${parsed.totalQty} 件；无编号 ${parsed.noCodeCount} 条（${parsed.noCodeQty} 件）`,
      );
      if (parsed.qtyMismatch) {
        log(
          `⚠有 ${parsed.qtyMismatch} 行「商品数量」跟拆出的商品段数对不上，那些行已按每段 1 件计`,
        );
      }
      // 同编号多种名称写法（可能打错了）：全部列进日志，表格里橙色标记
      const multi = rows.filter((r) => (r.names || []).length > 1);
      for (const m of multi.slice(0, 10)) {
        log(
          `⚠编号 ${m.code || "（无编号）"} 出现 ${m.names.length} 种名称写法：${m.names
            .map((s) => `「${s}」`)
            .join(" ｜ ")}`,
        );
      }
      if (multi.length > 10) {
        log(`⚠…还有 ${multi.length - 10} 个编号存在多种名称写法（表里已标橙）`);
      }
      if (unknown.length) {
        log(
          `⚠库里没有的编号 ${unknown.length} 条（表里标红）：${unknown
            .slice(0, 20)
            .join(" ")}${unknown.length > 20 ? " …" : ""}`,
        );
      }
      post({
        type: "orderStatResult",
        rows,
        stats: {
          lineCount: parsed.lineCount,
          totalQty: parsed.totalQty,
          noCodeCount: parsed.noCodeCount,
          noCodeQty: parsed.noCodeQty,
          unknownCount: unknown.length,
        },
      });
    },

    /** 试跑解析规则：把文本框里的几行订单名称按规则各拆一遍，回每段的编号
     *  （纯函数不碰库不碰文件；前端即时显示「→ A842 / → 提不到」） */
    orderStatTry(msg) {
      const rule = normOrderStatRule(msg.rule);
      const lines = String(msg.text ?? "")
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .slice(0, 20);
      const segs = lines.map((line) => {
        const parts = ostSplitSegs(line, rule);
        return {
          line,
          parts: parts.map((p) => ({ name: p, code: codeFromNameTail(p, rule) || "" })),
        };
      });
      post({ type: "orderStatTry", segs }, { toRequester: true });
    },

    /** 导出：前端把当前表（含排序后的顺序）回传，这里写 Excel。纯读库 + 写新文件 */
    async orderStatExport(msg) {
      const rows: any[] = Array.isArray(msg.rows) ? msg.rows : [];
      if (!rows.length) {
        log("❌还没有统计结果，先点「开始统计」");
        return;
      }
      const dir = await ctx.selectFolder("选择导出目录");
      if (!dir) {
        log("ℹ已取消导出（未选择文件夹）");
        return;
      }
      const outFile = path.join(dir, `订单品项统计_${genTimestamp()}.xlsx`);
      try {
        const wb = statWorkbook(rows);
        XLSX.writeFile(wb, outFile);
        log(`✅订单品项统计已导出：${outFile}`);
      } catch (err: any) {
        log(`❌导出Excel异常：${err.message}`);
      }
    },

    /**
     * 网页版选文件（2026-11-27）：浏览器把订单 Excel 读成 base64 传上来，
     * 这里落一个临时文件再走 readSheet —— 之后 orderStatRun 拿 path 重读，
     * 「每次都重读文件」的口径对网页版同样成立（刚重新导出过的表再点统计就是新的）。
     * ⚠️ 只落 os.tmpdir() 的临时文件，不碰库 —— 所以不进 WRITE_ACTIONS。
     */
    async orderStatUpload(msg) {
      const b64 = String(msg.b64 ?? "").replace(/^data:[^;]*;base64,/, "");
      const rawName = String(msg.name || "订单.xlsx");
      const ext = (rawName.match(/\.([A-Za-z0-9]+)$/)?.[1] || "").toLowerCase();
      if (!["xlsx", "xls", "csv"].includes(ext)) {
        log(`❌订单文件只认 xlsx / xls / csv：${rawName}`);
        return;
      }
      const buf = Buffer.from(b64, "base64");
      if (!buf.length) {
        log("❌没读到文件内容（浏览器那头没传上来）");
        return;
      }
      if (buf.length > 30 * 1024 * 1024) {
        log(`❌文件太大（${(buf.length / 1024 / 1024).toFixed(1)} MB，上限 30MB）`);
        return;
      }
      // 文件名只留安全字符（中文/字母/数字/点/横线），防路径捣乱
      const safe = rawName.replace(/[^\w.\-\u4e00-\u9fa5]/g, "_").slice(-80) || "订单.xlsx";
      const dir = path.join(os.tmpdir(), "cherysis-orderstat");
      let fp = "";
      try {
        fs.mkdirSync(dir, { recursive: true });
        fp = path.join(dir, `${Date.now()}-${safe}`);
        fs.writeFileSync(fp, buf);
      } catch (err: any) {
        log(`❌临时文件写不了：${err.message}`);
        return;
      }
      log(`ℹ订单统计：读取 ${safe}（${(buf.length / 1024).toFixed(0)} KB）`);
      const sheet = readSheet(fp);
      if (!sheet) {
        return;
      }
      const guess = guessOrderColumns(sheet.headers);
      log(`ℹ共 ${sheet.rows.length} 行数据；列：${sheet.headers.join(" / ")}`);
      if (!guess) {
        log("⚠没认出「选购商品」这类表头，请在界面上手动选名称列");
      } else {
        log(
          `ℹ自动选列：名称列(X)=${guess.nameCol} 数量列(Y)=${guess.qtyCol || "（无，每行记 1 件）"}`,
        );
      }
      post({
        type: "orderStatLoaded",
        path: fp,
        name: safe,
        columns: sheet.headers,
        guess,
        rowCount: sheet.rows.length,
      });
    },

    /** 网页版导出：跟「不落盘导出照抄进货单」同一套 —— workbook 在内存里转 base64 回传，
     *  浏览器自己存文件（网页版没有「选文件夹」这个能力）。 */
    orderStatExportB64(msg) {
      const rows: any[] = Array.isArray(msg.rows) ? msg.rows : [];
      if (!rows.length) {
        log("❌还没有统计结果，先点「开始统计」");
        return;
      }
      try {
        const b64 = XLSX.write(statWorkbook(rows), { type: "base64", bookType: "xlsx" });
        post(
          {
            type: "orderStatFile",
            b64,
            name: `订单品项统计_${genTimestamp()}.xlsx`,
            count: rows.length,
          },
          { toRequester: true },
        );
        log(`✅统计表已生成（${rows.length} 个品项），浏览器开始下载`);
      } catch (err: any) {
        log(`❌导出Excel异常：${err.message}`);
      }
    },
  };
}
