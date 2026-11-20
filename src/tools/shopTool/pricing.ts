import { SaleRule } from "./db.js";

export function todayStr(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

export function fileStamp(): string {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * 「当前编号段」合法性收口：必须单个字母、且不能是 T（套装专用段），否则退回 A。
 * settings 表 active_code_prefix（2026-11-19 换段机制）读写两端都过这一道。
 */
export function sanitizePrefix(raw: unknown): string {
  const s = String(raw ?? "").trim().toUpperCase();
  return /^[A-Z]$/.test(s) && s !== "T" ? s : "A";
}

/**
 * 编号统一规范：1 个字母前缀 + 数字补零到 3 位，范围 1~9999；裸数字跟「当前段」走。
 * 例：L7→L007、L76→L076、a7→A007、L1044→L1044、356→A356（当前段 A 时）/ B356（当前段 B 时）。
 * 只做首尾 trim，不剥内部分隔符：A-001 / L 7 / AB012 一律视为格式错误（返回 null）。
 *
 * `defaultPrefix` = 裸数字（如 356）归到哪一段：现场输入的调用方传「当前编号段」
 * （settings 表 active_code_prefix，见 sanitizePrefix）；不传 / 不合法退回 A。
 * ⭐ 带字母的输入（a7 → A007）永远精确，不受当前段影响 —— 旧段随时能指名道姓访问。
 * 2026-11-19 换段机制：商品过千后直播念 4 位号太累，新批次换字母段从头编（B001…），
 * 员工打 356 就落在当批上；批量导入/历史粘贴等非现场入口保持不传（= A 段老口径）。
 */
export function canonicalCode(raw: unknown, defaultPrefix = "A"): string | null {
  const s = String(raw ?? "").trim();
  let m = s.match(/^([A-Za-z])(\d{1,4})$/);
  let prefix: string;
  let digits: string;
  if (m) {
    prefix = m[1].toUpperCase();
    digits = m[2];
  } else {
    m = s.match(/^(\d{1,4})$/);
    if (m) {
      prefix = sanitizePrefix(defaultPrefix);
      digits = m[1];
    } else {
      return null;
    }
  }
  const n = Number(digits);
  if (!Number.isInteger(n) || n < 1 || n > 9999) {
    return null;
  }
  // 统一 3 位补零：A7→A007、L76→L076、L999→L999、L1044→L1044（最多 4 位）
  return `${prefix}${String(n).padStart(3, "0")}`;
}

/**
 * 从文本中提取编号：整格合法则直接取；否则只认「单字母 + 1~4 位数字」的紧凑编号，
 * 且其前面必须是行首或非字母数字（防吞正文里的英文+数字），数字后面也不能紧跟字母/数字。
 * 裸数字（无前缀）的默认段同 canonicalCode 的 `defaultPrefix` 口径。
 */
export function extractCodeToken(raw: unknown, defaultPrefix = "A"): string | null {
  const s = String(raw ?? "").trim();
  const direct = canonicalCode(s, defaultPrefix);
  if (direct) {
    return direct;
  }
  const m = s.match(/(^|[^A-Za-z0-9])([A-Za-z])(\d{1,4})(?![A-Za-z0-9])/);
  if (m) {
    return canonicalCode(`${m[2]}${m[3]}`, defaultPrefix);
  }
  return null;
}

export function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/** 售价公式求值：只允许 cost 与数字 + - * / ( ) 空格；非法/异常一律返回 null（调用方回退成本价） */
export function applyExpr(cost: number, expr: string): number | null {
  const e = String(expr ?? "").replace(/cost/gi, `(${cost})`);
  if (!/^[0-9+\-*/().\s]+$/.test(e)) {
    return null;
  }
  try {
    const v = new Function(`return (${e});`)() as number;
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

export function calcPrice(cost: number, rule: SaleRule | undefined): number {
  let v = rule ? applyExpr(cost, rule.expr) : null;
  if (v === null) {
    v = cost;
  }
  v = round2(v);
  const mode = rule?.tail_mode ?? "raw";
  const tail = String(rule?.tail_value ?? "").trim();
  switch (mode) {
    case "round":
      return Math.round(v);
    case "p99":
      return Math.floor(v) + 0.99;
    case "p88":
      return Math.floor(v) + 0.88;
    case "custom": {
      if (!tail || !/^\d{1,2}$/.test(tail)) {
        return v;
      }
      const dec = Number(tail) / Math.pow(10, tail.length);
      return round2(Math.floor(v) + dec);
    }
    default:
      return v;
  }
}

export function monthOf(date: string): string {
  return date.slice(0, 7);
}

export function normalizeRule(r: any): SaleRule {
  return {
    grade: Number(r.grade),
    label: String(r.label ?? ("等级" + r.grade)),
    expr: String(r.expr ?? "cost"),
    tail_mode: String(r.tail_mode ?? "raw"),
    tail_value: String(r.tail_value ?? ""),
  };
}