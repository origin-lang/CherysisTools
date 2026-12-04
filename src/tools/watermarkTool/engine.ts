// 水印内核（引擎）：参数钳制 + SVG 单元 + 布局 + 像素混合。
//
// 2026-11-22 从 index.ts 抽出来 —— 图片水印小工具和「商品清单导出 Excel」两边共用同一份，
// 免得改一处两边漂移（导出那边只多传一个 sizeScale：表格图只显示 88px，要放大才看得见）。
import sharp from "sharp";

/** 水印参数（默认值 = 老板 Python 脚本里调好的那套） */
export interface WmParams {
  /** 水印文字（可以为空 = 只画星标） */
  text: string;
  /** 文字字号 px */
  fontPx: number;
  /** 星标外接圆半径 px */
  starR: number;
  /** 水印单元边长 px */
  unit: number;
  /** 平铺间距 px（pattern 边长，必须 ≥ unit+20） */
  spacing: number;
  /** 旋转角度（0~90） */
  angle: number;
  /** 不透明度 1~100 */
  opacity: number;
  /** 文字/星标颜色 */
  color: string;
  /** 图标（星标/皇冠/钻石等，细线风格） */
  icon: string;
  /** 平铺方式 */
  mode: "tile" | "corner" | "center" | "row" | "top";
}

export const DEFAULT_PARAMS: WmParams = {
  text: "AOTD轻奢",
  fontPx: 18,
  starR: 10,
  unit: 120,
  spacing: 240,
  angle: 30,
  opacity: 45,
  color: "#282828",
  icon: "diamond",
  mode: "tile",
};

/** 细线图标库：都画在 ±10 的盒子里，统一用 starR/10 缩放（老板 2026-11-22 选定钻石） */
const ICONS: Record<string, (st: string) => string> = {
  star: (st) =>
    `<polygon points="${starPoints(0, 0, 10, 4.5)}" ${st}/>`,
  crown: (st) =>
    `<path d="M-10,7 L-10,-1 L-5,3 L0,-6 L5,3 L10,-1 L10,7 Z" ${st}/>` +
    `<circle cx="-10" cy="-2.5" r="1.3" ${st}/><circle cx="0" cy="-7.5" r="1.3" ${st}/><circle cx="10" cy="-2.5" r="1.3" ${st}/>`,
  heart: (st) =>
    `<path d="M0,8 C-9,2 -9,-6 -4,-7 C-1.5,-7.5 0,-5.5 0,-3.5 C0,-5.5 1.5,-7.5 4,-7 C9,-6 9,2 0,8 Z" ${st}/>`,
  diamond: (st) =>
    `<polygon points="-9,-3 0,-9 9,-3 0,8" ${st}/><path d="M-9,-3 L9,-3 M-4,-3 L0,8 M4,-3 L0,8" ${st}/>`,
  bow: (st) =>
    `<path d="M0,0 L-9,-4.5 L-9,4.5 Z M0,0 L9,-4.5 L9,4.5 Z" ${st}/><circle cx="0" cy="0" r="2.2" ${st}/>`,
  moon: (st) =>
    `<path d="M5,-9 A10,10 0 1,0 9,6.5 A8,8 0 1,1 5,-9 Z" ${st}/>`,
  note: (st) =>
    `<circle cx="-4" cy="6" r="2.6" ${st}/><path d="M-1.4,6 L-1.4,-7 M-1.4,-7 C2.5,-6.5 5,-4.5 5,-1" ${st}/>`,
};

export const MODE_LABELS: Record<string, string> = {
  tile: "平铺斜纹",
  row: "中间一行",
  corner: "右下角",
  center: "居中大字",
  top: "上方居中",
};


