import sharp from "sharp";
import { withSharpFile } from "../../core/utils.js";

/**
 * 补货清单「长图」（2026-11-29 老板要的）：把**当前这张单的缺货行**拼成一张竖长图，
 * 每款一行（缩略图 + 编号 + 名称 + 需/拿/缺），顶部标题、底部提示。
 * 用途：外面信号不好，直接把这张图发给档口/仓管看，不用点开表格。
 *
 * 版式跟直播排品长图（liveGrid.ts 的九宫格竖拼）**不是一套**：那是 3×3 格子，
 * 这是逐行清单，所以另起一个文件，不往 liveGrid.ts 里塞。
 *
 * ⚠️ 缩略图：老板明确「放缩略图没关系，这样小一点」；2026-11-30 又嫌糊，比过 A/B/C 后
 *    最终拍板 **C 档**（1440 宽 / 210px 缩略图 / q90，成图 q92，6 款约 211KB）。原图都是
 *    960~3024px，放大有充足素材。字号全部按 HEAD/ROW_H 比例算，跟对比样张 restock-quality.cjs 的 C 档一致。
 * ⚠️ 图片只在内存里读、不写共享盘；用 withSharpFile 开完即 destroy，别撞 EBUSY。
 */

export type RestockLongRow = {
  code: string;
  name: string;
  need: number;
  got: number;
  img: string | null; // 磁盘上的封面路径；null/读不到 → 灰底「无图」占位
};

// ===== C 档版式常量（改这几处要跟 .workbuddy/tmp/restock-quality.cjs 的 C 档一起看）=====
const W = 1440; // 整图宽度
const PAD = 40;
const HEAD = 200; // 标题区高
const ROW_H = 230; // 每款行高
const THUMB = 210; // 缩略图边长
const FOOT = Math.round(HEAD * 0.6); // 底部提示高（跟对比样张同比例）
const THUMB_Q = 90; // 缩略图质量
const OUT_Q = 92; // 成图质量
const IMG_READ_CONCURRENCY = 3; // 共享盘上别一次开太多句柄

const esc = (s: string): string =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

/** 结果严格按下标归位（缩略图顺序＝行的顺序，绝不能乱）；单项出错交给调用方占位 */
async function mapLimited<T, R>(
  items: T[],
  limit: number,
  run: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next++;
      if (i >= items.length) {
        return;
      }
      out[i] = await run(items[i], i);
    }
  };
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, () => worker()),
  );
  return out;
}

function noImgSvg(): Buffer {
  return Buffer.from(
    `<svg width="${THUMB}" height="${THUMB}" xmlns="http://www.w3.org/2000/svg">
    <rect width="100%" height="100%" fill="#eef0f2"/>
    <text x="50%" y="53%" text-anchor="middle" dominant-baseline="middle" font-family="'Microsoft YaHei','Segoe UI',sans-serif" font-size="${Math.round(THUMB * 0.16)}" fill="#a4a9b0">无图</text>
    </svg>`,
    "utf-8",
  );
}

/**
 * 内存出图，**不落盘**——产物由 handler 走 base64 回给点按钮的那台设备。
 * rows 已由后端筛过（只留缺货行），这里不再判断 need>got，只管排版。
 */
