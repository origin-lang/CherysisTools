// shopTool 前端模块（加载顺序第 3 个）：商品管理（列表/画册/筛选/内联编辑/批量/新建/导入/入库/列设置/右键菜单）
// 拆分自原 src/tools/shopTool/client.js，逻辑未改动
// 「在售 / 已下架」的唯一出处：列表单元格、画册角标、筛选面板的状态组、工具栏状态下拉
// 全从这儿取。以前这两个词只活在 cellValue 里，工具栏那个下拉要是自己再写一份，
// 改了这边忘了那边就会出现「面板里叫已下架、下拉里叫下架」——同一状态两个名字。
const STATUS_LABELS = { on: "在售", off: "已下架" };
// 工具栏「搜哪一列=状态」那个下拉的选项（顺序即显示顺序）；value 为空串 = 不筛。
// 由 client-main.js 建 <option>，这里只出数据。
const STATUS_FILTER_OPTIONS = [
  { value: "", label: "全部状态" },
  { value: STATUS_LABELS.on, label: STATUS_LABELS.on },
  { value: STATUS_LABELS.off, label: STATUS_LABELS.off },
];

function cellValue(p, key) {
  switch (key) {
    case "code":
      return p.code;
    case "grade":
      return displayGrade(p);
    case "status":
      return p.status === 1 ? STATUS_LABELS.off : STATUS_LABELS.on;
    // 类型：0 普通 / 1 套装。判定只认 kind，**不认 T 前缀** ——
    // 编号长什么样是另一回事（isSetProduct 也走同一条口径）。
    case "kind":
      return Number(p.kind) === 1 ? "套装" : "普通";
    // 图片：有图 / 无图。张数要后端扫目录才知道，还没统计到就返回空串 ——
    // 空串有两层作用：① enumOptions 会跳过空值，所以那会儿「图片」组不会拿假值当选项；
    // ② filteredProducts 那边看到 `imgStatsLoaded` 为假会整列跳过，不会把还没数到的商品判成"无图"。
    case "img": {
      const n = state.imgStats[p.code];
      return n === undefined ? "" : n > 0 ? "有图" : "无图";
    }
    case "netTotal":
      return String(p.soldTotal - p.refundTotal);
    case "cost_price":
      return String(p.cost_price);
    case "sale_price":
      return String(p.sale_price);
    case "stockTotal":
      return String(p.stockTotal || 0);
    case "soldTotal":
      return String(p.soldTotal || 0);
    case "purchase_link":
      return p.purchase_link || "";
    default:
      return String(p[key] ?? "");
  }
}

/**
 * 图片「封面靶区」：列表视图里是缩略图（`.thumb`），画册视图里是整张卡片。
 * ⚠️ 画册卡片的**点击**是分区的（点图看大图 / 点其余开详情，见 renderGallery 里那两个 act），
 *    但**拖入图片**和**右键封面菜单**仍然认整张卡片 —— 拖到卡片任何地方都能加图，右键也一样。
 *    只有点击才分家，所以拖放/右键用这个宽一档的选择器。
 */
const COVER_TARGET = "[data-p-act='img'], .card[data-id]";

var selCell = null; // { pid, field } 列表视图当前选中的单元格
var appClipboard = null; // { value } 内部单元格剪贴板内容 | null
var pendingImportToken = ""; // 商品导入「解析预览→确认提交」的令牌
var ipMask = null; // 当前商品导入弹窗遮罩（提交成功/取消后复位）

// series 从这里挪走了：它现在是「离散值多选」的一员（ENUM_FILTER_FIELDS）。
// 留着的话会被当作子串再筛一遍，而多选存的是数组，String(数组) 是 "A,B" 这种串，
// 拿去 includes 永远匹配不上，筛选会直接变成空表。下面的循环里也补了一道防护。
const TEXT_FILTER_FIELDS = new Set([
  "name",
  "soldTotal",
  "netTotal",
  "remark",
]);
const RANGE_FILTER_FIELDS = new Set(["cost_price", "sale_price", "stockTotal"]);
// 离散值列：取值有限可枚举，适合「勾哪几个看哪几个」。像进价这种连续数值、
// 名称备注这种自由文本，硬做成勾选列表只会得到一个滚不到头的清单，
// 所以那几列继续沿用原来的表达式写法（范围 / 子串 / 编号语法）。
// status 也在里面：取值只有「在售 / 已下架」两种，cellValue 本来就出中文标签
// （注意 status===0 是「在售」、===1 是「已下架」），多选比单选下拉顺手。
// kind（套装/普通）、img（有图/无图）同理：都是取值封闭的两态，做成勾选比写表达式顺手。
// 跟手机版一致 —— 手机版把这两组放在离散列那一段的最后两个（ENUM_FIELDS 里也点了名）。
const ENUM_FILTER_FIELDS = new Set(["category", "series", "grade", "status", "kind", "img"]);
// 编号列筛选语法：含 ~ 走「前缀+数字区间」，否则沿用子串匹配。
const CODE_HINT =
  "筛选编号：多段用空格分隔（兼容逗号），如 A1~A33 L1~L22；" +
  "区间写法 A1~A33 / 1~33（两端无字母按 A 段），~ 两侧空格可忽略；" +
  "单个带字母的编号按精确匹配（L1→L001，要「所有 L1xx」请写 L1~L199）；" +
  "纯数字或文本按子串匹配（如 007、7、A）。";
// 一个范围项：字母+数字 ~ 字母+数字。normalizeCodeQuery 会先把 ~ 两侧空格吸掉，这里保持紧凑匹配
const CODE_TERM_RE = /^([A-Za-z]?)(\d{1,4})\s*~\s*([A-Za-z]?)(\d{1,4})$/;
// 列表分隔（2026-12-03 老板拍板）：空格为主——跟名称搜索的空格习惯统一，微信/备忘录粘贴的
// 空格（或换行）编号串直接可用；逗号/顿号/分号保留兼容，老写法不失效。
const CODE_LIST_RE = /[\s,，、;；]+/;
const CODE_HAS_RANGE_RE = /~/;

/**
 * 把中文输入法打出来的全角符号规整成 ASCII，再去解析。
 *
 * 手机上是中文输入法，波浪号默认就是全角「～」——而 `CODE_TERM_RE` 只认 ASCII 的 `~`（U+007E）。
 * 于是同一个「A1～A33」在电脑键盘上（半角 ~）筛得出来，在手机上（全角 ～）直接判成写错、
 * 一个都不命中，看着就是「填了没反应」。这是「电脑没问题、手机不行」的真正原因。
 *
 * 只归这几类**语义无歧义**的字符：
 *  - ～ U+FF5E 全角波浪号、〜 U+301C 波折号 → ~（都是"到"）
 *  - ，U+FF0C 全角逗号 → ,、、U+3001 顿号 → ,（分隔符，与 CODE_LIST_RE 配套）
 *  - 全角空格 → 半角
 *  - ~ 两侧空格吸掉：空格现在是分隔符，不吸的话「L1 ~ L33」会被按空格拆成三段废掉——
 *    先把区间缝回一个词，再按空格分段。
 * 刻意**不**把 `-`/`—`/`到` 当区间符：编号里短横是常见字符，认成区间会把子串搜索悄悄改掉
 * （数值区间那边认它们，因为「10-30」在数字语境里没有别的解释；编号不是这样）。
 */
function normalizeCodeQuery(raw) {
  return String(raw ?? "")
    .replace(/[\uFF5E\u301C]/g, "~")
    .replace(/\uFF0C/g, ",")
    .replace(/\u3001/g, ",")
    .replace(/\u3000/g, " ")
    .replace(/\s*~\s*/g, "~");
}

/**
 * 单个编号词元 → {p,n}；字母可省（按 A 段），n ∈ 0~9999。非编号词元返回 null。
 * bareAsA=false 时要求必须带字母（排序沿用旧口径：裸数字不参与字母分组）。
 */
function parseCodeTok(s, bareAsA) {
  const m = String(s ?? "")
    .trim()
    .match(/^([A-Za-z]?)(\d{1,4})$/);
  if (!m) {
    return null;
  }
  if (!m[1] && bareAsA === false) {
    return null;
  }
  const n = Number(m[2]);
  if (!Number.isInteger(n) || n < 0 || n > 9999) {
    return null;
  }
  return { p: (m[1] || "A").toUpperCase(), n };
}

const CODE_BAD_HINT = {
  mixedPrefix: "两侧字母不一致：请用同一个字母，如 A1~A33",
  halfPrefix: "字母要么两端都写（A1~A33），要么两端都不写（1~33）",
  reversed: "区间反了，请从小到大写，如 A1~A33",
  invalid: "解析不出合法区间：格式为 字母+数字~字母+数字，如 A1~A33",
};

/**
 * 解析编号列筛选表达式 → { terms, bad, msg }。
 * 空格分段（兼容逗号/顿号/分号，见 CODE_LIST_RE），多段取并集。每段：
 *  - 含 ~ → 区间项（两端字母要么都有要么都没有，无字母按 A 段）；
 *    全角「～/〜」、全角逗号「，」、顿号「、」、全角空格都当半角处理（见 normalizeCodeQuery），
 *    手机上中文输入法打出来的就是全角，不归一会静默判成"写错"、一个都不命中；
 *    ~ 两侧空格先在归一化里吸掉，否则区间会被空格拆成三段废掉；
 *  - 带字母的单值（A7 / l007）→ 精确编号项（lo=hi），补零口径与库里一致；
 *  - 其余（纯数字 7/007、文本 A、链…）→ 子串项，维持旧行为。
 * 含 ~ 但解析失败时 bad=true（0 结果 + 红框提示，不静默出空表）。
 */
function parseCodeQuery(raw) {
  const q = { terms: [], bad: false, msg: "" };
  const groups = normalizeCodeQuery(raw).split(CODE_LIST_RE);
  for (const g of groups) {
    const s = g.trim();
    if (!s) {
      continue;
    }
    if (!CODE_HAS_RANGE_RE.test(s)) {
      const one = parseCodeTok(s, false);
      q.terms.push(
        one
          ? { kind: "range", p: one.p, lo: one.n, hi: one.n }
          : { kind: "text", s: s.toLowerCase() },
      );
      continue;
    }
    const m = s.match(CODE_TERM_RE);
    if (!m) {
      if (!q.bad) {
        q.bad = true;
        q.msg = `「${s}」${CODE_BAD_HINT.invalid}`;
      }
      continue;
    }
    const p1 = m[1].toUpperCase();
    const p2 = m[3].toUpperCase();
    let why = "";
    if (p1 && p2 && p1 !== p2) {
      why = CODE_BAD_HINT.mixedPrefix;
    } else if (!!p1 !== !!p2) {
      why = CODE_BAD_HINT.halfPrefix;
    }
    const lo = Number(m[2]);
    const hi = Number(m[4]);
    if (!why && lo > hi) {
      why = CODE_BAD_HINT.reversed;
    }
    if (why) {
      if (!q.bad) {
        q.bad = true;
        q.msg = `「${s}」${why}`;
      }
      continue;
    }
    q.terms.push({ kind: "range", p: p1 || p2 || "A", lo, hi });
  }
  return q;
}

function matchCodeRange(code, t) {
  const c = parseCodeTok(code);
  if (!c || c.p !== t.p) {
    return false;
  }
  return c.n >= t.lo && c.n <= t.hi;
}

/** 编号是否命中筛选表达式；多段取并集（任一段命中即列出）。表达式写错（bad）一律不命中，空表达式视为不过滤。 */
function matchCodeQuery(code, q) {
  if (!q) {
    return true;
  }
  if (q.bad) {
    return false;
  }
  if (!q.terms.length) {
    return true;
  }
  for (const t of q.terms) {
    if (t.kind === "range") {
      if (matchCodeRange(code, t)) {
        return true;
      }
    } else if (
      String(code ?? "")
        .toLowerCase()
        .includes(t.s)
    ) {
      return true;
    }
  }
  return false;
}

let _cqRaw = null;
let _cqParsed = null;
/** parseCodeQuery 的一格记忆：一次渲染会多次调 filteredProducts，避免重复解析。 */
function codeQueryMemo(raw) {
  const k = String(raw ?? "");
  if (_cqRaw !== k) {
    _cqRaw = k;
    _cqParsed = parseCodeQuery(k);
  }
  return _cqParsed;
}

// —— 工具栏全局搜索：跨列找一行，跟筛选抽屉是叠加关系不是替代 ——
// 抽屉是「结构化筛一批」（勾枚举 / 写范围），这里是「凭印象找一行」：记不清编号前缀
// 或者只记得「香薰摆件」里有哪几个字时用。两者 AND 叠加，随便一起开。
//
// 匹配口径照搬删除前那版（f09f3e7 删掉、这次按原样找回），两个已知行为保持不变：
//   ① 四个字段是用空格拼成一句话再匹配的，所以「200ml 个护」会命中
//      「名称尾=200ml 且 品类=个护」的行。坑在打法的空格得正好对上字段之间那道缝：
//      「香薰 蜡烛」是搜不到的，因为「香薰」只是「香薰蜡烛」的前缀，不是一个完整字段值。
//      看着像巧合，但一直是这个语义，改了就是另一套；
//   ② 编号的「去零兜底」只作用于编号列，且关键字里只要含数字就启用，
//      所以「香薰 12」也会顺带去编号里找 12。误伤面小（只可能捞中编号，意图八成也是编号）。
//
// 上面两条只属于「全部」这条路径。工具栏那个「搜哪一列」下拉（kwScope）默认 all；
// 选定某一列后只剩该列的子串匹配，①的跨字段空格和②的去零兜底都不再走。
// 不跟着收窄的话会出现最莫名其妙的一种结果：明明选了「名称」，打「香薰 12」
// 还捞出一堆编号对不上的行。
//
// 2026-10-11 照手机版把「选到哪一列，右边就换什么控件」补齐，scope 现在分三类：
//   ① 文字框：全部 / 名称 / 系列 —— 右框是子串搜索，条件存 filters.keyword；
//   ② 区间框：编号 —— 右框吃 A1~A33 那套语法（回车/失焦生效，不能边打边筛），
//      条件照样存 filters.keyword，只是这里按编号语法解析而不是当子串；
//   ③ 下拉：状态 / 品类 / 等级 —— 取值封闭，选比打字准，条件**直接写进列筛选
//      filters.f_<列>**，跟筛选抽屉是同一份，所以两边天然联动。
//      ⚠️ 只有这一类不走 filters.keyword，见 KW_SELECT_SCOPES。
// 手机版这几列用的是圆片，桌面端统一做成下拉（商家明确说过"不喜欢圆圈圈"）。
const KEYWORD_FIELDS = ["code", "name", "category", "series"];
// 下拉的可选列 = 这份清单的唯一出处：fragment.html 的 <option> 照它排，client-main 的
// 占位符/提示文案照它取标签。取值一律走 cellValue —— 状态那列出的是「在售/已下架」，
// 和筛选面板、画册、导出是同一套中文标签，不用另写映射。
const KW_SCOPE_LABEL = {
  code: "编号",
  name: "名称",
  category: "品类",
  series: "系列",
  grade: "等级",
  status: "状态",
};
// 「搜哪一列」里换下拉的那几列（上面第 ③ 类）。
// ⚠️ 编号不在里面：它是**区间输入框**（A1~A33），不是点选。
const KW_SELECT_SCOPES = new Set(["status", "category", "grade"]);
let kwScope = "all";
let _kwRaw = null;
let _kwParsed = null;
/** 跟 codeQueryMemo 同一套一格记忆：一次渲染会多次过 filteredProducts，别每行都重算。 */
function keywordMemo(raw) {
  const k = String(raw ?? "");
  if (_kwRaw !== k) {
    _kwRaw = k;
    const kw = k.trim().toLowerCase();
    // raw 原样留着：scope=编号 时要把它当区间表达式解析（不能拿小写化的那份，
    // 编号大小写虽然无所谓，但「原文」跟「匹配用的串」该分开就分开）
    // 名称档空格 = 或者（OR，2026-11-26 老板定的语义，与手机版同口径）：
    // 「蓝色 手链」= 名称含蓝色或含手链都显示。只改名称档，「全部」的拼句玩法不动。
    _kwParsed = { raw: k.trim(), kw, digits: kw.replace(/\D/g, ""), nameTerms: kw.split(/[\s\u3000]+/).filter(Boolean) };
  }
  return _kwParsed;
}

/**
 * 搜索行右边那个下拉该列哪些选项（状态 / 品类 / 等级）。
 * 取值一律跟筛选抽屉同源：状态走 STATUS_FILTER_OPTIONS（「在售/已下架」的唯一出处），
 * 品类/等级走 enumOptions —— 也就是 cellValue 出来的显示值，不用另写一份映射。
 */
function scopeSelectOptions(scope) {
  if (scope === "status") {
    return STATUS_FILTER_OPTIONS.map((o) => ({ value: o.value, label: o.label }));
  }
  const label = KW_SCOPE_LABEL[scope] || scope;
  return [
    { value: "", label: `全部${label}` },
    ...enumOptions(scope).map((o) => ({ value: o.v, label: o.v })),
  ];
}

/**
 * 按当前「搜哪一列」（kwScope）把工具栏搜索行右侧摆好：换控件、改占位符、把值读回来。
 * **幂等** —— 换列、条件被别处清掉（胶囊 ✕ / 清除全部）、回包重画，调它一次就摆正。
 *
 * 三类列各对应一个控件（跟手机版同一套口径）：
 *   #keywordSearchWrap 文字/区间框（全部 / 名称 / 系列，编号也用它，只是换成区间写法）
 *   #keywordSelect     下拉（状态 / 品类 / 等级，值直接来自 filters.f_<列>）
 *
 * ⚠️ 输入框里的字**从不被这里改写**：切列保留旧字，切回来还在（跟手机版一致）。
 *    只有下拉的值跟着 filters 走 —— 那是因为它跟列筛选本来就是同一份数据。
 */
function syncSearchRow() {
  const wrap = $("keywordSearchWrap");
  const sel = $("keywordSelect");
  const input = $("keywordSearch");
  const isSelect = KW_SELECT_SCOPES.has(kwScope);
  if (wrap) {
    wrap.hidden = isSelect;
  }
  if (sel) {
    sel.hidden = !isSelect;
  }
  if (isSelect) {
    if (sel) {
      // 选项按当前列重建（品类/等级就是库里现存那几个值），再把值从 filters 读回来
      sel.innerHTML = "";
      for (const o of scopeSelectOptions(kwScope)) {
        const opt = document.createElement("option");
        opt.value = o.value;
        opt.textContent = o.label;
        sel.appendChild(opt);
      }
      const cur = filterCurrent(kwScope);
      sel.value = Array.isArray(cur) ? cur[0] || "" : "";
    }
    return;
  }
  if (!input) {
    return;
  }
  if (kwScope === "code") {
    // 编号：这个框吃区间语法（A1~A33），不是子串 —— 提示得跟着换，不然没人知道能这么写
    input.placeholder = "编号：A1~A33";
    input.title = CODE_HINT;
    return;
  }
  const all = kwScope === "all";
  const label = KW_SCOPE_LABEL[kwScope] || kwScope;
  input.placeholder = all ? "🔍 编号 / 名称 / 品类 / 系列" : `🔍 在${label}中搜索`;
  input.title = all
    ? "子串匹配，不区分大小写。四个字段用空格拼成一句话一起找，所以「200ml 个护」能命中「名称尾=200ml 且 品类=个护」的行（打法的空格得正好对上两个字段之间那道缝）。和左侧筛选抽屉是叠加关系不是替代——抽屉筛「一批」，这里找「一行」。回车立即生效，Esc 或 ✕ 清空。"
    : `只搜${label}一列，子串匹配，不区分大小写。四个字段不再拼在一起（多个词要这一列里字面含那个空格），也不再按编号去零兜底。和左侧筛选抽屉是叠加关系：两边筛的都是这一列，条件更严。`;
}

function matchKeyword(p, q) {
  // 第 ③ 类（状态/品类/等级）：条件根本不在搜索框里 —— 右边那个下拉已经把它写进列筛选
  // （filters.f_<列>），走的是枚举勾选同一条通道，上面那一趟遍历已经筛过了，这里别再筛一遍。
  if (KW_SELECT_SCOPES.has(kwScope)) {
    return true;
  }
  // 第 ② 类（编号）：整句是区间表达式（A1~A33、1~33、多段逗号分隔），不是子串。
  // 复用公共的编号区间解析（codeQueryMemo + matchCodeQuery），别在这儿另写一套口径 ——
  // 同一个「L1~L33」在两处给出不同结果，是最难查的一类 bug。
  if (kwScope === "code") {
    return !q.raw || matchCodeQuery(p.code, codeQueryMemo(q.raw));
  }
  if (!q.kw) {
    return true;
  }
  if (kwScope === "name") {
    // 名称档：空格分开的词**任一命中就显示**（OR）。单词时跟原来一个样。
    return q.nameTerms.some((t) =>
      String(cellValue(p, "name") ?? "")
        .toLowerCase()
        .includes(t),
    );
  }
  if (kwScope !== "all") {
    // 第 ① 类单列（系列）：只在这一列里找子串。大小写不敏感。
    // 不用去零兜底：选了别的列还去编号里兜一遍纯粹是添乱，会冒出对不上的行。
    return String(cellValue(p, kwScope) ?? "")
      .toLowerCase()
      .includes(q.kw);
  }
  const hay = KEYWORD_FIELDS.map((f) => String(p[f] ?? "")).join(" ");
  if (hay.toLowerCase().includes(q.kw)) {
    return true;
  }
  return q.digits.length > 0 && String(p.code ?? "").replace(/\D/g, "").includes(q.digits);
}

function saveFieldValue(pid, field, raw) {
  const res = sanitizeProductField(field, raw);
  if (!res.ok) {
    toast(res.msg);
    return false;
  }
  if (field === "stockTotal") {
    post({ type: "setStockQty", id: pid, qty: res.value });
  } else {
    post({
      type: "updateProductField",
      id: pid,
      field,
      value: field === "grade" ? Number(res.value) : res.value,
    });
    if (res.truncated) {
      toast("已保存（超出长度已截断）");
      return "truncated";
    }
  }
  toast("已保存");
  return true;
}

function selectListCell(pid, field) {
  selCell = { pid: Number(pid), field: String(field) };
  syncListCellState();
}

function copyCell(p, field) {
  const value = field ? cellValue(p, field) : "";
  copyText(value, "已复制该格 ✅");
  appClipboard = value;
}

function cutCell(p, field) {
  if (!CUTTABLE_FIELDS.has(field)) {
    toast("该列不可清空，无法剪切");
    return;
  }
  const value = field ? cellValue(p, field) : "";
  copyText(value);
  appClipboard = value;
  const r = saveFieldValue(p.id, field, "");
  toast(r === false ? "已复制，但源格清空失败" : `已剪切并清空源格 ✅`);
  if (selCell && selCell.pid === p.id && selCell.field === field) {
    selectListCell(p.id, field);
  }
}

function pasteCell(pid, field) {
  const doPaste = (val) => {
    const v = String(val ?? "").trim();
    if (!v) {
      toast("剪贴板无内容");
      return;
    }
    saveFieldValue(pid, field, v);
    syncListCellState();
  };
  if (appClipboard) {
    doPaste(appClipboard);
  } else if (navigator.clipboard && navigator.clipboard.readText) {
    navigator.clipboard
      .readText()
      .then(doPaste)
      .catch(() => toast("无法读取系统剪贴板"));
  } else {
    toast("剪贴板为空：请先右击「复制」或「剪切」");
  }
}

function syncListCellState() {
  document
    .querySelectorAll("#productListView td.cell-selected")
    .forEach((el) => el.classList.remove("cell-selected"));
  if (selCell) {
    const td = document.querySelector(
      `#productListView td[data-pid="${selCell.pid}"][data-f="${selCell.field}"]`,
    );
    if (td) {
      td.classList.add("cell-selected");
    }
  }
}

// 数值列（表头点击排序走数字比较，不走字符串）：
// 进价 / 售价 / 库存 / 累计售出 都是商品对象上现成的数字字段；
// **累计净售（netTotal）是算出来的**（累计售出 − 累计退），p 上没有这个字段 ——
// 以前直接读 p[sortKey] 拿到 undefined，它就掉进字符串比较（10 < 2 < 8），
// 净售这一列排序完全不对（2026-10-18 老板报"只有编号能排"时查出来的）。
const NUM_SORT_FIELDS = new Set(["cost_price", "sale_price", "stockTotal", "soldTotal", "netTotal"]);
function sortNumOf(p, key) {
  if (key === "netTotal") {
    return Number(p.soldTotal || 0) - Number(p.refundTotal || 0);
  }
  return Number(p[key] || 0);
}

function filteredProducts() {
  const kw = keywordMemo(filters.keyword);
  // 枚举列勾选集合预先整理成 Set：原版每条商品都 filterCurrent() 一次、再展开一次数组，
  // 筛选面板的勾选在这一次计算里不会变，算一次就好。
  const enumPicks = new Map();
  for (const key of ENUM_FILTER_FIELDS) {
    // 「图片」要等后端扫完目录才有值：统计还没回来就整列跳过。
    // 不跳的话 cellValue 给的是一律的空串，勾了「无图」会把**所有**商品都筛掉 ——
    // 一开筛选就空表，看着就像筛选坏了（宁可先按"不筛"处理，统计回来自己会重画）。
    if (key === "img" && !state.imgStatsLoaded) {
      continue;
    }
    const picked = filterCurrent(key);
    if (picked.length > 0) {
      enumPicks.set(key, new Set(picked));
    }
  }
  // 走子串匹配的文本框字段（排除走多选那条通道的枚举列）
  const textKeys = [...TEXT_FILTER_FIELDS].filter((k) => !ENUM_FILTER_FIELDS.has(k));
  const rangeKeys = [...RANGE_FILTER_FIELDS];

  // 原版是五段链式 filter（每段把数组整份重拷一遍再重扫），合并成一趟遍历：
  // 各路谓词在同一趟里全判断完，判断顺序与原来一致，都不改变结果。
  const out = [];
  test: for (const p of state.products) {
    for (const [key, pick] of enumPicks) {
      if (!pick.has(cellValue(p, key))) {
        continue test;
      }
    }
    for (const key of textKeys) {
      const v = filters["f_" + key];
      if (
        v &&
        !String(cellValue(p, key)).toLowerCase().includes(String(v).toLowerCase())
      ) {
        continue test;
      }
    }
    for (const key of rangeKeys) {
      const raw = filters["f_" + key];
      if (!raw) {
        continue;
      }
      const [mn, mx] = splitRangeValue(raw);
      if (mn && Number(p[key]) < Number(mn)) {
        continue test;
      }
      if (mx && Number(p[key]) > Number(mx)) {
        continue test;
      }
    }
    if (
      filters.f_stared &&
      !(state.liveStars && state.liveStars.has(p.code))
    ) {
      continue;
    }
    // 全局搜索放最后：当最后一道关，前面抽屉里的勾/范围已经把大部分行筛掉了
    if (!matchKeyword(p, kw)) {
      continue;
    }
    out.push(p);
  }

  // 排序：显示值/排序器都只算一次，比每比一次都重取省一个量级。
  // 排序结果与原来完全一致——编号走 parseCodeTok + 数字补齐比较，其余数字列比数字、
  // 混合或文本列比显示值，用的排序器locale也保持 zh-Hans-CN 不变。
  if (sortKey === "code") {
    out.sort((a, b) => {
      const ca = parseCodeTok(a.code, false);
      const cb = parseCodeTok(b.code, false);
      let r;
      if (ca && cb) {
        r = ca.p < cb.p ? -1 : ca.p > cb.p ? 1 : ca.n - cb.n;
      } else {
        r = String(a.code || "").localeCompare(String(b.code || ""));
      }
      return r * sortDir;
    });
    return nameHitsOrder(out, kw);
  }
  const coll = new Intl.Collator("zh-Hans-CN");
  const keyed = out.map((p) => {
    // 数值列统一走 sortNumOf：`netTotal` 是**算出来的**（累计售出 − 累计退），
    // 商品对象上根本没有这个字段 —— 以前直接读 p[sortKey] 拿到 undefined，
    // 它就掉进字符串比较（10 < 2 < 8），表现是"净售这一列排序完全不对"（2026-10-18 老板报的）。
    if (NUM_SORT_FIELDS.has(sortKey)) {
      return { p, num: sortNumOf(p, sortKey) };
    }
    const va = p[sortKey];
    if (typeof va === "number") {
      return { p, num: va };
    }
    return { p, str: cellValue(p, sortKey) };
  });
  keyed.sort((a, b) => {
    let r;
    if (typeof a.num === "number" && typeof b.num === "number") {
      r = a.num - b.num;
    } else if (typeof a.num === "number") {
      r = -1;
    } else if (typeof b.num === "number") {
      r = 1;
    } else {
      r = coll.compare(a.str, b.str);
    }
    return r * sortDir;
  });
  return nameHitsOrder(keyed.map((x) => x.p), kw);
}