function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/** 任何来源的参数都过一遍钳制，别让坏值把 SVG 画崩 */
export function normParams(raw: any): WmParams {
  const d = DEFAULT_PARAMS;
  const num = (v: any, fb: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fb;
  };
  const mode =
    raw?.mode === "corner" || raw?.mode === "center" || raw?.mode === "row" || raw?.mode === "top"
      ? raw.mode
      : "tile";
  const icon = ICONS[String(raw?.icon)] ? String(raw.icon) : DEFAULT_PARAMS.icon;
  const p: WmParams = {
    text: String(raw?.text ?? d.text),
    fontPx: clamp(num(raw?.fontPx, d.fontPx), 8, 96),
    starR: clamp(num(raw?.starR, d.starR), 4, 32),
    unit: clamp(num(raw?.unit, d.unit), 60, 400),
    spacing: clamp(num(raw?.spacing, d.spacing), 100, 600),
    angle: clamp(num(raw?.angle, d.angle), 0, 90),
    opacity: clamp(num(raw?.opacity, d.opacity), 1, 100),
    color: /^#[0-9a-fA-F]{6}$/.test(String(raw?.color || "")) ? String(raw.color) : d.color,
    icon,
    mode,
  };
  // pattern 间距小于单元会互相叠字，兜一把
  p.spacing = Math.max(p.spacing, p.unit + 20);
  return p;
}

function escXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 细线五角星的顶点串（复刻 PIL 那个 outline polygon） */
function starPoints(cx: number, cy: number, R: number, r: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 === 0 ? R : r;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    pts.push(`${(cx + rad * Math.cos(a)).toFixed(2)},${(cy - rad * Math.sin(a)).toFixed(2)}`);
  }
  return pts.join(" ");
}

/**
 * 一个水印单元（图标 + 文字）的 SVG 片段，坐标以 (cx, cy) 为单元中心、单元边长 U。
 * 构图照抄老板脚本：文字顶从 cy+4 开始；图标中心在 cy-16（2026-11-22 老板从"贴着"改到 11 再改到 13，
 * 上抬一档，钻石底和文字顶留出约 5px 间隙）。
 */
export function unitContent(p: WmParams, U: number, scale = 1): string {
  const cx = U / 2;
  const cy = U / 2;
  const s = (p.starR / 10) * scale; // 图标统一按 ±10 盒设计，starR 就是通用"图标大小"
  // ⚠️ 线宽必须是「图标本地坐标」里的常数：图标画在 ±10 的盒子里（20 单位宽），
  //    外面那层 `<g scale(s)>` 会再乘一次 —— 写 2 就等于最终 2s，永远占图标 10%，
  //    跟图多大、starR 多大都无关。2026-11-23 之前这里写的是 2*(starR/10)*scale，
  //    被 scale(s) 二次放大 → 大图（k 大）线宽直接把图标糊成实心（老板截图那个「实心皇冠」）。
  const st = `fill="none" stroke="${p.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"`;
  const iconFn = ICONS[p.icon] || ICONS.diamond;
  const iconSvg = iconFn(st);
  const parts: string[] = [];
  // 文字支持 1~2 行（2026-11-23 老板：如 cheris / 克里希斯）：按换行拆，
  // 每行**各自居中**（text-anchor=middle），整块（图标+文字）绕单元中心对称排布 ——
  // 单行时和旧版一个像素都不差（偏移量公式在 n=1 时退化为原值）。
  const lines = p.text.split(/\r?\n/).map((t) => t.trim()).filter((t) => t.length);
  const n = Math.max(1, lines.length);
  const fontPx = p.fontPx * scale;
  const lh = fontPx * 1.3; // 行距
  const drop = ((n - 1) * lh) / 2; // 多行时整体上抬半份，保持视觉重心在单元中心
  if (p.starR > 0) {
    // ⚠️ 图标中心的抬升、文字顶的偏移都必须乘 s（跟图标一起缩放）——
    //    固定 13/4px 在大图上会让构图比例失真（2026-11-22「有些大有些小」的另一半根因）
    parts.push(
      `<g transform="translate(${cx.toFixed(1)},${(cy - 13 * s - drop).toFixed(1)}) scale(${s.toFixed(3)})">${iconSvg}</g>`,
    );
  }
  lines.forEach((line, i) => {
    // baseline ≈ 文字顶 + 0.8×字号（和 PIL textbbox 的视觉位置对齐）
    const baseline = cy + 4 * s + fontPx * 0.8 + i * lh - drop;
    parts.push(
      `<text x="${cx}" y="${baseline.toFixed(1)}" text-anchor="middle" ` +
        `font-family="SimHei, 'Microsoft YaHei', sans-serif" font-size="${fontPx.toFixed(1)}" ` +
        `fill="${p.color}">${escXml(line)}</text>`,
    );
  });
  return parts.join("");
}

