import { extractCodeToken } from "./pricing.js";

// 导入/粘贴时的表头关键词：首列命中即视为表头行整行跳过（pasteSales 与 importProducts 共用）
const HEADER_FIRST_COLUMN_RE = /^(编号|名称|商品|code|id|品类|类别|分类|系列|等级|成本|进价|售价|数量|库存|状态|采购|备注)/i;

/**
 * 拆分一行为单元格。
 *
 * ⚠️ 两种拆法，**行里有 Tab 就走 Tab**（从 Excel / 表格整块复制出来，列之间一定是 Tab）：
 *    这时空格是列**内容**的一部分语义边界，绝不能当分隔符，而且**空单元格必须保留**。
 *    以前一律按 `[,;，；\s]+` 拆再剔空，于是「名称那格空着、只有进价」的一行会整体左移，
 *    进价被当成名称写进去（2026-11-25 老板踩的，电脑端和网页版是同一处，一起修）。
 *    没有 Tab 的（手打的一行）仍按老规矩拆：逗号/分号/空白，连续分隔符当一个、空单元格剔除。
 */
export function splitCells(raw: string): string[] {
  const s = String(raw ?? "");
  if (s.indexOf("\t") >= 0) {
    return s.split("\t").map((x) => x.trim());
  }
  return s
    .split(/[,;，；\s]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** 首列是否像表头：命中则整行跳过 */
export function isHeaderRow(parts: string[]): boolean {
  return parts.length > 0 && HEADER_FIRST_COLUMN_RE.test(parts[0]);
}

/** 从首列单元格提取商品编号：整格匹配优先（L007 / A007 / 76），其次格内「单字母+数字」片段（边界处） */
export function codeFromCell(cell: string): string | null {
  return extractCodeToken(cell);
}