/** 名称搜索排序（2026-11-27 老板）：命中词数多的排前面；平手保持原顺序 ——
 *  默认档原顺序就是编号字典序（parseCodeTok 那套），换了库存/售价等排序平手就按那个排。
 *  sort 现在是稳定排序，平手不会打乱上层排好的次序；手机版 filtered() 同一口径。 */
function nameHitsOrder(list, kw) {
  if (kwScope !== "name" || !kw.nameTerms || !kw.nameTerms.length) {
    return list;
  }
  const hits = new Map();
  for (const p of list) {
    const low = String(p.name ?? "").toLowerCase();
    let h = 0;
    for (const t of kw.nameTerms) {
      if (low.includes(t)) { h++; }
    }
    hits.set(p, h);
  }
  return list.slice().sort((a, b) => (hits.get(b) ?? 0) - (hits.get(a) ?? 0));
}

function lowStock(p) {
  return (
    state.settings.stock_alert > 0 &&
    p.status === 0 &&
    p.stockTotal <= state.settings.stock_alert
  );
}

function fillCatList() {
  const dl = $("shopCatList");
  if (!dl) {
    return;
  }
  const set = new Set(PRESET_CATEGORIES);
  for (const p of state.products) {
    if (p.category) {
      set.add(p.category);
    }
  }
  dl.innerHTML = [...set]
    .map((c) => `<option value="${esc(c)}"></option>`)
    .join("");
}

// 灯箱缩放范围。1 = 原始适配大小（CSS 里的 max-width/max-height 决定）
const LB_ZOOM_MIN = 0.2;
const LB_ZOOM_MAX = 8;
const LB_ZOOM_STEP = 1.15;

function lbStage() {
  return document.getElementById("lbStage");
}

// 缩放只改 img 的**真实** width/height，不走 transform: scale()：
// transform 不改变布局尺寸，舞台拿不到真实滚动范围，放大后边缘就够不着了。
function applyLbZoom() {
  const stage = lbStage();
  const big = document.getElementById("lbBig");
  if (!stage || !big || !state.lbBase) {
    return;
  }
  const z = state.lbZoom;
  if (z === 1) {
    // 四个一起清：下面放大时会把 max-* 写成 none，复位不还原的话
    // 图片会按原始像素铺开、再也不受 860px / 62vh 约束
    big.style.width = "";
    big.style.height = "";
    big.style.maxWidth = "";
    big.style.maxHeight = "";
  } else {
    // max-width/max-height 是**硬上限，优先级高于 width**：不解除的话
    // 想放到 1720px 会被砍回 860px，而图片本来就在上限上，等于纹丝不动；
    // object-fit:contain 再把多出来的横向空间填成白边（看着像「没放大、
    // 反而左右多出白边」）。写 width/height 之前必须先解除这两个上限。
    big.style.maxWidth = "none";
    big.style.maxHeight = "none";
    big.style.width = Math.round(state.lbBase.w * z) + "px";
    big.style.height = Math.round(state.lbBase.h * z) + "px";
  }
  // 只有真溢出了才提示可拖动
  stage.classList.toggle(
    "lb-pannable",
    stage.scrollWidth > stage.clientWidth + 1 ||
      stage.scrollHeight > stage.clientHeight + 1
  );
}

function resetLbZoom() {
  state.lbZoom = 1;
  applyLbZoom();
}

// 缩放锚在指针位置：按 scroll 补偿，让指针下那一个像素点在缩放前后不动，
// 否则滚轮往上滚时画面会「往一边跑」，放大到某个角落根本盯不住。
function zoomLbAt(clientX, clientY, next) {
  const stage = lbStage();
  if (!stage || !state.lbBase) {
    return;
  }
  const z = Math.min(LB_ZOOM_MAX, Math.max(LB_ZOOM_MIN, next));
  if (z === state.lbZoom) {
    return;
  }
  const r = stage.getBoundingClientRect();
  const px = clientX - r.left + stage.scrollLeft;
  const py = clientY - r.top + stage.scrollTop;
  const f = z / state.lbZoom;
  state.lbZoom = z;
  applyLbZoom();
  stage.scrollLeft = px * f - (clientX - r.left);
  stage.scrollTop = py * f - (clientY - r.top);
}

function openLightbox(product) {
  // closeLightbox() 必须排在赋值**前面**：它会把 state.lbCode 清成 null，
  // 反过来先赋值就会被自己刚清掉的那个值抹回去，后面所有 imagesLoaded 都对不上 code。
  closeLightbox();
  state.lbCode = product.code;
  state.lbIdx = 0;
  state.lbZoom = 1;
  state.lbBase = null;
  state.lbDragged = false;
  state.lbImagesLoaded = false;
  state.lbShow = false; // 当前页签：false=卖家图 / true=买家秀
  state.lbNames = [];
  // 缓存键是 `${code}:${文件名}`，同一商品内复用是安全的（文件名变了就是另一张图，
  // 不存在「序号被复用」那种张冠李戴）。但别的商品的条目留着纯占内存（一张图转成
  // base64 能有几 MB），开新的就把它们清掉。
  const keep = `${product.code}:`;
  for (const k of Object.keys(state.lbFullCache)) {
    if (!k.startsWith(keep)) {
      delete state.lbFullCache[k];
    }
  }
  const lb = document.createElement("div");
  lb.id = "lbBox";
  lb.className = "lightbox";
  lb.innerHTML = `
          <div class="lb-head">
            <span><b>${esc(product.code)}</b> ${esc(product.name)} <span class="muted" style="color:#aaa">（${esc(displayGrade(product))}・售价 ¥${money(product.sale_price)}）</span></span>
            <span style="display:flex;gap:8px;align-items:center">
              <span class="lb-tabs" id="lbTabs"><button id="lbTabSell" class="on" type="button">卖家图</button><button id="lbTabShow" type="button">买家秀</button></span>
              <button id="lbCopy">📋 复制完整名称</button>
              <button id="lbUpload">🖼 上传图片</button>
              <button id="lbClearImg" class="btn-danger">清空图片夹</button>
              <button class="lb-cls" id="lbClose">✕</button>
            </span>
          </div>
          <div class="lb-stage" id="lbStage">
            <img class="big" id="lbBig" style="display:none" />
          </div>
          <div class="thumbs" id="lbThumbs"><span class="muted" style="color:#aaa">图片加载中…</span></div>`;
  const stage = lb.querySelector("#lbStage");
  const big = lb.querySelector("#lbBig");
  const thumbsEl = lb.querySelector("#lbThumbs");
  const lbClearImg = lb.querySelector("#lbClearImg");
  // 图库抽屉页签切换：卖家图 ↔ 买家秀。换模式 = 换一个图册，
  // 序号/缩放基准/清单全部作废，防止卖家图的序号和缩放串到买家秀上。
  const setLbMode = (show) => {
    if (state.lbShow === show) {
      return;
    }
    state.lbShow = show;
    state.lbIdx = 0;
    state.lbZoom = 1;
    state.lbBase = null;
    state.lbImagesLoaded = false;
    state.lbNames = [];
    lb.querySelector("#lbTabSell").classList.toggle("on", !show);
    lb.querySelector("#lbTabShow").classList.toggle("on", show);
    // 「清空图片夹」只在卖家图页签给：后端清的是整个商品夹（连买家秀子夹一起），
    // 买家秀页签下放这个按钮，用户会以为只清买家秀、实际把卖家图也端了。
    // 买家秀删图走右键菜单，够用。
    lbClearImg.hidden = show;
    big.removeAttribute("src");
    big.style.display = "none";
    thumbsEl.innerHTML = `<span class="muted" style="color:#aaa">图片加载中…</span>`;
    post({ type: "getImages", code: product.code, target: show ? "show" : "" });
  };
  lb.querySelector("#lbTabSell").onclick = () => setLbMode(false);
  lb.querySelector("#lbTabShow").onclick = () => setLbMode(true);
  lb.addEventListener("click", (e) => {
    // 拖动平移结束时浏览器照样补一个 click，不挡掉的话平移一下灯箱就关了
    if (state.lbDragged) {
      state.lbDragged = false;
      return;
    }
    // e.target === stage 这条不能少：图片周围那片空白现在落在 stage 上，
    // 只认 lb 的话点空白就关不掉了
    if (e.target === lb || e.target === stage) {
      closeLightbox();
    }
  });
  // 黑区右键：以前只挂了 click，黑区没拦 contextmenu，右键就漏到 VS Code
  // 宿主菜单去了。跟图片右键走同一套菜单。
  lb.addEventListener("contextmenu", (e) => {
    if (e.target.closest(".thumbs")) {
      return; // 缩略图自己有菜单
    }
    e.preventDefault();
    openCurrentLightboxMenu(e);
  });
  // 图片载入完量一次「缩放 1 倍」的真实显示尺寸，作为所有缩放的基准。
  // 量之前四个属性都得清：applyLbZoom 放大时把 max-* 写成了 none，
  // 只清 width/height 的话会量到「上限已解除」下的原始像素尺寸而不是适配尺寸，
  // 于是「放大着看 A → 点缩略图切 B」时 B 的基准偏大，之后每一步放大都跟着偏。
  big.addEventListener("load", () => {
    if (state.lbCode !== product.code) {
      return; // 灯箱已关/已换商品，别往陈旧的 state 上写
    }
    big.style.width = "";
    big.style.height = "";
    big.style.maxWidth = "";
    big.style.maxHeight = "";
    state.lbBase = { w: big.offsetWidth, h: big.offsetHeight };
    applyLbZoom();
  });
  big.addEventListener("dblclick", (e) => {
    e.preventDefault();
    resetLbZoom();
  });
  stage.addEventListener(
    "wheel",
    (e) => {
      // ctrl+wheel 留给 VS Code 自己的界面缩放，别抢
      if (e.ctrlKey || e.metaKey || !state.lbBase) {
        return;
      }
      e.preventDefault();
      zoomLbAt(e.clientX, e.clientY, state.lbZoom * (e.deltaY < 0 ? LB_ZOOM_STEP : 1 / LB_ZOOM_STEP));
    },
    { passive: false }
  );
  // 拖拽平移：只在舞台**真的溢出**时才启动。
  // 1 倍时 overflow 恒为 0，点黑区照常关闭、拖一下也不会误吞关闭。
  let drag = null;
  stage.addEventListener("mousedown", (e) => {
    if (e.button !== 0) {
      return;
    }
    if (
      stage.scrollWidth <= stage.clientWidth + 1 &&
      stage.scrollHeight <= stage.clientHeight + 1
    ) {
      return;
    }
    drag = {
      x: e.clientX,
      y: e.clientY,
      sl: stage.scrollLeft,
      st: stage.scrollTop,
      moved: false,
    };
    stage.classList.add("lb-dragging");
  });
  const endDrag = () => {
    if (!drag) {
      return;
    }
    if (drag.moved) {
      state.lbDragged = true;
    }
    drag = null;
    stage.classList.remove("lb-dragging");
  };
  const onMove = (e) => {
    if (!drag) {
      return;
    }
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      drag.moved = true;
    }
    stage.scrollLeft = drag.sl - dx;
    stage.scrollTop = drag.st - dy;
  };
  // 这两个挂在 window 上，lb.remove() 摘不掉元素级监听器。
  // 不显式回收的话，每开一次灯箱就漏两个 window 监听器 + 一整棵已脱离文档的 DOM。
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", endDrag);
  state.lbTeardown = () => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", endDrag);
  };
  document.body.appendChild(lb);
  lb.querySelector("#lbClose").onclick = closeLightbox;
  lb.querySelector("#lbCopy").onclick = () => copyText(fullName(product));
  lb.querySelector("#lbUpload").onclick = () =>
    // 上传跟着当前页签走：切在买家秀就传进买家秀子夹
    post({ type: "uploadImages", code: product.code, target: state.lbShow ? "show" : "" });
  lb.querySelector("#lbClearImg").onclick = async () => {
    if (
      await confirmBox(
        `确认清空 ${product.code} 的图片文件夹？（文件会真的删除）`,
      )
    ) {
      // 同右键删图：这个按钮就长在抽屉里，#lbBig 正在用 webview URI 读原图，
      // Chromium 攥着句柄不清空不掉。先关抽屉再发请求。
      closeLightbox();
      requestAnimationFrame(() => {
        post({ type: "clearImages", code: product.code });
      });
    }
  };
  post({ type: "getImages", code: product.code });
}

function closeLightbox() {
  const lb = document.getElementById("lbBox");
  if (state.lbTeardown) {
    state.lbTeardown();
    state.lbTeardown = null;
  }
  if (lb) {
    lb.remove();
  }
  // 必须清掉：灯箱关了还留着 code，拖放/粘贴的落点解析（productForDropOrPaste）会
  // 拿它去找商品，imagesLoaded / fullImageLoaded 也会误以为灯箱还开着，
  // 往一个没人看的 state 上写，下次开别的商品时那份陈旧数据就成了串味的来源
  state.lbCode = null;
  // 同理：lbShow 残留 true 的话，关掉灯箱后往商品行粘贴/拖图会带着 target="show"，
  // 卖家图粘进买家秀子夹里去。开灯箱时 openLightbox 会复位，这里兜住「关了再粘」。
  state.lbShow = false;
}

function filterSig(list) {
  return JSON.stringify({
    len: list.length,
    filters,
    sortKey,
    sortDir,
    // 搜索范围也是结果集的一部分：查询词一个字没改、只切了下拉，行就换了。
    // 不把它算进 sig 的话，切范围时若新旧结果条数刚好相同，翻到第 2 页不会退回第 1 页。
    kw: kwScope,
  });
}

// 表头的重建判据，照 filterSig 的写法。
// 刻意**不含** filters 和 state.products 的版本号：这两样一变就重画表头，
// 而表头现在既没有输入框也没有漏斗，重画纯属浪费 —— 这一条是为了保住横向滚动位置和已绑定的事件。
// 品类/系列的选项清单也不再进签名：它们在打开抽屉那一刻才算，实时且不必为此重画表头。
function headSig() {
  return JSON.stringify({
    vis: [...visList],
    img: showImageList,
    ops: showOpsList,
    sortKey,
    sortDir,
  });
}

function paginate(list) {
  const total = list.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (listPage > pages) {
    listPage = pages;
  }
  if (listPage < 1) {
    listPage = 1;
  }
  const start = (listPage - 1) * pageSize;
  return { total, pages, page: list.slice(start, start + pageSize) };
}

// 分页条外壳只建一次，之后只改会变的几处（条数/页码/前后按钮禁用态/每页下拉的选中值），
// 不再每次整条 innerHTML 重建：排序、筛选、改格子都会触发重渲染，重建 pager 是纯浪费，
// 还会把用户正往跳页框里输的半截数字打断。
//
// 缓存必须能自愈：缓存里的节点一旦和当前 DOM 脱钩（容器被重建/被谁清空），
// 后面每次 renderPager 都在改一堆**已经不在文档里**的节点 —— 表现就是「分页条没了，
// 而且改什么都不回来，只能重开面板」。所以每次先确认缓存节点还挂在当前容器里，
// 不挂就整条重建（重建只是白画一次，比永久消失便宜得多）。
let pagerRefs = null;
function renderPager(pd) {
  const el = $("productPager");
  if (!el) {
    return;
  }
  const show = pd.total > 0;
  el.style.display = show ? "" : "none";
  if (!show) {
    return;
  }
  if (
    pagerRefs
    && (!pagerRefs.count || !pagerRefs.count.isConnected
      || !el.contains(pagerRefs.count))
  ) {
    pagerRefs = null; // 缓存失效：重建
  }
  if (!pagerRefs) {
    el.innerHTML = `
        <span class="muted">共 <b id="pagerCount"></b> 条　每页</span>
        <select id="pageSizeSel">
          ${[50, 100, 200, 500].map((n) => `<option value="${n}">${n}</option>`).join("")}
        </select>
        <button class="mini-btn" data-pg="prev">‹ 上一页</button>
        <span class="muted">第 <b id="pagerCur"></b> / <span id="pagerTotal"></span> 页</span>
        <button class="mini-btn" data-pg="next">下一页 ›</button>
        <input id="pageJump" type="number" min="1" max="999999" placeholder="跳页" style="width:56px" />
      `;
    pagerRefs = {
      count: el.querySelector("#pagerCount"),
      cur: el.querySelector("#pagerCur"),
      total: el.querySelector("#pagerTotal"),
      sel: el.querySelector("#pageSizeSel"),
      prev: el.querySelector('[data-pg="prev"]'),
      next: el.querySelector('[data-pg="next"]'),
      jump: el.querySelector("#pageJump"),
    };
  }
  pagerRefs.count.textContent = pd.total;
  pagerRefs.cur.textContent = listPage;
  pagerRefs.total.textContent = pd.pages;
  pagerRefs.prev.disabled = listPage <= 1;
  pagerRefs.next.disabled = listPage >= pd.pages;
  if (Number(pagerRefs.sel.value) !== pageSize) {
    pagerRefs.sel.value = String(pageSize);
  }
  const jump = pagerRefs.jump;
  jump.max = String(pd.pages);
  // 用户正往跳页框里打字时别清它；没在输入就还原成空再接新的
  if (document.activeElement !== jump) {
    jump.value = "";
  }
}

function tableScrollTop() {
  const wrap = document.querySelector("#productListView .table-wrap");
  return wrap ? wrap.scrollTop : 0;
}

function renderProducts() {
  // 列表重渲染前记住内部滚动偏移，渲染后还原——改格子/星标/库存等操作不再被弹回顶部
  const prevScroll = viewMode === "list" ? tableScrollTop() : 0;
  const list = filteredProducts();
  const sig = filterSig(list);
  if (sig !== lastFilterSig) {
    lastFilterSig = sig;
    listPage = 1;
  }
  const pd = paginate(list);
  renderPager(pd);
  if (viewMode === "gallery") {
    $("productListView").style.display = "none";
    $("productGalleryView").style.display = "";
    renderGallery(pd.page);
  } else {
    $("productListView").style.display = "";
    $("productGalleryView").style.display = "none";
    renderList(pd.page);
    const wrap = document.querySelector("#productListView .table-wrap");
    if (wrap) {
      wrap.scrollTop = prevScroll;
    }
  }
  ensureCovers(pd.page);
}

// 不提供筛选入口的列：累计售出/净售是统计列（筛它们没意义，库存才有意义），
// 采购链接是长 URL（勾选列表和子串都没意义）。status 不在这儿——
// 它走 ENUM_FILTER_FIELDS 的勾选通道（抽屉里勾、搜索行下拉也写同一份）。
const NO_FILTER_FIELDS = new Set(["soldTotal", "netTotal", "purchase_link"]);

// 筛选面板（右侧抽屉）里列哪些组，**数组顺序就是面板里的顺序**。
// ⚠️ 它必须覆盖所有可筛列 —— 漏一个就是"面板里根本找不到这一列"，
//    所以自检里有一条是拿 FILTER_GROUPS 跟 filterKind() 对表。
// 离散列排前面（点选），数值列排后面（输入框），两类长相不同，别混着放。
//
// 2026-10-11 跟手机版对齐：**编号 / 名称 / 备注 三组撤掉了**，它们已经并进工具栏搜索行
// ——「搜哪一列」选编号时那个框就吃区间语法（A1~A33），选名称时就是子串。
// 同一个条件留两个入口，两边还得各记一份 state，是「填了没反应」这类 bug 的老家。
// 剩下的就是「搜索行给不了」的那些：离散值多选 + 数值区间。
const FILTER_GROUPS = [
  { key: "category", label: "品类" },
  { key: "series", label: "系列" },
  { key: "grade", label: "等级" },
  { key: "status", label: "状态" },
  // 类型 / 图片：跟手机版同一个位置（离散列那一段的末尾、数值区间之前）。
  // 「图片」的选项由后端扫目录统计出来，还没数完时这一组只给一句提示（见 filterGroupHtml）。
  { key: "kind", label: "类型" },
  { key: "img", label: "图片" },
  { key: "cost_price", label: "进价" },
  { key: "sale_price", label: "售价" },
  { key: "stockTotal", label: "库存" },
];

function filterGroupLabel(key) {
  const g = FILTER_GROUPS.find((x) => x.key === key);
  return g ? g.label : key;
}

// —— 列选项清单：抽屉里每一组勾选项的来源 ——
// 选项后面的数字按「整份商品里这个值共有多少条」算，不叠加别的列的筛选。
// 这是 Excel 的口径，好处是数字稳定：你在别的列改筛选时，这里的数不会跟着一起跳。
function enumOptions(key) {
  const tally = new Map();
  for (const p of state.products) {
    const v = cellValue(p, key);
    if (!v) {
      continue;
    }
    tally.set(v, (tally.get(v) || 0) + 1);
  }
  return [...tally.entries()]
    .map(([v, n]) => ({ v, n }))
    .sort((a, b) => String(a.v).localeCompare(String(b.v), "zh-Hans-CN"));
}

// 这一列用什么方式筛。返回空串 = 不提供入口（沿用 NO_FILTER_FIELDS 的老规矩）。
function filterKind(key) {
  if (ENUM_FILTER_FIELDS.has(key)) {
    return "enum";
  }
  if (RANGE_FILTER_FIELDS.has(key)) {
    return "range";
  }
  if (key === "code") {
    return "code";
  }
  if (NO_FILTER_FIELDS.has(key)) {
    return "";
  }
  return "text";
}

/** 抽屉里表达式框的占位符。只服务进价/售价/库存这三组，都是区间。 */
function exprPlaceholder(key) {
  if (RANGE_FILTER_FIELDS.has(key)) {
    return "范围";
  }
  return "含关键词";
}

// 当前这一列选了哪些值（enum）/ 写了什么表达式（其余）。
// 写成数组还是字符串由 filterKind 决定，读的地方统一走这里，避免两种格式混用时对不上。
function filterCurrent(key) {
  const raw = filters["f_" + key];
  if (filterKind(key) === "enum") {
    return Array.isArray(raw) ? [...raw] : raw ? [raw] : [];
  }
  return typeof raw === "string" ? raw : "";
}

// 表头与表体共用的列布局：可见列 + 图片列插在哪（状态前一格 → 采购链接前一格 → 都不可见就落最末）
function listColumns() {
  const vis = PRODUCT_FIELDS.filter((f) => visList.has(f.key));
  const plIdx = vis.findIndex((f) => f.key === "purchase_link");
  const stIdx = vis.findIndex((f) => f.key === "status");
  const imgAt = showImageList
    ? stIdx >= 0
      ? stIdx
      : plIdx >= 0
        ? plIdx
        : vis.length
    : -1;
  return { vis, imgAt };
}

function renderListHead() {
  const thead = document.querySelector("#productListView table.data-table thead");
  if (!thead) {
    return;
  }
  const sig = headSig();
  if (sig === lastHeadSig) {
    return;
  }
  lastHeadSig = sig;
  const { vis, imgAt } = listColumns();
  const headCols = [];
  for (let i = 0; i < vis.length; i++) {
    if (i === imgAt) {
      headCols.push(`<th><span class="th-label">图片</span></th>`);
    }
    const f = vis[i];
    headCols.push(
      // ⚠️ data-sort 挂在 **th** 上（原来挂在里面那个 span 上）：th 本来就有 cursor:pointer +
      //    hover 底色，可点区域却只有列头那几个字，点空白处毫无反应 —— 看着像"这列不能排"。
      `<th data-sort="${f.key}"><span class="th-label">${f.label}${sortKey === f.key ? (sortDir === 1 ? ' <span class="th-arrow">▲</span>' : ' <span class="th-arrow">▼</span>') : ""}</span></th>`,
    );
  }
  if (imgAt >= vis.length) {
    headCols.push(`<th><span class="th-label">图片</span></th>`);
  }
  if (showOpsList) {
    headCols.push(`<th><span class="th-label">操作</span></th>`);
  }
  thead.innerHTML = `<tr>
       <th style="width:30px"><input type="checkbox" id="selectAllProducts" title="全选 / 取消全选" /></th>
       ${headCols.join("")}
     </tr>`;
}

function renderListBody(list) {
  const { vis, imgAt } = listColumns();
  const body = list
    .map((p) => {
      const net = p.soldTotal - p.refundTotal;
      const off = p.status === 1;
      const low = lowStock(p);
      const coverData = state.coverCache[p.code] || "";
      const cover = coverData
        ? `<img class="thumb" data-p-act="img" data-id="${p.id}" src="${coverData}" />`
        : `<span class="thumb placeholder" data-p-act="img" data-id="${p.id}">无图</span>`;
      const starred = state.liveStars && state.liveStars.has(p.code);
      const tds = [];
      const isSelected = state.selectedProducts.has(p.id);
      const isSet = isSetProduct(p);
      tds.push(
        `<td class="cell-check" title="点这格任意位置＝选中/取消"><input type="checkbox" class="product-checkbox" data-id="${p.id}" ${isSelected ? "checked" : ""} title="选择 #${p.code}" /></td>`,
      );
      for (let i = 0; i < vis.length; i++) {
        if (i === imgAt) {
          tds.push(`<td>${cover}</td>`);
        }
        const f = vis[i];
        let v = "";
        let cls = "";
        let tip = "";
        const editable = !isSetFrozenCell(p, f.key) && EDITABLE_FIELDS.has(f.key) ? 'data-edit="1"' : "";
        switch (f.key) {
          case "code":
            v = `<div class="clip-cell" data-p-act="edit" data-id="${p.id}" title="点击打开详情 / 编辑：${esc(p.code)}"><b>${esc(p.code)}</b>${isSet ? '<span class="badge badge-set">套</span>' : ""}</div>`;
            cls = "cell-code";
            break;
          case "name":
            v = `<div class="clip-cell" title="${esc(p.name)}">${esc(p.name)}</div>`;
            break;
          case "category":
            v = `<div class="clip-cell" title="${esc(p.category || "")}">${esc(p.category || "")}</div>`;
            break;
          case "series":
            v = `<div class="clip-cell" title="${esc(p.series || "")}">${esc(p.series || "")}</div>`;
            break;
          case "grade":
            v = isSet ? setCellText(p, "grade") : esc(displayGrade(p));
            break;
          case "cost_price": {
            const over = setCellText(p, "cost_price");
            v = over !== null ? esc(over) : money(p.cost_price);
            cls = "num";
            break;
          }
          case "sale_price":
            v = money(p.sale_price);
            cls = "num";
            break;
          case "stockTotal":
            v = isSet ? setCellText(p, "stockTotal") : qty(p.stockTotal || 0);
            cls = isSet ? "num" : "num cell-stock";
            break;
          case "soldTotal":
            v = qty(p.soldTotal || 0);
            cls = "num";
            break;
          case "netTotal":
            v = qty(net);
            cls = "num";
            break;
          case "status":
            v = `<span class="badge ${off ? "badge-off" : "badge-on"}">${off ? "已下架" : "在售"}</span>`;
            break;
          case "purchase_link":
            v = p.purchase_link
              ? `<a href="${esc(p.purchase_link)}" target="_blank">打开</a>`
              : "";
            break;
          case "remark":
            v = esc(p.remark);
            if (p.remark) {
              tip = ` title="${esc(p.remark)}"`;
            }
            break;
        }
        tds.push(
          `<td class="${cls}" data-f="${f.key}" data-pid="${p.id}" ${editable}${tip}>${v}</td>`,
        );
      }
      if (imgAt >= vis.length) {
        tds.push(`<td>${cover}</td>`);
      }
      if (showOpsList) {
        tds.push(`<td>
              <button class="mini-btn" data-s-act="toggle" data-code="${esc(p.code)}" data-id="${p.id}" title="${starred ? "取消星标" : "标记星标（直播排品备选同用）"}">${starred ? "★" : "☆"}</button>
              <button class="mini-btn" data-p-act="copy" data-id="${p.id}" title="复制完整名称">📋</button>
              <button class="mini-btn" data-p-act="stockin" data-id="${p.id}" title="补货入库">📦</button>
              ${Number(p.kind) !== 1 ? `<button class="mini-btn" data-p-act="tob" data-id="${p.id}" title="把编号改成 B 段下一个空号（图片文件夹一起改名，弹窗确认；一次只转一个）">⟳转B</button>` : ""}
              <button class="mini-btn btn-danger" data-p-act="del" data-id="${p.id}" title="删除(含记录)">🗑</button>
            </td>`);
      }
      // 勾选的行整行淡绿（tr.sel，跟每日销售表同款）：直观看出选了谁，
      // 不然只有第一列一个勾选态，扫一眼不知道选了哪些（2026-11-21 老板）
      return `<tr class="${off ? "off " : ""}${low ? "lowstock " : ""}${isSelected ? "sel" : ""}" data-id="${p.id}">${tds.join("")}</tr>`;
    })
    .join("");
  const selectedCount = state.selectedProducts.size;
  const tbody = document.querySelector("#productListView table.data-table tbody");
  if (tbody) {
    tbody.innerHTML = body;
  }
  // 全选框的 disabled/checked 跟着**表体**走（有多少行、有没有全选），
  // 不跟着表头走 —— 表头已经不是每次都重画了，这两个状态得单独同步
  const selAll = $("selectAllProducts");
  if (selAll) {
    selAll.disabled = list.length === 0;
    selAll.checked =
      list.length > 0 && list.every((p) => state.selectedProducts.has(p.id));
  }
  syncBatchBar(selectedCount);
}