/**
 * 生成覆盖 w×h 的整层水印 SVG。
 * ⚠️ 仅作**视觉基准**保留（探针拿它跟像素混合版比对），运行时不再用它：
 *    4000×3000 的 pattern 让 librsvg 光栅化要 2.8 秒，见 applyWatermark 顶部的注释。
 * 平铺 = pattern + patternTransform(rotate)，一条等价于 PIL 里 y/x 双层循环 + tan 偏移。
 * k = 图宽/1200 的自适应系数：面板参数以 1200px 宽参考图标定，按图宽等比缩放，
 * 否则 4000px 原图上 18px 字小如蚂蚁、800px 图上又巨大 —— 老板实测「有些大有些小」。
 */
export function watermarkLayerSvg(w: number, h: number, p: WmParams, k = 1): Buffer {
  const op = (p.opacity / 100).toFixed(3);
  let body: string;
  if (p.mode === "tile") {
    const off = ((p.spacing - p.unit) / 2).toFixed(2);
    body =
      `<defs><pattern id="wm" width="${p.spacing}" height="${p.spacing}" ` +
      `patternUnits="userSpaceOnUse" patternTransform="rotate(${p.angle})">` +
      `<g transform="translate(${off},${off})">${unitContent(p, p.unit)}</g></pattern></defs>` +
      `<rect width="${w}" height="${h}" fill="url(#wm)" opacity="${op}"/>`;
  } else if (p.mode === "row") {
    // 中间一行：沿图片正中间横向平铺一排（2026-11-22 老板加的模式）。
    // 从图正中往两边铺，保证正中正好落一个单元；角度照样生效（整行一起斜）。
    const step = p.spacing;
    const y = Math.max(0, (h - p.unit) / 2);
    const n = Math.ceil(w / step / 2) + 1;
    let units = "";
    for (let i = -n; i <= n; i++) {
      const x = w / 2 + i * step - p.unit / 2;
      units += `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)}) rotate(${p.angle},${p.unit / 2},${p.unit / 2})">${unitContent(p, p.unit)}</g>`;
    }
    body = `<g opacity="${op}">${units}</g>`;
  } else if (p.mode === "top") {
    // 上方居中（2026-11-22 老板：钻石放中间的正上方）—— 跟右下角对称的位置，
    // 水平居中、贴上边，预告图顶部打标用的
    const m = 40 * k;
    const x = Math.max(0, (w - p.unit) / 2);
    const y = m;
    body =
      `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)}) rotate(${p.angle},${p.unit / 2},${p.unit / 2})" ` +
      `opacity="${op}">${unitContent(p, p.unit)}</g>`;
  } else if (p.mode === "corner") {
    const m = 40 * k; // 距右下边的留白
    const x = Math.max(0, w - p.unit - m);
    const y = Math.max(0, h - p.unit - m);
    body =
      `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)}) rotate(${p.angle},${p.unit / 2},${p.unit / 2})" ` +
      `opacity="${op}">${unitContent(p, p.unit)}</g>`;
  } else {
    // 居中大字：单元放大 3 倍
    const U3 = p.unit * 3;
    const x = Math.max(0, (w - U3) / 2);
    const y = Math.max(0, (h - U3) / 2);
    body =
      `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)}) rotate(${p.angle},${U3 / 2},${U3 / 2})" ` +
      `opacity="${op}">${unitContent(p, U3, 3)}</g>`;
  }
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${body}</svg>`,
  );
}

/**
 * 在一张图上加水印，返回编码好的图。
 * 输出格式：png = 无损；jpeg = q95 + 4:4:4（不降色度，微信/小红书看不出损失）；
 * follow = jpg/png 保持原格式，其它（webp/gif/bmp）一律落 png。
 *
 * ⚠️ 性能（2026-11-22 实测后重构）：**不再把整层 SVG 铺到原图尺寸**。
 *    4000×3000 的 pattern 让 librsvg 光栅化要 2.8 秒、放进 composite 更糟（22 秒）；
 *    现在只渲染一版"水印单元小瓦片"，再按坐标做像素级 alpha 混合（纯 JS，40MB buffer 也就几十毫秒）。
 *    纯解码+编码本身只要 ~190ms，所以这条路把单张从 3.6 秒压到 0.5 秒内。
 */
export async function applyWatermark(
  src: Buffer,
  p: WmParams,
  fmt: "follow" | "png" | "jpeg",
  srcExt: string,
  opts?: {
    sizeScale?: number;
    jpegQuality?: number;
    square?: boolean;
    maxSide?: number;
    /** 编号角标（2026-12-02 老板：有水印的地方都加编号）：传了就在左上角叠一个
     *  半透明黑底 + 白字的编号。不传/空串 = 不加（工具箱那几类任意图保持原样）。
     *  用独立字段，绝不写进 p.text（那是全局共享偏好，塞进去会污染下次导出）。 */
    badgeText?: string;
  },
): Promise<{ buf: Buffer; ext: string }> {
  const meta = await sharp(src, { limitInputPixels: false }).metadata();
  // orientation 5~8 = 旋转 90°/270°，摆正后宽高互换 —— 水印层必须按摆正后的尺寸算
  const turned = !!meta.orientation && meta.orientation >= 5;
  let w = turned ? meta.height || 0 : meta.width || 0;
  let h = turned ? meta.width || 0 : meta.height || 0;
  if (!w || !h) {
    throw new Error("读不到图片尺寸");
  }
  // square（2026-11-26 老板「导出水印 1:1」）：短边居中裁一刀，**只裁不缩**保持原分辨率，
  // 先按 EXIF 摆正再裁（跟表格导出同款刀法）。必须**先裁再算水印**：
  // ① 顺序对齐表格导出的「摆正 → 1:1 → 印水印」，水印不会被裁掉半边；
  // ② 水印大小按裁完的图宽自适应，不然方图上的水印跟原比例图对不上。
  // 已经是正方形的不动它（省一次重编码）。
  let srcBuf = src;
  if (opts && opts.square && w !== h) {
    const side = Math.min(w, h);
    const left = Math.floor((w - side) / 2);
    const top = Math.floor((h - side) / 2);
    srcBuf = await sharp(srcBuf, { limitInputPixels: false })
      .rotate()
      .extract({ left, top, width: side, height: side })
      .toBuffer();
    w = side;
    h = side;
  }
  // maxSide（2026-11-29 网页版批量导出）：长边压到指定像素再打水印。
  // 必须在算 k 之前缩 —— 水印尺寸按缩完的图宽自适应，视觉跟原图一致；
  // 像素少了，逐像素混合和重编码一起变快，体积约降到原来的 30%（实测 1600/q85）。
  const maxSide = opts && Number(opts.maxSide) > 0 ? Number(opts.maxSide) : 0;
  if (maxSide && Math.max(w, h) > maxSide) {
    const s = maxSide / Math.max(w, h);
    const nw = Math.max(1, Math.round(w * s));
    const nh = Math.max(1, Math.round(h * s));
    srcBuf = await sharp(srcBuf, { limitInputPixels: false })
      .rotate()
      .resize(nw, nh)
      .toBuffer();
    w = nw;
    h = nh;
  }
  // 尺寸自适应：参数以 1200px 宽参考图标定，按图宽等比缩放（图大整体放大、图小整体缩小），
  // 所有图上的水印视觉一致 —— 字号/单元/间距/图标/边距一起缩
  const k = w / 1200;
  // sizeScale：整体再放大一档（字/图标/单元/间距同比）。表格导出用 —— 图在 Excel 里只画
  // 88px 宽，面板那套大小缩下去连 1.5px 都不到，放大 3 倍才在双击放大时看得清（2026-11-22）
  const mult = opts && Number(opts.sizeScale) > 0 ? Number(opts.sizeScale) : 1;
  const ps: WmParams = {
    ...p,
    unit: p.unit * k * mult,
    spacing: Math.max(p.spacing * k * mult, (p.unit + 20) * k * mult),
    fontPx: p.fontPx * k * mult,
    starR: p.starR * k * mult,
  };

  // 1) 摆正 + 转 RGBA raw（一次解码，后面全在内存里做）
  const raw = await sharp(srcBuf, { limitInputPixels: false })
    .rotate()
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const W = raw.info.width;
  const H = raw.info.height;

  // 2) 需要的水印实例（中心坐标 + 缩放），按模式排布
  const instances = layoutInstances(W, H, ps, k);

  // 3) 每种缩放只渲染一版小瓦片（librsvg 只画几百像素见方，几毫秒）
  const tiles = new Map<number, { data: Buffer; size: number }>();
  for (const inst of instances) {
    if (!tiles.has(inst.scale)) {
      tiles.set(inst.scale, await renderUnitTile(ps, inst.scale));
    }
  }

  // 4) 像素级混合（等价于 SVG 里组的 opacity：alpha × opacity，sRGB 直接混）
  const buf = Buffer.from(raw.data);
  const op = ps.opacity / 100;
  for (const inst of instances) {
    blendTile(buf, W, H, tiles.get(inst.scale)!, inst.cx, inst.cy, op);
  }

  // 4.5) 编号角标（老板 2026-12-02 改选 E 档：底部居中 · 半透明黑底 + 白字）。
  //  必须在编码前混进同一块 raw buffer（不二次 composite/重编码）。字号按图宽自适应
  //  （~3.2%，跟选样一致）：大图大字、小图小字，缩到 1600 后依旧看得清。
  //  sizeScale（表格 3×）也作用到角标——图在 Excel 里只有 88px，不放大看不见。
  const badge = opts && String(opts.badgeText || "").trim();
  if (badge) {
    const font = Math.max(16, Math.round(W * 0.032 * mult));
    const margin = Math.round(W * 0.025 * mult);
    await blendBadge(buf, W, H, badge, font, margin);
  }

  // 5) 编码
  let pipeline = sharp(buf, { raw: { width: W, height: H, channels: 4 } });
  let ext = srcExt.replace(".", "").toLowerCase();
  if (fmt === "png" || (fmt === "follow" && !["jpg", "jpeg", "png"].includes(ext))) {
    pipeline = pipeline.png();
    ext = "png";
  } else if (fmt === "jpeg" || (fmt === "follow" && (ext === "jpg" || ext === "jpeg"))) {
    // 默认 q95 + 4:4:4（工具出口：当成成品图，不降色度）；
    // 导出表格那种场景传 jpegQuality 压一档（q92/4:2:0 ≈ 原图体积，不给 xlsx 添胖）
    pipeline =
      opts && Number(opts.jpegQuality) > 0
        ? pipeline.jpeg({ quality: Number(opts.jpegQuality), chromaSubsampling: "4:2:0" })
        : pipeline.jpeg({ quality: 95, chromaSubsampling: "4:4:4" });
    ext = "jpg";
  } else {
    pipeline = pipeline.png();
    ext = "png";
  }
  return { buf: await pipeline.toBuffer(), ext };
}

/**
 * 渲染一个"水印单元瓦片"（透明底 RGBA）：单元画在正中并整体旋转 angle，
 * 尺寸取旋转后的包围盒，保证字和图标不会被切角。
 */
async function renderUnitTile(
  p: WmParams,
  scale: number,
): Promise<{ data: Buffer; size: number }> {
  const U = p.unit * scale;
  // 文字可能比单元框宽/高（文案长或多行时），瓦片按"能被内容撑出的最大范围"留够，
  // 内容永远以画布中心为锚（offX/offY = (size-U)/2，单元中心 = 画布中心，与 ch 无关）
  const lines = p.text.split(/\r?\n/).map((t) => t.trim()).filter((t) => t.length);
  const n = Math.max(1, lines.length);
  const lh = p.fontPx * scale * 1.3;
  const s = (p.starR / 10) * scale;
  const widest = lines.length ? Math.max(...lines.map((t) => t.length)) : 0;
  const textW = widest ? widest * p.fontPx * scale * 1.15 + 8 : 0;
  // 总高 = 图标半截(13s+10s) + 文字块下探(4s + n×行距 + 0.3×字号下伸)
  const contentH = p.starR > 0 ? 13 * s + 10 * s + 4 * s + n * lh + p.fontPx * scale * 0.3 : n * lh + 8;
  const cw = Math.max(U, textW);
  const ch = Math.max(U, contentH);
  const th = (p.angle * Math.PI) / 180;
  const cos = Math.abs(Math.cos(th));
  const sin = Math.abs(Math.sin(th));
  // 画布取正方形、边长 = 旋转后包围盒的**长边**（cw/ch 悬殊时短边方向也装得下），
  // 内容永远以画布中心为锚（offX/offY = (size-U)/2，单元中心 = 画布中心，与 ch 无关）
  const size = Math.ceil(Math.max(cw * cos + ch * sin, cw * sin + ch * cos)) + 4;
  const offX = (size - U) / 2;
  const offY = (size - U) / 2;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">` +
    `<g transform="rotate(${p.angle},${size / 2},${size / 2})">` +
    `<g transform="translate(${offX.toFixed(2)},${offY.toFixed(2)})">${unitContent(p, U, scale)}</g>` +
    `</g></svg>`;
  // ⚠️ 必须取 raw RGBA，不能取 png() 的编码字节 —— blendTile 是按像素索引的，
  //    拿 PNG 文件字节当像素读会把整张图糊成一片（2026-11-22 栽过：mean 238→110）
  const tile = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: tile.data, size: tile.info.width };
}