export async function renderRestockLongBuffer(
  rows: RestockLongRow[],
  opts: { date: string; note?: string },
): Promise<Buffer> {
  const list = Array.isArray(rows) ? rows : [];
  const totalLack = list.reduce((n, r) => n + Math.max(0, (Number(r.need) || 0) - (Number(r.got) || 0)), 0);
  const H = HEAD + list.length * ROW_H + FOOT;

  // 缩略图并发读，顺序按下标归位；一款读不到只那一格占位，不拖垮整张图
  const thumbs = await mapLimited(list, IMG_READ_CONCURRENCY, async (r) => {
    if (!r?.img) {
      return null;
    }
    try {
      return await withSharpFile((f) =>
        f(r.img as string)
          .rotate() // 手机竖拍的图靠 EXIF 摆正，重编码会把那句丢掉，先转正
          .resize(THUMB, THUMB, { fit: "cover" })
          .jpeg({ quality: THUMB_Q })
          .toBuffer(),
      );
    } catch {
      return null;
    }
  });

  const layers: Parameters<sharp.Sharp["composite"]>[0] = [];
  const textX = PAD + 12 + THUMB + 28; // 缩略图右侧的文字起点
  const rightX = W - PAD - 30; // 右侧数字区右边界（text-anchor=end）

  // ---------- 标题区 ----------
  layers.push({
    input: Buffer.from(
      `<svg width="${W}" height="${HEAD}" xmlns="http://www.w3.org/2000/svg">
      <rect x="0" y="0" width="${W}" height="${HEAD}" fill="#ffffff"/>
      <rect x="0" y="0" width="${W}" height="${Math.round(HEAD * 0.055)}" fill="#23a884"/>
      <text x="${PAD}" y="${Math.round(HEAD * 0.56)}" font-family="'Microsoft YaHei','Segoe UI',sans-serif" font-size="${Math.round(HEAD * 0.32)}" font-weight="700" fill="#1f2329">补货清单</text>
      <text x="${PAD}" y="${Math.round(HEAD * 0.86)}" font-family="'Microsoft YaHei','Segoe UI',sans-serif" font-size="${Math.round(HEAD * 0.19)}" fill="#8a9099">${esc(opts.date || "")} · ${list.length} 款 · 共缺 ${totalLack} 件</text>
      </svg>`,
      "utf-8",
    ),
    left: 0,
    top: 0,
  });

  // ---------- 每款一行 ----------
  for (let i = 0; i < list.length; i++) {
    const r = list[i];
    const rowTop = HEAD + i * ROW_H;
    const need = Number(r.need) || 0;
    const got = Number(r.got) || 0;
    const lack = Math.max(0, need - got);
    // 卡面 + 编号 + 名称 + 需/拿/缺（缺标红加粗，一眼看到还差多少）
    layers.push({
      input: Buffer.from(
        `<svg width="${W}" height="${ROW_H}" xmlns="http://www.w3.org/2000/svg">
        <rect x="${PAD}" y="6" width="${W - 2 * PAD}" height="${ROW_H - 12}" rx="${Math.round(ROW_H * 0.1)}" fill="#ffffff" stroke="#e3e6ea"/>
        <text x="${textX}" y="${Math.round(ROW_H * 0.4)}" font-family="'Consolas','Microsoft YaHei','Segoe UI',sans-serif" font-size="${Math.round(ROW_H * 0.23)}" font-weight="700" fill="#1f2329">${esc(r.code || "")}</text>
        <text x="${textX}" y="${Math.round(ROW_H * 0.68)}" font-family="'Microsoft YaHei','Segoe UI',sans-serif" font-size="${Math.round(ROW_H * 0.16)}" fill="#4b5158">${esc((r.name || "").slice(0, 16))}</text>
        <text x="${rightX}" y="${Math.round(ROW_H * 0.4)}" text-anchor="end" font-family="'Microsoft YaHei','Segoe UI',sans-serif" font-size="${Math.round(ROW_H * 0.16)}" fill="#8a9099">需 ${need} · 拿 ${got}</text>
        <text x="${rightX}" y="${Math.round(ROW_H * 0.7)}" text-anchor="end" font-family="'Microsoft YaHei','Segoe UI',sans-serif" font-size="${Math.round(ROW_H * 0.21)}" font-weight="700" fill="#e0403f">缺 ${lack}</text>
        </svg>`,
        "utf-8",
      ),
      left: 0,
      top: rowTop,
    });
    // ⚠️ 缩略图**必须在卡片之后画**：composite 后画的在上层，先画会被卡片的白底 rect 盖住
    //    （2026-11-30 老板「没看见图片」就是栽在这：图读了、但被白卡片压在下面）。
    layers.push({
      input: thumbs[i] ?? noImgSvg(),
      left: PAD + 12,
      top: rowTop + (ROW_H - THUMB) / 2,
    });
  }

  // ---------- 底部提示 ----------
  layers.push({
    input: Buffer.from(
      `<svg width="${W}" height="${FOOT}" xmlns="http://www.w3.org/2000/svg">
      <rect x="0" y="0" width="${W}" height="${FOOT}" fill="#f6f7f9"/>
      <text x="${W / 2}" y="${Math.round(FOOT * 0.62)}" text-anchor="middle" font-family="'Microsoft YaHei','Segoe UI',sans-serif" font-size="${Math.round(FOOT * 0.28)}" fill="#8a9099">档口按这个拿货 · 拿完在「＋到货」里填实际件数</text>
      </svg>`,
      "utf-8",
    ),
    left: 0,
    top: HEAD + list.length * ROW_H,
  });

  let buf = await sharp({
    create: {
      width: W,
      height: Math.max(1, H),
      channels: 3,
      background: { r: 246, g: 247, b: 249 },
    },
  })
    .composite(layers)
    .jpeg({ quality: OUT_Q })
    .toBuffer();

  // JPEG 单边上限 65500：一单不可能几百款，但兜底缩一下，免得极端情况下整张出不来
  const meta = await sharp(buf).metadata();
  if ((meta.height || 0) > 60000) {
    const k = 60000 / (meta.height || 60000);
    buf = await sharp(buf)
      .resize(Math.max(1, Math.round((meta.width || W) * k)), 60000)
      .jpeg({ quality: OUT_Q })
      .toBuffer();
  }
  return buf;
}