function renderList(list) {
  const view = $("productListView");
  if (list.length === 0 && !hasFilter()) {
    // 一个商品都没有时整块清空，不摆任何提示文案（工具栏上就有「＋ 新建商品 / 导入/导出」，
    // 反复提示只是噪音）。签名必须作废，否则下面重建骨架时会跳过表头。
    view.innerHTML = "";
    lastHeadSig = "";
    return;
  }
  if (!view.querySelector("table.data-table")) {
    view.insertAdjacentHTML(
      "beforeend",
      `<div class="table-wrap"><table class="data-table"><thead></thead><tbody></tbody></table></div>`,
    );
    lastHeadSig = "";
  }
  renderListHead();
  renderListBody(list);
  bindBatchOps();
  syncListCellState();
}

function splitRangeValue(raw) {
  const s = String(raw || "").trim();
  if (!s) {
    return ["", ""];
  }
  if (s.startsWith(">")) {
    return [s.slice(1).trim(), ""];
  }
  if (s.startsWith("<")) {
    return ["", s.slice(1).trim()];
  }
  const parts = s
    .split(/[~～\-—到,，;；\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  return [parts[0] || "", parts[1] || ""];
}

/**
 * 写一条列筛选条件（唯一写入路径）。抽屉勾选、胶囊 ✕、搜索行下拉都走这里，
 * 所以顺带把搜索行那几个控件同步回最新值 —— 它们读的是同一份 filters。
 */
function applyFilterValue(key, value) {
  if (Array.isArray(value)) {
    if (value.length) {
      filters["f_" + key] = value;
    } else {
      delete filters["f_" + key];
    }
  } else if (String(value ?? "").trim()) {
    filters["f_" + key] = String(value);
  } else {
    delete filters["f_" + key];
  }
  // 搜索行那个下拉跟列筛选是**同一份数据**（filters.f_<列>），所以这里是它的同步点：
  // 抽屉、胶囊 ✕、搜索行自己都走这条写入路径，谁改的都能立刻反映到下拉上。
  // 不调的话会出现"下拉还显示着已下架、列表却已经放开了"这种界面说谎。
  syncSearchRow();
  syncClearFilterBtn();
  renderProducts();
}

function syncBatchBar(selectedCount) {
  const view = $("productListView");
  if (!view) {
    return;
  }
  const bar = $("batchOpsBar");
  if (selectedCount <= 0) {
    if (bar) {
      bar.remove();
    }
    return;
  }
  const countEl = bar ? bar.querySelector("[data-sel-count]") : null;
  if (countEl) {
    countEl.textContent = String(selectedCount);
    return;
  }
  const wrap = view.querySelector(".table-wrap");
  if (!wrap) {
    return;
  }
  wrap.insertAdjacentHTML("beforebegin", `<div class="batch-ops" id="batchOpsBar">
<span>已选 <b data-sel-count>${selectedCount}</b> 个商品</span>
<button class="mini-btn" id="batchCopy" title="把选中的商品按当前可见列复制到剪贴板（带表头）">📋 复制选中</button>
<button class="mini-btn batch-menu-btn" id="batchMenuBtn">批量操作 ▾</button>
<button class="mini-btn" id="batchClear" title="取消全部选择">✕ 取消</button>
</div>`);
  bindBatchBar();
}

function hasFilter() {
  // 多选列存的是数组，其余列存的是字符串，两种都要算进来
  return Object.values(filters).some((v) =>
    Array.isArray(v) ? v.length > 0 : String(v ?? "").trim().length > 0,
  );
}

function syncClearFilterBtn() {
  const clear = $("clearFilterBtn");
  if (clear) {
    clear.style.display = hasFilter() ? "" : "none";
  }
  renderFilterBar();
}

// ——— 筛选条：生效条件摊在明面上 ———
// 筛了四五个条件之后「现在到底筛着什么」得能一眼看见，不用挨个点开抽屉去核对 ——
// 「繁琐」的根就在这儿，这条是冲着它去的。
// 数据源就是 filters 那一份，没有第二份状态：胶囊、抽屉里每组的摘要、「清除全部」全从它派生。

/** 一条条件写成什么样。离散列列名字，数值/编号照抄表达式，文字列写成"含…"。 */
function filterChipText(key) {
  const label = filterGroupLabel(key);
  const cur = filterCurrent(key);
  if (Array.isArray(cur)) {
    return `${label}：${cur.join("、")}`;
  }
  const s = cur.trim();
  if (RANGE_FILTER_FIELDS.has(key) || key === "code") {
    return `${label} ${s}`;
  }
  return `${label}：含「${s}」`;
}

/** 当前生效的每一条。列条件来自 filters，另加「只看星标」那一条。 */
function activeFilterChips() {
  const out = [];
  for (const g of FILTER_GROUPS) {
    const cur = filterCurrent(g.key);
    const n = Array.isArray(cur) ? cur.length : cur.trim() ? 1 : 0;
    if (n > 0) {
      out.push({ key: g.key, text: filterChipText(g.key) });
    }
  }
  // 「只看星标」不是一列，但它同样是筛选条件，而且平时没有任何常驻提示
  // （只藏在 ⭐ 菜单里）—— 正好借这条把它摊出来，省得"筛着星标却忘了"。
  if (filters.f_stared) {
    out.push({ key: "__stared", text: "只看星标" });
  }
  return out;
}

/**
 * 编号模式下搜索框里的表达式读不通时，返回一句人话；读得通、或者压根没在用编号模式，返回空串。
 * 没有它的话「A1~」这种半截写法会**静默**筛出空表 —— 跟手机版一样，得给个说法。
 * （编号模式只在回车/失焦时提交，所以这里读到的一定是"用户认为写完的那个串"。）
 */
function keywordCodeWarning() {
  if (kwScope !== "code") {
    return "";
  }
  const raw = keywordMemo(filters.keyword).raw;
  if (!raw) {
    return "";
  }
  const cq = codeQueryMemo(raw);
  return cq.bad ? `编号写法有问题：${cq.msg}` : "";
}

function renderFilterBar() {
  const bar = $("filterBar");
  const chips = $("filterChips");
  if (!bar || !chips) {
    return;
  }
  const list = activeFilterChips();
  const warn = keywordCodeWarning();
  // 没东西可显示时连"生效中"那三个字一起收掉 —— 光秃秃一个标签比空着更难看
  bar.classList.toggle("none", list.length === 0 && !warn);
  // ⚠️ 写法警告排在最前，而且**没有 ✕** —— 它不是"一条能撤掉的条件"，
  //    要撤就去把搜索框清空（给它加个 ✕ 会让人以为撤掉就不筛了，其实列表照样空着）。
  chips.innerHTML =
    (warn ? `<span class="fb-warn" title="${esc(warn)}">⚠ ${esc(warn)}</span>` : "") +
    list
      .map(
        (c) =>
          `<span class="fb-chip" title="${esc(c.text)}">${esc(c.text)}<i class="fb-x" data-fb-x="${esc(c.key)}" title="撤掉这一条">✕</i></span>`,
      )
      .join("");
}

/** ✕ 撤一条。列条件走 applyFilterValue（跟抽屉共用同一条写入路径），星标单独说。 */
function clearOneFilter(key) {
  if (key === "__stared") {
    // 胶囊只在开着的时候才有，所以"再切一次"就是关掉
    toggleStarOnly();
    return;
  }
  applyFilterValue(key, "");
  renderFilterDrawerIfOpen();
}

// ——— 筛选抽屉：所有可筛列收在一个面板里 ———
let filterDrawerOpen = false;
/**
 * 面板里哪几组是展开的。**默认只展开「品类」**（跟手机版一致）：
 * 折起来一屏能看全组名，只展开正在弄的那一组，不用滚半天才到底。
 * 状态存在这里而不是 DOM 上 —— 任何一次 renderFilterDrawer（勾一下、点胶囊、清除全部）
 * 都会整块重画，存在 DOM 上就全折回去了。
 */
const fdOpenGroups = { category: 1 };

function renderFilterDrawerIfOpen() {
  if (filterDrawerOpen) {
    renderFilterDrawer();
  }
}

/**
 * 问后端「每个编号有几张图」—— 只服务「图片」那一组（有图 / 无图）。
 *
 * 为什么不塞进 loadAll：图片在 imageDir 里按编号文件夹放着，不在库里；要知道有没有图只能读目录，
 * 共享盘上一次 readdir 就是一趟 SMB 往返。loadAll 是每次刷新、每次改完数据都要走的，
 * 128 个编号扫一遍会把日常操作拖慢。所以做成"真要筛的时候才问一次"，回来缓存在 state.imgStats。
 *
 * 幂等：已经统计过、或者上一次还在路上，都不重复问（面板开开关关不会连着扫）。
 */
function requestImgStats() {
  if (state.imgStatsLoaded || state.imgStatsBusy || !state.products.length) {
    return;
  }
  state.imgStatsBusy = true;
  post({ type: "loadImageStats", codes: state.products.map((p) => p.code) });
}

/**
 * 商品编号集合变了（新建 / 导入 / 删除 / 改号 / 撤销）→ 之前那份图数就对不上了，作废它。
 *
 * 只在**集合真的变了**时才作废：单纯手动刷新（整库重读）不该白白重扫一遍目录。
 * 作废之后若「图片」正筛着、或筛选抽屉正开着，立刻重新统计一次 —— 否则会出现一个空窗：
 * 筛选条上还挂着「图片：无图」，列表却因为"还没统计"把这一列放行了。
 */
function invalidateImgStatsIfCodesChanged() {
  if (!state.imgStatsLoaded) {
    return;
  }
  const same =
    Object.keys(state.imgStats).length === state.products.length &&
    state.products.every((p) => state.imgStats[p.code] !== undefined);
  if (same) {
    return;
  }
  state.imgStats = {};
  state.imgStatsLoaded = false;
  if (filterDrawerOpen || filters.f_img) {
    requestImgStats();
  }
}

function openFilterDrawer() {
  const el = $("filterDrawer");
  const mask = $("filterDrawerMask");
  if (!el) {
    return;
  }
  // 跟商品详情抽屉互斥：两个都是右侧 440px，叠一起就是"抽屉套抽屉"
  closeProductDrawer();
  // 打开就问一次图数：面板里「图片」那一组要它才画得出「有图 N / 无图 M」。
  // 回来之前那组显示"正在统计…"（见 filterGroupHtml），异步回来后再重画一次。
  requestImgStats();
  renderFilterDrawer();
  el.style.display = "flex";
  if (mask) {
    mask.style.display = "";
  }
  filterDrawerOpen = true;
}

function closeFilterDrawer() {
  const el = $("filterDrawer");
  const mask = $("filterDrawerMask");
  if (el) {
    el.style.display = "none";
  }
  if (mask) {
    mask.style.display = "none";
  }
  filterDrawerOpen = false;
}

function renderFilterDrawer() {
  const el = $("filterDrawer");
  if (!el) {
    return;
  }
  el.innerHTML =
    `<div class="fd-head"><span class="fd-title">筛选</span>` +
    `<button class="mini-btn fd-close" type="button" title="关闭（Esc）">关闭</button></div>` +
    `<div class="fd-body">${FILTER_GROUPS.map(filterGroupHtml).join("")}</div>`;
  bindFilterDrawer();
}

/**
 * 一组的外壳：**可点的标题**（折叠箭头 + 绿竖标组名 + 右边写着这组现在筛了啥）+ 内容体。
 * 默认只展开「品类」（见 fdOpenGroups）—— 七八组全展开要滚半天才到底，
 * 折起来先一眼看全组名，只展开正在弄的那一组。
 * ⚠️ 内容体的类名用 `.fd-gbody`，别叫 `.fd-body` —— 那个是本抽屉自己的滚动容器
 *    （flex:1 + overflow:auto），重名会把每一组都变成一整块滚动区。
 */
function filterGroupHtml(g) {
  const cur = filterCurrent(g.key);
  const sum = Array.isArray(cur) ? (cur.length ? cur.join("、") : "未筛") : cur.trim() || "未筛";
  const open = !!fdOpenGroups[g.key];
  const head =
    `<div class="fd-group-title"><b class="fd-chev">▸</b><span class="fd-t">${esc(g.label)}</span>` +
    `<span class="fd-sum">${esc(sum)}</span></div>`;
  const outer = `<div class="fd-group${open ? "" : " folded"}" data-fd-group="${g.key}">`;
  if (filterKind(g.key) === "enum") {
    if (g.key === "img" && !state.imgStatsLoaded) {
      // 统计没回来之前，图片张数一个都不知道 → 画出来只会是「全选 (0) / 没有匹配的选项」，
      // 看着像"这一组筛不了"。给一句话，比给一个空清单诚实（手机版同款处理）。
      return (
        outer +
        head +
        `<div class="fd-gbody"><div class="fd-hint">正在统计每个编号的图片数量…</div></div>` +
        `</div>`
      );
    }
    const opts = enumOptions(g.key);
    const picked = new Set(cur);
    const allOn = opts.length > 0 && opts.every((o) => picked.has(o.v));
    return (
      outer +
      head +
      `<div class="fd-gbody">` +
      `<input class="fd-search" type="text" placeholder="搜索选项…" data-fd-search="1" />` +
      `<div class="fd-list">` +
      `<label class="fd-item fd-all"><input type="checkbox" data-fd-all="1"${allOn ? " checked" : ""} />` +
      `<span class="fd-name">全选</span><span class="fd-n">(${opts.length})</span></label>` +
      opts
        .map(
          (o) =>
            `<label class="fd-item" data-fd-v="${esc(o.v)}"><input type="checkbox" value="${esc(o.v)}"${picked.has(o.v) ? " checked" : ""} />` +
            `<span class="fd-name" title="${esc(o.v)}">${esc(o.v)}</span><span class="fd-n">(${o.n})</span></label>`,
        )
        .join("") +
      `</div><div class="fd-none">没有匹配的选项</div>` +
      `</div>` +
      `</div>`
    );
  }
  // 进价 / 售价 / 库存：一个表达式框（区间），**回车或点别处生效**
  return (
    outer +
    head +
    `<div class="fd-gbody">` +
    `<div class="fd-in-wrap">` +
    `<input class="fd-input" type="text" value="${esc(cur)}" placeholder="${esc(exprPlaceholder(g.key))}" title="${esc(fdInputTitle(g.key))}" />` +
    `<button class="fd-clear" type="button" title="清空这一列" hidden>✕</button>` +
    `</div><div class="fd-hint"></div>` +
    `</div>` +
    `</div>`
  );
}

/** 抽屉里表达式框的说明（悬停提示）。 */
function fdInputTitle(key) {
  if (RANGE_FILTER_FIELDS.has(key)) {
    return "输入 10~30 表示 10 到 30，也可直接输 10 或 >10 / <30；回车或点别处生效";
  }
  if (key === "code") {
    return CODE_HINT;
  }
  return "输入包含的文字；回车或点别处生效";
}

function bindFilterDrawer() {
  const el = $("filterDrawer");
  if (!el) {
    return;
  }
  const closeBtn = el.querySelector(".fd-close");
  if (closeBtn) {
    closeBtn.onclick = closeFilterDrawer;
  }
  // 点标题折叠/展开：只切 class，**不重画面板** —— 重画会把正在输的区间数字、组内搜索词冲掉
  for (const title of el.querySelectorAll(".fd-group-title")) {
    title.onclick = () => {
      const group = title.closest(".fd-group");
      if (!group) {
        return;
      }
      const key = group.dataset.fdGroup;
      if (fdOpenGroups[key]) {
        delete fdOpenGroups[key];
      } else {
        fdOpenGroups[key] = 1;
      }
      group.classList.toggle("folded", !fdOpenGroups[key]);
    };
  }
  for (const group of el.querySelectorAll(".fd-group")) {
    const key = group.dataset.fdGroup;
    if (filterKind(key) === "enum") {
      bindFilterEnumGroup(group, key);
    } else {
      bindFilterExprGroup(group, key);
    }
  }
}

/**
 * 离散列：**勾一下就生效**，不再有「确定」。
 * 代价是「取消」没了 —— 但筛选条上每条都有 ✕，撤单条比"取消整次操作"好用，
 * 而且手机版就是这个手感，两边统一。
 */
function bindFilterEnumGroup(group, key) {
  const rows = [...group.querySelectorAll(".fd-item:not(.fd-all)")];
  const all = group.querySelector("[data-fd-all]");
  const none = group.querySelector(".fd-none");
  const search = group.querySelector("[data-fd-search]");
  const sumEl = group.querySelector(".fd-sum");
  const shown = () => rows.filter((r) => r.style.display !== "none");
  const pickedNow = () =>
    rows.filter((r) => r.querySelector("input").checked).map((r) => r.dataset.fdV);
  const syncSum = () => {
    if (!sumEl) {
      return;
    }
    const picked = pickedNow();
    sumEl.textContent = picked.length ? picked.join("、") : "未筛";
  };
  const syncAll = () => {
    if (!all) {
      return;
    }
    const vis = shown();
    const visOn = vis.filter((r) => r.querySelector("input").checked).length;
    all.checked = vis.length > 0 && visOn === vis.length;
    all.indeterminate = visOn > 0 && visOn < vis.length;
  };
  // 勾一下就写库（filters）并重算列表；面板留着不关，接着勾下一个
  const commit = () => {
    applyFilterValue(key, pickedNow());
    syncSum();
    syncAll();
    renderFilterBar();
  };
  if (search) {
    search.oninput = () => {
      const q = search.value.trim().toLowerCase();
      for (const r of rows) {
        r.style.display = !q || r.dataset.fdV.toLowerCase().includes(q) ? "" : "none";
      }
      if (none) {
        none.style.display = shown().length === 0 && rows.length > 0 ? "" : "none";
      }
      syncAll();
    };
  }
  if (all) {
    all.onchange = () => {
      for (const r of shown()) {
        r.querySelector("input").checked = all.checked;
      }
      commit();
    };
  }
  for (const r of rows) {
    r.querySelector("input").onchange = commit;
  }
  syncAll();
}

/** 输入框类：回车 / 失焦生效；✕ 就地清空（光标还在这一组里，别整块重画） */
function bindFilterExprGroup(group, key) {
  const input = group.querySelector(".fd-input");
  const hint = group.querySelector(".fd-hint");
  const clearBtn = group.querySelector(".fd-clear");
  const sumEl = group.querySelector(".fd-sum");
  const syncClear = () => {
    clearBtn.hidden = !input.value;
  };
  const check = () => {
    if (key !== "code") {
      input.classList.remove("err");
      hint.textContent = "";
      return true;
    }
    const cq = codeQueryMemo(input.value);
    hint.textContent = cq.bad ? `写法有问题：${cq.msg}` : "";
    input.classList.toggle("err", !!cq.bad);
    return !cq.bad;
  };
  const syncSum = () => {
    if (!sumEl) {
      return;
    }
    sumEl.textContent = filterCurrent(key).trim() || "未筛";
  };
  const commit = () => {
    // 写法读不通就别当场生效：用户可能正打到一半（编号区间有中间态）
    if (!check()) {
      return;
    }
    applyFilterValue(key, input.value.trim());
    syncSum();
    renderFilterBar();
  };
  input.oninput = () => {
    check();
    syncClear();
  };
  input.onkeydown = (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      commit();
    }
  };
  input.onblur = commit;
  clearBtn.onclick = () => {
    input.value = "";
    check();
    syncClear();
    applyFilterValue(key, "");
    syncSum();
    renderFilterBar();
    // 焦点还给输入框，不然点完 ✕ 焦点落在一个已隐藏的按钮上，键盘直接失联
    input.focus();
  };
  check();
  syncClear();
}


function updateSelectionUI() {
  const selAll = $("selectAllProducts");
  if (selAll) {
    const cbs = document.querySelectorAll(".product-checkbox");
    selAll.checked = cbs.length > 0 && Array.from(cbs).every((c) => c.checked);
  }
  syncBatchBar(state.selectedProducts.size);
}

// 批量操作清单：工具栏「批量操作 ▾」下拉与列表右键「批量操作」子菜单共用这一份，
// 两处入口永远长一样（改一条只需要改这里）。返回函数而不是直接跑，菜单自己决定何时执行。
// selOnly 的那两条只管「勾选这件事本身」，批量栏里已经有 📋复制选中 / ✕取消 两个按钮，
// 所以右键子菜单用 { selOnly: false } 把它们滤掉——菜单里再放一遍是重复。
function batchOpsItems(opts) {
  const all = [
    { label: "复制选中", selOnly: true, run: copySelectedProducts },
    { label: "取消全部勾选", selOnly: true, run: clearProductSelection },
    { sep: true },
    { label: "上架", run: () => batchSetStatus(0) },
    { label: "下架", run: () => batchSetStatus(1) },
    { label: "标星", run: () => setStarsForSelected(true) },
    { label: "取消星标", run: () => setStarsForSelected(false) },
    { sep: true },
    { label: "改等级", run: batchSetGrade },
    { label: "改采购链接", run: batchSetLink },
    { label: "改库存", run: batchSetStock },
    { sep: true },
    // 导出水印图片（2026-11-23）：勾选的商品 → 选文件夹 → 每款全部卖家图打水印平铺进去
    { label: "导出水印图片", run: batchExportWmImages },
    // 导出水印 1:1（2026-11-26 老板加）：同一条链路带 square，文件名 *_水印方.jpg
    { label: "导出水印 1:1", run: batchExportWmImagesSq },
    { sep: true },
    { label: "清空图片文件夹", danger: true, run: batchClearImages },
    { label: "删除", danger: true, run: batchDelete },
  ];
  if (!opts || opts.selOnly !== false) {
    return all;
  }
  // 滤掉 selOnly 那两条会让清单以一条分隔线开头，菜单顶上挂一道横线很难看：
  // 首尾的分隔线一律不要，中间被滤空的那一段分隔线也顺手收掉。
  return all
    .filter((it) => !it.selOnly)
    .filter((it, i, arr) => !(it.sep && (!arr[i - 1] || arr[i + 1].sep)));
}

function clearProductSelection() {
  state.selectedProducts.clear();
  renderProducts();
}

function bindBatchOps() {
  const selectAll = $("selectAllProducts");
  if (selectAll) {
    selectAll.onchange = () => {
      const checked = selectAll.checked;
      document.querySelectorAll(".product-checkbox").forEach((cb) => {
        const id = Number(cb.dataset.id);
        if (checked) {
          state.selectedProducts.add(id);
        } else {
          state.selectedProducts.delete(id);
        }
      });
      renderProducts();
    };
  }

  document.querySelectorAll(".product-checkbox").forEach((cb) => {
    cb.onchange = () => {
      const id = Number(cb.dataset.id);
      if (cb.checked) {
        state.selectedProducts.add(id);
      } else {
        state.selectedProducts.delete(id);
      }
      // 单个勾选不重画（updateSelectionUI 不碰行），行高亮原地同步：
      // class 跟着勾选态走，跟每日销售表的勾选行同一套淡绿
      const tr = cb.closest("tr");
      if (tr) {
        tr.classList.toggle("sel", cb.checked);
      }
      updateSelectionUI();
    };
  });

  // 勾选那格整格当点击区（2026-10-18 老板嫌原生框太小）：点格子里任何位置都切换。
  // ⚠️ 点在框本身上要让原生行为走（只发一次 change），td 再响应就双重切换了。
  document.querySelectorAll("td.cell-check").forEach((td) => {
    td.onclick = (e) => {
      const cb = td.querySelector(".product-checkbox");
      if (!cb || e.target === cb) {
        return;
      }
      cb.checked = !cb.checked;
      cb.dispatchEvent(new Event("change"));
    };
  });

  bindBatchBar();
}

// 批量栏那三个按钮。单独拆出来是因为 syncBatchBar() 在勾选数从 0 变正时
// 会就地长出这根栏（不必整表重画），那时候还没跑过 bindBatchOps，
// 按钮得在这里自己绑一次，不然会出现「栏在、按钮点不动」。
function bindBatchBar() {
  const batchCopy = $("batchCopy");
  if (batchCopy) {
    batchCopy.onclick = copySelectedProducts;
  }

  const batchClear = $("batchClear");
  if (batchClear) {
    batchClear.onclick = clearProductSelection;
  }

  const batchMenuBtn = $("batchMenuBtn");
  if (batchMenuBtn) {
    batchMenuBtn.onclick = (ev) => {
      ev.stopPropagation();
      const old = document.getElementById("batchDropdown");
      if (old) { old.remove(); return; }
      const items = batchOpsItems();
      const rect = batchMenuBtn.getBoundingClientRect();
      const menu = document.createElement("div");
      menu.id = "batchDropdown";
      menu.className = "batch-dropdown";
      menu.innerHTML = items.map((it, i) => {
        if (it.sep) return '<div class="batch-dd-sep"></div>';
        return '<div class="batch-dd-item' + (it.danger ? ' batch-dd-danger' : '') + '" data-bi="' + i + '">' + it.label + '</div>';
      }).join("");
      menu.style.left = rect.left + "px";
      menu.style.top = rect.bottom + 4 + "px";
      document.body.appendChild(menu);
      const close = () => { menu.remove(); window.removeEventListener("mousedown", onDown); window.removeEventListener("keydown", onKey); };
      const onDown = (ev) => { if (!menu.contains(ev.target)) close(); };
      const onKey = (ev) => { if (ev.key === "Escape") close(); };
      window.addEventListener("mousedown", onDown);
      window.addEventListener("keydown", onKey);
      menu.querySelectorAll("[data-bi]").forEach((el) => {
        el.onclick = () => { close(); items[Number(el.dataset.bi)].run(); };
      });
    };
  }
}

// 以下批量操作一律是模块级函数（不进 bindBatchOps 的闭包）：列表右键菜单的
// 「批量操作」子菜单也要用它们，闭包里的东西那里够不着。
function batchSetStatus(status) {
  if (state.selectedProducts.size === 0) return;
  const n = state.selectedProducts.size;
  post({ type: "setProductsStatus", ids: [...state.selectedProducts], status });
  // 正筛着某个状态时把这批行改成别的状态，它们会当场从结果里消失，看着像行凭空没了，
  // 所以这种情况下把筛选清掉。方向容易搞反：status 是改**之后**的状态，
  // 而会失配的是改**之前**那个（status===0 上架 ⇒ 这些行原本是「已下架」）。
  const prevLabel = status === 0 ? "已下架" : "在售";
  const f = filters.f_status;
  if (Array.isArray(f) && f.length === 1 && f[0] === prevLabel) {
    delete filters.f_status;
  }
  syncClearFilterBtn();
  toast("✅已" + (status === 0 ? "上架" : "下架") + " " + n + " 个商品");
  renderProducts();
}

function batchDelete() {
  if (state.selectedProducts.size === 0) return;
  confirmBox("确认删除选中的 " + state.selectedProducts.size + " 个商品？\n将同时删除它们的销售记录和入库记录，且不可恢复！").then((ok) => {
    if (ok) {
      post({ type: "deleteProducts", ids: [...state.selectedProducts] });
      state.selectedProducts.clear();
    }
  });
}

// 批量导出水印图片（2026-11-23）：勾选的商品 → 选文件夹 → 每款**全部卖家图**打上水印
// 平铺进去（买家秀不算）。命名 = 编号_水印.jpg / 编号_水印2.jpg…（第 1 张就是封面）。
// 参数用「图片水印」小工具那份，1× 所见即所得，跟导出表格加水印同一套。
function batchExportWmImages() {
  const codes = [...state.selectedProducts]
    .map((id) => state.products.find((p) => p.id === id))
    .filter(Boolean)
    .map((p) => p.code);
  if (!codes.length) {
    toast("先勾选商品");
    return;
  }
  post({ type: "exportWmImages", codes });
}

// 批量导出水印 1:1（2026-11-26）：跟导出水印图片同一条链路，square=true ——
// 短边居中裁成方图再印水印，文件名 = 编号_水印方.jpg / 编号_水印方2.jpg。
function batchExportWmImagesSq() {
  const codes = [...state.selectedProducts]
    .map((id) => state.products.find((p) => p.id === id))
    .filter(Boolean)
    .map((p) => p.code);
  if (!codes.length) {
    toast("先勾选商品");
    return;
  }
  post({ type: "exportWmImages", codes, square: true });
}

// 批量清空图片。传的是编号而不是 id：图片夹就是按编号命名的（{图片根}/{编号}），
// 让后端从库里反查编号等于为清图白读一趟整库，扩展宿主里不划算。
// 删完不取消勾选——和清库操作不同，用户多半想接着看着这批商品清第二遍别的。
function batchClearImages() {
  if (state.selectedProducts.size === 0) return;
  const codes = [...new Set(
    [...state.selectedProducts]
      .map((id) => state.products.find((p) => p.id === id)?.code)
      .filter(Boolean),
  )];
  if (codes.length === 0) return;
  confirmBox(
    `确认清空选中的 ${codes.length} 个商品的图片文件夹？\n` +
      `图片文件会被真的删除，且不可恢复（不进 ↩ 撤销，也不进 backups/ —— 那里只备份商品库）。`,
  ).then((ok) => {
    if (ok) {
      post({ type: "clearImagesBatch", codes });
      toast(`🗑已提交批量清空图片 × ${codes.length}`);
    }
  });
}

function batchSetStock() {
  const n = state.selectedProducts.size;
  if (n === 0) return;
  const mask = showModal(`
      <h3>批量改库存</h3>
      <p class="muted">将修改选中的 <b>${n}</b> 个商品（可用 ↩ 撤销）。</p>
      <div class="rows" style="margin-top:12px">
        <div class="field">
          <label>方式</label>
          <select id="bssMode">
            <option value="set">设为固定值</option>
            <option value="add">在现有基础上增加</option>
            <option value="sub">在现有基础上减少</option>
          </select>
        </div>
        <div class="field">
          <label>数量</label>
          <input id="bssQty" type="number" min="0" step="1" value="0" style="width:120px" />
        </div>
      </div>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px">
        <button data-bss="cancel">取消</button>
        <button data-bss="ok" class="btn-teal">确定</button>
      </div>`);
  const qtyInput = mask.querySelector("#bssQty");
  qtyInput.focus();
  qtyInput.select();
  const submit = () => {
    const mode = mask.querySelector("#bssMode").value;
    const q = Math.floor(Number(qtyInput.value || 0));
    if (!Number.isInteger(q) || q < 0) {
      toast("数量需为非负整数");
      return;
    }
    closeModal();
    post({ type: "setProductsStock", ids: [...state.selectedProducts], mode, qty: q });
    const label = mode === "add" ? `增加 ${q}` : mode === "sub" ? `减少 ${q}` : `设为 ${q}`;
    toast(`✅已提交批量改库存（${label}）× ${n}`);
  };
  mask.querySelector('[data-bss="ok"]').onclick = submit;
  mask.querySelector('[data-bss="cancel"]').onclick = closeModal;
  qtyInput.onkeydown = (ev) => {
    if (ev.key === "Enter") submit();
  };
}

function batchSetGrade() {
  const n = state.selectedProducts.size;
  if (n === 0) return;
  const mask = showModal(`
      <h3>批量改等级（${n} 个商品）</h3>
      <p class="muted">将修改选中的 <b>${n}</b> 个商品，售价按所选等级规则重算（可用 ↩ 撤销）。</p>
      <div class="rows" style="margin-top:12px">
        <div class="field">
          <label>等级</label>
          <select id="bsgGrade">
            <option value="0">自定义（不按公式自动算）</option>
            ${state.rules.map((r) => `<option value="${r.grade}">${esc(gradeLabel(r.grade))}</option>`).join("")}
          </select>
        </div>
      </div>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px">
        <button data-bsg="cancel">取消</button>
        <button data-bsg="ok" class="btn-teal">确定</button>
      </div>`);
  const submit = () => {
    const grade = Number(mask.querySelector("#bsgGrade").value);
    closeModal();
    post({ type: "setProductsField", ids: [...state.selectedProducts], field: "grade", value: grade });
    toast(`✅已提交批量改等级 × ${n}`);
  };
  mask.querySelector('[data-bsg="ok"]').onclick = submit;
  mask.querySelector('[data-bsg="cancel"]').onclick = closeModal;
}

function batchSetLink() {
  const n = state.selectedProducts.size;
  if (n === 0) return;
  const mask = showModal(`
      <h3>批量改采购链接（${n} 个商品）</h3>
      <p class="muted">将写入所选商品的「采购链接」（可用 ↩ 撤销）；<br>留空提交 = 清空所有选中商品的链接。</p>
      <input id="bslLink" type="text" placeholder="https://…" style="width:100%;box-sizing:border-box;margin-top:8px" />
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px">
        <button data-bsl="cancel">取消</button>
        <button data-bsl="ok" class="btn-teal">确定</button>
      </div>`);
  const input = mask.querySelector("#bslLink");
  input.focus();
  const submit = () => {
    const res = sanitizeProductField("purchase_link", input.value);
    if (!res.ok) {
      toast(res.msg);
      return;
    }
    closeModal();
    post({ type: "setProductsField", ids: [...state.selectedProducts], field: "purchase_link", value: res.value });
    toast(`✅已提交批量改采购链接 × ${n}`);
  };
  mask.querySelector('[data-bsl="ok"]').onclick = submit;
  mask.querySelector('[data-bsl="cancel"]').onclick = closeModal;
  input.onkeydown = (ev) => {
    if (ev.key === "Enter") submit();
  };
}

function copySelectedProducts() {
  const rows = state.products.filter((p) => state.selectedProducts.has(p.id));
  if (rows.length === 0) {
    toast("先勾选要复制的商品");
    return;
  }
  const keys = PRODUCT_FIELDS.map((f) => f.key).filter((k) => visList.has(k));
  const lines = [
    keys.map((k) => PRODUCT_FIELDS.find((f) => f.key === k).label).join("\t"),
  ];
  for (const row of rows) {
    lines.push(keys.map((k) => cellValue(row, k)).join("\t"));
  }
  copyText(lines.join("\n"), `已复制 ${rows.length} 行到剪贴板 ✅`);
}

// 复制全部星标商品（不依赖当前勾选/筛选），列跟随列表可见列
function copyStarList() {
  const stars = state.liveStars ? [...state.liveStars] : [];
  const rows = state.products
    .filter((p) => stars.includes(p.code))
    .sort(
      (a, b) =>
        Number(a.code.replace(/^\D+/, "")) - Number(b.code.replace(/^\D+/, "")),
    );
  if (rows.length === 0) {
    toast("还没有打星标的商品（列表/画册点 ⭐ 标记）");
    return;
  }
  const keys = PRODUCT_FIELDS.map((f) => f.key).filter((k) => visList.has(k));
  const lines = [
    keys.map((k) => PRODUCT_FIELDS.find((f) => f.key === k).label).join("\t"),
  ];
  for (const row of rows) {
    lines.push(keys.map((k) => cellValue(row, k)).join("\t"));
  }
  copyText(lines.join("\n"), `已复制 ${rows.length} 个星标商品到剪贴板 ✅`);
}

// 显式把某商品设为/取消星标（右键菜单用；按钮点按仍走 toggleLiveStar 翻转）
// 取消全部星标（列表右键、⭐ 星标 ▾ 子菜单共用）
function clearAllStars() {
  confirmBox("确认取消全部商品的星标？").then((ok) => {
    if (!ok) {
      return;
    }
    if (state.liveStars) {
      state.liveStars = new Set();
    }
    delete filters.f_stared;
    syncClearFilterBtn();
    post({ type: "clearLiveStars" });
    renderProducts();
  });
}

// ⭐ 星标 ▾ 下拉：工具栏只保留一个入口（复用图片右键菜单组件）
function showStarMenu(btn) {
  const rect = btn.getBoundingClientRect();
  const starOnlyOn = !!filters.f_stared;
  const starCount = state.liveStars ? state.liveStars.size : 0;
  showImageCtxMenu(rect.left, rect.bottom, [
    {
      label: `${starOnlyOn ? "✓ " : ""}只看星标（${starCount} 个）`,
      run: toggleStarOnly,
    },
    { label: "复制星标清单", run: () => copyStarList() },
    // 走 starOvRequestPreview 而不是裸 post：它会先弹遮罩 + 转圈，再发请求。
    // 裸 post 时弹窗要等后端渲染完才出现，点下去看着像没点上。
    { label: "生成星标总览图", run: starOvRequestPreview },
    { sep: true },
    { label: "取消全部星标", run: () => clearAllStars(), danger: true },
  ]);
}

function toggleStarOnly() {
  if (filters.f_stared) {
    delete filters.f_stared;
  } else {
    filters.f_stared = "1";
  }
  syncClearFilterBtn();
  renderProducts();
}

// 批量栏：把勾选商品全部标记/取消星标（本地 Set + setLiveStars 持久化）
function setStarsForSelected(on) {
  const codes = state.products
    .filter((p) => state.selectedProducts.has(p.id))
    .map((p) => p.code);
  if (codes.length === 0) {
    toast("先勾选要操作的商品");
    return;
  }
  if (!state.liveStars) {
    state.liveStars = new Set();
  }
  const set = new Set(state.liveStars);
  for (const c of codes) {
    if (on) {
      set.add(c);
    } else {
      set.delete(c);
    }
  }
  state.liveStars = set;
  post({ type: "setLiveStars", codes: [...set] });
  renderProducts();
  toast(
    on
      ? `已标记 ${codes.length} 个商品星标 ✅`
      : `已取消 ${codes.length} 个商品星标`,
  );
}

// ===== 星标总览图「先预览，点生成才落盘」 =====
var starOv = {
  mask: null,
  idx: 0,
  previews: [],
  pageCount: 1,
  total: 0,
  generating: false,
  reloading: false,
  pending: -1,
  token: 0,
  cols: 0,
  rows: 0,
  auto: false,
  lastDir: "",
  labels: { code: true, costPrice: false, salePrice: true, fontSize: 0 },
  _fsTimer: null,
  // 打开总览永远从 3×3 开始，不记上次排版；本次弹窗里改的排版只在本次内生效。
  // 「🔄 确认」按钮触发的那次请求读输入框，其余调用一律用已确认的排版。
  _useDraft: false,
};

// 3×3 排第一：自动档已不是默认（星标 60 款开方就是首屏 64 格，每格从共享盘拉 4.5MB 原图）。
// 想要一屏塞满的人自己往下选「自动（智能）」。
const STAR_GRID_PRESETS = [
  ["3x3", "3 × 3"],
  ["4x3", "4 × 3"],
  ["3x4", "3 × 4"],
  ["4x4", "4 × 4"],
  ["5x5", "5 × 5"],
  ["0", "自动（智能）"],
];

// 星标图上标注的字号预设：0＝随格子自动（推荐）；其余为格子坐标系固定像素
const STAR_FONT_PRESETS = [
  ["0", "自动（推荐）"],
  ["9", "9%"],
  ["12", "12%"],
  ["16", "16%"],
  ["20", "20%"],
  ["24", "24%"],
];

// 弹窗还没开时（第一次从工具栏菜单进来）没有 mask 可问：永远回 3×3。
// 不记上次排版，也不把 0/0 丢给后端让它去回想——打开总览就该是 3×3。
// auto 只在用户真的点了「自动（智能）」时为 true：光靠 cols/rows=0 分不出
// 「选了自动」和「没选」，后端会把自动当没选、回落到默认 3×3。
function starOvDims() {
  // isConnected 这半句是「还是会记住」的根：closeModal() 只 remove() 节点，starOv.mask
  // 还指着那个已摘除的子树，里面的 [data-so-grid] 仍拖着上次选的值——弹窗关了再开，
  // 这里会在旧 select 上读出 4×3 / custom / 自动…… 把上次排版原样送回去。跟
  // starOvRequestPreview 开窗判断同一个口径：mask 不在文档里就算「没开」，永远回 3×3。
  if (!starOv.mask || !starOv.mask.isConnected) {
    return { cols: 3, rows: 3, auto: false };
  }
  // 消费「🔄 确认」动作：只有这次读输入框。改标注/翻页/生成一律用已确认的排版，
  // 免得数字输到一半被别的入口拿半截值去排。
  const useDraft = starOv._useDraft;
  starOv._useDraft = false;
  const sel = starOv.mask.querySelector("[data-so-grid]");
  if (sel && sel.value === "custom") {
    const c = useDraft
      ? parseInt(starOv.mask.querySelector("[data-so-cc]").value || "0", 10)
      : starOv.cols;
    const r = useDraft
      ? parseInt(starOv.mask.querySelector("[data-so-cr]").value || "0", 10)
      : starOv.rows;
    return {
      cols: Number.isFinite(c) ? Math.min(10, Math.max(1, c)) : 0,
      rows: Number.isFinite(r) ? Math.min(10, Math.max(1, r)) : 0,
      auto: false,
    };
  }
  if (sel && sel.value === "0") {
    return { cols: 0, rows: 0, auto: true };
  }
  if (sel && sel.value) {
    const [c, r] = sel.value.split("x").map((x) => parseInt(x, 10));
    return { cols: c || 0, rows: r || 0, auto: false };
  }
  return { cols: 0, rows: 0, auto: false };
}

function starOvDimsLabel(d) {
  if (d && d.cols && d.rows) {
    return `${d.rows} 行 × ${d.cols} 列`;
  }
  return d && d.auto ? "自动方阵" : "3 × 3（默认）";
}

function starOvSyncGrid() {
  const mask = starOv.mask;
  const sel = mask.querySelector("[data-so-grid]");
  const cc = mask.querySelector("[data-so-cc]");
  const cr = mask.querySelector("[data-so-cr]");
  const cust = mask.querySelector("[data-so-cust]");
  const key = starOv.cols && starOv.rows ? `${starOv.cols}x${starOv.rows}` : "0";
  const preset = sel.querySelector(`option[value="${key}"]`);
  if (preset) {
    sel.value = key;
    cust.style.display = "none";
  } else {
    sel.value = "custom";
    // 预填当前已确认的行列（3 兜底：1×1 是个没人想要的格子），用户改一个数就好
    cr.value = starOv.rows || 3;
    cc.value = starOv.cols || 3;
    cust.style.display = "inline-flex";
  }
}

function starOvSetEnabled(on) {
  if (!starOv.mask) {
    return;
  }
  const q = (s) => starOv.mask.querySelector(s);
  ["[data-so-grid]", "[data-so-cc]", "[data-so-cr]", "[data-so-cust-go]", "[data-so-prev]", "[data-so-next]", "[data-so-gen]"].forEach((s) => {
    const el = q(s);
    if (el) {
      el.disabled = !on;
    }
  });
}

// 图片区遮罩：半透明 + 转圈 + 文案，渲染期间盖住旧图
function starOvLoading(msg) {
  if (!starOv.mask || !starOv.mask.isConnected) {
    return;
  }
  const lo = starOv.mask.querySelector("[data-so-loading]");
  const txt = starOv.mask.querySelector("[data-so-msg]");
  if (lo) {
    lo.style.display = "flex";
  }
  if (txt) {
    txt.textContent = msg || "正在渲染预览…";
  }
}

function starOvUnloading() {
  if (!starOv.mask || !starOv.mask.isConnected) {
    return;
  }
  const lo = starOv.mask.querySelector("[data-so-loading]");
  if (lo) {
    lo.style.display = "none";
  }
}

// 改排版/标注/字号后自动重预览（防抖 700ms）
function starOvScheduleRefresh() {
  if (starOv._fsTimer) {
    clearTimeout(starOv._fsTimer);
  }
  starOv._fsTimer = setTimeout(() => {
    if (!starOv.mask || !starOv.mask.isConnected) {
      return;
    }
    if (starOv.generating || starOv.reloading) {
      return;
    }
    starOvRequestPreview();
  }, 700);
}

function starOvRequestPreview() {
  if (starOv.generating || starOv.reloading) {
    return;
  }
  const d = starOvDims();
  if ((d.cols && !d.rows) || (!d.cols && d.rows)) {
    toast("自定义排版要同时填「行」和「列」");
    return;
  }
  starOv.reloading = true;
  starOv.pending = -1;
  starOv.previews = [];
  // 第一次打开：先弹窗占位（遮罩可见），出图后再填；已开弹窗：遮罩盖旧图
  if (!starOv.mask || !starOv.mask.isConnected) {
    starOvOpenMask("⭐ 星标总览图（加载中…）");
  }
  // 放在开窗之后：首次打开时上一句之前 mask 还不存在，那次置灰是空转，
  // 控件会保持可点（好在 starOvLoadPage 有 reloading 拦着，但别依赖这层兜底）
  starOvSetEnabled(false);
  starOvLoading(`正在按「${starOvDimsLabel(d)}」排版第 1 张…`);
  const status = starOv.mask.querySelector("[data-so-status]");
  if (status) {
    status.style.display = "none";
  }
  post({ type: "previewStarOverview", cols: d.cols || 0, rows: d.rows || 0, auto: !!d.auto, labels: starOv.labels });
}

function starOvFrame() {
  if (!starOv.mask || !starOv.mask.isConnected) {
    return;
  }
  const n = Math.max(1, starOv.pageCount);
  const img = starOv.mask.querySelector("[data-so-img]");
  const cap = starOv.mask.querySelector("[data-so-cap]");
  const ctr = starOv.mask.querySelector("[data-so-ctr]");
  const prev = starOv.mask.querySelector("[data-so-prev]");
  const next = starOv.mask.querySelector("[data-so-next]");
  if (ctr) {
    ctr.textContent = `${starOv.idx + 1} / ${n}`;
  }
  if (prev) {
    prev.disabled = starOv.idx === 0;
  }
  if (next) {
    next.disabled = starOv.idx >= n - 1;
  }
  const p = starOv.previews[starOv.idx];
  if (p) {
    starOvUnloading();
    if (img) {
      img.src = p.data;
    }
    if (cap) {
      cap.textContent = p.name;
    }
  } else {
    img.removeAttribute("src");
    if (cap) {
      cap.textContent = "";
    }
    starOvLoadPage(starOv.idx);
  }
}

// 按需渲染某一页：翻页到没出过的页才请求，回来后缓存；陈旧响应按 token 丢弃
function starOvLoadPage(idx) {
  if (starOv.reloading || starOv.generating || starOv.pending === idx) {
    return;
  }
  if (!starOv.mask || !starOv.mask.isConnected) {
    return;
  }
  starOv.pending = idx;
  const token = ++starOv.token;
  starOvLoading(`正在出第 ${idx + 1} 张预览…`);
  const status = starOv.mask.querySelector("[data-so-status]");
  if (status) {
    status.style.display = "none";
  }
  const d = starOvDims();
  post({
    type: "renderStarOverviewPage",
    page: idx,
    cols: d.cols || 0,
    rows: d.rows || 0,
    auto: !!d.auto,
    labels: starOv.labels,
    token,
  });
}

function starOvOnPagePreview(msg) {
  if (starOv.reloading || starOv.generating) {
    return;
  }
  const token = Number(msg.token ?? -1);
  if (token !== starOv.token) {
    return; // 陈旧响应（换排版/标注后翻页的旧图）
  }
  const page = Number(msg.page ?? starOv.pending);
  if (starOv.pending === page) {
    starOv.pending = -1;
  }
  if (msg.error) {
    starOvUnloading();
    const img = starOv.mask.querySelector("[data-so-img]");
    if (img) {
      img.removeAttribute("src");
    }
    const cap = starOv.mask.querySelector("[data-so-cap]");
    if (cap) {
      cap.textContent = `第 ${page + 1} 张渲染失败：${msg.error}（再点「下一张/上一张」可重试）`;
    }
    starOvSetEnabled(true);
    return;
  }
  if (msg.preview) {
    starOv.previews[page] = { name: String(msg.preview.name || ""), data: String(msg.preview.data || "") };
  }
  starOvFrame();
}

function starOvOpenMask(title) {
  closeModal();
  // 每次打开都回到 3×3（不记上次排版）——下拉框、标题在第一次渲染响应回来前就显示 3×3
  starOv.cols = 3;
  starOv.rows = 3;
  starOv.auto = false;
  // 加载保存的标注选项
  try {
    const saved = JSON.parse(state.settings.star_label_options || "{}");
    if (saved.code !== undefined) starOv.labels.code = saved.code;
    if (saved.costPrice !== undefined) starOv.labels.costPrice = saved.costPrice;
    if (saved.salePrice !== undefined) starOv.labels.salePrice = saved.salePrice;
    if (saved.fontSize !== undefined) starOv.labels.fontSize = Number(saved.fontSize) || 0;
  } catch { /* 忽略 */ }
  const L = starOv.labels;
  const mask = showModal(`
    <h3 data-so-title>${title || `⭐ 星标总览图（${starOv.total} 款 · ${starOv.pageCount} 张 · ${starOvDimsLabel(starOv)}）`}</h3>
    <div class="muted" style="margin-bottom:6px">预览未落盘——满意后点「✅ 生成」才写入输出目录。</div>
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;flex-wrap:wrap">
      <span class="muted">每张排版</span>
      <select data-so-grid style="min-width:110px">
        ${STAR_GRID_PRESETS.map(
          ([v, t]) => `<option value="${v}">${t}</option>`,
        ).join("")}
        <option value="custom">自定义…</option>
      </select>
      <span data-so-cust style="display:none;align-items:center;gap:4px" class="muted">
        <input data-so-cr type="number" min="1" max="10" style="width:56px" title="行数" />行
        × <input data-so-cc type="number" min="1" max="10" style="width:56px" title="列数" />列
        <button data-so-cust-go class="mini-btn" title="行/列填好后点这里才重新排版（回车不触发）">🔄 预览</button>
      </span>
    </div>
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:6px;flex-wrap:wrap">
      <span class="muted">图上标注</span>
      <label class="io-chip"><input type="checkbox" data-so-lbl="code" ${L.code ? "checked" : ""} />编号</label>
      <label class="io-chip"><input type="checkbox" data-so-lbl="costPrice" ${L.costPrice ? "checked" : ""} />进价</label>
      <label class="io-chip"><input type="checkbox" data-so-lbl="salePrice" ${L.salePrice ? "checked" : ""} />售价</label>
      <span class="muted" style="margin-left:8px">字号</span>
      <select data-so-fs title="标注文字大小＝占格子边长的百分比；预览与生成相对比例一致（推荐「自动」）">
        ${STAR_FONT_PRESETS.map(
          ([v, t]) => `<option value="${v}">${t}</option>`,
        ).join("")}
      </select>
    </div>
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:6px">
      <button data-so-prev class="mini-btn">‹ 上一张</button>
      <span data-so-ctr style="min-width:44px;text-align:center"></span>
      <button data-so-next class="mini-btn">下一张 ›</button>
    </div>
    <div data-so-status class="muted" style="display:none;margin-bottom:4px"></div>
    <div style="text-align:center">
      <div data-so-imgwrap style="position:relative;display:inline-block;line-height:0">
        <div data-so-loading style="display:none;position:absolute;inset:0;flex-direction:column;align-items:center;justify-content:center;gap:8px;background:rgba(0,0,0,.35);z-index:5;border:1px solid var(--vscode-panel-border);border-radius:4px;min-width:320px;min-height:120px">
          <div class="so-spinner"></div>
          <div data-so-msg class="muted" style="color:#fff"></div>
        </div>
        <img data-so-img style="max-width:min(720px,86vw);max-height:62vh;border:1px solid var(--vscode-panel-border);border-radius:4px" />
      </div>
      <div data-so-cap class="muted" style="margin-top:4px;font-size:12px"></div>
    </div>
    <div data-so-footer style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px">
      <button data-so-close>关闭</button>
      <button data-so-gen class="btn-teal">✅ 生成</button>
    </div>`);
  starOv.mask = mask;
  starOvSyncGrid();
  mask.querySelector("[data-so-grid]").onchange = () => {
    const cust = mask.querySelector("[data-so-cust]");
    if (mask.querySelector("[data-so-grid]").value === "custom") {
      cust.style.display = "inline-flex";
      // 切进自定义：预填当前已确认的行列，但不立即渲染——自定义是「填好点 🔄 预览」的模式
      const cc = mask.querySelector("[data-so-cc]");
      const cr = mask.querySelector("[data-so-cr]");
      cc.value = starOv.cols || 3;
      cr.value = starOv.rows || 3;
    } else {
      cust.style.display = "none";
      // 预设仍是防抖即时渲染，只有自定义要走确认
      starOvScheduleRefresh();
    }
  };
  // 自定义的确认按钮：校验行/列都在 1~10，置草稿标志后走同一套预览流程
  // （回车不触发——用户只要这个按钮）
  mask.querySelector("[data-so-cust-go]").onclick = () => {
    const c = parseInt(mask.querySelector("[data-so-cc]").value || "0", 10);
    const r = parseInt(mask.querySelector("[data-so-cr]").value || "0", 10);
    if (!Number.isFinite(c) || !Number.isFinite(r) || c < 1 || c > 10 || r < 1 || r > 10) {
      toast("自定义排版的「行」和「列」都要填，每格 1~10");
      return;
    }
    starOv._useDraft = true;
    starOvRequestPreview();
  };
  mask.querySelectorAll("[data-so-lbl]").forEach((el) => {
    el.onchange = () => {
      starOv.labels.code = mask.querySelector("[data-so-lbl='code']").checked;
      starOv.labels.costPrice = mask.querySelector("[data-so-lbl='costPrice']").checked;
      starOv.labels.salePrice = mask.querySelector("[data-so-lbl='salePrice']").checked;
      starOvScheduleRefresh();
    };
  });
  const fsSel = mask.querySelector("[data-so-fs]");
  fsSel.value = String(starOv.labels.fontSize || 0);
  if (fsSel.selectedIndex === -1) {
    // 旧版本保存的固定像素值已不适用百分比预设 → 回退自动
    starOv.labels.fontSize = 0;
    fsSel.value = "0";
  }
  fsSel.onchange = () => {
    starOv.labels.fontSize = parseInt(fsSel.value || "0", 10) || 0;
    starOvScheduleRefresh();
  };
  mask.querySelector("[data-so-prev]").onclick = () => {
    if (starOv.generating || starOv.reloading) {
      return;
    }
    starOv.idx = Math.max(0, starOv.idx - 1);
    starOvFrame();
  };
  mask.querySelector("[data-so-next]").onclick = () => {
    if (starOv.generating || starOv.reloading) {
      return;
    }
    starOv.idx = Math.min(starOv.pageCount - 1, starOv.idx + 1);
    starOvFrame();
  };
  mask.querySelector("[data-so-close]").onclick = () => closeModal();
  starOvShowFooter(mask);
  starOvFrame();
}

function showStarOverviewPreview(msg) {
  const previews = Array.isArray(msg.previews) ? msg.previews : [];
  const total = Number(msg.total || 0);
  const pageCount = Math.max(1, Number(msg.pageCount ?? 0));
  // 换排版/标注：作废所有在途翻页响应
  starOv.token++;
  starOv.reloading = false;
  starOv.pending = -1;
  starOv.generating = false;
  starOv.total = total;
  starOv.pageCount = pageCount;
  starOv.cols = Number(msg.cols || 0);
  starOv.rows = Number(msg.rows || 0);
  starOv.auto = !!msg.auto;
  starOv.previews = new Array(pageCount);
  starOv.idx = Math.min(starOv.idx, pageCount - 1);
  if (!starOv.mask || !starOv.mask.isConnected) {
    starOv.idx = 0;
    starOvOpenMask(`⭐ 星标总览图（${total} 款 · ${pageCount} 张 · ${starOvDimsLabel(msg)}）`);
  }
  const h3 = starOv.mask.querySelector("[data-so-title]");
  if (h3) {
    h3.textContent = `⭐ 星标总览图（${total} 款 · ${pageCount} 张 · ${starOvDimsLabel(msg)}）`;
  }
  starOvSyncGrid();
  starOvSetEnabled(total > 0);
  const status = starOv.mask.querySelector("[data-so-status]");
  if (status) {
    status.style.display = "none";
  }
  const img = starOv.mask.querySelector("[data-so-img]");
  const cap = starOv.mask.querySelector("[data-so-cap]");
  starOvUnloading();
  if (total === 0) {
    if (img) {
      img.removeAttribute("src");
    }
    if (cap) {
      cap.textContent = "当前没有星标商品，去商品列表 ⭐ 标记后再来";
    }
    toast("没有星标商品可预览（先去 ⭐ 标记）");
    return;
  }
  if (previews.length === 0) {
    // 第 1 张渲染失败（同排版其余页大概率一样）
    if (img) {
      img.removeAttribute("src");
    }
    if (cap) {
      cap.textContent = "第 1 张预览失败，可调整排版/标注后自动重试";
    }
    return;
  }
  starOv.previews[0] = previews[0];
  starOvFrame();
}

function starOvGenerate() {
  if (starOv.generating || starOv.reloading) {
    return;
  }
  if (!starOv.mask || !starOv.mask.isConnected) {
    return;
  }
  if (starOv.total <= 0) {
    toast("当前没有星标商品，先去商品列表 ⭐ 标记");
    return;
  }
  const d = starOvDims();
  if ((d.cols && !d.rows) || (!d.cols && d.rows)) {
    toast("自定义排版要同时填「行」和「列」");
    return;
  }
  starOv.generating = true;
  const footer = starOv.mask.querySelector("[data-so-footer]");
  footer.innerHTML =
    `<div class="muted" style="align-self:center;margin-right:auto">正在生成…（请选择输出目录）</div>` +
    `<button data-so-close>取消</button>`;
  footer.querySelector("[data-so-close]").onclick = () => closeModal();
  const status = starOv.mask.querySelector("[data-so-status]");
  if (status) {
    status.style.display = "none";
  }
  post({ type: "generateStarOverview", cols: d.cols || 0, rows: d.rows || 0, auto: !!d.auto, labels: starOv.labels });
}

function starOvShowFooter(mask) {
  const footer = mask.querySelector("[data-so-footer]");
  footer.innerHTML =
    `<button data-so-close>关闭</button>` +
    `<button data-so-gen class="btn-teal">✅ 生成</button>`;
  footer.querySelector("[data-so-close]").onclick = () => closeModal();
  footer.querySelector("[data-so-gen]").onclick = starOvGenerate;
}

function onStarOverviewCancelled() {
  starOv.generating = false;
  starOv.reloading = false;
  const noStars = starOv.total <= 0;
  if (starOv.mask && starOv.mask.isConnected) {
    const status = starOv.mask.querySelector("[data-so-status]");
    if (status) {
      status.textContent = noStars
        ? "当前没有星标商品，无法生成"
        : "已取消生成，可再次生成";
      status.style.display = "";
    }
    starOvShowFooter(starOv.mask);
    starOvSetEnabled(!noStars);
  }
}

// 生成进度：服务端每张写消息时回发一条，界面实时显示，避免误以为卡死
function starOvOnProgress(msg) {
  if (!starOv.mask || !starOv.mask.isConnected) {
    return;
  }
  const status = starOv.mask.querySelector("[data-so-status]");
  if (status) {
    const total = Number(msg.total || 0);
    const page = Number(msg.page || 0);
    const name = String(msg.name || "");
    const ok = msg.ok !== false;
    if (!ok) {
      status.textContent = `第 ${page} / ${total} 张生成失败已跳过（${name}）`;
    } else if (page <= 0) {
      status.textContent = total > 0 ? `正在生成…共 ${total} 张` : "正在生成…";
    } else {
      status.textContent = `正在生成第 ${page} / ${total} 张…`;
    }
    status.style.display = "";
  }
  const footer = starOv.mask.querySelector("[data-so-footer]");
  if (footer) {
    const div = footer.querySelector('[style*="align-self:center"]');
    if (div && div.textContent.indexOf("请选择输出目录") !== -1) {
      div.textContent = "正在生成…";
    }
  }
}

function onStarOverviewDone(msg) {
  const dir = String(msg.dir || "");
  const count = Number(msg.count || 0);
  starOv.lastDir = dir;
  if (starOv.mask && starOv.mask.isConnected) {
    starOv.generating = false;
    starOv.reloading = false;
    const footer = starOv.mask.querySelector("[data-so-footer]");
    if (footer) {
      footer.innerHTML =
        `<div class="muted" style="align-self:center;margin-right:auto">已生成 ${count} 张 → ${esc(dir)}</div>` +
        `<button data-so-open title="在系统文件管理器中打开输出目录">📂 打开文件夹</button>` +
        `<button data-so-close class="btn-teal">完成</button>`;
      footer.querySelector("[data-so-open]").onclick = () =>
        post({ type: "openStarOutDir", dir: starOv.lastDir });
      footer.querySelector("[data-so-close]").onclick = () => closeModal();
    }
  } else {
    toast(`已生成 ${count} 张星标总览图 → ${dir}`);
  }
}

// 画册卡片尺寸档位：卡片最小宽度 + 图片（封面）高度，两个一起动才像「放大」。
// 只给宽度不动高度的话卡片会变成一条窄高的竖片，封面被 cover 裁得只剩中间一道。
// 取值只影响本机（走 globalState 的 gallery_size），不动共享库。
const GALLERY_SIZES = {
  s: { w: 170, h: 150, label: "小" },
  m: { w: 205, h: 180, label: "标准" },
  l: { w: 260, h: 230, label: "大" },
  xl: { w: 330, h: 290, label: "特大" },
};
// 默认「大」：比原来那版（205/180）大一圈，但不至于让一屏只放得下两张。
const GALLERY_SIZE_DEFAULT = "l";
function gallerySizeOf(raw) {
  return GALLERY_SIZES[raw] ? raw : GALLERY_SIZE_DEFAULT;
}
/** 把档位写到 #productGalleryView 的 CSS 变量上（.card-grid/.card img 读它，见 fragment.html） */
function applyGallerySize(raw) {
  const view = $("productGalleryView");
  if (!view) {
    return;
  }
  const size = GALLERY_SIZES[gallerySizeOf(raw)];
  view.style.setProperty("--card-w", size.w + "px");
  view.style.setProperty("--card-h", size.h + "px");
}
/** 下拉要跟着当前档位走（首刷、F5 后、别人改了 globalState 都要对齐） */
function syncGallerySizeUI(raw) {
  const sel = $("gallerySize");
  if (sel) {
    sel.value = gallerySizeOf(raw);
  }
}
function saveGallerySize(raw) {
  const key = gallerySizeOf(raw);
  applyGallerySize(key);
  syncGallerySizeUI(key);
  post({ type: "saveSettings", key: "gallery_size", value: key });
}

function renderGallery(list) {
  $("productGalleryView").innerHTML =
    list.length === 0
      ? `<p class="muted">（无商品）</p>`
      : `<div class="card-grid">${list
          .map((p) => {
            const off = p.status === 1;
            const low = lowStock(p);
            const isSet = isSetProduct(p);
            const fields = PRODUCT_FIELDS.filter(
              (f) => f.key !== "purchase_link" && visGallery.has(f.key),
            );
            const lines = fields
              .map((f) => {
                let v = "";
                // 套装的 进价/等级/库存 是派生只读的（见 setCellText），优先于普通逻辑
                const over = setCellText(p, f.key);
                if (over !== null) {
                  v = esc(over);
                } else if (f.key === "grade") {
                  v = esc(displayGrade(p));
                } else if (f.key === "status") {
                  v = "";
                } else if (f.key === "netTotal") {
                  v = qty(p.soldTotal - p.refundTotal);
                } else {
                  v = esc(p[f.key] ?? "");
                }
                if (v === "") {
                  return "";
                }
                if (f.key === "code") {
                  return `<div class="code">${v}</div>`;
                }
                if (f.key === "stockTotal") {
                  return `<div class="${low && !isSet ? "low-stock-tag" : ""}">${f.label}：${v}</div>`;
                }
                if (f.key === "cost_price" || f.key === "sale_price") {
                  // 套装那格已经是「合 ¥xx」这种整句了，别再套一层 ¥
                  return over !== null
                    ? `<div>${f.label}：${v}</div>`
                    : `<div>${f.label}：¥${money(v)}</div>`;
                }
                return `<div>${f.label}：${v}</div>`;
              })
              .filter((x) => x !== "")
              .join("");
            const coverData = state.coverCache[p.code] || "";
            const starred = state.liveStars && state.liveStars.has(p.code);
            // 套装的子编号：**画册里永久显示，不受「字段显示/隐藏」控制**（2026-10-26 老板定）。
            // ⚠️ 它**不放进 PRODUCT_FIELDS** —— 进了就会出现在字段面板里、等于给个"可隐藏"的开关，
            //    跟要求相反。所以这里直接读 setSummaries 的 members，跟 visGallery 无关。
            // ⚠️ 必须放在 card-body **外面**：放里面会被字段列表一起管，而且会插进字段行中间。
            const ss = isSet ? setSummaryOf(p) : null;
            const setCodes =
              ss && Array.isArray(ss.members) && ss.members.length
                ? `<div class="setcodes" title="套装包含：${esc(ss.members.join(" "))}">${ss.members
                    .map(esc)
                    .join(" ")}</div>`
                : "";
            // 点击是**分区**的：图片区（含「暂无图片」占位）→ 大图浮层；卡片其余地方 → 商品详情。
            // 两个 act 各带一份 data-id —— onProductAct 读的是**命中元素**的 dataset.id，
            // 以前整卡就一个 act、id 挂在卡上，现在分家了就得各自带上。
            // 拖入图片 / 右键封面仍认整张卡片（见 COVER_TARGET）。
            const cover = coverData
              ? `<img data-p-act="img" data-id="${p.id}" src="${coverData}" />`
              : `<div class="ph" data-p-act="img" data-id="${p.id}">暂无图片</div>`;
            return `<div class="card ${off ? "off" : ""}" data-p-act="edit" data-id="${p.id}" title="点击打开详情 / 编辑">
                  <button class="star ${starred ? "on" : ""}" data-s-act="toggle" data-code="${esc(p.code)}" data-id="${p.id}" title="${starred ? "取消星标" : "标记星标（直播排品备选同用）"}">${starred ? "★" : "☆"}</button>
                  <span class="card-badge ${off ? "off" : ""}">${off ? "已下架" : p.code}</span>
                  ${isSet ? '<span class="card-setbadge">套</span>' : ""}
                  ${showImageGallery ? cover : ""}
                  <div class="card-body">${lines}</div>
                  ${setCodes}
                </div>`;
          })
          .join("")}</div>`;
}

function stateProduct(code) {
  return state.products.find((p) => p.code === code);
}

// ===== 套装（可整体移除）=====
// 桌面端这套页面跟手机版（src/webview/mobile/）是两份代码，**同一套后端消息**。
// 前缀常量、校验、消息名全在后端 handlers/sets.ts 里，这边只负责显示与转发。

/** 这个商品是不是套装。**只认 kind，不认 T 前缀** —— 改号允许换前缀，认前缀迟早会漏。 */
function isSetProduct(p) {
  return Number(p && p.kind) === 1;
}

/**
 * 套装的合计：{ count, sumCost, sumSale }，键 = 套装编号。
 * 后端随整库下发（productsLoaded.setSummaries）、**现算不落库**，所以子商品一调价这里就是新值。
 * 没有就返回 null（比如后端还没刷过来）。
 */
function setSummaryOf(p) {
  return (p && state.setSummaries && state.setSummaries[p.code]) || null;
}

/**
 * 套装在列表 / 画册里那几格该显示什么 —— 派生值，不落库。返回 null = 按普通商品照常显示。
 *   进价 → 「合 ¥xx」（子商品进价合计）
 *   等级 → 「—」（售价手填，等级不参与算价）
 *   库存 → 「—」（套装不记库存、销量归子商品）
 * ⚠️ 这三格对套装**不给 data-edit**（见列表渲染里那个 frozen）：它们显示的是现算的真相，
 *    让人以为能改、点开一改就把真相覆盖了，那才是真的坑。
 */
function setCellText(p, key) {
  if (!isSetProduct(p)) {
    return null;
  }
  if (key === "cost_price") {
    const ss = setSummaryOf(p);
    return ss ? `合 ¥${money(ss.sumCost)}` : "…";
  }
  if (key === "grade" || key === "stockTotal") {
    return "—";
  }
  return null;
}

/** 这几个键对套装是"派生只读"的，列表里不给 data-edit */
function isSetFrozenCell(p, key) {
  return (
    isSetProduct(p) &&
    (key === "cost_price" || key === "grade" || key === "stockTotal")
  );
}

// ─── 商品详情抽屉（画册「编辑」按钮 / 列表点名称共用）作者：字段改动即存 ───
// 标题**不带序号**：2026-10-11 改。以前是「① 商品档案 / ② 价格与销售 / ③ 状态与辅助」，
// 商家原话"因为是 12345，我感觉看着很头疼"。分区卡片化之后卡片本身就分隔了，序号纯属噪音。
const DRAWER_GROUPS = [
  { title: "商品档案", keys: ["code", "name", "category", "series", "grade"] },
  { title: "价格与销售", keys: ["cost_price", "sale_price", "stockTotal", "soldTotal", "netTotal"] },
  { title: "状态与辅助", keys: ["status", "purchase_link", "remark"] },
];
// 抽屉里可编辑的字段（status 走 setStatus，其余走 saveFieldValue）
const DRAWER_EDITABLE = new Set([...EDITABLE_FIELDS, "status"]);
// ===== 套装（可整体移除）=====
/**
 * 这几个字段对套装是"根本没有的东西"，抽屉里**直接不渲染**：
 *   等级 → 套装不参与按规则算价
 *   进价 → 它是派生值（永远等于子商品进价之和），合计条里已经说了一遍，再挂一行是同一个数说两遍
 *   库存 → 套装不记库存
 *   累计售出 / 累计净售 → 销量归子商品，套装自身没有
 *   购买链接 → 套装是打包卖，没有单件链接
 * 以前它们"露着但显示 — 或 0"：一排 — 既占版面，又让人以为哪里坏了。
 * ⚠️ 只影响**抽屉**。列表 / 画册里那几格仍由 setCellText 显示「合 ¥xx」「—」——
 *    那两个地方是"跟同一列的普通商品并排看"，空格子会让人以为漏了数据。
 */
const DRAWER_SET_HIDE = new Set([
  "grade",
  "cost_price",
  "stockTotal",
  "soldTotal",
  "netTotal",
  "purchase_link",
]);

function drawerHideField(p, key) {
  return isSetProduct(p) && DRAWER_SET_HIDE.has(key);
}

let drawerPid = 0;
let drawerKeyHandler = null;

function fieldLabel(key) {
  const f = PRODUCT_FIELDS.find((x) => x.key === key);
  return f ? f.label : key;
}

function openProductDrawer(product) {
  if (!product) {
    return;
  }
  // 跟筛选抽屉互斥：两个都是右侧 440px，叠一起就是"抽屉套抽屉"
  closeFilterDrawer();
  drawerPid = product.id;
  // ===== 套装（可整体移除）=====
  // 打开套装抽屉时单独问一次子商品清单（合计也从它现算）；普通商品问"它属于哪些套装"。
  // 两个都先清空：免得把上一个商品留下的清单 / 归属画到这一个上（挨着看的时候最明显）。
  state.drawerSet = null;
  state.drawerSetsOf = [];
  if (isSetProduct(product)) {
    post({ type: "setMembers", code: product.code });
  } else {
    post({ type: "setOfCode", code: product.code });
  }
  const mask = $("drawerBackdrop");
  const box = $("productDrawer");
  if (mask) {
    mask.style.display = "";
  }
  if (box) {
    box.style.display = "";
  }
  if (!drawerKeyHandler) {
    drawerKeyHandler = (e) => {
      if (e.key !== "Escape" || !drawerPid) {
        return;
      }
      // 有模态框/大图灯箱时，先让它们各自处理 Esc，不连带关掉抽屉
      if (document.getElementById("dynModalMask") || document.getElementById("lbBox")) {
        return;
      }
      closeProductDrawer();
    };
    document.addEventListener("keydown", drawerKeyHandler);
  }
  renderProductDrawer();
}

function closeProductDrawer() {
  drawerPid = 0;
  const mask = $("drawerBackdrop");
  const box = $("productDrawer");
  if (mask) {
    mask.style.display = "none";
  }
  if (box) {
    box.style.display = "none";
    box.innerHTML = "";
  }
}

/**
 * 封面被作废（删图/清空夹/换图）时，若详情抽屉正开着这个商品，抽屉里的封面跟着重画一次。
 * 图片操作不再整库重推（列表行已由 coverInvalidated→patchCoverRow 更新），所以抽屉这条
 * 唯一的刷新途径就是这里；否则它会停在一张已经被删掉的旧图上。
 */
function refreshDrawerCover(code) {
  if (!drawerPid || !code) {
    return;
  }
  const p = state.products.find((x) => x.id === drawerPid);
  if (!p || p.code !== code) {
    return;
  }
  renderProductDrawer();
}

function drawerFieldValue(p, key) {
  switch (key) {
    case "grade":
      return esc(displayGrade(p));
    case "cost_price":
    case "sale_price":
      return `¥${money(p[key])}`;
    case "stockTotal":
      return qty(p.stockTotal || 0);
    case "soldTotal":
      return qty(p.soldTotal || 0);
    case "netTotal":
      return qty(p.soldTotal - p.refundTotal);
    case "purchase_link":
      return p.purchase_link
        ? `<a href="${esc(p.purchase_link)}" target="_blank">打开</a>`
        : "";
    case "status":
      return `<span class="badge ${p.status === 1 ? "badge-off" : "badge-on"}">${p.status === 1 ? "已下架" : "在售"}</span>`;
    default:
      return esc(p[key] ?? "");
  }
}

function drawerControl(p, key) {
  if (key === "grade") {
    return `<select class="d-field" data-d-f="grade" data-id="${p.id}">
      <option value="0" ${p.price_manual === 1 ? "selected" : ""}>自定义（不按公式自动算）</option>
      ${state.rules
        .map(
          (r) =>
            `<option value="${r.grade}" ${p.price_manual !== 1 && r.grade === p.grade ? "selected" : ""}>${esc(gradeLabel(r.grade))}</option>`,
        )
        .join("")}
    </select>`;
  }
  if (key === "status") {
    return `<select class="d-field" data-d-f="status" data-id="${p.id}">
      <option value="0" ${p.status === 0 ? "selected" : ""}>在售</option>
      <option value="1" ${p.status === 1 ? "selected" : ""}>已下架</option>
    </select>`;
  }
  if (key === "cost_price" || key === "sale_price") {
    return `<input class="d-field" data-d-f="${key}" data-id="${p.id}" type="text" inputmode="decimal" value="${esc(String(p[key] ?? ""))}" />`;
  }
  if (key === "stockTotal") {
    return `<input class="d-field" data-d-f="stockTotal" data-id="${p.id}" type="number" min="0" step="1" value="${p.stockTotal || 0}" />`;
  }
  if (key === "remark") {
    return `<textarea class="d-field" data-d-f="remark" data-id="${p.id}" rows="2" spellcheck="false">${esc(p.remark || "")}</textarea>`;
  }
  const attrs =
    key === "category"
      ? ` list="shopCatList" maxlength="50"`
      : key === "name"
        ? ` maxlength="100"`
        : key === "series"
          ? ` maxlength="50"`
          : key === "purchase_link"
            ? ` maxlength="500"`
            : "";
  return `<input class="d-field" data-d-f="${key}" data-id="${p.id}"${attrs} value="${esc(String(p[key] ?? ""))}" />`;
}

// ===== 套装（可整体移除）===== 抽屉里那两块：合计区 + 子商品清单。

/**
 * 抽屉里这个套装的成员清单；null = 还没回来（读取中）、或抽屉里这个根本不是套装。
 * 为什么清单不跟整库一起下发：那是"每个套装各一份"的逐行明细，几百个套装全算一遍纯属白烧，
 * 只有真打开的那一个才值得单独问一次（见 openProductDrawer）。
 */
function drawerSetItems(p) {
  const ds = state.drawerSet;
  return ds && ds.code === p.code ? ds.items || [] : null;
}

/** 整库刷新时顺手把抽屉里那个套装的清单再要一遍（子商品可能刚被别人改过价，现算的合计得跟着新） */
function refreshDrawerSet() {
  if (!drawerPid) {
    return;
  }
  const p = state.products.find((x) => x.id === drawerPid);
  if (p && isSetProduct(p)) {
    post({ type: "setMembers", code: p.code });
  }
}

/**
 * 合计区那三个数。**从刚拿到的那份清单现算**（不去读 setSummaries）——
 * 这样它跟正上方那几行子商品永远是同一时刻的数，不会出现"行是新的、合计是上一轮的"。
 * 差额只在两边都有数的时候说：否则「比合计 ¥0.00」会被当成结论。
 *   比合计 = 本套装售价 − 子商品合计售价；负数是让利（绿）、正数是比拆开买还贵（红）。
 */
function setSumHtml(p) {
  const items = drawerSetItems(p);
  let sumCost = 0;
  let sumSale = 0;
  if (items) {
    for (const it of items) {
      sumCost += Number(it.cost_price || 0);
      sumSale += Number(it.sale_price || 0);
    }
    sumCost = Math.round(sumCost * 100) / 100;
    sumSale = Math.round(sumSale * 100) / 100;
  }
  const cell = (k, v, cls) =>
    `<div class="dss-cell"><div class="dss-k">${k}</div><div class="dss-v${cls ? " " + cls : ""}">${v}</div></div>`;
  let diff = "";
  const sale = Number(p.sale_price || 0);
  if (items && sale > 0 && sumSale > 0) {
    const d = Math.round((sale - sumSale) * 100) / 100;
    if (d === 0) {
      diff = cell("比合计", "同价");
    } else if (d < 0) {
      diff = cell("比合计", `− ¥${money(-d)}`, "dss-good");
    } else {
      diff = cell("比合计", `+ ¥${money(d)}`, "dss-bad");
    }
  }
  return (
    `<div class="d-set-sum">` +
    cell("合计进价", items ? `¥${money(sumCost)}` : "…") +
    cell("合计售价", items ? `¥${money(sumSale)}` : "…") +
    diff +
    `</div>`
  );
}

/**
 * 子商品清单 + 添加框。行上**不配常驻「移出」按钮**（2026-10-11 定）：
 * 一排小按钮太吵，桌面端的做法是**行上右键 →「从套装移出」**（见 openSetRowMenu）。
 * 行上**能点的地方只有编号**（`data-open-child`）→ 把抽屉切到那个商品；
 * 点整行跳走在手机版那轮就被否掉了，别在这里破例。
 */
function setMemberHtml(p) {
  const items = drawerSetItems(p);
  if (items === null) {
    return `<div class="d-set"><p class="muted">子商品读取中…</p></div>`;
  }
  const rows = items.length
    ? items
        .map(
          (it) =>
            `<div class="d-set-row" data-set-child="${esc(it.code)}" title="点编号打开这个商品 · 右键可从套装移出">` +
            `<span class="d-set-code" data-open-child="${esc(it.code)}" title="打开 ${esc(it.code)}">${esc(it.code)}</span>` +
            `<span class="d-set-name">${esc(it.name || "")}</span>` +
            `<span class="d-set-price">进 ¥${money(it.cost_price)} / 售 ¥${money(it.sale_price)}</span>` +
            `</div>`,
        )
        .join("")
    : `<p class="muted">还没加子商品 —— 在下面填个子商品编号，回车加进来。</p>`;
  return (
    `<div class="d-set">` +
    `<div class="d-set-head">` +
    // 只写"N 件"：上面那行分区标题已经叫「子商品」了，再说一遍是废话
    `<span class="d-set-cnt">${items.length} 件</span>` +
    (items.length ? `<span class="muted">右键某行可移出</span>` : "") +
    `</div>` +
    `<div class="d-set-rows">${rows}</div>` +
    `<div class="d-set-add">` +
    `<input id="dSetAdd" type="text" spellcheck="false" placeholder="子商品编号，回车添加" />` +
    `<button class="mini-btn" id="dSetAddBtn" type="button">＋ 添加</button>` +
    `</div>` +
    `</div>`
  );
}

/** 套装那块的接线：添加框 + 每行右键「从套装移出」+ 编号单击切过去 */
function bindDrawerSet(box, p) {
  const add = box.querySelector("#dSetAdd");
  const btn = box.querySelector("#dSetAddBtn");
  const addMember = () => {
    const childCode = (add ? add.value : "").trim();
    if (!childCode) {
      toast("先填子商品编号", true);
      return;
    }
    if (add) {
      add.value = "";
    }
    // 校验全在后端（存在 / 不是套装 / 不是自己 / 不重复），失败会写日志并弹出来
    post({ type: "setAddMember", code: p.code, childCode });
  };
  if (btn) {
    btn.onclick = addMember;
  }
  if (add) {
    add.onkeydown = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        addMember();
      }
    };
  }
  box.querySelectorAll(".d-set-row").forEach((row) => {
    row.oncontextmenu = (e) => openSetRowMenu(e, p, row.dataset.setChild);
  });
  // 点**编号**把抽屉切到那个子商品。没有"返回"按钮（商家定的 B 方案）——
  // 不过子商品自己的抽屉底下有「属于」那一行，点它就能回到这个套装，所以不是死路。
  box.querySelectorAll("[data-open-child]").forEach((el) => {
    el.onclick = () => {
      const target = state.products.find((x) => x.code === el.dataset.openChild);
      if (target) {
        openProductDrawer(target);
      } else {
        // 理论上到不了这（清单里的行都来自库里）；真到了也别静默 —— 点了没反应最难受
        toast(`找不到商品 ${el.dataset.openChild}`, true);
      }
    };
  });
}