/** 按模式算出所有水印单元的中心坐标（对应旧 SVG 版里每个 <g> 的位置） */
function layoutInstances(
  w: number,
  h: number,
  p: WmParams,
  k: number,
): Array<{ cx: number; cy: number; scale: number }> {
  const out: Array<{ cx: number; cy: number; scale: number }> = [];
  if (p.mode === "tile") {
    // 旋转网格：两个基向量转 θ 后铺满全图（等价于 patternTransform="rotate(θ)"）。
    // ⚠️ 相位必须锚在**图片原点**，不是图片中心 —— SVG pattern 的瓦片是
    //    (k*spacing, l*spacing) 到 ((k+1)*spacing, ...) 再从原点旋转，
    //    瓦片中心在 (k+0.5)*spacing。锚到中心会整体偏半格（探针实测 2.9% 像素对不上）。
    const th = (p.angle * Math.PI) / 180;
    const c = Math.cos(th);
    const s = Math.sin(th);
    const dx = p.spacing * c;
    const dy = p.spacing * s;
    const ex = -p.spacing * s;
    const ey = p.spacing * c;
    let uMin = Infinity;
    let uMax = -Infinity;
    let vMin = Infinity;
    let vMax = -Infinity;
    for (const [x, y] of [
      [0, 0],
      [w, 0],
      [0, h],
      [w, h],
    ]) {
      const u = (x * c + y * s) / p.spacing;
      const v = (-x * s + y * c) / p.spacing;
      uMin = Math.min(uMin, u);
      uMax = Math.max(uMax, u);
      vMin = Math.min(vMin, v);
      vMax = Math.max(vMax, v);
    }
    for (let u = Math.floor(uMin); u <= Math.ceil(uMax); u++) {
      for (let v = Math.floor(vMin); v <= Math.ceil(vMax); v++) {
        // +0.5：落回瓦片中心
        out.push({ cx: (u + 0.5) * dx + (v + 0.5) * ex, cy: (u + 0.5) * dy + (v + 0.5) * ey, scale: 1 });
      }
    }
  } else if (p.mode === "row") {
    // 中间一行：沿垂直中线横向排一排，从图正中往两边铺
    const n = Math.ceil(w / p.spacing / 2) + 1;
    for (let i = -n; i <= n; i++) {
      out.push({ cx: w / 2 + i * p.spacing, cy: h / 2, scale: 1 });
    }
  } else if (p.mode === "top") {
    const m = 40 * k;
    out.push({ cx: w / 2, cy: m + p.unit / 2, scale: 1 });
  } else if (p.mode === "corner") {
    const m = 40 * k;
    out.push({ cx: Math.max(p.unit / 2, w - p.unit / 2 - m), cy: Math.max(p.unit / 2, h - p.unit / 2 - m), scale: 1 });
  } else {
    out.push({ cx: w / 2, cy: h / 2, scale: 3 });
  }
  return out;
}

/** 把一块瓦片按中心点混合进整图（a = 瓦片 alpha × 组不透明度） */
function blendTile(
  dst: Buffer,
  dw: number,
  dh: number,
  tile: { data: Buffer; size: number },
  cx: number,
  cy: number,
  opacity: number,
): void {
  const size = tile.size;
  const half = size >> 1;
  const left = Math.round(cx) - half;
  const top = Math.round(cy) - half;
  const x0 = Math.max(0, left);
  const x1 = Math.min(dw, left + size);
  const y0 = Math.max(0, top);
  const y1 = Math.min(dh, top + size);
  if (x0 >= x1 || y0 >= y1) {
    return;
  }
  for (let y = y0; y < y1; y++) {
    let di = (y * dw + x0) * 4;
    let ti = ((y - top) * size + (x0 - left)) * 4;
    for (let x = x0; x < x1; x++, di += 4, ti += 4) {
      const a = (tile.data[ti + 3] / 255) * opacity;
      if (a <= 0) {
        continue;
      }
      const inv = 1 - a;
      dst[di] = dst[di] * inv + tile.data[ti] * a;
      dst[di + 1] = dst[di + 1] * inv + tile.data[ti + 1] * a;
      dst[di + 2] = dst[di + 2] * inv + tile.data[ti + 2] * a;
    }
  }
}