/**
 * 子商品行右键菜单。整套只有一项「从套装移出」——
 * 移出会改数据（虽然只删关联、不删商品），所以照手机版一样先确认一次。
 * 关菜单那套（点别处 / Esc）直接复用列表右键用的 closeCtxMenu，不另起一套。
 */
function openSetRowMenu(e, p, childCode) {
  if (!childCode) {
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  closeCtxMenu();
  const menu = document.createElement("div");
  menu.id = "ctxMenu";
  menu.style.cssText =
    "position:fixed;z-index:70;background:var(--vscode-editor-background);border:1px solid var(--vscode-panel-border);border-radius:4px;padding:4px 0;min-width:150px;box-shadow:0 2px 8px rgba(0,0,0,.3)";
  menu.innerHTML = `<div class="ctx-item ctx-danger" data-set-act="rm">从套装移出 ${esc(childCode)}</div>`;
  menu.style.left = Math.min(e.clientX, window.innerWidth - 170) + "px";
  menu.style.top = Math.min(e.clientY, window.innerHeight - 40) + "px";
  document.body.appendChild(menu);
  menu.querySelector('[data-set-act="rm"]').onclick = () => {
    closeCtxMenu();
    confirmBox(
      `把 ${childCode} 从 ${p.code} 移出？\n（只是不再属于这个套装，商品本身不会被删）`,
    ).then((ok) => {
      if (ok) {
        post({ type: "setRemoveMember", code: p.code, childCode });
      }
    });
  };
  setTimeout(() => {
    window.addEventListener("mousedown", onCtxMenuDown);
    window.addEventListener("keydown", onCtxMenuKey);
  }, 0);
}

/**
 * 子商品这边的抽屉顶部：**它属于哪些套装**。
 * 手机版详情页顶部早就有这一行，桌面端一直漏着（2026-10-11 才补）。
 * 没有就返回空串 —— 露一个空标题比不露更怪。编号可点，点了抽屉直接切过去。
 */
function drawerSetsOfHtml(p) {
  if (isSetProduct(p)) {
    return "";
  }
  const sets = state.drawerSetsOf || [];
  if (!sets.length) {
    return "";
  }
  return (
    `<div class="d-sets-of"><span>属于</span>` +
    sets
      .map((c) => `<button type="button" data-goto-set="${esc(c)}">${esc(c)}</button>`)
      .join("") +
    `</div>`
  );
}

/** 「属于」里那些编号的点击：把抽屉**切到那个套装**，不用先回列表里找它 */
function bindDrawerSetsOf(box) {
  box.querySelectorAll("[data-goto-set]").forEach((el) => {
    el.onclick = () => {
      const target = state.products.find((x) => x.code === el.dataset.gotoSet);
      if (target) {
        openProductDrawer(target);
      }
    };
  });
}

function renderProductDrawer() {
  const box = $("productDrawer");
  if (!box || !drawerPid) {
    return;
  }
  const p = state.products.find((x) => x.id === drawerPid);
  if (!p) {
    closeProductDrawer();
    return;
  }
  // 重绘前记住焦点字段，重绘后恢复：避免「改一个存一个」数据回推时抢走焦点
  const active = document.activeElement;
  const activeKey =
    active && box.contains(active) ? active.dataset.dF || null : null;
  // 套装的添加框不是 .d-field，单独记一下它的值和焦点：setMembers 回包会整块重画抽屉，
  // 正在输子商品编号时不能被冲掉（跟下面恢复焦点同一条理由）。
  const addEl = box.querySelector("#dSetAdd");
  const addVal = addEl ? addEl.value : "";
  const addFocus = addEl && active === addEl;
  const off = p.status === 1;
  const isSet = isSetProduct(p);
  // 套装先**去掉根本没有的字段**再画（见 DRAWER_SET_HIDE）——
  // 所以这里不再需要"派生只读"那条分支：该显示的要么能改，要么是纯文本，
  // 没有"露着但不能改、还显示 —"这种半吊子格了。
  const groups = DRAWER_GROUPS.map(
    (g) =>
      `<div class="d-group-title">${g.title}</div><div class="d-form">` +
      g.keys
        .filter((k) => !drawerHideField(p, k))
        .map((k) =>
          DRAWER_EDITABLE.has(k)
            ? `<label>${fieldLabel(k)}</label>${drawerControl(p, k)}`
            : `<label>${fieldLabel(k)}</label><div class="d-f-val">${drawerFieldValue(p, k)}</div>`,
        )
        .join("") +
      `</div>`,
  ).join("");
  // 子商品清单垫在最后：「这一套由什么组成」是附录性质的信息，
  // 混进 商品档案/价格/状态 里会把那三段切断。
  const setBlock = isSet
    ? `<div class="d-group-title">子商品</div>${setMemberHtml(p)}`
    : "";
  box.innerHTML = `
    <div class="d-head">
      <div class="d-head-main">
        <div class="d-title"><b>${esc(p.code)}</b>${isSet ? '<span class="badge badge-set">套</span>' : ""}<span class="d-name">${esc(p.name)}</span></div>
        <div class="d-price-line">
          <span class="d-price-hint">售价</span>
          <span class="d-price">¥${money(p.sale_price)}</span>
          ${isSet ? "" : `<span class="d-grade">${esc(displayGrade(p))}</span>`}
          <span class="badge ${off ? "badge-off" : "badge-on"} d-status">${off ? "已下架" : "在售"}</span>
        </div>
        ${isSet ? setSumHtml(p) : ""}
      </div>
      <button class="d-close" data-d-act="close" title="关闭（Esc）">✕</button>
    </div>
    <div class="d-body">
      ${drawerSetsOfHtml(p)}${groups}${setBlock}
    </div>
    <div class="d-foot">
      <button class="mini-btn" id="drawerUndoBtn" ${state.canUndo ? "" : "disabled"} title="撤销上一步修改">↩ 撤销</button>
      <button class="mini-btn" id="drawerRedoBtn" ${state.canRedo ? "" : "disabled"} title="重做上一步">↪ 重做</button>
      <span class="d-fill"></span>
      <button class="mini-btn" data-d-act="stockin" title="补货入库">📦 补货</button>
      <button class="mini-btn btn-danger" data-d-act="del" title="删除(含记录)">🗑 删除</button>
    </div>`;
  box.querySelectorAll("[data-d-act]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      onDrawerAct(e, p);
    });
  });
  const undo = $("drawerUndoBtn");
  const redo = $("drawerRedoBtn");
  if (undo) {
    undo.onclick = () => post({ type: "undoRequest" });
  }
  if (redo) {
    redo.onclick = () => post({ type: "redoRequest" });
  }
  bindDrawerFields(box, p);
  if (isSet) {
    bindDrawerSet(box, p);
  } else {
    bindDrawerSetsOf(box);
  }
  if (activeKey) {
    const again = box.querySelector(`.d-field[data-d-f="${activeKey}"]`);
    if (again) {
      again.focus();
      if (again.setSelectionRange && typeof again.value === "string") {
        try {
          again.setSelectionRange(again.value.length, again.value.length);
        } catch {
          /* number 输入不支持 setSelectionRange，忽略 */
        }
      }
    }
  }
  if (isSet) {
    const add2 = box.querySelector("#dSetAdd");
    if (add2) {
      add2.value = addVal;
      if (addFocus) {
        add2.focus();
      }
    }
  }
}