/**
 * 底部居中编号角标（E 档：半透明黑底 + 白字，老板 2026-12-02 改选）。
 * 先把角标渲染成一块"刚好包住"的 RGBA 小瓦片（底 alpha=0.45、字不透明），
 * 再按像素混进 dst 的底部中间（左右居中、离底 margin）。SVG 的 escape 自己处理（编号只含字母数字，安全）。
 */
/**
 * 角标文字宽度估算（单位 = 字号 em）：汉字/全角/韩文/emoji 按 **1 个字宽**，其余按 0.62。
 * 原来一律按 0.62 算 —— 中文编号被估窄，SVG 视口装不下，**后半截直接被裁掉**
 * （老板 2026-12-04：「字数一多后面就看不见了」）。英文数字仍走 0.62，外观跟以前一模一样。
 */
const WIDE_CHAR_RE =
  /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]|[\uD800-\uDBFF][\uDC00-\uDFFF]/;
function badgeWidthEm(text: string): number {
  let em = 0;
  for (const ch of Array.from(text)) {
    em += WIDE_CHAR_RE.test(ch) ? 1 : 0.62;
  }
  return em;
}

async function blendBadge(
  dst: Buffer,
  dw: number,
  dh: number,
  text: string,
  font: number,
  margin: number,
): Promise<void> {
  const needEm = badgeWidthEm(text);
  const widthAt = (f: number) => Math.ceil(needEm * f + Math.round(f * 0.55) * 2);
  // 宽度上限＝图宽（左右各留一个 margin）。老板 2026-12-04：「只要不超过这张图的最大限制，
  // 就别限制它的长度；真比图还长，那裁断也认」——但能救就救：**先缩字号**让字完整放进去
  // （最低 55%，再小就看不清了），缩到底还放不下才真的裁。
  const maxTw = Math.max(Math.round(font * 1.5), dw - margin * 2);
  let usedFont = font;
  let tw = widthAt(font);
  if (tw > maxTw) {
    const minFont = Math.max(16, Math.round(font * 0.55));
    // needEm*f + 1.1f ≤ maxTw  →  f ≤ maxTw / (needEm + 1.1)
    usedFont = Math.max(minFont, Math.floor(maxTw / (needEm + 1.1)));
    tw = Math.min(widthAt(usedFont), maxTw);
  }
  const pad = Math.round(usedFont * 0.55);
  const th = Math.ceil(usedFont + pad * 1.4);
  const rx = Math.round(usedFont * 0.25);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${tw}" height="${th}">` +
    `<rect x="0" y="0" width="${tw}" height="${th}" rx="${rx}" fill="#000" fill-opacity="0.45"/>` +
    `<text x="${pad}" y="${Math.round(th / 2 + usedFont * 0.35)}" ` +
    `font-family="Arial,Helvetica,sans-serif" font-size="${usedFont}" font-weight="700" fill="#fff">` +
    text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") +
    `</text></svg>`;
  const t = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const data = t.data;
  const x0 = Math.max(0, Math.round((dw - tw) / 2));
  const y0 = Math.max(0, dh - margin - th);
  const x1 = Math.min(dw, x0 + tw);
  const y1 = Math.min(dh, y0 + th);
  for (let y = y0; y < y1; y++) {
    let di = (y * dw + x0) * 4;
    // 瓦片第一列对应 dst 的 x0（居中起点），故列偏移从 0 起
    let ti = (y - y0) * tw * 4;
    for (let x = x0; x < x1; x++, di += 4, ti += 4) {
      const a = data[ti + 3] / 255;
      if (a <= 0) {
        continue;
      }
      const inv = 1 - a;
      dst[di] = dst[di] * inv + data[ti] * a;
      dst[di + 1] = dst[di + 1] * inv + data[ti + 1] * a;
      dst[di + 2] = dst[di + 2] * inv + data[ti + 2] * a;
    }
  }
}