function bindDrawerFields(box, p) {
  box.querySelectorAll(".d-field").forEach((el) => {
    const key = el.dataset.dF;
    const commit = () => commitDrawerField(p.id, key, el.value);
    if (el.tagName === "SELECT") {
      el.onchange = commit;
      return;
    }
    el.onblur = commit;
    el.onkeydown = (e) => {
      if (e.key === "Enter" && el.tagName !== "TEXTAREA") {
        e.preventDefault();
        el.blur();
      }
    };
  });
}

function commitDrawerField(pid, field, raw) {
  if (field === "status") {
    post({ type: "setStatus", id: pid, status: Number(raw) === 1 ? 1 : 0 });
    return;
  }
  if (saveFieldValue(pid, field, raw) === false) {
    // 校验失败：重绘回显原值
    renderProductDrawer();
  }
}

function onDrawerAct(e, p) {
  const el = e.target.closest("[data-d-act]");
  if (!el) {
    return;
  }
  const act = el.dataset.dAct;
  if (act === "close") {
    closeProductDrawer();
  } else if (act === "stockin") {
    openStockIn(p);
  } else if (act === "del") {
    confirmBox(
      `确认删除 ${p.code} ${p.name}？\n将同时删除它的销售记录和入库记录，且不可恢复！`,
    ).then((ok) => {
      if (ok) {
        post({ type: "deleteProduct", id: p.id });
      }
    });
  }
}

function openInlineEditor(td) {
  const pid = Number(td.dataset.pid);
  const field = td.dataset.f;
  const orig = td.innerHTML;
  td.dataset.orig = orig;
  const product = state.products.find((x) => x.id === pid);
  if (!product) {
    return;
  }
  let editor;
  let done = false;
  const finish = (commit) => {
    if (done) {
      return;
    }
    done = true;
    if (commit) {
      const r = saveFieldValue(pid, field, editor.value);
      if (r === false) {
        td.innerHTML = td.dataset.orig;
        return;
      }
      if (r === "truncated") {
        return;
      }
    }
    td.innerHTML = td.dataset.orig;
    delete td.dataset.orig;
  };
  if (field === "grade") {
    editor = document.createElement("select");
    editor.innerHTML =
      `<option value="0" ${product.price_manual === 1 ? "selected" : ""}>自定义（不按公式自动算）</option>` +
      state.rules
        .map(
          (r) =>
            `<option value="${r.grade}" ${product.price_manual !== 1 && r.grade === product.grade ? "selected" : ""}>${esc(gradeLabel(r.grade))}</option>`,
        )
        .join("");
    editor.onchange = () => finish(true);
  } else if (field === "cost_price" || field === "sale_price") {
    editor = document.createElement("input");
    editor.type = "text";
    editor.inputMode = "decimal";
    editor.min = "0";
    editor.value = product[field];
  } else if (field === "stockTotal") {
    editor = document.createElement("input");
    editor.type = "number";
    editor.min = "0";
    editor.step = "1";
    editor.value = product.stockTotal || 0;
  } else {
    if (field === "category") {
      editor = document.createElement("input");
      editor.setAttribute("list", "shopCatList");
    } else {
      editor = document.createElement("textarea");
      editor.setAttribute("rows", "1");
      editor.spellcheck = false;
    }
    editor.value = cellValue(product, field);
  }
  editor.style.cssText =
    "width:100%;min-width:70px;box-sizing:border-box;padding:2px 5px";
  const isTextarea = editor.tagName === "TEXTAREA";
  if (isTextarea) {
    editor.style.resize = "vertical";
    editor.style.maxHeight = "160px";
    editor.style.overflow = "auto";
    editor.style.lineHeight = "1.4";
  }
  const autosize = () => {
    editor.style.height = "auto";
    editor.style.height = Math.min(160, editor.scrollHeight) + "px";
  };
  td.innerHTML = "";
  td.appendChild(editor);
  editor.onblur = () => finish(true);
  editor.onkeydown = (e) => {
    if (e.key === "Enter") {
      if (isTextarea && e.shiftKey) {
        return;
      }
      e.preventDefault();
      finish(true);
    } else if (e.key === "Escape") {
      finish(false);
    }
    e.stopPropagation();
  };
  if (isTextarea) {
    editor.oninput = autosize;
    autosize();
  }
  setTimeout(() => {
    if (Array.isArray(editor) ? false : editor.focus) {
      editor.focus();
      if (editor.select) {
        editor.select();
      }
    }
  }, 0);
}

function populateFilters() {
  const trendAll = state.products.map((p) => `${p.id}|${p.code}|${p.name}`);
  const sig = JSON.stringify(trendAll);
  if (sig === filtersSig) {
    return;
  }
  filtersSig = sig;
  const trendSel = $("trendProduct");
  const curP = trendSel.value;
  trendSel.innerHTML =
    `<option value="">全部商品（按月）</option>` +
    state.products
      .map(
        (p) => `<option value="${p.id}">${esc(p.code)} ${esc(p.name)}</option>`,
      )
      .join("");
  trendSel.value = curP;
  fillCatList();
}

function openNewProduct() {
  // 规则表空的时候不要凭空造一个「等级1」出来：那只是下拉里看着有，
  // 一点保存后端又 ensureRule 出一条 cost*1.5 的规则，等于凭空多了一档。
  // 没有规则就只留「自定义」一个选项。
  const gradeOptions = state.rules
    .map((r) => `<option value="${r.grade}">${esc(gradeLabel(r.grade))}</option>`)
    .join("");
  const mask = showModal(`
        <h3 id="npTitle">＋ 新建商品</h3>
        <div class="form-grid">
          <label>类型</label><div class="np-kind"><button type="button" id="npKindNormal" class="on">普通商品</button><button type="button" id="npKindSet">套装</button></div>
          <label>编号 *</label><div><input id="npCode" placeholder="如 A001 / L007，1 个字母 + 数字，自动补零到 3 位" /><span id="npCodeHint" class="muted" style="display:block;font-size:11px;margin-top:2px"></span></div>
          <label>名称</label><input id="npName" maxlength="100" placeholder="如：铜合金锆石手链 四叶花" />
          <label>品类</label><input id="npCategory" list="shopCatList" maxlength="50" placeholder="手链 / 项链 / 耳环 / 戒指 / 手镯…可自定义" />
          <label>系列</label><input id="npSeries" maxlength="50" placeholder="A类 / B类 / C类…（平台链接系列，可空）" />
          <label class="npSetShow" style="display:none">子编号</label>
          <div class="npSetShow" style="display:none">
            <input id="npSetAdd" spellcheck="false" placeholder="子商品编号，回车或点添加（必须是库里已有的普通商品）" />
            <button id="npSetAddBtn" type="button">＋ 添加</button>
            <div id="npSetTags" class="np-set-tags"></div>
            <span id="npSetHint" class="muted" style="display:none;font-size:11px;margin-top:2px"></span>
          </div>
          <label class="npSetHide">等级</label><select id="npGrade" class="npSetHide"><option value="0">自定义（售价手动定）</option>${gradeOptions}</select>
          <label class="npSetHide">进价 ¥</label><input id="npCost" class="npSetHide" type="number" min="0" step="0.01" value="0" />
          <label>售价 ¥</label><input id="npSale" type="number" min="0" step="0.01" placeholder="可留空，之后再填" />
          <label class="npSetHide"></label><span class="computed npSetHide" id="npPreview">售价将自动计算</span>
          <label class="npSetHide">期初库存</label><input id="npStock" class="npSetHide" type="number" min="0" step="1" value="0" />
          <label>采购链接</label><input id="npLink" maxlength="500" placeholder="下次进货去这里" />
          <label>备注</label><input id="npRemark" maxlength="200" />
          <label>图片</label>
          <div class="np-img-zone">
            <button id="npImgPick" type="button">📷 选图片（可多选）</button>
            <input id="npImgFile" type="file" accept="image/*" multiple hidden />
            <div id="npImgStrip" class="np-img-strip"></div>
            <div class="np-img-hint">也可以把图片直接拖进这个框，或按 Ctrl+V 粘贴</div>
          </div>
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px">
          <button id="npCancel">取消</button>
          <button id="npSave" class="btn-teal">保存</button>
        </div>`);
  const upd = () => {
    const cost = Number($("npCost").value || 0);
    const grade = Number($("npGrade").value);
    const rule = state.rules.find((r) => r.grade === grade);
    const manual = Number($("npSale").value || 0);
    $("npPreview").textContent =
      manual > 0
        ? `手动售价 ¥${money(manual)}`
        : grade === 0
          ? `自定义：售价先留空，之后在列表里补填`
          : `将按规则自动算：进价 ¥${money(cost)} → ¥${money(calcPrice(cost, rule))}`;
  };
  $("npGrade").onchange = upd;
  $("npCost").oninput = upd;
  $("npSale").oninput = upd;
  upd();
  $("npCode").value = nextAvailableCode(activeCodePrefix()) || "";
  $("npCode").oninput = () => {
    const el = $("npCodeHint");
    if (!el) {
      return;
    }
    const v = String($("npCode").value || "").trim();
    const mm = v.match(/^([A-Za-z])/);
    const prefix = mm ? mm[1].toUpperCase() : activeCodePrefix();
    const next = nextAvailableCode(prefix);
    el.textContent = `前缀 ${prefix} · 当前最小未用：${next || "已用完（9999 满，请换一个前缀）"}`;
  };
  $("npCode").oninput();
  // ===== 套装（可整体移除）===== 顶部的「普通商品 / 套装」类型开关
  // 编号与类型**当场对齐**：切套装 → 自动换成 T 段空号；切回普通 → T 开头的号会被换掉
  // （T 是套装专用）。不这么做，后端 addProduct 的「前缀 ↔ kind」校验会直接拒掉新建 ——
  // 那道校验存在的意义就是让这两种身份永远不打架。
  // 套装落库的形态由后端定死：grade=0 / cost_price=0 / price_manual=1 / 不写期初入库。
  let npKind = 0;
  // ===== 套装（可整体移除）===== 新建套装当场填子编号（2026-10-26 重写版）。
  // 本地先验一道（编号库里没有/是套装/是自己就不让加），发后端 childCodes 再验一遍。
  let npSetChildren = [];
  const setHint = (msg) => {
    const el = $("npSetHint");
    if (el) {
      el.textContent = msg || "";
      el.style.display = msg ? "inline-block" : "none";
    }
  };
  const renderNpSetTags = () => {
    const box = $("npSetTags");
    if (!box) {
      return;
    }
    box.innerHTML = npSetChildren
      .map(
        (c, i) =>
          `<span class="np-set-tag">${esc(c)}<button type="button" class="np-set-tag-x" data-npset-x="${i}" title="移除">✕</button></span>`,
      )
      .join("");
  };
  const resetNpSetChildren = () => {
    npSetChildren = [];
    renderNpSetTags();
    setHint("");
    const inp = $("npSetAdd");
    if (inp) {
      inp.value = "";
    }
  };
  const addNpSetChild = () => {
    const inp = $("npSetAdd");
    const raw = String(inp.value || "").trim();
    if (!raw) {
      return;
    }
    const c = canonicalCode(raw, activeCodePrefix());
    if (!c) {
      setHint(`「${raw}」编号格式不对`);
      return;
    }
    if (c === codeText()) {
      setHint("不能把套装自己加进来");
      return;
    }
    const p = stateProduct(c);
    if (!p) {
      setHint(`${c} 不在库里，先建普通商品再组套装`);
      return;
    }
    if (isSetProduct(p)) {
      setHint(`${c} 本身是套装，套装不能套套装`);
      return;
    }
    if (npSetChildren.includes(c)) {
      setHint(`${c} 已经加过了`);
      return;
    }
    npSetChildren.push(c);
    inp.value = "";
    setHint("");
    renderNpSetTags();
    inp.focus();
  };
  // 编号框的当前值（addNpSetChild 判「是不是自己」用）
  const codeText = () => canonicalCode(String($("npCode").value || "").trim(), activeCodePrefix()) || "";
  // ===== 新建弹窗选图片（2026-10-26）：先排队预览，建成后再传 =====
  // 图片挂编号目录下，新建时编号还没落库只能先排队；建成 toast 对上号才发 receiveImageData。
  let npImgFiles = [];
  const renderNpImgStrip = () => {
    const box = $("npImgStrip");
    if (!box) {
      return;
    }
    box.innerHTML = npImgFiles
      .map(
        (f, i) =>
          `<span class="np-img-th"><img src="${esc(f.url)}" alt="" /><button type="button" data-npimg-x="${i}" title="移除">✕</button></span>`,
      )
      .join("");
  };
  const clearNpImgFiles = () => {
    npImgFiles.forEach((s) => URL.revokeObjectURL(s.url));
    npImgFiles = [];
    renderNpImgStrip();
  };
  const applyKind = () => {
    const isSet = npKind === 1;
    mask.querySelectorAll(".npSetHide").forEach((el) => {
      el.style.display = isSet ? "none" : "";
    });
    // 与 .npSetHide 相反的那批（子编号块）：只在套装形态露出来
    mask.querySelectorAll(".npSetShow").forEach((el) => {
      el.style.display = isSet ? "" : "none";
    });
    // 切回普通商品时收掉没保存的子编号和排队图（残留着会把旧数/旧图发出去）
    if (!isSet) {
      resetNpSetChildren();
      clearNpImgFiles();
    }
    $("npKindNormal").classList.toggle("on", !isSet);
    $("npKindSet").classList.toggle("on", isSet);
    const title = $("npTitle");
    if (title) {
      title.textContent = isSet ? "＋ 新建套装" : "＋ 新建商品";
    }
    const codeEl = $("npCode");
    const looksSet = /^T/i.test(String(codeEl.value || "").trim());
    if (isSet && !looksSet) {
      codeEl.value = nextAvailableCode("T") || "";
    } else if (!isSet && looksSet) {
      codeEl.value = nextAvailableCode(activeCodePrefix()) || "";
    }
    codeEl.oninput(); // 重算「前缀 X · 当前最小未用」那行提示
  };
  // ===== 套装（可整体移除）===== 子编号块接线：按钮/回车都加，✕ 删
  $("npSetAddBtn").onclick = addNpSetChild;
  $("npSetAdd").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      addNpSetChild();
    }
  });
  $("npSetTags").addEventListener("click", (e) => {
    const x = e.target.closest("[data-npset-x]");
    if (!x) {
      return;
    }
    const i = Number(x.dataset.npsetX);
    if (i >= 0 && i < npSetChildren.length) {
      npSetChildren.splice(i, 1);
      renderNpSetTags();
    }
  });
  // ===== 新建弹窗选图片接线 =====
  $("npImgPick").onclick = () => $("npImgFile").click();
  $("npImgFile").onchange = (e) => {
    for (const f of Array.from(e.target.files || [])) {
      npImgFiles.push({ file: f, url: URL.createObjectURL(f) });
    }
    e.target.value = ""; // 同一个文件还能再选一次（value 不清 onchange 不触发）
    renderNpImgStrip();
  };
  $("npImgStrip").addEventListener("click", (e) => {
    const x = e.target.closest("[data-npimg-x]");
    if (!x) {
      return;
    }
    const i = Number(x.dataset.npimgX);
    if (i >= 0 && i < npImgFiles.length) {
      URL.revokeObjectURL(npImgFiles[i].url);
      npImgFiles.splice(i, 1);
      renderNpImgStrip();
    }
  });
  // ===== 拖拽 / 粘贴进弹窗（2026-10-26 老板要求，跟列表同一手感）=====
  // 拖：挂在弹窗图片区那个容器上，弹窗一关元素就没，不用清理；
  // 粘贴：document 捕获 + 门禁（#npImgStrip 不在了=弹窗已关，直接放行给别处）。
  // 只认剪贴板/拖拽里的**图片文件**：往编号框里 Ctrl+V 纯文本照常工作。
  const npDropZone = $("npImgPick").closest("div");
  npDropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    npDropZone.classList.add("img-drop-hover");
  });
  npDropZone.addEventListener("dragleave", () => {
    npDropZone.classList.remove("img-drop-hover");
  });
  npDropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    e.stopPropagation();
    npDropZone.classList.remove("img-drop-hover");
    const files = collectFiles(e.dataTransfer);
    for (const f of files) {
      npImgFiles.push({ file: f, url: URL.createObjectURL(f) });
    }
    if (files.length) {
      renderNpImgStrip();
    }
  });
  // 粘贴监听必须每次先卸旧的再挂新的：openNewProduct 每次开都跑一遍，
  // 不卸会叠 N 个（旧弹窗的闭包还活着，会重复 toast / 往死数组里塞图）。
  if (window.__npPasteHandler) {
    document.removeEventListener("paste", window.__npPasteHandler, true);
  }
  const npPasteHandler = (e) => {
    if (!document.getElementById("npImgStrip")) {
      return; // 弹窗已关
    }
    const files = collectFiles(e.clipboardData);
    if (!files.length) {
      return; // 剪贴板里没图片（纯文本照常粘贴进输入框）
    }
    e.preventDefault();
    for (const f of files) {
      npImgFiles.push({ file: f, url: URL.createObjectURL(f) });
    }
    renderNpImgStrip();
    toast("已加入 " + files.length + " 张，保存后自动上传");
  };
  window.__npPasteHandler = npPasteHandler;
  document.addEventListener("paste", npPasteHandler, true);
  /**
   * 建成后把排队的图发出去。为什么挂 window：post addProduct 之后弹窗就关了，
   * 成功与否要看后端回的 toast —— 监听点在 client-main 的 message 分发里，
   * 从那边调 window.npFlushImages(✅已新建 xxx) 才对得上号。
   */
  let npCreatedCode = ""; // npSave 里真正落库的编号；toast 对上号才传图
  const flushNpImages = (toastText) => {
    const m = /^✅已新建\s*(\S+)/.exec(toastText || "");
    if (!m || !npImgFiles.length || m[1] !== npCreatedCode) {
      return;
    }
    const files = npImgFiles;
    npImgFiles = [];
    const items = [];
    const reads = files.map(
      (s) =>
        new Promise((resolve) => {
          const fr = new FileReader();
          fr.onload = () => {
            items.push({ name: s.file.name || "photo.jpg", data: String(fr.result || "") });
            resolve();
          };
          fr.onerror = () => resolve();
          fr.readAsDataURL(s.file);
        }),
    );
    Promise.all(reads).then(() => {
      if (!items.length) {
        return;
      }
      post({ type: "receiveImageData", code: m[1], items });
      toast(`⏳上传 ${items.length} 张图…`);
    });
  };
  window.npFlushImages = flushNpImages;
  $("npCancel").onclick = () => {
    // 取消：队列里的预览 objectURL 释放掉、编号清空（防旧队列被别的 toast 误触发）
    clearNpImgFiles();
    npCreatedCode = "";
    closeModal();
  };
  $("npKindNormal").onclick = () => {
    npKind = 0;
    applyKind();
  };
  $("npKindSet").onclick = () => {
    npKind = 1;
    applyKind();
  };
  $("npCancel").onclick = closeModal;
  $("npSave").onclick = () => {
    const codeRaw = canonicalCode($("npCode").value, activeCodePrefix());
    if (!codeRaw) {
      toast("编号格式不对（1 个字母 + 数字，最多 4 位，如 A001 / L007）");
      $("npCode").focus();
      return;
    }
    const name = sanitizeProductField("name", $("npName").value);
    if (!name.ok) {
      toast(name.msg);
      $("npName").focus();
      return;
    }
    const category = sanitizeProductField("category", $("npCategory").value);
    if (!category.ok) {
      toast(category.msg);
      $("npCategory").focus();
      return;
    }
    const series = sanitizeProductField("series", $("npSeries").value);
    if (!series.ok) {
      toast(series.msg);
      $("npSeries").focus();
      return;
    }
    const link = sanitizeProductField("purchase_link", $("npLink").value);
    if (!link.ok) {
      toast(link.msg);
      $("npLink").focus();
      return;
    }
    const remark = sanitizeProductField("remark", $("npRemark").value);
    const cost = sanitizeProductField("cost_price", $("npCost").value);
    if (!cost.ok) {
      toast(cost.msg);
      $("npCost").focus();
      return;
    }
    const sale = sanitizeProductField("sale_price", $("npSale").value);
    if (!sale.ok) {
      toast(sale.msg);
      $("npSale").focus();
      return;
    }
    const stock = sanitizeProductField("stockTotal", $("npStock").value);
    if (!stock.ok) {
      toast(stock.msg);
      $("npStock").focus();
      return;
    }
    const npGrade = Number($("npGrade").value);
    npCreatedCode = codeRaw; // 给 flushNpImages 对号用：toast 报的是这个编号才传图
    // 售价允许留空：自定义等级下留空就是「还没定价」，落库 sale_price=0、price_manual=1，
    // 之后在列表里补填即可。以前这里硬拦「自定义等级需要填写售价」。
    post({
      type: "addProduct",
      code: codeRaw,
      name: name.value,
      category: category.value,
      series: series.value,
      // ===== 套装（可整体移除）===== 0 普通 / 1 套装。
      // **必须发**：后端会校验「T 前缀 ↔ kind=1」，漏了这个字段就永远建不出套装
      // （以前漏发是"T 号被当成普通商品建出来"；加了校验之后漏发就变成"建不了"）。
      kind: npKind,
      // ===== 套装（可整体移除）===== 新建套装时一并带上当场校验过的子编号（后端再验一遍）
      childCodes: npKind === 1 ? npSetChildren.slice() : undefined,
      grade: npGrade,
      costPrice: cost.value,
      salePrice: sale.value,
      initialStock: stock.value,
      purchaseLink: link.value,
      remark: remark.value,
    });
    closeModal();
  };
}

// 「导入/导出」合并下拉：点按钮出菜单，两项分别开导入/导出弹窗
function openIoMenu() {
  const old = document.getElementById("ioMenu");
  if (old) {
    if (old._ioClose) {
      old._ioClose();
    }
    return;
  }
  const btn = $("ioBtn");
  const r = btn.getBoundingClientRect();
  const menu = document.createElement("div");
  menu.id = "ioMenu";
  menu.style.cssText =
    "position:fixed;z-index:70;background:var(--vscode-editor-background);border:1px solid var(--vscode-panel-border);border-radius:4px;padding:4px 0;min-width:150px;box-shadow:0 2px 8px rgba(0,0,0,.3)";
  menu.innerHTML =
    `<div class="ctx-item" data-io="import">导入商品</div>` +
    `<div class="ctx-item" data-io="export">导出Excel</div>`;
  menu.style.left = Math.min(r.left, window.innerWidth - 160) + "px";
  menu.style.top = r.bottom + 4 + "px";
  document.body.appendChild(menu);
  const close = () => {
    menu.remove();
    window.removeEventListener("mousedown", onDown);
    window.removeEventListener("keydown", onKey);
  };
  menu._ioClose = close;
  const onDown = (ev) => {
    if (!menu.contains(ev.target) && ev.target !== btn) {
      close();
    }
  };
  const onKey = (ev) => {
    if (ev.key === "Escape") {
      close();
    }
  };
  window.addEventListener("mousedown", onDown);
  window.addEventListener("keydown", onKey);
  menu.addEventListener("click", () => close());
  menu.querySelector('[data-io="import"]').onclick = openImportProducts;
  menu.querySelector('[data-io="export"]').onclick = openExportProducts;
}

// 可导入字段（编号固定第 1 列）：与后端 IMPORTABLE_FIELD_ORDER 保持一致
const IMPORT_WRITABLE_KEYS = [
  "name",
  "category",
  "series",
  "grade",
  "cost_price",
  "sale_price",
  "status",
  "purchase_link",
];
const IMPORT_SAMPLES = {
  name: "铜合金锆石手链四叶花",
  category: "手链",
  series: "C类",
  grade: "2",
  cost_price: "12",
  sale_price: "",
  status: "在售",
  purchase_link: "",
};

function savedFieldSet(settingKey) {
  const s = new Set();
  try {
    const arr = JSON.parse(state.settings[settingKey] || "[]");
    if (Array.isArray(arr)) {
      arr.forEach((k) => s.add(String(k)));
    }
  } catch {
    /* 忽略 */
  }
  return s;
}

/**
 * 导入完成、但有行没进去时弹出来。用模态而不是 toast：toast 几秒就没了，
 * 而这些行号是要照着去改表格的，必须点「知道了」才算完。
 * 全部列出不截断（列表区自己滚），别让人只能看见前几条。
 */
function showImportIssues(bad, dups) {
  const section = (title, arr) =>
    !arr.length
      ? ""
      : `<h4 style="margin:12px 0 4px">${title}（${arr.length}）</h4>` +
        '<div style="max-height:44vh;overflow:auto;font-size:12px;white-space:pre-wrap;' +
        `word-break:break-all;border:1px solid var(--vscode-panel-border);border-radius:4px;padding:6px 8px">${arr
          .map(esc)
          .join("<br>")}</div>`;
  const mask = showModal(`
    <h3>导入完成，但有 ${bad.length + dups.length} 行没进去</h3>
    ${section("编号重复，仅保留第一条", dups)}
    ${section("无法解析", bad)}
    <p class="muted" style="margin-top:14px">这些行没有写入数据库。改完上面的内容可以重新导入。</p>
    <div style="display:flex;justify-content:flex-end;margin-top:8px">
      <button class="btn-teal" data-import-ok="1">知道了</button>
    </div>`);
  mask.querySelector("[data-import-ok]").onclick = () => closeModal();
}

function renderImportPreview(msg) {
  pendingImportToken = String(msg.token || "");
  const el = document.getElementById("ipPreview");
  if (!el) {
    return;
  }
  const rows = Array.isArray(msg.rows) ? msg.rows : [];
  const rowHtml = rows
    .map(
      (r) =>
        `<tr><td>${r.kind === "new" ? "新增" : "更新"}</td><td>${esc(r.code)}</td><td>${esc(r.name)}</td><td class="muted">${esc(r.detail)}</td></tr>`,
    )
    .join("");
  const badHtml =
    msg.bad && msg.bad.length
      ? `<details style="margin:6px 0"><summary class="muted">无法解析 ${msg.bad.length} 行（点击展开）</summary><div class="pre-blocks">${msg.bad.map(esc).join("<br>")}</div></details>`
      : "";
  // 重复编号要列到具体行，不能只给个数：光知道「有 2 行重复」根本没法改
  const dupHtml =
    msg.duplicateLines && msg.duplicateLines.length
      ? `<details style="margin:6px 0"><summary class="muted">编号重复 ${msg.duplicateLines.length} 行（点击展开看是哪几行）</summary><div class="pre-blocks">${msg.duplicateLines.map(esc).join("<br>")}</div></details>`
      : "";
  el.innerHTML =
    `<div class="ip-summ">将<span class="ip-ok">新增 ${msg.created}</span> · 将<span class="ip-upd">更新 ${msg.updated}</span> · 将跳过 ${msg.skipped}` +
    (msg.duplicates
      ? ` · <span class="muted">重复编号 ${msg.duplicates} 行已忽略</span>`
      : "") +
    `</div>` +
    dupHtml +
    badHtml +
    (rows.length
      ? `<div class="ip-table-wrap"><table class="data-table"><thead><tr><th>类型</th><th>编号</th><th>名称</th><th>变更</th></tr></thead><tbody>${rowHtml}</tbody></table>` +
        (msg.truncated
          ? `<p class="muted">不止这些：共 ${msg.total} 行（预览最多显示 ${rows.length} 行）</p>`
          : "") +
        `</div>`
      : `<p class="muted">没有可新增或更新的行</p>`);
  el.style.display = "";
  const commitBtn = document.getElementById("ipCommit");
  if (commitBtn) {
    commitBtn.style.display = "";
    commitBtn.disabled = false;
    commitBtn.textContent = "确认导入";
  }
  const doBtn = document.getElementById("ipDo");
  if (doBtn) {
    doBtn.disabled = false;
    doBtn.textContent = "重新解析";
  }
}

function closeImportMask() {
  pendingImportToken = "";
  if (ipMask) {
    closeModal();
    ipMask = null;
  }
}

function resetImportBtns() {
  const doBtn = document.getElementById("ipDo");
  if (doBtn) {
    doBtn.disabled = false;
    doBtn.textContent = "解析预览";
  }
  const commitBtn = document.getElementById("ipCommit");
  if (commitBtn) {
    commitBtn.disabled = false;
    commitBtn.textContent = "确认导入";
  }
  const prev = document.getElementById("ipPreview");
  if (prev) {
    prev.innerHTML = "";
    prev.style.display = "none";
  }
  pendingImportToken = "";
}

function openImportProducts() {
  let sel = savedFieldSet("import_fields");
  if (sel.size === 0) {
    // 兜底：当前「字段显示」勾出的可写列
    PRODUCT_FIELDS.forEach((f) => {
      if (IMPORT_WRITABLE_KEYS.includes(f.key) && visList.has(f.key)) {
        sel.add(f.key);
      }
    });
  }
  let mode =
    state.settings.import_mode === "add" ||
    state.settings.import_mode === "update"
      ? state.settings.import_mode
      : "both";
  const impKeys = () =>
    PRODUCT_FIELDS.filter(
      (f) =>
        f.key !== "code" &&
        IMPORT_WRITABLE_KEYS.includes(f.key) &&
        sel.has(f.key),
    );
  const hiHint = {
    both: "符合的行：已有编号＝更新，新编号＝新建；",
    add: "只新增：已有编号的行跳过（不更新）；",
    update: "只修改：不存在的编号跳过（不新建）；",
  };
  const MODE_TABS = [
    { v: "both", t: "新增＋修改" },
    { v: "add", t: "只新增" },
    { v: "update", t: "只修改" },
  ];
  const mask = showModal(`
    <h3>📥 导入商品</h3>
    <div class="mode-tabs">
      ${MODE_TABS.map(
        (m) =>
          `<button type="button" class="mode-tab${m.v === mode ? " active" : ""}" data-tab="${m.v}">${m.t}</button>`,
      ).join("")}
    </div>
    <div style="margin-bottom:8px">
      <div class="muted" style="margin-bottom:4px">导入字段（编号固定第 1 列，其余按勾选、顺序固定）</div>
      <div style="margin-bottom:4px">
        <button class="mini-btn" id="ipAll">全选</button>
        <button class="mini-btn" id="ipNone">不选</button>
      </div>
      <div class="io-chips">
        <label class="io-chip" title="编号固定第 1 列"><input type="checkbox" data-ip-k="code" checked disabled />编号</label>
        ${PRODUCT_FIELDS.filter((f) => IMPORT_WRITABLE_KEYS.includes(f.key))
          .map(
            (f) =>
              `<label class="io-chip"><input type="checkbox" data-ip-k="${f.key}" ${sel.has(f.key) ? "checked" : ""} />${f.label}</label>`,
          )
          .join("")}
      </div>
    </div>
    <p class="muted" id="ipColDesc"></p>
    <p class="muted" id="ipModeHint"></p>
    <textarea id="ipText"></textarea>
    <div id="ipPreview" style="display:none"></div>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px">
      <button id="ipCancel">取消</button>
      <button id="ipDo" class="btn-teal">解析预览</button>
      <button id="ipCommit" class="btn-teal" style="display:none">确认导入</button>
    </div>`);
  ipMask = mask;
  // 预览已存在时改了内容/字段/方式 → 作废旧预览，避免「确认导入」用了旧的计划
  const invalidatePreview = () => {
    if (!pendingImportToken) {
      return;
    }
    pendingImportToken = "";
    const prev = document.getElementById("ipPreview");
    if (prev) {
      prev.innerHTML = "";
      prev.style.display = "none";
    }
    const commitBtn = document.getElementById("ipCommit");
    if (commitBtn) {
      commitBtn.style.display = "none";
      commitBtn.disabled = false;
      commitBtn.textContent = "确认导入";
    }
    const doBtn = document.getElementById("ipDo");
    if (doBtn) {
      doBtn.disabled = false;
      doBtn.textContent = "解析预览";
    }
  };
  const doPreview = () => {
    const text = document.getElementById("ipText").value;
    if (!text.trim()) {
      toast("先粘贴内容");
      return;
    }
    const b = document.getElementById("ipDo");
    b.disabled = true;
    b.textContent = "解析中…";
    const commitBtn = document.getElementById("ipCommit");
    if (commitBtn) {
      commitBtn.disabled = true;
    }
    post({ type: "previewImportProducts", text, mode, fields: [...sel] });
  };
  const renderIp = () => {
    const cols = ["编号"].concat(impKeys().map((f) => f.label));
    document.getElementById("ipColDesc").innerHTML =
      `列顺序＝<b>${cols.join("、")}</b><br />` +
      "· 分隔：Tab / 空格 / 逗号；名称里不要带空格（空格按列分隔）<br />" +
      "· 库存/累计售出/累计净售是自动统计列，导入不参与；状态列可导入（填 在售/已下架 或 0/1）；备注不导入" +
      (cols.length <= 2 ? "<br />· 只贴编号也能建（其余走默认）" : "");
    document.getElementById("ipModeHint").textContent = hiHint[mode] || "";
    document.getElementById("ipText").placeholder =
      "示例：\n" +
      "A001\t" +
      impKeys()
        .map((f) => IMPORT_SAMPLES[f.key] ?? "")
        .join("\t");
  };
  renderIp();
  // 导入方式 = 分段 Tab
  mask.querySelectorAll(".mode-tab").forEach((tb) => {
    tb.onclick = () => {
      if (tb.dataset.tab === mode) {
        return;
      }
      mode = tb.dataset.tab;
      mask
        .querySelectorAll(".mode-tab")
        .forEach((x) => x.classList.toggle("active", x.dataset.tab === mode));
      renderIp();
      // 切方式＝结果会变：已有预览则按新方式自动重解析
      if (pendingImportToken) {
        doPreview();
      }
    };
  });
  mask.querySelectorAll("[data-ip-k]").forEach((cb) => {
    cb.onchange = () => {
      if (cb.disabled || cb.dataset.ipK === "code") {
        return;
      }
      cb.checked ? sel.add(cb.dataset.ipK) : sel.delete(cb.dataset.ipK);
      renderIp();
      invalidatePreview();
    };
  });
  document.getElementById("ipAll").onclick = () => {
    IMPORT_WRITABLE_KEYS.forEach((k) => sel.add(k));
    mask.querySelectorAll("[data-ip-k]").forEach((cb) => {
      if (!cb.disabled) {
        cb.checked = sel.has(cb.dataset.ipK);
      }
    });
    renderIp();
    invalidatePreview();
  };
  document.getElementById("ipNone").onclick = () => {
    sel.clear();
    mask.querySelectorAll("[data-ip-k]").forEach((cb) => {
      if (!cb.disabled) {
        cb.checked = sel.has(cb.dataset.ipK);
      }
    });
    renderIp();
    invalidatePreview();
  };
  document.getElementById("ipText").oninput = invalidatePreview;
  document.getElementById("ipCancel").onclick = () => {
    pendingImportToken = "";
    ipMask = null;
    closeModal();
  };
  document.getElementById("ipDo").onclick = doPreview;
  document.getElementById("ipCommit").onclick = () => {
    if (!pendingImportToken) {
      return;
    }
    const b = document.getElementById("ipCommit");
    b.disabled = true;
    b.textContent = "导入中…";
    post({ type: "commitImportProducts", token: pendingImportToken });
  };
}

function exportGroupHtml(checked, withImageChip) {
  const exChip = (key) => {
    if (key === "code") {
      return `<label class="io-chip" title="编号固定第 1 列"><input type="checkbox" data-io-e="code" checked disabled />编号</label>`;
    }
    if (key === "_image") {
      if (!withImageChip) {
        return "";
      }
      // 「1:1 裁剪」跟着图片列走：图片没勾时置灰（没图就没有裁剪这回事）
      // 2026-11-22 老板：有时候要 1:1 的图例 → 勾上后所有图按**原分辨率**居中裁成正方形（只裁不缩）
      const imgOn = checked.has("_image");
      return (
        `<label class="io-chip" title="图片列：插在状态列前；状态与采购链接都取消时在末列"><input type="checkbox" data-io-e="_image" ${imgOn ? "checked" : ""} />图片</label>` +
        `<label class="io-chip" title="勾上后图片按原分辨率居中裁成正方形（只裁不缩，画质不变）；不勾按原比例塞进格子"><input type="checkbox" id="eoSquare" ${imgOn ? "" : "disabled"} />1:1 裁剪</label>` +
        // 加水印（2026-11-22）：参数只有一份，在「图片水印」小工具里调；这里只决定用不用。
        // 表格里图只显示 88px 宽，所以导出时固定放大 3 倍（见 impexp.ts WM_TABLE_SCALE）
        `<label class="io-chip" title="把「图片水印」小工具里那套设置打到图上（只影响导出的表，原图文件不动）"><input type="checkbox" id="eoWm" ${imgOn ? "" : "disabled"} />加水印</label>` +
        `<span id="eoWmHint" class="muted" style="font-size:12px;margin-left:6px"></span>` +
        `<span id="eoWmTune" title="去「图片水印」小工具里调整文案/图标/大小" style="color:var(--vscode-textLink-foreground);cursor:pointer;font-size:12px;margin-left:6px">调整</span>`
      );
    }
    const f = PRODUCT_FIELDS.find((x) => x.key === key);
    return `<label class="io-chip" title=""><input type="checkbox" data-io-e="${key}" ${checked.has(key) ? "checked" : ""} />${f ? f.label : key}</label>`;
  };
  return (
    CS_GROUPS.map((g) => {
      const chips = g.keys.map((k) => (k === "image" ? "_image" : k)).map(exChip).join("");
      return `<div class="cs-group"><div class="cs-group-title">${g.title}</div><div class="io-chips">${chips}</div></div>`;
    }).join("")
  );
}

function openExportProducts() {
  const checked = new Set();
  visList.forEach((k) => {
    if (k !== "code" && PRODUCT_FIELDS.some((f) => f.key === k)) {
      checked.add(k);
    }
  });
  const saved = savedFieldSet("export_fields");
  if (saved.size > 0) {
    checked.clear();
    saved.forEach((k) => checked.add(k));
  }
  checked.add("code");
  const total = state.products.length;
  const list = filteredProducts();
  const hasFilter = list.length < total;
  const selCount = state.selectedProducts.size;
  const starCount = state.liveStars ? state.liveStars.size : 0;
  const radio = (val, label, disabled) =>
    `<label style="display:inline-flex;align-items:center;gap:4px;margin-right:12px;cursor:${disabled ? "not-allowed" : "pointer"}"><input type="radio" name="eoScope" value="${val}" ${disabled ? "disabled" : ""}/>${label}</label>`;
  const defaultScope =
    selCount > 0 ? "selected" : hasFilter ? "filtered" : "all";
  const mask = showModal(`
    <h3>📤 导出商品</h3>
    <p class="muted" style="margin-bottom:6px">导出范围：</p>
    <div style="margin-bottom:8px">
      ${radio("all", `全部商品（${total} 条）`)}
      ${hasFilter ? radio("filtered", `当前筛选结果（${list.length} 条）`) : radio("filtered", "当前筛选结果", true)}
      ${selCount > 0 ? radio("selected", `勾选的 ${selCount} 个`) : ""}
      ${starCount > 0 ? radio("starred", `星标商品（${starCount} 条）`) : ""}
      ${radio("manual", "指定编号")}
    </div>
    <textarea id="eoCodes" placeholder="示例：L001，A007  L003、L005；逗号/空格/Tab/换行分隔，编号可省略字母前缀（如 7 默认补 A）" style="display:none;width:100%;box-sizing:border-box;min-height:72px;margin-bottom:6px"></textarea>
    <div id="eoBadWrap" style="display:none;max-height:88px;overflow:auto;margin-bottom:6px;padding:6px 8px;border:1px solid var(--vscode-inputValidation-warningBorder);border-radius:3px;background:var(--vscode-inputValidation-warningBackground);font-size:12px"></div>
    <p class="muted" id="eoScopeDesc" style="margin-bottom:8px"></p>
    ${exportGroupHtml(checked, true)}
    <p class="muted" id="eoColDesc"></p>
    <p class="muted" style="margin:4px 0 0">「复制到剪贴板」＝表头 + Tab 分隔的纯文本，直接粘进 Excel / WPS；图片列忽略。</p>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px">
      <button id="eoCancel">取消</button>
      <button id="eoCopy">复制到剪贴板</button>
      <button id="eoDo" class="btn-teal">导出 Excel</button>
    </div>`);
  const scopeLabels = {
    all: `全部商品（${total} 条）`,
    filtered: `当前筛选结果（${list.length} 条）`,
    selected: `勾选的 ${selCount} 个`,
    manual: "指定编号",
  };
  const matchedByCode = new Map(state.products.map((p) => [p.code, p]));
  const renderEo = () => {
    const scope = [...mask.querySelectorAll('input[name="eoScope"]')].find(
      (r) => r.checked,
    );
    const scopeVal = scope ? scope.value : defaultScope;
    const isManual = scopeVal === "manual";
    $("eoCodes").style.display = isManual ? "" : "none";
    if (isManual) {
      const { valid, bad } = parseEoCodes($("eoCodes").value);
      const uniq = [...new Set(valid)];
      const matched = uniq.filter((c) => matchedByCode.has(c));
      const missing = uniq.filter((c) => !matchedByCode.has(c));
      const badUniq = [...new Set(bad)];
      $("eoScopeDesc").textContent =
        `识别 ${valid.length} 个编号 → 匹配到 ${matched.length} 条商品`;
      const lines = [];
      if (badUniq.length) {
        lines.push(`无法解析 ${badUniq.length} 个：${badUniq.join("、")}`);
      }
      if (missing.length) {
        lines.push(`不存在 ${missing.length} 个：${missing.join("、")}`);
      }
      const wrap = $("eoBadWrap");
      wrap.style.display = lines.length ? "" : "none";
      wrap.innerHTML = lines.map((l) => esc(l)).join("<br>");
    } else {
      $("eoScopeDesc").textContent =
        scopeLabels[scopeVal] === undefined
          ? ""
          : `范围：${scopeLabels[scopeVal]}`;
    }
    renderEoCols();
  };
  const renderEoCols = () => {
    const imgOn = checked.has("_image");
    const cols = [];
    let imgInserted = false;
    for (const f of PRODUCT_FIELDS) {
      if (f.key === "code") {
        continue;
      }
      if (!imgInserted && (f.key === "status" || f.key === "purchase_link")) {
        if (imgOn) {
          cols.push("图片");
          imgInserted = true;
        }
      }
      if (checked.has(f.key)) {
        cols.push(f.label);
      }
    }
    if (imgOn && !imgInserted) {
      cols.push("图片");
    }
    // 勾了 1:1 裁剪 / 加水印就在列说明里点出来，避免导完才发现图和上次不一样
    const sqOn = !!(imgOn && $("eoSquare") && $("eoSquare").checked);
    const wmOn = !!(imgOn && $("eoWm") && $("eoWm").checked);
    $("eoColDesc").textContent =
      `导出列（顺序固定）＝编号、${cols.join("、")}` +
      (sqOn ? "（图片按原分辨率居中裁成 1:1，不缩放）" : "") +
      (wmOn ? "（图片已加水印，原图不动）" : "");
  };
  const parseEoCodes = (raw) => {
    const valid = [];
    const bad = [];
    String(raw || "")
      .split(/[\s,\t，、]/)
      .forEach((s) => {
        const t = String(s || "").trim();
        if (!t) {
          return;
        }
        const c = canonicalCode(t, activeCodePrefix());
        if (c) {
          valid.push(c);
        } else {
          bad.push(t);
        }
      });
    return { valid, bad };
  };
  const setScope = (val) => {
    mask.querySelectorAll('input[name="eoScope"]').forEach((r) => {
      r.checked = r.value === val;
    });
    renderEo();
  };
  mask.querySelectorAll('input[name="eoScope"]').forEach((r) => {
    r.onchange = () => renderEo();
  });
  $("eoCodes").oninput = () => renderEo();
  setScope(defaultScope);
  renderEoCols();
  // 「1:1 裁剪」「加水印」都跟着图片列走：图片没勾就置灰并清掉勾（没图就没这些事）
  const syncEoSquare = () => {
    const imgOn = checked.has("_image");
    ["eoSquare", "eoWm"].forEach((id) => {
      const el = $(id);
      if (!el) {
        return;
      }
      el.disabled = !imgOn;
      if (!imgOn) {
        el.checked = false;
      }
    });
  };
  syncEoSquare();
  ["eoSquare", "eoWm"].forEach((id) => {
    if ($(id)) {
      $(id).onchange = () => renderEoCols();
    }
  });
  // 水印摘要：值来自「图片水印」小工具保存的那份设置（后端读同一份 prefs）
  post({ type: "wmInfo" });
  if ($("eoWmTune")) {
    $("eoWmTune").onclick = () => {
      closeModal();
      post({ type: "switchTool", toolName: "watermarkTool" });
    };
  }
  mask.querySelectorAll("[data-io-e]").forEach((cb) => {
    cb.onchange = () => {
      if (cb.disabled || cb.dataset.ioE === "code") {
        return;
      }
      cb.checked ? checked.add(cb.dataset.ioE) : checked.delete(cb.dataset.ioE);
      syncEoSquare();
      renderEoCols();
    };
  });
  $("eoCancel").onclick = closeModal;
  const runExport = (mode) => {
    if ($("eoDo").disabled) {
      return;
    }
    const scopeVal = (
      [...mask.querySelectorAll('input[name="eoScope"]')].find(
        (r) => r.checked,
      ) || {}
    ).value;
    let codes;
    if (scopeVal === "filtered") {
      codes = list.map((x) => x.code);
    } else if (scopeVal === "selected") {
      codes = state.products
        .filter((p) => state.selectedProducts.has(p.id))
        .map((x) => x.code);
    } else if (scopeVal === "starred") {
      codes = state.products
        .filter((p) => state.liveStars && state.liveStars.has(p.code))
        .map((x) => x.code);
      if (codes.length === 0) {
        toast("没有星标商品");
        return;
      }
    } else if (scopeVal === "manual") {
      const { valid } = parseEoCodes($("eoCodes").value);
      const validCodes = [...new Set(valid)].filter((c) =>
        matchedByCode.has(c),
      );
      if (validCodes.length === 0) {
        toast("没有匹配到任何编号，请检查输入");
        return;
      }
      codes = validCodes;
    } else {
      codes = state.products.map((x) => x.code);
    }
    if (!codes.length) {
      toast("没有可导出的商品");
      return;
    }
    if (mode === "copy") {
      // 复制：表头 + Tab 分隔；图片无论勾没勾都不进文本（二进制贴不进格子）。
      // 值走 cellValue（跟列表/复制选中同一口径），grade=0 按后端「自定义」修一处。
      const keys = PRODUCT_FIELDS.map((f) => f.key).filter(
        (k) => k === "code" || checked.has(k),
      );
      const lines = [
        keys
          .map((k) => PRODUCT_FIELDS.find((f) => f.key === k).label)
          .join("\t"),
      ];
      const byCode = new Map(state.products.map((p) => [p.code, p]));
      codes.forEach((code) => {
        const p = byCode.get(code);
        if (!p) {
          return;
        }
        lines.push(
          keys
            .map((k) => {
              const v =
                k === "grade" && (p.price_manual === 1 || Number(p.grade) === 0)
                  ? "自定义"
                  : cellValue(p, k);
              return String(v ?? "").replace(/[\t\r\n]+/g, " ");
            })
            .join("\t"),
        );
      });
      copyText(lines.join("\n"), `已复制 ${lines.length - 1} 行（含表头）✅`);
      return;
    }
    beginExport("eoDo");
    const fields = PRODUCT_FIELDS.map((f) => f.key).filter(
      (k) => k !== "code" && checked.has(k),
    );
    if (checked.has("_image")) {
      fields.push("_image");
    }
    post({
      type: "exportProducts",
      codes,
      filtered: codes.length < state.products.length ? 1 : 0,
      fields,
      withImages: checked.has("_image") ? 1 : 0,
      square:
        checked.has("_image") && $("eoSquare") && $("eoSquare").checked ? 1 : 0,
      watermark:
        checked.has("_image") && $("eoWm") && $("eoWm").checked ? 1 : 0,
    });
  };
  $("eoDo").onclick = () => runExport("xlsx");
  $("eoCopy").onclick = () => runExport("copy");
}

function openStockIn(product) {
  const mask = showModal(`
        <h3>📦 补货入库 <span class="muted">${esc(product.code)} ${esc(product.name)}（库存 ${qty(product.stockTotal)}）</span></h3>
        <div class="form-grid">
          <label>数量 *</label><input id="siQty" type="number" min="1" value="1" />
          <label>日期</label><input id="siDate" type="date" value="${nowStr()}" />
          <label>备注</label><input id="siRemark" placeholder="默认：补货入库" />
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px">
          <button id="siCancel">取消</button>
          <button id="siSave" class="btn-teal">入库</button>
        </div>`);
  $("siCancel").onclick = closeModal;
  $("siSave").onclick = () => {
    post({
      type: "addStockIn",
      productId: product.id,
      qty: Number($("siQty").value || 0),
      date: $("siDate").value || nowStr(),
      remark: $("siRemark").value || "补货入库",
    });
    closeModal();
  };
}

const CS_GROUPS = [
  { title: "① 商品档案", keys: ["code", "name", "category", "series", "grade", "purchase_link", "image"] },
  { title: "② 价格与销售", keys: ["cost_price", "sale_price", "stockTotal", "soldTotal", "netTotal"] },
  { title: "③ 状态与辅助", keys: ["status", "remark"], ops: true },
];

function chipHtml(key, label, prefix, set, locked) {
  return (
    `<label class="io-chip" ${locked ? 'title="编号固定显示"' : ""}>` +
    `<input type="checkbox" data-g="${prefix}" data-cfk="${key}" ${locked || set.has(key) ? "checked" : ""} ${locked ? "disabled" : ""} />${label}</label>`
  );
}

function checkGroupHtml(prefix, set, imgVisible, withOps) {
  const groupChips = (keys) =>
    keys.map((k) => {
      if (k === "image") {
        return (
          `<label class="io-chip" title="商品图片列（列表为整列，画册为卡片主图）">` +
          `<input type="checkbox" data-g="${prefix}" data-cfk="image" ${imgVisible ? "checked" : ""} />图片</label>`
        );
      }
const f = PRODUCT_FIELDS.find((x) => x.key === k);
      return chipHtml(k, f ? f.label : k, prefix, set, k === "code");
    }).join("");
  return (
    CS_GROUPS.map((g) => {
      let chips = groupChips(g.keys);
      if (withOps && g.ops) {
        chips +=
          `<label class="io-chip" title="列表每行的快捷按钮列：星标 / 复制完整名称 / 补货入库 / 删除（仅列表视图）">` +
          `<input type="checkbox" data-g="${prefix}" data-cfk="ops" ${showOpsList ? "checked" : ""} />操作列</label>`;
      }
      return `<div class="cs-group"><div class="cs-group-title">${g.title}</div><div class="io-chips">${chips}</div></div>`;
    }).join("")
  );
}

function openColSet() {
  const isList = viewMode !== "gallery";
  const toggle = isList ? new Set(visList) : new Set(visGallery);
  let imgVisible = isList ? showImageList : showImageGallery;
  const keyName = isList ? "列表视图" : "画册视图（卡片上显示的字段）";
  const mask = showModal(`
        <h3>字段显示 / 隐藏（当前：${keyName}）</h3>
        <p class="muted">这里只调整「${keyName}」的显示；切换到另一个视图后再打开会看到它的配置（两者分开保存）。</p>
        <div style="margin-bottom:6px">
          <button class="mini-btn" id="csListAll">全选</button>
          <button class="mini-btn" id="csListNone">不选</button>
        </div>
        ${checkGroupHtml("cur", toggle, imgVisible, isList)}
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px">
          <button id="csCancel">取消</button>
          <button id="csSave" class="btn-teal">保存</button>
        </div>`);
  const recalc = () => {
    mask.querySelectorAll('[data-g="cur"]').forEach((cb) => {
      if (cb.dataset.cfk === "image") {
        cb.checked = imgVisible;
      } else if (cb.dataset.cfk === "ops") {
        cb.checked = showOpsList;
      } else {
        cb.checked = toggle.has(cb.dataset.cfk);
      }
    });
  };
  $("csListAll").onclick = () => {
    PRODUCT_FIELDS.forEach((f) => toggle.add(f.key));
    imgVisible = true;
    showOpsList = true;
    recalc();
  };
  $("csListNone").onclick = () => {
    toggle.clear();
    toggle.add("code");
    imgVisible = false;
    showOpsList = false;
    recalc();
  };
  mask.querySelectorAll('[data-g="cur"]').forEach((cb) => {
    cb.onchange = () => {
      if (cb.disabled || cb.dataset.cfk === "code") {
        return;
      }
      if (cb.dataset.cfk === "image") {
        imgVisible = cb.checked;
        return;
      }
      if (cb.dataset.cfk === "ops") {
        showOpsList = cb.checked;
        return;
      }
      cb.checked ? toggle.add(cb.dataset.cfk) : toggle.delete(cb.dataset.cfk);
    };
  });
  $("csCancel").onclick = closeModal;
  $("csSave").onclick = () => {
    toggle.add("code");
    if (isList) {
      visList = new Set(toggle);
      showImageList = imgVisible;
    } else {
      visGallery = new Set(toggle);
      showImageGallery = imgVisible;
    }
    post({
      type: "saveSettings",
      key: isList ? "col_visible_list" : "col_visible_gallery",
      value: JSON.stringify([...toggle]),
    });
    post({
      type: "saveSettings",
      key: isList ? "col_image_list" : "col_image_gallery",
      value: imgVisible ? "1" : "0",
    });
    post({
      type: "saveSettings",
      key: "col_show_ops",
      value: showOpsList ? "1" : "0",
    });
    closeModal();
    renderProducts();
  };
}

// 右键菜单里的「批量操作」二级菜单：勾了商品才出现，作用对象就是当前勾选的那一批
// （右键在哪一行不影响范围，跟批量栏里的按钮一个口径）。
// 刻意不在这里改勾选集：批量菜单该做的是「操作勾选的那些」，顺手把右键那一行也勾上
// 会让人以为菜单上标了数字就是几件，而菜单其实什么都没说。
function attachBatchSubmenu(menu) {
  if (state.selectedProducts.size === 0) {
    return;
  }
  const items = batchOpsItems({ selOnly: false });
  const sub = document.createElement("div");
  sub.className = "ctx-item ctx-sub";
  sub.innerHTML =
    `<span>批量操作</span>` +
    `<div class="ctx-submenu">` +
    items
      .map((it, i) =>
        it.sep
          ? `<div style="border-top:1px solid var(--vscode-panel-border);margin:3px 0"></div>`
          : `<div class="ctx-item${it.danger ? " ctx-danger" : ""}" data-bsub="${i}">${esc(it.label)}</div>`,
      )
      .join("") +
    `</div>`;
  // 插在「复制整行」上面：批量操作是这套菜单里用得最勤的一条（「现在整批改成这样」比
  // 「把这一格/这一行复制走」常见得多），压在分隔线下面那段「针对这一行」的操作里，
  // 等于每次都要越过三行复制项才够得着。代价是「跨行 vs 针对一行」那条视觉分界不再成立，
  // 改用位置本身来区分：批量在上、复制在下。
  const anchor = menu.querySelector('[data-copy="row"]');
  if (anchor) {
    menu.insertBefore(sub, anchor);
  } else {
    menu.appendChild(sub);
  }
  sub.addEventListener("mouseenter", () => {
    // 贴着屏幕右边缘就朝左展开，否则二级菜单会被裁掉
    const r = sub.getBoundingClientRect();
    sub.classList.toggle("ctx-sub-flip", window.innerWidth - r.right < 190);
  });
  sub.querySelectorAll("[data-bsub]").forEach((el) => {
    el.onclick = (ev) => {
      ev.stopPropagation();
      const it = items[Number(el.dataset.bsub)];
      // 先关菜单再执行：run 里大多会 renderProducts 重绘列表，菜单留在页面上会显得像没点上
      closeCtxMenu();
      if (it && it.run) {
        it.run();
      }
    };
  });
}

// 菜单关闭只做「把这个 DOM 从页面上摘掉」这一件事。
// 之所以不在这上面挂事件：点子菜单里的项也要先关菜单（run 里往往还会 renderProducts
// 重绘列表），所以关的动作由调用方自己显式做，这里只提供统一的收尾函数。
function closeCtxMenu() {
  document.getElementById("ctxMenu")?.remove();
  window.removeEventListener("mousedown", onCtxMenuDown);
  window.removeEventListener("keydown", onCtxMenuKey);
}

function onCtxMenuDown(ev) {
  const m = document.getElementById("ctxMenu");
  if (m && !m.contains(ev.target)) {
    closeCtxMenu();
  }
}

function onCtxMenuKey(ev) {
  if (ev.key === "Escape") {
    closeCtxMenu();
  }
}

function openContextMenu(e, p, field) {
  e.preventDefault();
  e.stopPropagation();
  closeCtxMenu();
  const menu = document.createElement("div");
  menu.id = "ctxMenu";
  menu.style.cssText =
    "position:fixed;z-index:70;background:var(--vscode-editor-background);border:1px solid var(--vscode-panel-border);border-radius:4px;padding:4px 0;min-width:150px;box-shadow:0 2px 8px rgba(0,0,0,.3)";
  const editable = EDITABLE_FIELDS.has(field);
  const canPaste =
    !!appClipboard || !!(navigator.clipboard && navigator.clipboard.readText);
  menu.innerHTML =
    `<div class="ctx-cellops">` +
    `<div class="ctx-cellop" data-cellop="copy" title="复制该格 (Ctrl+C)"><span class="cop-icon">📋</span><span>复制</span></div>` +
    `<div class="ctx-cellop${canPaste && editable ? "" : " ctx-disabled"}" data-cellop="paste" title="粘贴到该格 (Ctrl+V)"><span class="cop-icon">📥</span><span>粘贴</span></div>` +
    `<div class="ctx-cellop${CUTTABLE_FIELDS.has(field) ? "" : " ctx-disabled"}" data-cellop="cut" title="剪切该格并立即清空 (Ctrl+X)"><span class="cop-icon">✂</span><span>剪切</span></div>` +
    `</div>` +
    `<div class="ctx-item" data-copy="row">复制整行</div>` +
    `<div class="ctx-item" data-pctx="fullname">复制完整名称</div>` +
    `<div class="ctx-item" data-copy="table">复制整表(筛选后)</div>` +
    `<div style="border-top:1px solid var(--vscode-panel-border);margin:3px 0"></div>` +
    (p.status === 0
      ? `<div class="ctx-item" data-pctx="off">下架</div>`
      : `<div class="ctx-item" data-pctx="on">上架</div>`) +
    `<div class="ctx-item" data-pctx="clearimg">清空图片文件夹</div>` +
    `<div style="border-top:1px solid var(--vscode-panel-border);margin:3px 0"></div>` +
    `<div class="ctx-item ctx-danger" data-pctx="delrow">🗑 删除整行（含记录）</div>`;
  menu.style.left = Math.min(e.clientX, window.innerWidth - 140) + "px";
  menu.style.top = Math.min(e.clientY, window.innerHeight - 60) + "px";
  document.body.appendChild(menu);
  attachBatchSubmenu(menu);
  const close = closeCtxMenu;

  const cutBtn = menu.querySelector('[data-cellop="cut"]');
  if (cutBtn) {
    cutBtn.onclick = () => {
      cutCell(p, field);
      close();
    };
  }
  menu.querySelector('[data-cellop="copy"]').onclick = () => {
    copyCell(p, field);
    close();
  };
  const pasteBtn = menu.querySelector('[data-cellop="paste"]');
  if (pasteBtn) {
    pasteBtn.onclick = () => {
      pasteCell(p.id, field);
      close();
    };
  }
  menu.querySelector('[data-copy="row"]').onclick = () => {
    const vis = visList;
    const keys = PRODUCT_FIELDS.map((f) => f.key).filter((k) => vis.has(k));
    copyText(keys.map((k) => cellValue(p, k)).join("\t"));
    close();
  };
  menu.querySelector('[data-copy="table"]').onclick = () => {
    const list = filteredProducts();
    const keys = PRODUCT_FIELDS.map((f) => f.key).filter((k) => visList.has(k));
    const lines = [
      keys.map((k) => PRODUCT_FIELDS.find((f) => f.key === k).label).join("\t"),
    ];
    for (const row of list) {
      lines.push(keys.map((k) => cellValue(row, k)).join("\t"));
    }
    copyText(lines.join("\n"));
    close();
  };
  const fullItem = menu.querySelector('[data-pctx="fullname"]');
  if (fullItem) {
    fullItem.onclick = () => {
      copyText(fullName(p));
      close();
    };
  }
  const offBtn = menu.querySelector('[data-pctx="off"]');
  if (offBtn) {
    offBtn.onclick = () => {
      post({ type: "setStatus", id: p.id, status: 1 });
      close();
    };
  }
  const onBtn = menu.querySelector('[data-pctx="on"]');
  if (onBtn) {
    onBtn.onclick = () => {
      post({ type: "setStatus", id: p.id, status: 0 });
      close();
    };
  }
  menu.querySelector('[data-pctx="clearimg"]').onclick = () => {
    confirmBox(`确认清空 ${p.code} 的图片文件夹？（文件会真的删除）`).then(
      (ok) => {
        if (ok) {
          post({ type: "clearImages", code: p.code });
        }
      },
    );
    close();
  };
  menu.querySelector('[data-pctx="delrow"]').onclick = () => {
    confirmBox(
      `确认删除 ${p.code} ${p.name} 这整行？\n将同时删除它的销售记录和入库记录，且不可恢复！`,
    ).then((ok) => {
      if (ok) {
        post({ type: "deleteProduct", id: p.id });
      }
    });
    close();
  };
  setTimeout(() => {
    window.addEventListener("mousedown", onCtxMenuDown);
    window.addEventListener("keydown", onCtxMenuKey);
  }, 0);
}

function onProductCtx(e) {
  const coverEl = e.target.closest(COVER_TARGET);
  if (coverEl) {
    e.preventDefault();
    e.stopPropagation();
    const p = state.products.find((x) => x.id === Number(coverEl.dataset.id));
    if (p) {
      openCoverMenu(e, p);
    }
    return;
  }
  const td = e.target.closest("td[data-pid]");
  if (!td) {
    return;
  }
  const p = state.products.find((x) => x.id === Number(td.dataset.pid));
  if (!p) {
    return;
  }
  if (td.dataset.f) {
    selectListCell(Number(td.dataset.pid), td.dataset.f);
  }
  openContextMenu(e, p, td.dataset.f);
}

function openCoverMenu(e, p) {
  const coverData = state.coverCache[p.code] || "";
  const items = [];
  if (coverData) {
    items.push({
      label: "📋 复制图片",
      run: () => {
        copyImageFromDataUrl(coverData).then((ok) =>
          ok ? toast("已复制图片") : toast("复制失败"),
        );
      },
    });
    // 列表/画册的封面右键直接能删，不必再拐进灯箱去点某一张。
    // 只在真的有封面时出现（跟「复制图片」同一个门），无图时菜单里只剩「粘贴图片」。
    // 交给后台认「当前当封面那张」再删：前端只有 base64、不知道那个文件叫什么，
    // 按序号发过去的话，弹菜单到请求到达之间夹子被别台机器动过就会删错文件。
    items.push({
      label: "🗑️ 删除图片",
      danger: true,
      run: () => {
        confirmBox(
          `确认删除 ${p.code} 的封面图？\n（文件会被真的删除。夹里还有别的图的话，下一张会自动顶上来当封面）`,
        ).then((ok) => {
          if (ok) {
            post({ type: "deleteCoverImage", code: p.code });
          }
        });
      },
    });
  }
  if (navigator.clipboard && navigator.clipboard.read) {
    items.push({
      label: "📥 粘贴图片",
      run: () => {
        readClipboardImageDataURL()
          .then((data) => {
            if (data) {
              post({
                type: "receiveImageData",
                code: p.code,
                items: [{ name: `paste_${Date.now()}`, data }],
              });
            } else {
              toast("剪贴板里没有图片");
            }
          })
          .catch((err) => {
            toast(
              err && err.message === "noimage"
                ? "剪贴板里没有图片"
                : "❌读取剪贴板失败：权限被拒",
            );
          });
      },
    });
  }
  if (!items.length) {
    return;
  }
  showImageCtxMenu(e.clientX, e.clientY, items);
}

// 图片列：支持「拖入图片文件 / 粘贴剪贴板图片」，落到当前商品（表格列 / 卡片 / 灯箱）
var shopImageBindings = null;

function isImageFile(file) {
  return (
    !!file && typeof file.type === "string" && file.type.startsWith("image/")
  );
}

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("read error"));
    reader.readAsDataURL(file);
  });
}

function readBlobAsDataURL(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("read error"));
    reader.readAsDataURL(blob);
  });
}

// 菜单触发式「粘贴图片」：主动读剪贴板拿第一张图，与 Ctrl+V/拖入走同一条 receiveImageData 落图链路
function readClipboardImageDataURL() {
  return navigator.clipboard.read().then((cItems) => {
    if (!cItems || !cItems.length) {
      throw new Error("noimage");
    }
    for (const item of cItems) {
      const t = Array.from(item.types || []).find((x) =>
        String(x).toLowerCase().startsWith("image/"),
      );
      if (!t) {
        continue;
      }
      return item.getType(t).then((blob) => {
        if (!blob) {
          throw new Error("noimage");
        }
        return readBlobAsDataURL(blob);
      });
    }
    throw new Error("noimage");
  });
}

async function filesToImageItems(fileList) {
  const files = Array.from(fileList || []).filter(isImageFile);
  const items = [];
  for (const f of files) {
    try {
      const data = await readFileAsDataURL(f);
      if (data) {
        items.push({ name: f.name || "", data });
      }
    } catch {
      /* 忽略单张读取失败 */
    }
  }
  return items;
}

// 从 DataTransfer/ClipboardEvent 里收集文件，items 与 files 会重复，按 name+size+lastModified 去重
function collectFiles(dt) {
  const seen = new Set();
  const out = [];
  const add = (f) => {
    if (!f) {
      return;
    }
    const key = `${f.name || ""}|${f.size}|${f.lastModified}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    out.push(f);
  };
  if (dt) {
    if (dt.items) {
      for (const it of Array.from(dt.items)) {
        if (it.kind === "file") {
          add(it.getAsFile());
        }
      }
    }
    if (dt.files) {
      for (const f of Array.from(dt.files)) {
        add(f);
      }
    }
  }
  return out;
}

function productFromCoverTarget(el) {
  if (!el || !el.closest) {
    return null;
  }
  const coverEl = el.closest(COVER_TARGET);
  if (!coverEl) {
    return null;
  }
  return (
    state.products.find((x) => x.id === Number(coverEl.dataset.id)) || null
  );
}

// 拖放/粘贴的目标定位：图片列 → 任意带 data-pid 的行/单元格 → 灯箱
function productForDropOrPaste(e) {
  if (!document.getElementById("productListView")) {
    return null;
  }
  const t = e.target;
  const el = t && t.closest ? t : document.activeElement;
  let product = null;
  if (el && el.closest) {
    const coverEl = el.closest(COVER_TARGET);
    const rowEl = coverEl || el.closest("[data-pid]");
    if (rowEl) {
      product =
        state.products.find((x) => x.id === Number(rowEl.dataset.id)) || null;
    }
  }
  const inLb = !!el.closest("#lbBox");
  if (!product && inLb && state.lbCode) {
    product = state.products.find((x) => x.code === state.lbCode) || null;
  }
  return product || null;
}

function onImagePasteCapture(e) {
  if (!document.getElementById("productListView")) {
    return;
  }
  const t = e.target;
  if (
    t &&
    t.closest &&
    t.closest("input,textarea,select,[contenteditable='true']")
  ) {
    return;
  }
  const files = collectFiles(e.clipboardData || window.clipboardData || null);
  if (!files.length) {
    return;
  }
  const product = productForDropOrPaste(e);
  if (!product) {
    toast("先点开某个商品的图片看大图，再把图片 Ctrl+V 粘贴进来");
    return;
  }
  filesToImageItems(files).then((items) => {
    if (items.length) {
      // 灯箱切在买家秀页签时，粘贴进来的图进买家秀子夹
      post({ type: "receiveImageData", code: product.code, items, target: state.lbShow ? "show" : "" });
    } else {
      toast("剪贴板里未检测到图片");
    }
  });
  e.preventDefault();
}

let fileDragHinted = false;

// 拖拽的是画册/灯箱里已经显示出来的图本身：浏览器会把它当成一个文件放进 dataTransfer，
// 一松手就又被 receiveImageData 再写一份副本。在源头取消这次拖拽即可。
function onInternalImgDragStart(e) {
  if (
    e.target &&
    e.target.closest &&
    e.target.closest("img") &&
    document.getElementById("productListView")
  ) {
    e.preventDefault();
    toast("这张图已经在这里了，复制请用右键菜单");
  }
}

function onImageDragOver(e) {
  const t = e.target;
  if (!t || !t.closest) {
    return;
  }
  const coverEl = t.closest(COVER_TARGET);
  const rowEl = t.closest("[data-pid]");
  const inLb = !!t.closest("#lbBox");
  if (!coverEl && !rowEl && !inLb) {
    return;
  }
  if (!document.getElementById("productListView")) {
    return;
  }
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
  const target = coverEl || rowEl;
  if (target) {
    target.classList.add("img-drop-hover");
  } else if (inLb) {
    const lb = document.getElementById("lbBox");
    if (lb) {
      lb.classList.add("img-drop-hover");
    }
  }
  const types = (e.dataTransfer && e.dataTransfer.types) || [];
  if (
    !fileDragHinted &&
    Array.from(types).some((x) => String(x).toLowerCase() === "files")
  ) {
    fileDragHinted = true;
    toast(
      "松开鼠标即可把图片加到这里（若弹系统提示没反应，请按住 Shift 拖入）",
    );
  }
}

function onImageDrop(e) {
  if (!document.getElementById("productListView")) {
    return;
  }
  const t = e.target;
  if (!t || !t.closest) {
    return;
  }
  const coverEl = t.closest(COVER_TARGET);
  const rowEl = t.closest("[data-pid]");
  const inLb = !!t.closest("#lbBox");
  const target = coverEl || rowEl;
  if (target) {
    target.classList.remove("img-drop-hover");
  } else if (inLb) {
    const lb = document.getElementById("lbBox");
    if (lb) {
      lb.classList.remove("img-drop-hover");
    }
  }
  if (!coverEl && !rowEl && !inLb) {
    return;
  }
  const product = productForDropOrPaste(e);
  if (!product) {
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  filesToImageItems(collectFiles(e.dataTransfer)).then((items) => {
    if (items.length) {
      // 同粘贴：买家秀页签下拖进来的图落买家秀子夹
      post({ type: "receiveImageData", code: product.code, items, target: state.lbShow ? "show" : "" });
    } else {
      toast("未检测到图片文件");
    }
  });
}

function clearImgDropHover() {
  fileDragHinted = false;
  document
    .querySelectorAll(".img-drop-hover")
    .forEach((el) => el.classList.remove("img-drop-hover"));
}

// ===== 封面悬浮气泡：卖家图/买家秀张数（2026-11-21）=====
// 悬浮 250ms 才出（防扫过表格时闪泡）；张数走 getImageCounts 按编号现查，
// 缓存在 state.imgCounts，本机传/删图由 imagesLoaded 就地改 —— 同一个编号
// 悬浮第二次零请求。原生 title 提示已从缩略图上摘掉（两套气泡会打架），
// 拖入/粘贴的提示并进气泡第二行。
var imgTipEl = null;
var imgTipTimer = 0;
var imgTipHover = null; // {code, el} 当前悬浮的是哪个缩略图

function imgTipEnsure() {
  if (!imgTipEl) {
    imgTipEl = document.createElement("div");
    imgTipEl.id = "imgCountTip";
    imgTipEl.hidden = true;
    document.body.appendChild(imgTipEl);
  }
  return imgTipEl;
}

// 画内容。counts 没回来前张数摆 "…"，imageCountsLoaded 一到就地翻新。
// client-main.js 的 imagesLoaded / imageCountsLoaded 都会调这里（typeof 守卫）
function imgTipRender() {
  if (!imgTipEl || imgTipEl.hidden || !imgTipHover) {
    return;
  }
  const c = (state.imgCounts || {})[imgTipHover.code];
  const n = (v) => (typeof v === "number" ? v : "…");
  imgTipEl.innerHTML =
    `<div class="tip-counts">卖家图 <b>${n(c && c.imgs)}</b> 张　买家秀 <b>${n(c && c.show)}</b> 张</div>` +
    `<div class="tip-hint">点击看大图 · 可拖入或粘贴图片</div>`;
}

function imgTipHide() {
  clearTimeout(imgTipTimer);
  imgTipTimer = 0;
  imgTipHover = null;
  if (imgTipEl) {
    imgTipEl.hidden = true;
  }
}

function onImgTipOver(e) {
  const t = e.target.closest
    ? e.target.closest(
        "#productListView [data-p-act='img'], #productGalleryView [data-p-act='img']",
      )
    : null;
  if (!t || (imgTipHover && imgTipHover.el === t)) {
    return;
  }
  imgTipHide(); // 换了缩略图：旧气泡收掉、计时重摆
  imgTipTimer = setTimeout(() => {
    // 250ms 后缩略图可能已经不在文档里（翻页/重画），查一下再摆
    const product = state.products.find((x) => x.id === Number(t.dataset.id));
    if (!product || !t.isConnected) {
      return;
    }
    imgTipHover = { code: product.code, el: t };
    const el = imgTipEnsure();
    el.hidden = false;
    imgTipRender();
    // 定位：缩略图正上方居中；顶上放不下翻到下面，横向收进视口
    el.style.left = "0px";
    el.style.top = "0px";
    const r = t.getBoundingClientRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let x = r.left + r.width / 2 - w / 2;
    x = Math.max(8, Math.min(x, window.innerWidth - w - 8));
    let y = r.top - h - 8;
    if (y < 8) {
      y = r.bottom + 8;
    }
    el.style.left = x + "px";
    el.style.top = y + "px";
    // 缓存里没有这个编号才发请求；有就直接用（imagesLoaded 会保持它新鲜）
    if (!(state.imgCounts || {})[product.code]) {
      post({ type: "getImageCounts", codes: [product.code] });
    }
  }, 250);
}

function onImgTipOut(e) {
  if (!imgTipHover) {
    return;
  }
  const t = e.target.closest
    ? e.target.closest(
        "#productListView [data-p-act='img'], #productGalleryView [data-p-act='img']",
      )
    : null;
  if (!t || t !== imgTipHover.el) {
    return;
  }
  // 移到缩略图自己的子节点上不算离开（现在这俩都没有子节点，防御性留着）
  if (e.relatedTarget && t.contains(e.relatedTarget)) {
    return;
  }
  imgTipHide();
}

// document 级捕获监听覆盖列表/宫格/灯箱，切走再切回会累积，先解绑旧的再绑新的
function bindImageDropPaste() {
  if (shopImageBindings) {
    document.removeEventListener("paste", shopImageBindings.paste, true);
    document.removeEventListener(
      "dragleave",
      shopImageBindings.dragleave,
      true,
    );
    document.removeEventListener("dragover", shopImageBindings.dragover, true);
    document.removeEventListener("drop", shopImageBindings.drop, true);
    document.removeEventListener(
      "dragstart",
      shopImageBindings.dragstart,
      true,
    );
    document.removeEventListener("mouseover", shopImageBindings.tipover);
    document.removeEventListener("mouseout", shopImageBindings.tipout);
    window.removeEventListener("scroll", shopImageBindings.tipscroll, true);
  }
  shopImageBindings = {
    paste: onImagePasteCapture,
    dragleave: clearImgDropHover,
    dragover: onImageDragOver,
    drop: onImageDrop,
    dragstart: onInternalImgDragStart,
    tipover: onImgTipOver,
    tipout: onImgTipOut,
    // 表格滚动时缩略图跟着走了，气泡还钉在原地就是错觉 —— 任何滚动先收掉
    tipscroll: imgTipHide,
  };
  document.addEventListener("paste", shopImageBindings.paste, true);
  document.addEventListener("dragleave", shopImageBindings.dragleave, true);
  document.addEventListener("dragover", shopImageBindings.dragover, true);
  document.addEventListener("drop", shopImageBindings.drop, true);
  document.addEventListener("dragstart", shopImageBindings.dragstart, true);
  document.addEventListener("mouseover", shopImageBindings.tipover);
  document.addEventListener("mouseout", shopImageBindings.tipout);
  window.addEventListener("scroll", shopImageBindings.tipscroll, true);
}

function onProductAct(e) {
  const cellTd = e.target.closest("td[data-pid][data-f]");
  if (
    cellTd &&
    !e.target.closest("input,select,button,a,.thumb,[data-s-act],[data-p-act]")
  ) {
    selectListCell(Number(cellTd.dataset.pid), cellTd.dataset.f);
  }
  const starBtn = e.target.closest("[data-s-act]");
  if (starBtn) {
    e.stopPropagation();
    const code = starBtn.dataset.code;
    if (code) {
      if (!state.liveStars) {
        state.liveStars = new Set();
      }
      const set = new Set(state.liveStars);
      const adding = !set.has(code);
      if (adding) {
        set.add(code);
      } else {
        set.delete(code);
      }
      state.liveStars = set;
      post({ type: "toggleLiveStar", code });
      renderProducts();
    }
    return;
  }
  const th = e.target.closest("[data-sort]");
  if (th) {
    const k = th.dataset.sort;
    if (sortKey === k) {
      sortDir = -sortDir;
    } else {
      sortKey = k;
      sortDir = 1;
    }
    renderProducts();
    return;
  }
  const btn = e.target.closest("[data-p-act]");
  if (!btn) {
    return;
  }
  const id = Number(btn.dataset.id);
  const product = state.products.find((x) => x.id === id);
  if (!product) {
    return;
  }
  const act = btn.dataset.pAct;
  if (act === "img") {
    openLightbox(product);
  } else if (act === "edit") {
    openProductDrawer(product);
  } else if (act === "copy") {
    copyText(fullName(product));
  } else if (act === "stockin") {
    openStockIn(product);
  } else if (act === "status") {
    post({ type: "setStatus", id, status: Number(btn.dataset.status) });
  } else if (act === "tob") {
    turnToBCode(product);
  } else if (act === "clearimg") {
    confirmBox(
      `确认清空 ${product.code} 的图片文件夹？（文件会真的删除）`,
    ).then((ok) => {
      if (ok) {
        post({ type: "clearImages", code: product.code });
      }
    });
  } else if (act === "del") {
    confirmBox(
      `确认删除 ${product.code} ${product.name}？\n将同时删除它的销售记录和入库记录，且不可恢复！`,
    ).then((ok) => {
      if (ok) {
        post({ type: "deleteProduct", id });
      }
    });
  }
}

/**
 * 转B系列（2026-11-28 老板加）：操作列那颗「⟳转B」。把这一个商品的编号改到 B 段下一个空号，
 * 图片文件夹由后端 updateProductField 的 code 分支联动改名（renameImageFolder：目标夹有东西
 * 整单取消，不会覆盖图片）。跟手机网页版 turnToB 同一个接口、同一套确认话术。
 * 一次只转一个，不批量；套装不转（T 段专用，按钮本来就不显示，这里再兜一道）。
 */
function turnToBCode(product) {
  if (Number(product.kind) === 1) {
    toast("套装不转B系列（T 段是套装专用）", true);
    return;
  }
  if (/^B/i.test(String(product.code || ""))) {
    toast(product.code + " 已经是 B 段编号", true);
    return;
  }
  const to = nextAvailableCode("B");
  if (!to) {
    toast("B 段的号用满了（B001~B9999）", true);
    return;
  }
  confirmBox(
    `是否转成 ${to}（包含图片文件夹）？\n\n原编号 ${product.code} → ${to}；图片文件夹会一起改名。目标编号下若已有图片会取消本次转换。`,
  ).then((ok) => {
    if (!ok) {
      return;
    }
    post({ type: "updateProductField", id: product.id, field: "code", value: to });
    toast("已提交转B：" + product.code + " → " + to);
  });
}
