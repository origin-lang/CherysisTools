// 手机版商品页面：只做四件事 —— 看商品（画册/列表）、看某个商品的图、新建商品、改几个常用字段。
// 与电脑版的区别只在**交互**：不做双击编辑（手机上点一下就该进编辑）、不做右键菜单（改成长按/按钮）、
// 不做拖放（改成相机/相册）。数据与规则全部复用后端那套 handler，页面里不重写任何业务口径。
(function () {
  "use strict";

  var TOKEN_KEY = "cherysis_token";

  /**
   * 筛选里所有**离散值列**（点一下选中的那些）。
   *
   * ⚠️ 这份清单是**唯一出处**：初始状态和「清除全部」都从它生成，别再各写一份字面量。
   * 原来的写法是在两处各写一遍 `{category:{},series:{},grade:{},status:{},img:{}}`，
   * 加「只看套装」时只改了初始那份、漏了「清除全部」那份 —— 于是点过「清除全部」之后
   * `state.filters.enum.kind` 变成 undefined，再点「套装」圆片就是 `undefined["1"]` 直接抛错：
   * 圆片不亮、列表不动，看起来就是「筛选坏了、只能筛一个、清除全部也没用」。
   *
   * 注意 status / img / kind 这三个不在 ENUM_COLS 里（它们各有专门的界面与判定），
   * 但同样属于"离散列"，所以都必须出现在这份清单里。
   */
  var ENUM_FIELDS = [
    "category",
    "series",
    "grade",
    "status",
    "img",
    "kind", // ===== 套装（可整体移除）=====
  ];
  /** 一份全空的离散筛选条件（每次新建对象，别共用同一个引用） */
  function emptyEnumFilters() {
    var o = {};
    ENUM_FIELDS.forEach(function (f) {
      o[f] = {};
    });
    return o;
  }

  var state = {
    products: [],
    // 宽屏批量操作勾的 id 集（2026-11-24）：键 = 商品 id，值 1。只在本页内存里，不落库 ——
    // 跟电脑端 selectedProducts 同一思路；手机窄屏没有勾选列，也用不到。
    selIds: {},
    // 「已勾选 N」胶囊开着时列表只显示勾过的（2026-11-25 晚老板的甲方案）。
    // 页内开关：刷新/切屏回来都归零 —— 勾选本身都不落库，这个视图更不用记。
    selOnly: false,
    rules: [],
    alert: 0,
    view: "gallery",
    q: "",
    // 搜哪一列：all / code / name / category / series / grade / status。
    // code / status / category / grade 这四种右边不是文字框（见 scopeUsesText）。
    scope: "all",
    page: 0,
    sort: "code",
    panelOpen: false, // 筛选展开区是否展开（在当前屏内展开，不切屏）
    // 条件条上「+N」是不是展开着（只是这一屏的显示状态，不进任何存储）
    pillExpand: false,
    // 筛选面板里哪几组是**展开**的（不在这里 = 折起来）。
    // 面板十来组全展开手机上要滚好几屏才到「排序」；默认只展开最常用的品类。
    openGroups: { category: 1 },
    // 漏斗筛选：enum 是「勾哪几个看哪几个」，num 是数值区间。空 = 不筛
    filters: { enum: emptyEnumFilters(), num: {} },
    // 每个编号有几张图（后端扫目录得来，按需要一次）。图片不在数据库里，只能这么知道
    imgStats: {},
    imgStatsLoaded: false,
    imgStatsBusy: false,
    settings: {},
    detail: null, // { id, code, idx, orig: {...}, status: 0 }
    logs: [],
    setTab: "sys", // 设置页停在哪个页签（只在内存里：进设置时用，刷新回到系统配置）
    // ===== 套装（可整体移除）=====
    // 每个套装的「含 N 件 / 合计进价 / 合计售价」，随 productsLoaded 一起下来。
    // 合计是**派生值**：它跟着子商品的当前进价/售价走，后端每次现算，前端只管展示。
    setSummaries: {},
    setItems: [], // 当前打开的这个套装的子商品清单（setMembers 回包填）
    setOf: [], // 当前这个商品属于哪些套装（子商品详情页显示"属于 T001、T002"）
    // 子商品清单里"就地展开"的是哪一行（存编号，不存下标 —— 下标会随增删行串位）。
    // 空的 = 都收着。见 toggleSetInfo。
    setOpenCode: "",
    newKind: 0, // 新建页当前选的是普通商品(0)还是套装(1)
  };
  // 每页显示多少款（2026-11-25 老板：默认 50，另给 100/200；500/800 当天就撤了，太吃渲染）。
  // 存在本机（跟画册大小同一套：换设备各是各的），改完回第 1 页 —— 页数变了，原来那页未必还有意义。
  // ⚠️ 之前本机存过 500/800 的（试过一次），下面的 indexOf 会判非法 → 回落 50，不用单独做迁移。
  var PAGE_SIZES = [50, 100, 200];
  var PAGE_SIZE_KEY = "cherysis_page_size";
  var pageSize = (function () {
    try {
      var v = Number(localStorage.getItem("cherysis_page_size"));
      return PAGE_SIZES.indexOf(v) >= 0 ? v : 50;
    } catch (e) {
      return 50;
    }
  })();
  // ---------- 显示大小（只放大表格） ----------
  // 浏览器自带的双指缩放是**整页**缩放：顶栏、筛选、分页条会跟着一起缩小，那不是要的效果。
  // 所以表格里自己接管双指手势，缩放写成一个 CSS 变量 `--zoom`，只挂在 #content 上 ——
  // 顶栏、筛选、分页条、底部状态条都不在这个容器里，天然不会被带到。
  // 画册和详情页都不做这一套：画册里卡片本来就是图，缩放没意义；详情页交还给浏览器自己的
  // 双指缩放（那里就是想让人捏着看）。
  var ZOOM_KEY = "cherysis_zoom";
  /** 画册卡片大小：以前是写死最小档，现在能在「设置 → 页面配置」里选（存本机，跟设备走） */
  var GALLERY_ZOOM_KEY = "cherysis_gallery_zoom";
  var ZOOMS = [0.75, 0.85, 1, 1.15, 1.3, 1.5]; // 走档位：连续缩放会让整张表每帧重排，手机上很卡
  var zoom = 1;

  /** 缩放是否作用在当前视图上：只有表格吃这一套 */
  function zoomActive() {
    return state.view === "list";
  }
  // 画册卡片大小：默认最小档（一屏放得最多，卡片上就编号 + 图 + 一行价，小一点也够认）
  var galleryZoom = ZOOMS[0];

  /** 把 zoom 落到 DOM 上。画册用 galleryZoom、表格用 zoom，切换视图时各归各的档 */
  function applyZoom() {
    var c = $("content");
    if (c) {
      c.style.setProperty("--zoom", String(zoomActive() ? zoom : galleryZoom));
    }
    var lab = $("zoomLabel"); // 筛选区里那个按钮上的百分比，展开时才在 DOM 里
    if (lab) {
      lab.textContent = Math.round(zoom * 100) + "%";
    }
    var row = $("zoomRow");
    if (row) {
      // 画册里这三个按钮点了也不会变，留着只会让人以为坏了
      row.style.display = zoomActive() ? "" : "none";
    }
  }

  function setZoom(z) {
    z = Math.min(ZOOMS[ZOOMS.length - 1], Math.max(ZOOMS[0], z));
    zoom = z;
    applyZoom();
    try {
      localStorage.setItem(ZOOM_KEY, String(z));
    } catch (e) {
      /* 隐私模式下写不了就算了，不影响用 */
    }
  }

  /** 画册卡片大小：与表格那套同一个档位表，各存各的 */
  function setGalleryZoom(z) {
    z = Math.min(ZOOMS[ZOOMS.length - 1], Math.max(ZOOMS[0], z));
    galleryZoom = z;
    applyZoom();
    try {
      localStorage.setItem(GALLERY_ZOOM_KEY, String(z));
    } catch (e) {
      /* 同上 */
    }
  }
  /** 每页多少款（本机设置）：改完回第 1 页 + 重画列表；非法值直接忽略 */
  function setPageSize(n) {
    n = num(n);
    if (PAGE_SIZES.indexOf(n) < 0) {
      return;
    }
    pageSize = n;
    try {
      localStorage.setItem(PAGE_SIZE_KEY, String(n));
    } catch (e) {
      /* 隐私模式下写不了就算了，本次照样生效 */
    }
    state.page = 0;
    renderList();
  }
  // 捏合算出来的是连续值：吸附到最近档位，跨档才变，否则手指一抖就重排一次
  function snapZoom(z) {
    var best = ZOOMS[2];
    var bd = Infinity;
    for (var i = 0; i < ZOOMS.length; i++) {
      var d = Math.abs(ZOOMS[i] - z);
      if (d < bd) {
        bd = d;
        best = ZOOMS[i];
      }
    }
    return best;
  }
  function stepZoom(dir) {
    var i = ZOOMS.indexOf(zoom);
    if (i < 0) {
      i = ZOOMS.indexOf(snapZoom(zoom));
    }
    if (i < 0) {
      i = 2;
    }
    i += dir;
    if (i < 0 || i >= ZOOMS.length) {
      return;
    }
    setZoom(ZOOMS[i]);
  }
  // 顶部搜索「全部」时扫这几列（与电脑版 KEYWORD_FIELDS 同一份清单）
  var KEYWORD_FIELDS = ["code", "name", "category", "series"];
  // 离散值列 → 勾选；数值列 → 区间。status 只有两种取值，勾选比写表达式顺手
  var ENUM_COLS = [
    ["category", "品类"],
    ["series", "系列"],
    ["grade", "等级"],
    ["status", "状态"],
  ];
  var NUM_COLS = [
    ["cost_price", "进价"],
    ["sale_price", "售价"],
    ["stock", "库存"],
  ];
  /**
   * 条件条（#activeBar）一行里最多露几颗**真条件**，剩下的收进「+N」。
   *
   * 2026-10-26 老板定：条件一多会换行、最多能占掉 3 行近 90px，一屏少看一个半商品；
   * 改成「永远一行 + 多余的收进 +N」，点开在下面补一块一个个撤。
   *
   * ⚠️ 这个数**没法用 getBoundingClientRect 现算**：手机版这套界面是"手机上跑网页"，
   *    首屏渲染那一刻 #activeBar 往往还没拿到宽度（display:none → show 是同一个 tick），
   *    量出来是 0，一算就得出"一颗都放不下"。而且同一份代码还要在电脑浏览器上给商家看，
   *    屏宽从 320 到 1920 都有 —— 按条数留位、文字长了让 pill 自己省略号，比按像素算稳。
   * ⚠️ 窄机（<360px）在 style.css 里改成 2 颗，见 @media (max-width: 359px)。
   */
  var PILL_LEAD_CAP = 3;
  // pill 上怎么称呼每一列（「搜哪一列」的下拉用的是同一批词）
  var SCOPE_LABEL = {
    all: "关键词",
    code: "编号",
    name: "名称",
    category: "品类",
    series: "系列",
    grade: "等级",
    status: "状态",
  };
  // ENUM_COLS 的字段 → 中文名（O(1) 查，别每次都遍历）
  var ENUM_COL_LABEL = {};
  ENUM_COLS.forEach(function (c) {
    ENUM_COL_LABEL[c[0]] = c[1];
  });
  // 「搜哪一列」里哪几列右边换成**下拉**（值少且封闭，选比手打准 —— 手打中文错一个字就是个空表）。
  // ⚠️ **系列不在里面**：它值可能很多，做成下拉会铺一长条（商家定的），照旧文字找。
  // 编号也不在里面 —— 它是"区间输入框"，不是点选。
  // ⚠️ 这里存的是**标记**不是中文名：字段名就是 scope 本身（`renderScopeValue(scope)`），
  //    中文名在 SCOPE_LABEL 里，别把两者混着用（拿中文名去查 state.filters.enum 会得到 undefined）。
  // 2026-10-12：品类/等级在手机版上原先是"一排圆片"，商家不要圆圈圈 —— 改成下拉，
  //    与桌面端对齐（client-product.js 的 KW_SELECT_SCOPES 就是这三个，那边注释写着同一个理由）。
  //    圆圈只留在筛选面板里：那边要多选，下拉给不了。
  var SCOPE_SELECT_COLS = { status: 1, category: 1, grade: 1 };
  /**
   * scope 选到这几列时，右边**不是文字框**（是区间输入 / 下拉），
   * 所以 `state.q` 那句文字**不参与过滤** —— 否则从"名称"切到"品类"，
   * 上一段文字会悄悄留着继续筛，看着像 bug。
   */
  function scopeUsesText(scope) {
    return !(scope === "code" || SCOPE_SELECT_COLS[scope]);
  }

  var SORT_LABEL = { code: "编号", stock: "库存少→多", sale: "售价低→高", new: "最近新建" };

  var $ = function (id) {
    return document.getElementById(id);
  };
  var esc = function (s) {
    return String(s === undefined || s === null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  };
  var num = function (v) {
    var n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  var money = function (v) {
    return "¥" + (Math.round(num(v) * 100) / 100).toLocaleString("zh-CN");
  };
  // 进价隐藏（2026-11-23 老板：偶尔把列表展示给别人看，不想露进价）。
  // 存本机 localStorage（跟设备走，不写共享库），⚙设置 → 页面配置里有开关。
  // 隐藏时所有进价渲染点统一显示 **；编辑入口一并锁住（不然 sheet 一弹数字就露馅了）。
  var costHidden = function () {
    try {
      return localStorage.getItem("cherysis_hide_cost") === "1";
    } catch (e) {
      return false;
    }
  };
  var setCostHidden = function (on) {
    try {
      localStorage.setItem("cherysis_hide_cost", on ? "1" : "0");
    } catch (e) {
      /* 隐私模式下存不了就算了，本次会话内仍生效 */
    }
  };
  var costText = function (v) {
    return costHidden() ? "**" : money(v);
  };

  // ---------- 与后端的通道 ----------
  var token = (function () {
    var m = /[?&]token=([^&]+)/.exec(location.search);
    if (m) {
      try {
        localStorage.setItem(TOKEN_KEY, decodeURIComponent(m[1]));
      } catch (e) {
        /* 隐私模式下写不了，忽略 */
      }
      return decodeURIComponent(m[1]);
    }
    try {
      return localStorage.getItem(TOKEN_KEY) || "";
    } catch (e) {
      return "";
    }
  })();

  /**
   * 这个**页面**的身份：每次打开页面现算一个随机串，不落盘。
   *
   * 干什么用：实时推送是"广播给所有连着的页面"的，而我自己那次操作的结果已经随
   * `/api/invoke` 的响应回来了 —— 服务端按这个身份把我自己发的事件跳过，避免同一件事
   * 被应用两遍（比如刚改完的售价又被广播回来覆盖一次正在编辑的格子）。
   *
   * 为什么**故意不存 localStorage**（早先存过，是个坑）：存了就是"一台设备一个身份"，
   * 于是同一个浏览器开两个标签页 = 两个连接同一个身份 → 我自己发的广播把**另一个标签页
   * 也跳过了**，看起来就是"另一个窗口不跟着变"（而那正是要测的跨端同步）。
   * 每次打开算新的才是对的：身份只需要在**这一个页面的生命周期**里稳定，
   * 不该跨页面、更不该跨标签页。顺带也不用管隐私模式写不了 storage 这件事。
   */
  var clientId = "c" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

  /** 一条消息 = 一次 POST；回包里的 posts 按序喂给 handlePost，logs 进底部状态条 */
  /** 后端这次回包里「失败 toast」的文本；没有就是空串 */
  function opFailedText(j) {
    var t = ((j && j.posts) || []).filter(function (m) {
      return m && m.type === "toast" && m.bad;
    })[0];
    return t ? String(t.text || "") : "";
  }

  function invoke(type, payload) {
    var msg = Object.assign({ type: type }, payload || {});
    return fetch("/api/invoke", {
      method: "POST",
      headers: Object.assign(
        {
          "Content-Type": "application/json",
          "x-cherysis-client": clientId,
        },
        token ? { "x-cherysis-token": token } : {},
      ),
      body: JSON.stringify(msg),
    })
      .then(function (r) {
        return r.json().then(function (j) {
          if (!r.ok) {
            throw new Error(j && j.error ? j.error : "HTTP " + r.status);
          }
          return j;
        });
      })
      .then(function (j) {
        (j.posts || []).forEach(handlePost);
        (j.logs || []).forEach(pushLog);
        // 后端发了「红色 toast」= 这次操作失败了。记在回包上，调用方据此走失败分支
        // （省得它们再去扫日志文本判成败）。
        j.__opFailed = (j.posts || []).some(function (m) {
          return !!m && m.type === "toast" && m.bad;
        });
        if (j.error) {
          pushLog("❌" + j.error);
        }
        return j;
      })
      .catch(function (err) {
        pushLog("❌连不上服务：" + (err && err.message ? err.message : err));
        throw err;
      });
  }

  /**
   * 图片版本号：**按商品编号记**，不再是一个全局数字。
   *
   * 为什么要改：服务端 /api/image 现在是 `max-age=0, must-revalidate` + ETag —— 浏览器每次
   * 都会回来问一句「还是那个吗」，没变就 304（只有请求头，一个图片字节都不传）。
   * 而换版本号 = 换 URL = 手机缓存里压根没这个新地址 = **必定 200 全量重下一遍**，
   * 等于把 ETag 这套"先问一句"白白绕过去。一屏画册几十张缩略图（实测一张 26KB），
   * 以前那个全局 +1 一次就是大几百 KB 白花。
   *
   * 所以现在的规矩：**只有这台设备自己刚改过图**（删/传）才 bump 那一个商品的号，
   * 让这一屏立刻看到真相；别人改的、或者单纯"我想再看一眼"（重读/自动刷新/下拉），
   * 一律**不换号** —— 交给浏览器拿 If-None-Match 去问，没变 304，变了 200，没了 404。
   */
  var imgVerByCode = {};
  function imgVerOf(code) {
    return imgVerByCode[code] || 0;
  }
  function bumpImg(code) {
    if (code) {
      imgVerByCode[code] = imgVerOf(code) + 1;
    }
  }

  function imgUrl(code, name, size, show) {
    // URL 上挂的版本号只是**兜底**，正常情况下"图变没变"是浏览器和服务端的事：
    // /api/image 带 `Cache-Control: private, max-age=0, must-revalidate` + ETag，
    // 没变回 304、变了回 200、没了回 404，前端 onerror 收尾。
    // 只有这台设备自己刚删/传过图才 bumpImg(code) 换号（见上面的注释）。
    var u =
      "/api/image?code=" + encodeURIComponent(code) + "&size=" + (size || "thumb") + "&v=" + imgVerOf(code);
    if (show) {
      u += "&show=1"; // 买家秀子夹（2026-11-21）
    }
    if (name) {
      u += "&name=" + encodeURIComponent(name);
    }
    if (token) {
      u += "&token=" + encodeURIComponent(token);
    }
    return u;
  }

  // ---------- 实时推送（SSE，设计稿 §4.2） ----------
  // 为什么要有它：`/api/invoke` 是"一问一答"。别人（或电脑版）改了数据、或者服务端那边
  // 有个要跑几分钟的后台任务在报进度，这些事都不会出现在**我这次请求**的响应里。
  //
  // 这里只做"接线"，一行业务判断都不加：
  //   post   → 直接喂给**已有的** handlePost（和响应里那些 posts 走同一条路，所以零改动）
  //   log    → 进日志区（排查时才看）
  //   changed→ 别人改过数据了：冒一个「🔄 有改动」按钮，不自动刷新（正在填表时被冲掉更糟）
  //   reset  → 断线太久、中间那段补不齐了：整表重读一次，免得拿着一份缺一段的数据继续用
  //
  // 断线重连**不用自己写**：EventSource 自带重试，而且重连时会带 Last-Event-ID，
  // 服务端按环形缓冲把断点之后的事件补发过来。所以这里只负责把状态显示出来。
  var es = null;
  var stale = false; // 「别人改过」角标：亮着就一直亮，直到用户自己重读一遍

  /** 底部那盏灯：on=连着、""=重连中、down=断了 */
  function setConn(kind) {
    var el = $("conn");
    if (!el) {
      return;
    }
    el.className = "conn" + (kind ? " " + kind : "");
    var t = $("connText");
    if (t) {
      t.textContent = kind === "on" ? "已连接" : kind === "down" ? "已断开" : "重连中…";
    }
  }

  /** 有改动：只点亮点，不动数据（用户正在填的那一格不能被别人的广播冲掉） */
  function markStale() {
    if (stale) {
      return;
    }
    stale = true;
    var b = $("staleDot");
    if (b) {
      b.style.display = "";
    }
  }

  /** 用户自己重读了一遍（或自动刷新补上了）→ 角标收起来 */
  function clearStale() {
    stale = false;
    var b = $("staleDot");
    if (b) {
      b.style.display = "none";
    }
  }

  /**
   * 这一刻能不能自动刷新。**绝不能把 <select> 算进"正在输入"**：焦点会赖在下拉框上，
   * 算进去等于把自动刷新永久按住（这个坑在电脑版 0.0.21 真出过一次）。
   */
  function isTypingNow() {
    var a = document.activeElement;
    if (!a) {
      return false;
    }
    var t = (a.tagName || "").toLowerCase();
    return t === "input" || t === "textarea" || !!a.isContentEditable;
  }

  /**
   * 别人改了东西 → 默认**自动**刷新（多端同步要的就是这个，每次手点等于没有）。
   * 两个例外必须守住，否则比看到旧数据更糟：
   *   ① 正在输入框里打字 → 整表重读会把正在填的那一格冲掉，等离开输入框再刷；
   *   ② 不在列表/画册页（正看详情、正填新建表单）→ 只亮角标，回到列表再刷。
   * reload() **不换图片版本号**：那会让一屏几十张缩略图全部 200 重下一遍。
   * 正确与否交给服务端 ETag —— 重绘出来的 <img> 会带着 If-None-Match 去问，
   * 没变 304（零字节）、变了 200、没了 404。
   */
  /**
   * 详情页开着时，把**图片这一块**单独重读一遍。
   *
   * 为什么非得单独来一下：`loadAll` 只换商品数据，详情页那几张图是走 `/api/images`
   * 单独取的，不在整表那份里。所以别人把某个商品的图删光之后 —— 列表/画册自己变了，
   * **详情页那几张还挂在那儿**，看着就像"手机删了、这边没反应"。
   * 只刷图片、不刷表单：图片不是用户能编辑的格子，重读不会冲掉他正在填的东西。
   */
  function refreshDetailMedia() {
    var d = state.detail;
    if (!d || !d.code) {
      return;
    }
    // 这里同样**不换版本号**（理由见 imgVerOf 那条注释）：loadImages 会把封面和
    // 封面区整块重画，新的 <img> 会带着 If-None-Match 去问服务器 —— 图真被删了服务端回 404，
    // 前端 onerror 立刻把它抹掉，效果一样，但没动的图一个字节都不用重下。
    loadShowImages(d.code); // 买家秀尾卡的张数也跟着别人端的增删走
    return loadImages(d.code);
  }

  /**
   * 下拉刷新 —— 手机上"我现在就想再看一眼"的手势入口。
   *
   * 自动刷新已经兜住大部分情况，但它有够不着的时候：推送没送到、通知被节流、
   * 或者纯粹想确认一次。这种时候下拉就行，不用满屏找按钮。
   *
   * 三条边界，缺一个就会变成"怎么滑都在刷新"：
   *   · 只有**已经滚到顶**才认这个手势，否则下拉就只是普通滚动；
   *   · 横着滑不认（表格要左右拖）；
   *   · 只认单指（双指留给缩放），且表格处于缩放状态时不插手。
   */
  function setupPullToRefresh(scrollEl, onRefresh) {
    if (!scrollEl) {
      return;
    }
    var bar = document.createElement("div");
    bar.className = "ptr";
    var txt = document.createElement("span");
    bar.appendChild(txt);
    scrollEl.insertBefore(bar, scrollEl.firstChild);

    var TRIGGER = 56; // 松手触发的阈值（阻尼之后的像素）
    var MAXH = 84;
    var startY = 0;
    var startX = 0;
    var pulling = false;
    var armed = false;
    var busy = false;

    function setBar(h, t) {
      bar.style.height = h + "px";
      txt.textContent = t;
    }
    function reset() {
      pulling = false;
      armed = false;
      bar.classList.remove("on");
      setBar(0, "");
    }

    scrollEl.addEventListener(
      "touchstart",
      function (e) {
        if (e.touches.length !== 1 || busy || zoomActive()) {
          pulling = false;
          return;
        }
        startY = e.touches[0].clientY;
        startX = e.touches[0].clientX;
        pulling = scrollEl.scrollTop <= 0; // 已经在顶部时，下拉才是"刷新"的意思
        armed = false;
      },
      { passive: true }
    );

    scrollEl.addEventListener(
      "touchmove",
      function (e) {
        if (!pulling || e.touches.length !== 1) {
          return;
        }
        var dy = e.touches[0].clientY - startY;
        var dx = e.touches[0].clientX - startX;
        // 往上滑、或者横着滑 → 交还给原生滚动
        if (dy <= 0 || Math.abs(dx) > Math.abs(dy)) {
          reset();
          return;
        }
        var h = Math.min(dy * 0.45, MAXH); // 阻尼：手指走 2px、条子长 1px
        armed = h >= TRIGGER;
        bar.classList.add("on");
        setBar(Math.round(h), armed ? "↑ 松手刷新" : "↓ 下拉刷新");
      },
      { passive: true }
    );

    scrollEl.addEventListener("touchend", function () {
      if (!pulling) {
        return;
      }
      if (!armed) {
        reset();
        return;
      }
      busy = true;
      bar.classList.add("on");
      setBar(32, "🔄 刷新中…");
      var done = function () {
        reset();
        busy = false;
      };
      try {
        onRefresh(done);
      } catch (err) {
        done();
      }
      // 兜底：回调忘了喊 done 也别一直顶在那儿
      setTimeout(function () {
        if (busy) {
          done();
        }
      }, 4000);
    });
  }

  /** 收尾统一：刷新动作可能是异步的，回来时把提示条收掉 */
  function whenDone(r, done) {
    if (r && typeof r.then === "function") {
      r.then(done, done);
    } else {
      done();
    }
  }

  /**
   * 详情页封面的大图。**name 必须带上当前第一张的文件名**，别偷懒传空串。
   *
   * 之前就是传了空串：URL 只剩 `?code=X&size=full&v=N`，而"第一张"是哪个由服务端临时算。
   * 于是删掉第一张之后 —— URL 一字不差，浏览器直接把缓存里的旧图顶出来，
   * 表现就是「下面一排小图都对了，就上面那张大的还是旧的」（小图 URL 都带 name，所以它们没事）。
   * 带上文件名就等于给 URL 做了内容寻址：图一换，URL 必变，任何缓存都顶不住。
   *
   * 另外两件事：
   *   · 用 mid 而不是 full —— 手机拍的原图实测 7.9MB，而这块屏幕上就几百像素宽，
   *     拉原图纯属浪费；mid 是服务端等比缩到 1024 的 webp，小一个数量级。
   *     要看细节（灯箱里放大看）才用 full，那是另一处。
   *   · onerror 自删：图真没了服务端回 404，不留浏览器的「碎图」占位符 ——
   *     那玩意儿看着像"还有图、只是坏了"，其实该表达的是"没图了"。
   */
  function setCoverImg(code, name) {
    var cover = $("dCover");
    if (!cover) {
      return;
    }
    var im = document.createElement("img");
    im.alt = "";
    im.onerror = function () {
      im.remove();
    };
    im.src = imgUrl(code, name || "", "mid");
    cover.innerHTML = "";
    cover.appendChild(im);
  }

  /**
   * 详情页封面的**空态**。清单到手发现一张图都没有时走这里。
   *
   * 为什么不靠 setCoverImg 那个 onerror 兜底：那条路只把碎图抹掉，留下一块空白 ——
   * 0.0.32 曾特意把「还没有图片，点右上📷传图」删掉改成"留空条"，结果就是一个
   * 空白方框比文字更像页面坏了。现在**单图/无图时缩略图条也不出现了**，
   * 空态更得给一句引导，否则整块什么都没。
   */
  function setCoverEmpty() {
    var cover = $("dCover");
    if (!cover) {
      return;
    }
    cover.innerHTML =
      '<div class="cover-empty">还没有图片<br />点右上角 📷 拍一张，或从相册选</div>';
  }

  function tryAutoRefresh() {
    // ① 正停在详情页：图片**必须**自己刷（loadAll 碰不到它），但可以放心刷——
    //    图片不是用户能编辑的格子，重读不会冲掉他正在填的名称/价格。
    //    ⚠️ 之前把这句写在下面 return 之后，等于详情页永远刷不到，
    //    表现就是「别人删了图，我这边详情页还挂着旧图」。
    if (state.view === "detail") {
      clearStale();
      refreshDetailMedia();
      toast("🔄别人改了，图片已刷新");
      return;
    }
    // ② 正在输入框里打字 → 整表重读会把正在填的那一格冲掉，等离开输入框再刷
    if (isTypingNow()) {
      markStale();
      return;
    }
    if (state.view === "list" || state.view === "gallery") {
      clearStale();
      reload(); // 不换版本号：画册重绘后每张图自己去问 ETag，没变的 304，只有真变了的才重下
      toast("🔄别人改了，已自动刷新");
      return;
    }
    // ③ 新建/设置这类页面：重读会把正在填的表单冲掉，只亮角标
    markStale();
  }

  function connectEvents() {
    if (typeof EventSource === "undefined") {
      // 老浏览器：退回"手动刷新"那套，功能不少，只是别人改了不会提示
      setConn("");
      pushLog("ℹ️这个浏览器不支持实时推送：别人改了数据，点「🔄 重新从数据库读一遍」");
      return;
    }
    var url =
      "/api/events?client=" +
      encodeURIComponent(clientId) +
      (token ? "&token=" + encodeURIComponent(token) : "");
    es = new EventSource(url);
    es.addEventListener("open", function () {
      setConn("on");
    });
    es.addEventListener("error", function () {
      // 断线（EventSource 自己会重连）；它彻底放弃时 readyState 是 CLOSED，
      // 那种情况基本只有两种：服务停了、token 不对。
      var dead = es && es.readyState === 2;
      setConn(dead ? "down" : "");
      if (dead) {
        pushLog(
          "❌实时推送连不上了（服务停了？地址里的 token 不对？）。别人改了数据不会自动提示，" +
            "点「🔄 重新从数据库读一遍」手动拿最新。",
        );
      }
    });
    es.addEventListener("post", function (e) {
      var m = null;
      try {
        m = JSON.parse(e.data);
      } catch (err) {
        return; // 半截 JSON：丢掉这一条，不值得把页面弄崩
      }
      handlePost(m);
    });
    es.addEventListener("log", function (e) {
      pushLog(e.data);
    });
    es.addEventListener("changed", function () {
      tryAutoRefresh(); // 自动刷新；正在打字/不在列表页时退化成「只亮角标」
    });
    /**
     * 网页版配置被改了（2026-11-14）：电脑面板上点「一键同步」后，服务会当场重读配置，
     * 顺手推这个事件。设置页正开着就重画 —— 不然人要退出再进来才看得到，
     * 还以为是没生效（老板原话：「一键同步没有把配置那块 UI 界面刷新」）。
     */
    es.addEventListener("config", function (e) {
      var what = "";
      try {
        what = (JSON.parse(e.data).done || []).join("、");
      } catch (err) {
        /* 半截 JSON：只知道"变了"就够了 */
      }
      if ($("screen-settings").classList.contains("show")) {
        renderSettings();
      }
      pushLog("ℹ️网页版配置已更新" + (what ? "：" + what : "") + "（不用重启服务）");
    });
    // 打字时被按住的那次刷新，在离开输入框后补上（focusout 会冒泡，一个监听就够）
    document.addEventListener("focusout", function () {
      setTimeout(function () {
        if (stale) {
          tryAutoRefresh();
        }
      }, 60);
    });
    // 重活排队（生成共享缩略图 / 九宫格）：手机端目前还没有触发这些活儿的入口，
    // 所以先只把它写进日志 —— 将来在手机上开出图按钮时，直接用这个事件显示
    // 「正在生成 X / 前面还有 N 个」，不用再改服务端。
    es.addEventListener("queue", function (e) {
      var s = null;
      try {
        s = JSON.parse(e.data);
      } catch (err) {
        return;
      }
      if (s && s.running) {
        pushLog(
          "⏳正在" + s.running + (s.waiting && s.waiting.length ? "（后面还排着 " + s.waiting.length + " 个）" : ""),
        );
      }
    });
    es.addEventListener("reset", function () {
      pushLog("ℹ️断线太久，中间的变化补不齐了，重新整表读一遍");
      invoke("loadAll");
    });
  }

  // ---------- 收到的消息 ----------
  function handlePost(m) {
    if (!m || !m.type) {
      return;
    }
    // 独立功能文件（如进货单）自己的回包：**先喂给它们**，再走下面这条主链。
    // 主链碰到不认识的 type 本来就会忽略，所以同一种消息两边都能挂。
    // 包一层 try：某个功能自己的回包处理炸了，不该把主链（商品这边）一起带崩。
    var hooks = msgHooks[m.type];
    if (hooks) {
      for (var hi = 0; hi < hooks.length; hi++) {
        try {
          hooks[hi](m);
        } catch (e) {
          pushLog("❌回包处理出错：" + (e && e.message ? e.message : e));
        }
      }
    }
    if (m.type === "toast") {
      // 后端显式发的一行提示（bad=true 走红样式）。成败由后端说了算，
      // 不用前端再去扫日志字符串猜 —— 那种做法改一句文案就失灵。
      toast(m.text || "", !!m.bad);
      return;
    }
    if (m.type === "productsLoaded") {
      state.products = m.products || [];
      state.alert = num(m.stockAlert);
      // ===== 套装（可整体移除）===== 套装的含 N 件/合计跟着整表一起来，画册卡片和列表要用
      state.setSummaries = m.setSummaries || {};
      renderList();
      resyncDetailPos(); // 正在看详情时，翻页按钮的位置和边界要跟着新数据重算
      fillCategoryList();
      // 手里已经是全表最新的一份了，「有改动」角标就该收起来。
      // 不管是"我自己点的重读"还是"别人重读时广播给我的" —— 两种情况数据都新了。
      clearStale();
      // ===== 套装（可整体移除）=====
      // 正开着套装详情时顺手把清单再要一遍：子商品可能刚被别人改过价，
      // 合计区那三个数（含N件/合计进价/合计售价）是现算的，得跟着刷新 ——
      // 不然"整表都新了、就合计区还是旧数"，这种局部陈旧最容易误导人。
      if (state.detail && num(state.detail.kindOf) === 1) {
        invoke("setMembers", { code: state.detail.code }).catch(function () {
          /* 连不上就算了，日志里有 */
        });
      }
    } else if (m.type === "productsDelta") {
      // 后端改完一条只回传这一条（不是整表），详情页失焦即存就靠它同步售价 ——
      // 改进价/等级时后端会按规则重算售价，但不会告诉前端算成了多少，
      // 只有这个 delta 里带。没有它就得整表 loadAll 回读，那会把用户正在填的其它格子冲掉。
      applyDelta(m.products || [], m.removed || []);
    } else if (m.type === "imageStatsLoaded") {
      state.imgStats = m.stats || {};
      state.imgStatsLoaded = true;
      if (state.panelOpen) {
        // 只重画圆片：整块重画会把用户**正在输入**的区间数字冲掉（手机上后端回得慢，
        // 这个回包经常正好落在打字中间）。折叠状态在 state.openGroups 里，重画不会折回去。
        if (!filterBodyHasFocus()) {
          refreshFilterGroups();
        }
      }
      renderList(); // 已经勾了「无图」的话，这一下才筛得出来
    } else if (m.type === "rulesLoaded") {
      state.rules = m.rules || [];
      fillGradeSelect();
      updateRuleHint();
    } else if (m.type === "settingsLoaded") {
      state.settings = m.settings || {};
      if ($("screen-settings").classList.contains("show")) {
        renderSettings();
      }
    } else if (m.type === "toast") {
      pushLog(m.text);
    } else if (m.type === "dbOpError") {
      // 后端把「改了但没落库」说清楚（如改号时图片文件夹改名冲突）：日志照写，同时弹给用户看
      pushLog("❌" + m.message);
      toast(m.message, true);
    } else if (m.type === "setMembers") {
      // ===== 套装（可整体移除）===== 套装详情页的主数据：子商品清单 + 现算出来的三个合计。
      // 顺手把 state.setSummaries 更新掉，画册卡片上的「含 N 件」才跟着变。
      state.setItems = m.items || [];
      // members 必须带上：这里整条覆盖整表下发的那份汇总，漏了 members 的话
      // 进一次套装详情再回画册，卡片上的子编号行就消失（2026-10-25 老板踩到）。
      state.setSummaries[m.code] = {
        count: num(m.count),
        sumCost: num(m.sumCost),
        sumSale: num(m.sumSale),
        members: (m.items || []).map(function (it) {
          return String(it.code);
        }),
      };
      renderSet();
      renderList();
    } else if (m.type === "setOfCode") {
      // ===== 套装（可整体移除）===== 这个商品被哪些套装用了（子商品详情页顶部那一行）
      state.setOf = m.sets || [];
      renderSetOf();
    }
  }

  /** 把后端回传的单条改动并进 state.products，不整表重拉 */
  function applyDelta(products, removed) {
    (removed || []).forEach(function (id) {
      state.products = state.products.filter(function (p) {
        return num(p.id) !== num(id);
      });
    });
    (products || []).forEach(function (up) {
      var hit = false;
      for (var i = 0; i < state.products.length; i++) {
        if (num(state.products[i].id) === num(up.id)) {
          state.products[i] = up;
          hit = true;
          break;
        }
      }
      if (!hit) {
        state.products.push(up);
      }
    });
    renderList();
    resyncDetailPos();
    syncDetailFromDelta(products);
    // ===== 套装（可整体移除）=====
    // 套装的价格区有个「比合计」= 本套装售价 − 子商品合计售价。改了售价（或被后端重算）之后
    // 那一行得跟着变，否则会一直显示改之前的差额 —— 那种"界面在说谎"最难被发现。
    // 只刷合计区：改售价不会改动清单，没必要把清单重画一遍。
    if (state.detail && num(state.detail.kindOf) === 1) {
      renderSetSum();
    }
  }

  // 详情页表单 ↔ 商品字段的对应表：[输入框 id, 字段名, 文本/数字/整数]
  var DETAIL_FIELDS = [
    // 编号排第一格：它是图片文件夹名/导入锚点，平时基本不动，但需要能改（改号会连带改图片夹）
    ["fCode", "code", "text"],
    ["fName", "name", "text"],
    ["fCost", "cost_price", "num"],
    ["fSale", "sale_price", "num"],
    // 等级也放进来：后端改等级会按新规则重算售价（product.ts 的 grade 分支），
    // 与列表里改等级同一口径。选项是下拉，所以 syncDetailFromDelta 里单独处理
    ["fGrade", "grade", "int"],
    ["fStock", "stockTotal", "int"],
    ["fCategory", "category", "text"],
    ["fSeries", "series", "text"],
    // 备注：唯一允许空格的文本字段，放最后
    ["fRemark", "remark", "text"],
  ];

  /**
   * 详情页里**不允许出现空格**的文本字段 —— 与电脑版 FIELD_SPECS 的 noSpace 同一份口径
   * （productFields.ts / client-core.js 里 name/category/series/purchase_link 都标了 noSpace）。
   *
   * 为什么必须有这一条：粘贴导入是按**空白**分列的（rowParse.ts 的 splitCells 用
   * `[,;，；\s]+`），「每日销售」批量粘贴更是拿空格当分隔符。所以名称里一旦有空格，
   * 导入时那一行会从空格处劈开、后面所有列整体错位。这不是审美要求，是导入的前提。
   *
   * 手机版原来没有这道校验，只能把值发给后端、被拒、再靠 toast 告诉用户；
   * 现在在本地就拦下来，和电脑版"边输边提示"一致。
   */
  var NO_SPACE_TEXT_FIELDS = { name: 1, category: 1, series: 1, purchase_link: 1 };

  /**
   * delta 回来后把详情页表单同步一遍。
   * 正在编辑的那一格跳过（document.activeElement）—— 否则打字打到一半会被回读冲掉。
   */
  function syncDetailFromDelta(products) {
    var d = state.detail;
    if (!d) {
      return;
    }
    var up = null;
    products.forEach(function (p) {
      if (num(p.id) === num(d.id)) {
        up = p;
      }
    });
    if (!up) {
      return;
    }
    DETAIL_FIELDS.forEach(function (f) {
      var el = $(f[0]);
      if (!el || document.activeElement === el) {
        return;
      }
      if (f[1] === "grade") {
        // 等级是下拉：得先把选项补齐（这个商品可能挂着一个"规则已经没了"的等级，
        // 不补的话 select.value 会设不进去、显示成空白，用户一碰就把等级改掉了）
        fillDetailGradeSelect(num(up.grade), num(up.price_manual));
        d.orig.grade = num(up.price_manual) === 1 ? 0 : num(up.grade);
        return;
      }
      var isText = f[2] === "text";
      var v = isText ? String(up[f[1]] === undefined || up[f[1]] === null ? "" : up[f[1]]) : String(num(up[f[1]]));
      if (el.value !== v) {
        el.value = v;
      }
      d.orig[f[1]] = isText ? v : num(up[f[1]]);
    });
    d.status = num(up.status) === 1 ? 1 : 0;
    syncStatusBtn();
    // 编号变了（改号成功，或改号冲突被后端退回）：标题和图片目录都得跟着换，
    // 否则标题还挂着旧编号、图还指着旧文件夹。
    var newCode = String(up.code || "");
    if (newCode && newCode !== d.code) {
      d.code = newCode;
      $("dTitle").textContent = newCode + " " + (up.name || "");
      loadImages(newCode);
      loadShowImages(newCode); // 改号 = 图片夹整个改名（买家秀子夹跟着走），清单按新编号重读
    }
  }

  function pushLog(text) {
    var t = String(text === undefined || text === null ? "" : text);
    // 带换行的多行日志按行拆开，底部条只显示最后一行
    t.split(/\r?\n/).forEach(function (line) {
      if (line.trim()) {
        state.logs.push(line);
      }
    });
    if (state.logs.length > 300) {
      state.logs.splice(0, state.logs.length - 300);
    }
    // 底部不再滚日志文字：结果统一走提示浮层，日志是排查时才点开看的东西。
    // 日志 2026-10-12 从"底部细条弹的浮层"改成「设置 → 日志」页签 —— 只有正在看那一页时才重画，
    // 别的页签上攒日志纯属白花时间（pushLog 每次操作都会走）。
    if (isLogTabVisible()) {
      renderLogs();
    }
  }

  // ---------- 给用户看的提示 ----------
  // 日志是排查用的，不该要求普通用户去读它：操作结果（成功/失败/编号重复）一律走这个
  // 浮层，日志照旧写满（想看的人点底部那个「日志」按钮）。
  var toastTimer = null;
  /**
   * `bad` = 红底（失败）。`ms` = 停多久，默认 **2800**。
   *
   * 为什么要能单独调时长（2026-10-17 晚）：导出那句提示里带着**文件名 + 大小**
   * （回头找哪张表全靠它），而下载本身在桌面浏览器上多半是静默的 —— 要么只闪一下
   * 下载气泡，要么等你选保存位置（那个框比这条提示**晚**出现，别指望它）。
   * 2.8 秒里没看清，就只能去下载目录里猜。
   * 别顺手把默认值也调大：常规提示 2.8 秒是他已经习惯的节奏，只有"信息量大又丢不得"
   * 的那几句才传长一点（目前只有导出这一处，见 purchase.js 的 purchaseXlsxDone）。
   */
  function toast(text, bad, ms) {
    var el = $("toast");
    if (!el) {
      return;
    }
    el.textContent = String(text === undefined || text === null ? "" : text);
    el.className = "toast show" + (bad ? " bad" : "");
    if (toastTimer) {
      clearTimeout(toastTimer);
    }
    toastTimer = setTimeout(function () {
      el.className = "toast";
    }, typeof ms === "number" && ms > 0 ? ms : 2800);
  }

  /**
   * 「设置 → 日志」这一页此刻是不是正显示着。
   * 日志是每来一条就 push 的东西，不在看那一页时重画等于白干（列表页上 pushLog 很频繁）。
   * ⚠️ 判定只看 display：showSettingsTab 把它设成 ""/none，HTML 里初始就是 none。
   */
  function isLogTabVisible() {
    var p = $("tabLog");
    return !!p && p.style.display !== "none";
  }

  function renderLogs() {
    // 清空之后（或者服务刚起来、还什么都没干时）不能留一片白 —— 一片白看着像"页面坏了"，
    // 写一行灰字说明"是真没有"，人才敢接着用。
    if (!state.logs.length) {
      $("logList").innerHTML = '<p class="muted small">（现在是空的。之后的操作会一条条记在这儿）</p>';
      return;
    }
    $("logList").innerHTML = state.logs
      .slice(-200)
      .map(function (l) {
        return '<div class="line">' + esc(l) + "</div>";
      })
      .join("");
  }

  // ---------- 编号范围筛选 ----------
  // 这一段的口径与电脑版 client-product.js 的「编号列筛选」逐字一致（含补零、裸数字按 A 段、
  // 单值精确匹配、写错时 bad=true 不静默出空表）。两份代码物理分离（手机页是独立静态文件，
  // 引不到 client-product.js），所以改了一边另一边必须跟着改 —— scripts/check-shopTool-parity.cjs
  // 会同时跑两边的 parseCodeQuery 比对输出，只改一处会直接红。
  // 一个范围项：字母+数字 ~ 字母+数字。normalizeCodeQuery 会先把 ~ 两侧空格吸掉，这里保持紧凑匹配
  var CODE_TERM_RE = /^([A-Za-z]?)(\d{1,4})\s*~\s*([A-Za-z]?)(\d{1,4})$/;
  // 列表分隔（2026-12-03 老板拍板）：空格为主——跟名称搜索的空格习惯统一，微信/备忘录粘贴的
  // 空格（或换行）编号串直接可用；逗号/顿号/分号保留兼容，老写法不失效。与电脑版逐字一致。
  var CODE_LIST_RE = /[\s,，、;；]+/;
  var CODE_HAS_RANGE_RE = /~/;

  /**
   * 把中文输入法打出来的全角符号规整成 ASCII 再去解析（与电脑版 client-product.js 的
   * normalizeCodeQuery 逐字一致 —— 改一边必须改另一边，check-shopTool-parity 会比对）。
   *
   * 手机上是中文输入法，波浪号默认就是全角「～」，而 CODE_TERM_RE 只认 ASCII 的 ~（U+007E）。
   * 于是同一个「A1～A33」在电脑键盘上筛得出来，在手机上直接判成写错、一个都不命中，
   * 看着就是「填了没反应」—— 这就是「电脑没问题、手机不行」的真正原因。
   *
   * 只归这几类语义无歧义的字符：
   *  - ～ U+FF5E 全角波浪号、〜 U+301C 波折号 → ~（都是「到」）
   *  - ，U+FF0C 全角逗号 → ,、、U+3001 顿号 → ,（分隔符，与 CODE_LIST_RE 配套）
   *  - 全角空格 → 半角
   *  - ~ 两侧空格吸掉：空格现在是分隔符，不吸的话「L1 ~ L33」会被按空格拆成三段废掉——
   *    先把区间缝回一个词，再按空格分段。
   */
  function normalizeCodeQuery(raw) {
    return String(raw === undefined || raw === null ? "" : raw)
      .replace(/[\uFF5E\u301C]/g, "~")
      .replace(/\uFF0C/g, ",")
      .replace(/\u3001/g, ",")
      .replace(/\u3000/g, " ")
      .replace(/\s*~\s*/g, "~");
  }
  var CODE_BAD_HINT = {
    mixedPrefix: "两侧字母不一致：请用同一个字母，如 A1~A33",
    halfPrefix: "字母要么两端都写（A1~A33），要么两端都不写（1~33）",
    reversed: "区间反了，请从小到大写，如 A1~A33",
    invalid: "解析不出合法区间：格式为 字母+数字~字母+数字，如 A1~A33",
  };

  /** 单个编号词元 → {p,n}；字母可省（按 A 段）。bareAsA=false 时要求必须带字母。 */
  function parseCodeTok(s, bareAsA) {
    var m = String(s === undefined || s === null ? "" : s)
      .trim()
      .match(/^([A-Za-z]?)(\d{1,4})$/);
    if (!m) {
      return null;
    }
    if (!m[1] && bareAsA === false) {
      return null;
    }
    var n = Number(m[2]);
    if (!Number.isInteger(n) || n < 0 || n > 9999) {
      return null;
    }
    return { p: (m[1] || "A").toUpperCase(), n: n }; // 排序/区间比对用，与电脑端 parseCodeTok 逐字一致（parity 钉着）
  }

  /** 解析编号表达式 → { terms, bad, msg }：空格分段（兼容逗号）取并集；含 ~ 走区间，带字母单值走精确，其余走子串。 */
  function parseCodeQuery(raw) {
    var q = { terms: [], bad: false, msg: "" };
    var groups = normalizeCodeQuery(raw).split(CODE_LIST_RE);
    for (var i = 0; i < groups.length; i++) {
      var s = groups[i].trim();
      if (!s) {
        continue;
      }
      if (!CODE_HAS_RANGE_RE.test(s)) {
        var one = parseCodeTok(s, false);
        q.terms.push(one ? { kind: "range", p: one.p, lo: one.n, hi: one.n } : { kind: "text", s: s.toLowerCase() });
        continue;
      }
      var m = s.match(CODE_TERM_RE);
      if (!m) {
        if (!q.bad) {
          q.bad = true;
          q.msg = "「" + s + "」" + CODE_BAD_HINT.invalid;
        }
        continue;
      }
      var p1 = m[1].toUpperCase();
      var p2 = m[3].toUpperCase();
      var why = "";
      if (p1 && p2 && p1 !== p2) {
        why = CODE_BAD_HINT.mixedPrefix;
      } else if (!!p1 !== !!p2) {
        why = CODE_BAD_HINT.halfPrefix;
      }
      var lo = Number(m[2]);
      var hi = Number(m[4]);
      if (!why && lo > hi) {
        why = CODE_BAD_HINT.reversed;
      }
      if (why) {
        if (!q.bad) {
          q.bad = true;
          q.msg = "「" + s + "」" + why;
        }
        continue;
      }
      q.terms.push({ kind: "range", p: p1 || p2 || "A", lo: lo, hi: hi });
    }
    return q;
  }

  function matchCodeRange(code, t) {
    var c = parseCodeTok(code);
    if (!c || c.p !== t.p) {
      return false;
    }
    return c.n >= t.lo && c.n <= t.hi;
  }

  function matchCodeQuery(code, q) {
    if (!q || q.bad || !q.terms.length) {
      return !q || !q.bad;
    }
    for (var i = 0; i < q.terms.length; i++) {
      var t = q.terms[i];
      if (t.kind === "range") {
        if (matchCodeRange(code, t)) {
          return true;
        }
      } else if (String(code === undefined || code === null ? "" : code).toLowerCase().indexOf(t.s) >= 0) {
        return true;
      }
    }
    return false;
  }

  /**
   * 当前生效的编号表达式。**只有一个出处**：scope 选「编号」时就是搜索框那一句。
   * （原先筛选面板里另有一组「编号范围」，同一个东西两套入口 —— 2026-10-11 并成一处。）
   */
  function codeExpr() {
    return state.scope === "code" ? state.q : "";
  }

  /** parseCodeQuery 的一格记忆：一次渲染会多次取 filtered()，别重复解析。 */
  var _cqRaw = null;
  var _cqParsed = null;
  function codeQuery() {
    var raw = codeExpr();
    if (raw !== _cqRaw) {
      _cqRaw = raw;
      _cqParsed = parseCodeQuery(raw);
    }
    return _cqParsed;
  }

  // ---------- 列表 / 画册 ----------
  /** 枚举列取值 → 界面上的键；status 转成中文那两个值以外的内部键，避免中英文混着存 */
  function enumKeyOf(field, p) {
    if (field === "status") {
      return num(p.status) === 1 ? "off" : "on";
    }
    // ===== 套装（可整体移除）=====
    // 「只看套装」走的就是这一条：kind 当普通离散列处理，用同一套勾选机制，
    // 天然与其它条件 AND 叠加（决策 8：不加第三种视图，把它做成筛选）。
    if (field === "kind") {
      return num(p.kind) === 1 ? "1" : "0";
    }
    if (field === "img") {
      var c = state.imgStats[p.code];
      // 还没统计过就返回空串：这时「无图」不该把人筛掉（否则一开筛选就空表，看着像坏了）
      return c === undefined ? "" : num(c) > 0 ? "1" : "0";
    }
    return String(p[field] === undefined || p[field] === null ? "" : p[field]);
  }

  function matchEnum(p) {
    var e = state.filters.enum;
    for (var field in e) {
      var set = e[field];
      var keys = Object.keys(set);
      if (!keys.length) {
        continue;
      }
      var v = enumKeyOf(field, p);
      if (!set[v]) {
        return false;
      }
    }
    return true;
  }

  function matchNum(p) {
    var n = state.filters.num;
    for (var field in n) {
      var r = n[field];
      if (r.min === "" && r.max === "") {
        continue;
      }
      var v = field === "stock" ? num(p.stockTotal) : num(p[field]);
      if (r.min !== "" && v < Number(r.min)) {
        return false;
      }
      if (r.max !== "" && v > Number(r.max)) {
        return false;
      }
    }
    return true;
  }

  function sortList(list) {
    var s = state.sort;
    var out = list.slice();
    if (s === "stock") {
      out.sort(function (a, b) {
        return num(a.stockTotal) - num(b.stockTotal);
      });
    } else if (s === "sale") {
      out.sort(function (a, b) {
        return num(a.sale_price) - num(b.sale_price);
      });
    } else if (s === "new") {
      out.sort(function (a, b) {
        return num(b.id) - num(a.id);
      });
    } else {
      // 默认按编号：后端 SELECT 已经 ORDER BY code，但位数不一致时（L1 与 L001）
      // 字符串顺序会错，这里按「字母段 + 数字」排，与电脑版排序同一口径
      out.sort(function (a, b) {
        var ca = parseCodeTok(a.code, false);
        var cb = parseCodeTok(b.code, false);
        if (ca && cb) {
          if (ca.p !== cb.p) {
            return ca.p < cb.p ? -1 : 1;
          }
          return ca.n - cb.n;
        }
        return String(a.code || "").localeCompare(String(b.code || ""), "zh-Hans-CN");
      });
    }
    return out;
  }

  function filtered() {
    var scope = state.scope;
    // 右边是"点选/区间"控件的那几列，搜索词不参与过滤（那些列已经由各自的控件精确筛了；
    // 留着上一段文字继续筛，人只会觉得「我明明没输东西，怎么少了」）
    var q = scopeUsesText(scope) ? state.q.trim().toLowerCase() : "";
    // 名称档空格 = 或者（OR，2026-11-26 老板定的语义）：「蓝色 手链」= 名称含蓝色
    // 或含手链都显示（任意一个子串命中就出来）。只改名称档，「全部」档的拼句玩法不动。
    var nameTerms = scope === "name" ? q.split(/[\s\u3000]+/).filter(Boolean) : [];
    var cq = codeQuery();
    var out = state.products.filter(function (p) {
      // 「已勾选」视图（甲）：跟其它条件叠加 —— 搜了字再开它 = 勾过的且匹配搜索的
      if (state.selOnly && !state.selIds[p.id]) {
        return false;
      }
      if (!matchCodeQuery(p.code, cq)) {
        return false;
      }
      if (!matchEnum(p) || !matchNum(p)) {
        return false;
      }
      if (!q) {
        return true;
      }
      // 选了列就只搜那一列（子串）；「全部」是跨列 OR。
      // 电脑版「全部」还有「跨字段空格拼接」和「编号去零兜底」两条历史行为，手机上没继承：
      // 手机上手打空格少，去零兜底又容易把「香薰 12」捞出一堆编号，看着像 bug。
      if (scope !== "all") {
        if (scope === "name") {
          for (var ti = 0; ti < nameTerms.length; ti++) {
            if (String(p.name === undefined || p.name === null ? "" : p.name).toLowerCase().indexOf(nameTerms[ti]) >= 0) {
              return true;
            }
          }
          return false;
        }
        return String(p[scope] === undefined || p[scope] === null ? "" : p[scope]).toLowerCase().indexOf(q) >= 0;
      }
      for (var i = 0; i < KEYWORD_FIELDS.length; i++) {
        var v = String(p[KEYWORD_FIELDS[i]] === undefined || p[KEYWORD_FIELDS[i]] === null ? "" : p[KEYWORD_FIELDS[i]]);
        if (v.toLowerCase().indexOf(q) >= 0) {
          return true;
        }
      }
      return false;
    });
    var list = sortList(out);
    // 名称搜索排序（2026-11-27 老板）：命中词数多的排前面；平手保持原顺序 ——
    // 默认档原顺序就是编号字典序（sortList 的 parseCodeTok 那套），换了库存/售价等
    // 排序平手就按那个排。稳定排序平手不会打乱 sortList 给的次序；电脑端同一口径。
    if (scope === "name" && nameTerms.length) {
      var hits = [];
      for (var hi = 0; hi < list.length; hi++) {
        var pnm = String(list[hi].name === undefined || list[hi].name === null ? "" : list[hi].name).toLowerCase();
        var hn = 0;
        for (var tj = 0; tj < nameTerms.length; tj++) {
          if (pnm.indexOf(nameTerms[tj]) >= 0) {
            hn++;
          }
        }
        hits.push(hn);
      }
      var dec = list.map(function (p, i2) { return { p: p, h: hits[i2] }; });
      dec.sort(function (a, b) { return b.h - a.h; });
      list = dec.map(function (x) { return x.p; });
    }
    return list;
  }

  function isLow(p) {
    return state.alert > 0 && p.status !== 1 && num(p.stockTotal) <= state.alert;
  }

  // ===== 套装（可整体移除）===== 「套装」快捷视图状态（2026-10-26）：
  // 点它 = 画册 + 自动套上「只看套装」筛选（kind={"1":true}，跟漏斗是同一份 filters）；
  // kind 筛选被撤掉时（胶囊✕/清除全部）自动退出，回退到进来之前的视图 —— 三颗页签必须有一颗亮。
  var setViewChild = false;
  var setViewPrevKind = null;
  var setViewPrevView = "gallery";
  var exitSetView = function () {
    if (!setViewChild) {
      return;
    }
    setViewChild = false;
    state.filters.enum.kind = setViewPrevKind ? JSON.parse(JSON.stringify(setViewPrevKind)) : {};
    setViewPrevKind = null;
    $("viewSet").classList.remove("on");
  };

  function renderList() {
    // ===== 套装（可整体移除）===== 套装视图自愈：kind 筛选已经不是「只看套装」了
    // （胶囊✕ / 清除全部都会走到这）就退回原视图并恢复页签高亮，不许三颗全灰。
    if (setViewChild && !(state.filters.enum.kind && state.filters.enum.kind["1"])) {
      setViewChild = false;
      setViewPrevKind = null;
      state.view = setViewPrevView || "gallery";
      $("viewSet").classList.remove("on");
      $(state.view === "list" ? "viewList" : "viewGallery").classList.add("on");
      applyZoom();
    }
    // innerHTML 一换，滚动位置就没了。页面没变时把位置还回去 —— 列表里改一个值就会收到
    // productsDelta → renderList，不还原的话改完一行列表直接跳回顶部（很像是「界面不稳定」）。
    // 表格有两个滚动容器：#content（纵向）和 .tblwrap（纵向+横向，为了表头能吸顶），
    // 所以三个位置都要记：少记一个，改完一个值就往回跳一下。
    var content = $("content");
    var keepScroll = content.scrollTop;
    var oldWrap = content.querySelector(".tblwrap");
    var keepWrapTop = oldWrap ? oldWrap.scrollTop : 0;
    var keepWrapLeft = oldWrap ? oldWrap.scrollLeft : 0;
    // 「只看已勾选」但勾选已被清空（✕取消勾选 / 本页全不选 / 逐个取消最后一款）：
    // 必须在 filtered() 之前复位，否则这一趟会按 selOnly=true 却没勾选把每一款都踢掉、画成空表。
    // renderActive() 里那份复位太晚（在 filtered() 之后），只够兜底那些只调 renderActive 的路径。
    if (state.selOnly && !selCount()) {
      state.selOnly = false;
    }
    var all = filtered();
    var cq = codeQuery();
    // 一次只渲一页：手机上 DOM 一多就明显卡，画册尤其（每张一张图）
    var pages = Math.max(1, Math.ceil(all.length / pageSize));
    if (state.page >= pages) {
      state.page = pages - 1;
    }
    if (state.page < 0) {
      state.page = 0;
    }
    var list = all.slice(state.page * pageSize, state.page * pageSize + pageSize);
    $("count").textContent = all.length + " / " + state.products.length;
    renderActive(); // 条件 pill 条：每次筛选变化都重画，列表页上永远看得见「现在筛了什么」
    renderPager(all.length, pages);
    // 编号表达式写错要明确说出来，不能只给一张空表（与电脑版一致）。
    // 搜索框下面那行提示（#qHint）已经在 commitQ 里转红了，这里再在列表顶上顶一条 ——
    // 手机上那行提示会被键盘挡住，列表顶上这条一定看得见。
    var warn = cq && cq.bad ? '<p class="warn">⚠️' + esc(cq.msg) + "</p>" : "";
    if (!all.length) {
      $("content").innerHTML = warn + '<p class="muted">（没有匹配的商品）</p>';
      return;
    }
    if (state.view === "gallery") {
      $("content").innerHTML =
        warn +
        '<div class="grid">' +
        list
          .map(function (p) {
            var off = p.status === 1;
            // ===== 套装（可整体移除）=====
            // 套装卡片和普通卡片长得几乎一样（它也是有图的东西），只多两处：左上角「套」角标、
            // 库存那一行换成"含 N 件"。进价那一格显示**子商品进价合计**（合进）—— 套装的
            // 进价本来就是派生值，显示 0 会让人以为这套不要钱。
            var isSet = num(p.kind) === 1;
            var ss = isSet ? setSumOf(p.code) : null;
            return (
              '<div class="card' +
              (off ? " off" : "") +
              (isSet ? " is-set" : "") +
              (state.selIds[p.id] ? " sel" : "") +
              '" data-id="' +
              p.id +
              '" data-open="1">' +
              // 宽屏才显示的勾选圈：点它=勾/取消，不会顺手把详情打开（点击分发先看 data-sel）
              '<span class="selring' +
              (state.selIds[p.id] ? " on" : "") +
              '" data-sel="1" title="勾选"></span>' +
              '<img class="thumb" loading="lazy" src="' +
              imgUrl(p.code, "", "thumb") +
              '" alt="" onerror="this.outerHTML=\'<div class=&quot;ph&quot;>暂无图片</div>\'" />' +
              '<div class="body">' +
              '<div><span class="code">' +
              esc(p.code) +
              "</span>" +
              (isSet ? '<span class="badge set">套</span>' : "") +
              (off ? '<span class="badge">已下架</span>' : "") +
              "</div>" +
              "<div>" +
              esc(p.name) +
              "</div>" +
              // 第一行只放两个价（进多少、卖多少），库存单独一行：挤在一行时小卡片上
              // 三个数会连成一团，库存是另外一件事，换行更好扫
              "<div>" +
              '<span class="cost">' +
              (isSet ? "合进 " : "进 ") +
              (costHidden() ? "**" : money(isSet && ss ? ss.sumCost : p.cost_price)) +
              "</span> → " +
              money(p.sale_price) +
              "</div>" +
              (isSet
                ? '<div class="stk set">含 ' + (ss ? ss.count : "…") + " 件</div>"
                : '<div class="stk' + (isLow(p) ? " low" : "") + '">库存 ' + num(p.stockTotal) + "</div>") +
              // ===== 套装（可整体移除）===== 套装卡上直接亮出子编号（小字一行，不占图片位置）
              (isSet && ss && ss.members && ss.members.length
                ? '<div class="setcodes">' + ss.members.map(esc).join(" ") + "</div>"
                : "") +
              "</div></div>"
            );
          })
          .join("") +
        "</div>";
    } else {
      // 真表格：编号 / 名称 / 图片 / 进价 / 售价 / 等级 / 库存 / 状态各占一列
      // （手机上横向可滑，不再挤成一行）
      $("content").innerHTML =
        warn +
        '<div class="tblwrap"><table class="tbl"><thead><tr>' +
        '<th class="selcol selcol-h" data-selall="1" title="全选/全不选（当前列表）">✓</th><th>编号</th><th>名称</th><th class="pic">图片</th><th>进价</th><th>售价</th><th>等级</th><th>库存</th><th class="stcol">状态</th><th class="opcol">操作</th>' +
        "</tr></thead><tbody>" +
        list
          .map(rowHtml)
          .join("") +
        "</tbody></table></div>";
    }
    content.scrollTop = keepScroll;
    // 表格自己那份滚动位置：改完一个值整表重画，横着滑到「状态」列的人不能被拽回左边
    var newWrap = content.querySelector(".tblwrap");
    if (newWrap) {
      newWrap.scrollTop = keepWrapTop;
      newWrap.scrollLeft = keepWrapLeft;
    }
  }

  /**
   * 表格一行。可编辑的格子带 data-ed：名称 / 进价 / 售价 / 库存 / 状态 / 等级。
   * 名称是文本（不走数字那条路），进价售价等是数字 —— 两类都在这一个属性下，靠 TEXT_FIELDS 区分。
   * 编号列不参与改值：它是「进详情」的入口。
   *
   * 悬浮提示写**这一格的内容**（不是字段名）：名称那一列窄，长名字会被省略号截掉，
   * 鼠标停一下能看到全称才是真有用的；数字列的内容本来就在眼前，重复一遍也无害。
   */
  // 点一下 = 选中这一格，再点一下才弹输入框 —— 手机上误触一下就顶出键盘太烦，中间加一拍确认。
  // 选中态按 {id, field} 记着，表格重画时照它把框补回去（改完一个值整行会重画，框不能丢）。
  var selected = null; // { id, field }

  function selClass(p, field) {
    return selected && num(selected.id) === num(p.id) && selected.field === field ? " sel" : "";
  }

  function clearSelected() {
    var old = $("content").querySelector("td.sel");
    if (old) {
      old.classList.remove("sel");
    }
    selected = null;
  }

  /** 等级这一格显示什么：**与下拉和电脑版同一口径** ——
   * price_manual=1 就是「自定义」（售价手动定），不显示那个数字。
   * 以前这里只看 grade，于是"自定义"的商品在手机列表上显示成一个数字、双击后下拉里却写着「自定义」，
   * 两边对不上，人就以为改不动（这是 user 报的第 2 条）。
   */
  function gradeText(p) {
    if (num(p.price_manual) === 1) {
      return "自定义";
    }
    return num(p.grade) > 0 ? String(num(p.grade)) : "自定义";
  }

  /** 等级这一格的"当前值"（数值形态）：自定义就是 0，与 gradeText 说的是同一件事 */
  function gradeCur(p) {
    return num(p.price_manual) === 1 ? 0 : num(p.grade);
  }

  function rowHtml(p) {
    var off = p.status === 1;
    // ===== 套装（可整体移除）=====
    // 套装有三格是"没有的东西"，这里按**只读展示**处理（不给 data-ed，点不开编辑框）：
    //   进价 → 子商品进价合计（派生值，手填没有意义，填了还会跟子商品对不上）
    //   等级 → 不参与算价（售价手填），显示「—」
    //   库存 → 套装不记库存，显示「—」而不是 0
    // 为什么不是"显示 0/空"就完了：可编辑的格子和只读的格子必须长得不一样，
    // 否则用户点开一个派生格、填个数就把真相覆盖了 —— 那是真正的坑。
    var isSet = num(p.kind) === 1;
    var ss = isSet ? setSumOf(p.code) : null;
    return (
      '<tr data-id="' +
      p.id +
      '" class="' +
      (off ? "off " : "") +
      (state.selIds[p.id] ? "sel" : "") +
      '"' +
      ">" +
      // 宽屏勾选列（2026-11-24）：整格当点击区（跟电脑端同款），CSS 在 <820px 把这列藏掉
      '<td class="selc selcol" data-sel="1"><i class="selbox' +
      (state.selIds[p.id] ? " on" : "") +
      '"></i></td>' +
      '<td class="open" data-open="1" title="' + esc(p.code) + '">' +
      esc(p.code) +
      (isSet ? '<span class="badge set">套</span>' : "") +
      "</td>" +
      '<td class="nm ed' + selClass(p, "name") + '" data-ed="name" title="' + esc(p.name || "") + '">' +
      esc(p.name) +
      "</td>" +
      // 图片列（2026-10-12 加）：取图就是 imgUrl 那个 src，「没图」交给 onerror 兜底换成占位 ——
      // 不用**先知道**某个编号有没有图（画册视图当年就是这套：/api/image 没图回 404，前端收尾）。
      // 不借用详情页缩略图条那套 .thumbw —— 那是另一回事，这里自己一套 .tblpic / .tblpic-no。
      // 位置：**在「名称」后面**（商家 2026-10-12 二次定：先看编号和名字，再看图长什么样；
      // 放最左会把"编号—名称"这对主信息拆开）。
      '<td class="pic"><img class="tblpic" loading="lazy" src="' +
      imgUrl(p.code, "", "thumb") +
      '" alt="" onerror="this.outerHTML=\'<span class=&quot;tblpic-no&quot;>无图</span>\'" /></td>' +
      (isSet
        ? '<td class="num mut" title="子商品进价合计（现算，不落库）">' +
          (ss ? "合 " + (costHidden() ? "**" : money(ss.sumCost)) : "…") +
          "</td>"
        : '<td class="num ed' +
          selClass(p, "cost_price") +
          '" data-ed="cost_price" title="' +
          esc(costHidden() ? "已隐藏" : money(p.cost_price)) +
          '">' +
          (costHidden() ? "**" : money(p.cost_price)) +
          "</td>") +
      '<td class="num ed' +
      selClass(p, "sale_price") +
      '" data-ed="sale_price" title="' +
      esc(money(p.sale_price)) +
      '">' +
      money(p.sale_price) +
      "</td>" +
      // 等级可改：后端改等级会按新规则重算售价（product.ts 的 grade 分支），所以这里改了就生效
      (isSet
        ? '<td class="num mut" title="套装没有等级（售价手填）">—</td>'
        : '<td class="num ed' +
          selClass(p, "grade") +
          '" data-ed="grade" title="' +
          esc(gradeText(p)) +
          '">' +
          esc(gradeText(p)) +
          "</td>") +
      (isSet
        ? '<td class="num mut" title="套装不记库存">—</td>'
        : '<td class="num ed' +
          (isLow(p) ? " low" : "") +
          selClass(p, "stock") +
          '" data-ed="stock" title="库存 ' +
          num(p.stockTotal) +
          '">' +
          num(p.stockTotal) +
          "</td>") +
      // 状态格（2026-10-12 改成**胶囊标签**）：原来就是一行普通黑字，跟旁边的数字长得一模一样，
      // 看不出"这里能点"。现在套个胶囊（在售=浅绿底绿字、已下架=灰底）—— 跟顶部那些条件胶囊
      // 同一套语言，一眼看出是个能切的东西。
      // ⚠️ `data-ed` **必须留在 <td> 上**：点一下切换的逻辑靠 closest("td[data-ed]") 找
      //    （见 bind 里那两处），挪到内层 span 上就整个失效 —— 点了没反应。
      // 行高不变：td 上下 padding 仍是 11px，只是把里面那行文字换成 18px 高的胶囊。
      '<td class="stcol ed st' +
      (off ? " low" : "") +
      '" data-ed="status" title="' +
      (off ? "已下架 · 点一下上架" : "在售 · 点一下下架") +
      '"><span class="stpill' +
      (off ? " off" : "") +
      '">' +
      (off ? "已下架" : "在售") +
      "</span></td>" +
      // 操作列（2026-11-27 老板加，2026-11-29 补删除）：上下架 + 转B + 删除，三颗按钮放一起。
      // 宽屏才露（CSS 跟 selcol 同断点，手机上表格已经够挤，状态格那颗胶囊照旧能点，不亏）。
      // 转B：套装不显示 —— 后端禁止 T 段跨类型改号，给了也是点了被拒。
      // 删除：套装也显示（后端 deleteProduct 自带备份 + 清图片夹 + 套装引用汇总），确认在 deleteOneProduct。
      '<td class="opcol">' +
      '<button type="button" class="opStatusBtn' +
      (off ? " off" : "") +
      '" data-opstatus="' +
      p.id +
      '" title="' +
      (off ? "点一下上架" : "点一下下架") +
      '">' +
      (off ? "上架" : "下架") +
      "</button>" +
      (isSet
        ? ""
        : '<button type="button" class="tobBtn" data-tob="' +
          p.id +
          '" title="把这个商品的编号改成 B 段的下一个空号，图片文件夹一起改名（弹窗二次确认）">' +
          '<svg class="tobIco" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">' +
          '<path d="M13.6 8A5.6 5.6 0 1 1 8 2.4"/><path d="M8 0.6 8 4.3 11.4 2.4Z" fill="currentColor" stroke="none"/>' +
          "</svg>转B</button>") +
      '<button type="button" class="delBtn" data-del="' +
      p.id +
      '" title="删除这件商品（图片文件夹一起删，弹窗二次确认）">删除</button>' +
      "</td>" +
      "</tr>"
    );
  }

  function findProduct(id) {
    for (var i = 0; i < state.products.length; i++) {
      if (num(state.products[i].id) === num(id)) {
        return state.products[i];
      }
    }
    return null;
  }

  // ---------- 表格里改一个值：从底部弹出的 sheet ----------
  // 之前是内联（点一下格子就地变成输入框），手机上有两个绕不过去的坑：
  // ① iOS 的规矩是「聚焦到 font-size < 16px 的输入框就把整页放大」，格子里那个 13px 的框
  //    一聚焦整页就放大；② 我们为了「只缩内容区」在内容区拦了系统缩放手势，于是放大之后捏不回来。
  // 改成底部 sheet：输入框做到 ≥16px（iOS 不再自动放大），键盘正好顶在 sheet 下面、不遮输入框，
  // 顺带解决格子只有 150px、长名称改着憋屈的老问题。
  // 同类以后要加文本列（品类/系列）就往 TEXT_FIELDS 里加，数字列不用登记。
  var TEXT_FIELDS = { name: 1 };
  var FIELD_LABEL = {
    code: "编号",
    name: "名称",
    category: "品类",
    series: "系列",
    cost_price: "进价",
    sale_price: "售价",
    grade: "等级",
    stock: "库存",
    stockTotal: "库存",
    status: "状态",
    remark: "备注",
  };
  // sheet 里那句话：说清楚这一格写的是什么、改了会连带什么（写在格子里没地方放）
  var FIELD_HINT = {
    name: "商品名称，随便写。",
    cost_price: "进价。改完售价会按等级规则重算（自己手填过售价的不动）。",
    sale_price: "售价。填了就固定按这个卖，不再跟着等级规则变。",
    grade: "等级。改完售价按新等级的规则重算。",
    stock: "库存 = 实际清点出来的数，直接写。",
  };

  // 只做几个常用字段：改一个值不该让人跳一页。写库走的就是详情页那一套消息
  // （updateProductField / setStockQty / setStatus），业务口径一处没动。
  var editing = null; // { row, field, id, orig, txt } —— 由 sheet 填写

  /** 按 id 重画一行。比拿着 row 引用稳：提交后可能整表重画过，那个引用早就是孤儿了 */
  function refreshRow(id) {
    var p = findProduct(id);
    var r = $("content").querySelector('tr[data-id="' + id + '"]');
    if (p && r) {
      r.outerHTML = rowHtml(p);
    }
  }

  function openFieldSheet(row, cell) {
    var p = findProduct(num(row.dataset.id));
    if (!p) {
      return;
    }
    var field = cell.dataset.ed;
    // 进价隐藏时锁编辑：sheet 一弹就是明文数字，藏了等于没藏（⚙设置 → 页面配置里恢复）
    if (field === "cost_price" && costHidden()) {
      toast("进价已隐藏，先到 设置 → 页面配置 里恢复", true);
      return;
    }
    if (editing) {
      commitEdit(true); // 换一格改：先结算上一格（值没变等于没改）
    }
    var isTxt = !!TEXT_FIELDS[field];
    // 等级的"当前值"要看 price_manual：自定义（手动定价）就是 0 —— 与下拉里选中的那一项、
    // 与格子上显示的字保持完全一致（三处对不上时，用户选了"看着一样"的项会被判成"没改"，
    // 表现就是"动不了"）
    var cur = isTxt
      ? String(p[field] === undefined || p[field] === null ? "" : p[field])
      : field === "stock"
        ? num(p.stockTotal)
        : field === "grade"
          ? gradeCur(p)
          : num(p[field]);
    editing = { row: row, field: field, id: p.id, orig: cur, txt: isTxt };
    $("fsTitle").textContent = (FIELD_LABEL[field] || field) + "　" + p.code + "　" + (p.name || "");
    $("fsBody").innerHTML =
      field === "grade"
        ? // 等级：**不用原生 <select>**，改成一列可点的选项。
          // 踩过两次的坑：手机上进编辑弹的是底部 sheet，原生下拉被我们 focus 过之后
          // 会出现"点了没反应"（Android 上 focus 一个 select 会立刻弹选择器，和刚结束的
          // 触摸序列打架；focus 也可能在触摸结束时被收回，于是它就一直不响应）。
          // 一列 48px 高的按钮没有这个问题，手机上还比原生选择器好点得多。
          // 仍然留一个隐藏的 #fsInput 存当前值 —— commitEdit 那条路一个字都不用改。
          '<div class="opts">' +
          gradeOptionButtons(cur, p) +
          '</div><input id="fsInput" type="hidden" value="' +
          esc(String(cur)) +
          '" />'
        : '<input id="fsInput" class="big" type="text"' +
          // 名称不该弹数字键盘；数字列要小数键盘（inputmode 在手机上决定了键盘长什么样）
          (isTxt ? "" : ' inputmode="decimal"') +
          ' value="' +
          esc(String(cur)) +
          '" />';
    $("fsHint").textContent = FIELD_HINT[field] || "";
    $("fieldSheet").classList.add("show");
    // 等级那条路没有输入框可聚焦（也不该聚焦：手机上一聚焦就可能弹键盘/选择器）
    if (field !== "grade") {
      var input = $("fsInput");
      // 必须在这一个 click 里同步 focus：放到下一拍 iOS 就不弹键盘了
      input.focus();
      input.select();
    }
  }

  function closeFieldSheet() {
    editing = null;
    $("fieldSheet").classList.remove("show");
    $("fsBody").innerHTML = "";
  }

  /**
   * 等级的可点选项（一列按钮）。当前那一项给 .on 高亮。
   * 口径与下拉时代一致：「自定义」看 price_manual；商品挂着一个"规则已经没了"的等级时
   * 也把它列出来（不列的话用户会以为等级丢了、或者一改就换成别的）。
   */
  function gradeOptionButtons(cur, p) {
    var manual = num(p.price_manual) === 1;
    var now = manual ? 0 : num(cur);
    var items = [{ v: 0, label: "自定义（售价手动定）" }];
    if (num(cur) > 0 && !manual) {
      var known = false;
      for (var i = 0; i < state.rules.length; i++) {
        if (num(state.rules[i].grade) === num(cur)) {
          known = true;
        }
      }
      if (!known) {
        items.push({ v: num(cur), label: "等级 " + num(cur) + "（没有规则，售价不会被自动算）" });
      }
    }
    state.rules.forEach(function (r) {
      items.push({ v: num(r.grade), label: gradeLabel(num(r.grade)) });
    });
    return items
      .map(function (it) {
        return (
          '<button type="button" class="opt' +
          (num(it.v) === now ? " on" : "") +
          '" data-v="' +
          it.v +
          '">' +
          esc(it.label) +
          "</button>"
        );
      })
      .join("");
  }

  /** submit=false 就是放弃这次改动；值没变则什么都不发（避免误点一下也写库） */
  /** sheet 那条提交：读输入框的值，剩下的交给 submitFieldEdit（宽屏就地编辑走同一个） */
  function commitEdit(submit) {
    var ed = editing;
    if (!ed) {
      return;
    }
    editing = null;
    var input = $("fsInput"); // sheet 里的输入框（等级是下拉）
    var raw = input ? String(input.value || "").trim() : "";
    closeFieldSheet(); // 值已经读出来了，先把 sheet 收掉（里面那个输入框马上要被清空）
    submitFieldEdit(ed.id, ed.field, ed.txt, ed.orig, raw, submit);
  }

  /**
   * 提交一个字段（底部 sheet 与宽屏「双击就地编辑」共用这一条）。
   * 只吃裸值、不碰 DOM —— 两条路的校验/乐观更新/回滚口径因此不会跑偏。
   */
  function submitFieldEdit(id, field, isTxt, orig, raw, submit) {
    var p = findProduct(id);
    if (!p) {
      renderList(); // 编辑期间这条被别人删了：没有可还原的行，整表重画
      return;
    }
    var v;
    var changed;
    if (isTxt) {
      // 文本列（名称）：按字符串比较。留空当作「没改」—— 空名称在列表里就是一行没有名字，
      // 找不回来，宁可退回原值
      // 空格：名称/品类/系列一律**去掉**（导入按空白分列，有空格会整行列位错开）——
      // 与详情页 commitDetailField、wireNoSpaceInput 三处同一口径，也与电脑版 noSpace 同一份清单。
      var norm0 = normalizeNoSpaceText(field, raw);
      if (norm0.changed) {
        pushLog("✂️" + norm0.msg);
        toast("已去掉 " + (raw.length - norm0.value.length) + " 个空格", false);
        raw = norm0.value;
      }
      v = raw;
      changed = submit && raw !== "" && v !== String(orig);
      if (submit && raw === "") {
        pushLog("⚠️名称不能是空的，没改");
      }
    } else {
      v = Number(raw);
      changed = submit && raw !== "" && Number.isFinite(v) && v !== num(orig);
      if (submit && raw !== "" && !Number.isFinite(v)) {
        pushLog("⚠️「" + raw + "」不是一个数字，没改");
      }
    }
    if (!changed) {
      // 「没改」也要说一声：等级那种下拉最容易撞上（格子上写着"自定义"、下拉里也选着"自定义"，
      // 再点一次它真的就是没改）—— 一声不响地关掉，人只会以为"这东西坏了/动不了"
      if (submit && !isTxt) {
        pushLog("ℹ️" + (FIELD_LABEL[field] || field) + "没变，没有提交");
      }
      refreshRow(id);
      return;
    }
    var isStock = field === "stock";
    // 回滚要用的「原值」：文本列（名称等）必须留**字符串**——num() 对非数字文本会落到 ||0，
    // 回滚写回去名称就变成 0（2026-11-23 老板实测：改数字开头名称被拒后格子上显示 0）
    var before = isStock
      ? num(p.stockTotal)
      : isTxt
        ? String(p[field] === undefined || p[field] === null ? "" : p[field])
        : num(p[field]);
    var beforeManual = num(p.price_manual); // 等级那一格的回滚要连 price_manual 一起还原
    // 乐观更新：先让格子显示新值，请求失败再回滚（列表里改一个数还要等网络会显得很卡）
    applyLocal(p, field, v);
    refreshRow(id);
    // 刻意不 reload：改的就是这一个字段，本地值已经是权威值；整表重绘会让列表闪一下、
    // 滚动位置也可能丢 —— 就地改的意义就是「不跳、不闪」。失败时回滚（下面 catch）
    var msg = isStock ? "setStockQty" : "updateProductField";
    var payload = isStock ? { id: p.id, qty: v } : { id: p.id, field: field, value: v };
    invoke(msg, payload)
      .then(function (j) {
        // 业务层的失败（handler 里 log 一句 ❌ 就 return 了）走的是 ok:false —— 请求本身是 200，
        // 所以不会进 catch。这里必须自己当失败处理，否则表现就是"格子闪一下又变回去，
        // 什么提示都没有"（user 报的"动不了"有一半是这个）
        if (j && (j.ok === false || j.__opFailed)) {
          throw new Error(opFailedText(j) || j.error || "写入失败");
        }
        // 改进价 / 改等级：后端会把售价按规则重算（product.ts），本地只改了一个字段，
        // 不回读的话这一行会显示旧的售价，看着像没改成功
        if (field === "cost_price" || field === "grade") {
          return invoke("loadAll");
        }
      })
      .catch(function (err) {
        applyLocal(p, field, before);
        if (field === "grade") {
          p.price_manual = beforeManual;
        }
        refreshRow(p.id);
        var why = err && err.message ? err.message : "网络或服务端出错";
        pushLog("❌改" + (FIELD_LABEL[field] || field) + "失败：" + why);
        toast("没改成：" + why, true);
      });
  }

  /**
   * 宽屏双击就地编辑（2026-11-25 老板：宽屏双击直接改表格，手机不变）。
   * 等级不在这儿：它要下拉选（sheet 那套），状态是点一下切；其余四个字段原地出输入框，
   * 回车/失焦提交、Esc 取消，提交走 submitFieldEdit 与 sheet 完全同一条。
   */
  var inlineEd = null; // { id, field, input }
  function startInlineEdit(row, cell, p) {
    if (!p || inlineEd) {
      return;
    }
    var field = cell.dataset.ed;
    if (!field || field === "status" || field === "grade") {
      return;
    }
    if (field === "cost_price" && costHidden()) {
      toast("进价已隐藏，先到设置里打开", true);
      return;
    }
    var isTxt = !!TEXT_FIELDS[field];
    var cur = isTxt ? String(p[field] || "") : String(field === "stock" ? num(p.stockTotal) : num(p[field]));
    var orig = isTxt ? String(p[field] || "") : field === "stock" ? num(p.stockTotal) : num(p[field]);
    var inp = document.createElement("input");
    inp.className = "inline-ed";
    inp.type = isTxt ? "text" : "number";
    inp.inputMode = isTxt ? "text" : "numeric";
    inp.value = cur;
    cell.textContent = "";
    cell.appendChild(inp);
    inp.focus();
    if (inp.select) {
      inp.select();
    }
    inlineEd = { id: p.id, field: field, input: inp };
    var done = false;
    var finish = function (submit) {
      if (done) {
        return;
      }
      done = true;
      var raw = String(inp.value || "").trim();
      inlineEd = null;
      submitFieldEdit(p.id, field, isTxt, orig, raw, submit);
    };
    inp.addEventListener("keydown", function (e) {
      // 回车=提交、Esc=放弃；别让按键冒到列表那层（那边有快捷键/关弹层的判断）
      if (e.key === "Enter") {
        e.preventDefault();
        finish(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        finish(false);
      }
      e.stopPropagation();
    });
    inp.addEventListener("blur", function () {
      finish(true);
    });
    // 输入框里的点击/双击别冒出去（否则会被当成再点一下格子）
    inp.addEventListener("click", function (e) {
      e.stopPropagation();
    });
    inp.addEventListener("dblclick", function (e) {
      e.stopPropagation();
    });
  }

  /** 上下架：没有输入框，点一下就切。改完同样走乐观更新 + 失败回滚 */
  function toggleStatus(p, row) {
    var before = p.status;
    var next = p.status === 1 ? 0 : 1;
    p.status = next;
    row.outerHTML = rowHtml(p);
    invoke("setStatus", { id: p.id, status: next }).catch(function () {
      p.status = before;
      var r = $("content").querySelector('tr[data-id="' + p.id + '"]');
      if (r) {
        r.outerHTML = rowHtml(p);
      }
    });
  }

  /** 只改内存里那一条，等 loadAll 回来再被真值覆盖 */
  function applyLocal(p, field, v) {
    if (field === "stock") {
      p.stockTotal = v;
      return;
    }
    p[field] = v;
    // 改等级时后端会**同时**改 price_manual（product.ts 的 grade 分支：选具体等级就归 0、
    // 选自定义就置 1）。本地不跟着改的话，格子上那个"自定义/数字"要等 loadAll 回来才对
    if (field === "grade") {
      p.price_manual = num(v) === 0 ? 1 : 0;
    }
  }

  // ---------- 漏斗筛选面板 ----------
  function gradeLabel(g) {
    var r = null;
    for (var i = 0; i < state.rules.length; i++) {
      if (num(state.rules[i].grade) === num(g)) {
        r = state.rules[i];
      }
    }
    if (num(g) === 0) {
      return "自定义（售价手动定）";
    }
    return r && r.label ? "等级 " + g + "：" + r.label : "等级 " + g;
  }

  /** 枚举列的所有取值 + 每个值有多少个（按全量统计，不受当前筛选影响，否则勾一个就看不见别的） */
  function enumValues(field) {
    if (field === "status") {
      return [
        { k: "on", label: "在售" },
        { k: "off", label: "已下架" },
      ];
    }
    var seen = {};
    state.products.forEach(function (p) {
      var v = enumKeyOf(field, p);
      seen[v] = (seen[v] || 0) + 1;
    });
    return Object.keys(seen)
      .sort(function (a, b) {
        return field === "grade" ? num(a) - num(b) : a.localeCompare(b, "zh-Hans-CN");
      })
      .map(function (k) {
        var label = field === "grade" ? gradeLabel(k) : k === "" ? "（空）" : k;
        return { k: k, label: label, n: seen[k] };
      });
  }

  // ---------- 生效中的条件（pill 条） ----------
  // 筛选一旦「进到一个屏里」，回到列表就不知道自己筛了什么、也清不掉。
  // 所以每个条件外显成一个 pill：点单个 ✕ 撤一条，末尾「清除全部」一键回全表。
  function enumLabel(field, v) {
    if (field === "grade") {
      return gradeLabel(v);
    }
    if (field === "status") {
      return v === "off" ? "已下架" : "在售";
    }
    if (field === "img") {
      return v === "0" ? "无图" : "有图";
    }
    // ===== 套装（可整体移除）=====
    if (field === "kind") {
      return v === "1" ? "套装" : "普通";
    }
    return v === "" ? "（空）" : v;
  }

  function activePills() {
    var out = [];
    var q = state.q.trim();
    // 只有"文字框"模式的搜索词才是一条条件；编号/状态/品类/等级那几种模式下
    // 搜索框根本不参与过滤（各自的控件才是条件），再挂一条胶囊就是说谎
    if (q && scopeUsesText(state.scope)) {
      out.push({ c: "q", t: (SCOPE_LABEL[state.scope] || "关键词") + "：" + q });
    }
    ENUM_COLS.concat([["img", "图片"]]).concat([["kind", "类型"]]).forEach(function (c) {
      var set = state.filters.enum[c[0]];
      Object.keys(set).forEach(function (v) {
        out.push({ c: "enum:" + c[0] + ":" + v, t: c[1] + "：" + enumLabel(c[0], v) });
      });
    });
    NUM_COLS.forEach(function (c) {
      var r = state.filters.num[c[0]];
      if (!r) {
        return;
      }
      var t = "";
      if (r.min !== "" && r.max !== "") {
        t = c[1] + " " + r.min + "~" + r.max;
      } else if (r.min !== "") {
        t = c[1] + " ≥" + r.min;
      } else if (r.max !== "") {
        t = c[1] + " ≤" + r.max;
      }
      if (t) {
        out.push({ c: "num:" + c[0], t: t });
      }
    });
    return out;
  }

  /**
   * 窄机（<360px）上第 3 颗条件是**用 CSS 藏掉的**（见 style.css 同一条 media query 里的注释）——
   * 那这里算「+N」的条数时必须把它一起算进"看不见的那堆"。否则窄机上会出现
   * 「+3」点开只有 1 条、或者干脆没有加号但第 3 条凭空消失。
   *
   * ⚠️ 只能靠 matchMedia 现问，**不能**拿 innerWidth 存一份常量：手机旋屏/分屏时会变。
   * ⚠️ 这个函数只管"窄屏再少露一颗"这一条口径；屏幕宽了不用管（多露的那颗在宽度里放得下）。
   */
  function pillNarrowCap() {
    try {
      return window.matchMedia("(max-width: 359px)").matches ? 1 : 0;
    } catch (err) {
      return 0;
    }
  }

  function renderActive() {
    var pills = activePills();
    // 面板收起时也要知道「现在筛着几条」，所以计数挂在按钮上。
    // 按钮里现在是"漏斗图标 + 一个空 span"：有条数就显示条数（当徽标用），没有就纯图标 ——
    // 这样它和旁边的 ⚙ 一样大（用户要的），有筛选时又能一眼看出来
    $("btnFilterText").textContent = pills.length ? String(pills.length) : "";
    $("btnFilter").classList.toggle("has", pills.length > 0);
    var bar = $("activeBar");
    var drawer = $("activeDrawer");
    // 勾全被清掉时视图自动退回（列表只显示"勾过的"却没有勾 = 一张空表，看着像坏了）
    if (state.selOnly && !selCount()) {
      state.selOnly = false;
    }
    var selN = selCount();
    syncClrSel(); // subtabs 行那颗「✕ 取消勾选(N)」跟着勾选数显隐/换数
    var selPill = selN
      ? '<button type="button" class="pill selOnly' + (state.selOnly ? " on" : "") +
        '" data-clr="selOnly" title="只看已勾选；再点一下取消"><span>已勾选 ' + selN + "</span></button>"
      : "";
    // 整条都没条件、排序也是默认、也没在「已勾选」视图 → 整块藏掉，一格像素都不占。
    // 兜底「清除全部」一定把排序也归到 code，所以正常走不到「只剩排序」这一步
    if (!pills.length && state.sort === "code" && !selN) {
      bar.innerHTML = "";
      bar.classList.remove("show");
      if (drawer) {
        drawer.innerHTML = "";
        drawer.hidden = true;
      }
      state.pillExpand = false;
      return;
    }
    bar.classList.add("show");
    // 排序也挂一条 —— 但它**不算进「+N」**：它不是筛剩下的活，是列表的摆法，
    // 而且它总是排在最后一颗、条数再多也一定露在明面上（不然就变成"藏起来却关不掉"）
    var all = pills.slice();
    if (state.sort !== "code") {
      all.push({ c: "sort", soft: 1, t: "排序：" + (SORT_LABEL[state.sort] || state.sort) });
    }
    var sortIsh = all.filter(function (p) {
      return p.soft;
    });
    var head = sortIsh.length ? all.length - 1 : all.length; // 参与「留几颗」计算的只有真条件
    var hasSort = sortIsh.length > 0;
    // 上限 3 颗：在 360px 屏上「品类：xxx ✕」「系列：xxx ✕」「等级：xxx ✕ +5 清除」
    // 正好塞得下，再多一颗就得靠 overflow 硬切（切一半的 pill 比没有还难看）。
    // 窄机（<360px）CSS 里把第 3 颗藏掉 → 这里把 cap 减 1，让那颗算进「+N」
    var cap = PILL_LEAD_CAP - pillNarrowCap();
    if (cap < 1) {
      cap = 1;
    }
    // ⚠️ 容器的 px-宽度量不出来（手机版没有真正的布局引擎可靠可读），所以按**条数**留位置，
    // 不按宽度：条件文字太长时 pill 自己会省略号（.pill span 有 text-overflow）
    if (head + (hasSort ? 1 : 0) <= cap + 1) {
      // 放得下：全摊开，不出现「+N」
      state.pillExpand = false;
      bar.innerHTML = selPill + all.map(pillHtml).join("");
    } else {
      // 放不下：露前 cap 条真条件 + 排序（一定露，见上）+「+N」+ 清除
      var hidden = all.slice(cap, head);
      // 「已勾选」摆在最前面：它是入口不是条件，永远露着，不进「+N」的省略逻辑
      var lead = selPill + all.slice(0, cap).map(pillHtml).join("");
      lead += pillHtml({
        c: "more",
        more: 1,
        t: state.pillExpand ? "收起" : "+" + hidden.length,
        // 只有「+N」这一颗不带 ✕（展开后的「收起」带不带都行，这里统一都不带）
        x: false,
      });
      lead += sortIsh.map(pillHtml).join("");
      lead += selPill;
      lead += '<button type="button" class="pill clear" data-clr="all">清除</button>';
      bar.innerHTML = lead;
      if (drawer) {
        // 收起来的那些放在补块里；只在点开「+N」时存在
        if (state.pillExpand) {
          drawer.innerHTML = hidden.map(pillHtml).join("") + sortIsh.map(pillHtml).join("");
          drawer.hidden = false;
        } else {
          drawer.innerHTML = "";
          drawer.hidden = true;
        }
      }
    }
  }

  /** 一颗条件胶囊。data-clr 就是「撤销这一条」的指令（more 例外：它是开关，不是条件） */
  function pillHtml(p) {
    var cls = "pill" + (p.soft ? " soft" : "") + (p.more ? " more" : "");
    // 「+N」不带 ✕：它不是一条条件，顶着个叉会让人以为"点它=把这几条全删了"
    return (
      '<button type="button" class="' +
      cls +
      '" data-clr="' +
      esc(p.c) +
      '"><span>' +
      esc(p.t) +
      "</span>" +
      (p.x === false ? "" : "<b>✕</b>") +
      "</button>"
    );
  }

  /** 撤掉一个条件。改完要把输入框/圆片同步回去，不然界面和 state 会各说各话 */
  function clearOne(code) {
    if (code === "all") {
      // ⚠️ 必须走 emptyEnumFilters()。这里原先是第二份写死的清单，
      // 加「只看套装」时漏改它 → 点过「清除全部」之后 enum.kind 变 undefined，
      // 再点套装圆片就是 undefined["1"] 抛错（圆片不亮、列表不动、"清除全部失效"都是这一处）。
      state.filters = { enum: emptyEnumFilters(), num: {} };
      state.selOnly = false; // 清除全部 = 回到"全部"，勾选保留（那是勾选，不是筛选）
      state.q = "";
      // 清除全部**连排序一起复位**：条件条只在「有条件或有非默认排序」时出现，
      // 留个排序在那儿会让一整行留着却只剩一颗「排序 ✕」，白占地方
      state.sort = "code";
      state.pillExpand = false;
      $("q").value = "";
      updateQHint("");
      syncScopeControls();
    } else if (code === "selOnly") {
      // 甲方案的开关：这颗胶囊没有 ✕，点它本身就是在切换
      state.selOnly = !state.selOnly;
    } else if (code === "q") {
      state.q = "";
      $("q").value = "";
      updateQHint("");
    } else if (code === "sort") {
      state.sort = "code";
    } else if (code.indexOf("enum:") === 0) {
      var p = code.split(":");
      delete state.filters.enum[p[1]][p[2]];
      syncScopeControls();
    } else if (code.indexOf("num:") === 0) {
      delete state.filters.num[code.slice(4)];
    }
    state.page = 0;
    if (state.panelOpen) {
      renderFilter(); // 展开着就把圆片和区间框同步回 state
    } else if ($("sortBy")) {
      $("sortBy").value = state.sort;
    }
    renderList();
  }

  /**
   * 问后端「每个编号有几张图」。图片存在 imageDir 的编号文件夹里、不在数据库里，
   * 要知道有没有图只能扫目录 —— 所以只在这里要一次，不塞进每次的 loadAll。
   */
  function requestImgStats() {
    if (state.imgStatsLoaded || state.imgStatsBusy || !state.products.length) {
      return;
    }
    state.imgStatsBusy = true;
    var codes = state.products.map(function (p) {
      return p.code;
    });
    invoke("loadImageStats", { codes: codes })
      .catch(function () {
        pushLog("⚠️统计图片数量失败，「有无图片」筛不了");
      })
      .then(function () {
        state.imgStatsBusy = false;
      });
  }

  /**
   * 筛选面板：只画圆片/区间那几组。编号范围**不在这里**了 ——
   * 2026-10-11 并进顶部搜索行（scope 选「编号」时那个框就吃 A1~A33 语法）。
   * 并过去的好处不只是少一组：那组底下还挂着三行说明文字，一屏就它最占地方；
   * 而且同一个条件有两个入口，两边还得各自记一份 state。
   */
  function renderFilter() {
    refreshFilterGroups();
    $("sortBy").value = state.sort;
  }

  /**
   * 只重画圆片那部分，**不动编号输入框**。
   * 异步回来的东西（图片统计数完了、点了一个「有图/无图」圆片要互斥）走这里，
   * 否则会把用户正在输入的编号表达式冲掉。
   */
  /**
   * 折起来时标题右边那行摘要 —— 折着也要知道"这组现在筛着什么"。
   * 离散列写选中的名字（没筛就写「未筛」），数值列写当前区间。
   */
  function groupSummary(field) {
    if (ENUM_COL_LABEL[field] || field === "kind" || field === "img") {
      var set = state.filters.enum[field] || {};
      var names = Object.keys(set).map(function (k) {
        return enumLabel(field, k);
      });
      return { text: names.length ? names.join("、") : "未筛", on: names.length > 0 };
    }
    var r = state.filters.num[field] || { min: "", max: "" };
    var t = "";
    if (r.min !== "" && r.max !== "") {
      t = r.min + "~" + r.max;
    } else if (r.min !== "") {
      t = "≥ " + r.min;
    } else if (r.max !== "") {
      t = "≤ " + r.max;
    }
    return { text: t || "未筛", on: t !== "" };
  }

  /**
   * 一组的外壳：**可点的标题**（展开箭头 + 组名 + 摘要）+ 内容体。
   * 面板十来组全展开，手机上要滚好几屏才到「排序」；折起来之后组名一眼看全，
   * 只展开你正在弄的那一组。折叠状态在 state.openGroups（不在 DOM 上），
   * 所以异步回来的重画不会把展开状态弄丢。
   */
  function groupHtml(field, label, bodyHtml) {
    var open = !!state.openGroups[field];
    var sum = groupSummary(field);
    return (
      '<div class="fgroup' + (open ? "" : " folded") + '" data-fg="' + esc(field) + '">' +
      '<div class="ftitle" data-label="' + esc(label) + '">' +
      '<b class="fchev">▸</b><span class="fname">' + esc(label) + "</span>" +
      '<span class="fsum' + (sum.on ? " on" : "") + '">' + esc(sum.text) + "</span>" +
      "</div>" +
      '<div class="fbody">' + bodyHtml + "</div>" +
      "</div>"
    );
  }

  /** 一组离散值的圆片（面板与搜索行共用同一份 state.filters.enum） */
  function chipsHtml(field) {
    var set = state.filters.enum[field];
    var chips = enumValues(field)
      .map(function (o) {
        return (
          '<button type="button" class="chip' +
          (set[o.k] ? " on" : "") +
          '" data-field="' +
          field +
          '" data-v="' +
          esc(o.k) +
          '">' +
          esc(o.label) +
          (o.n === undefined ? "" : " " + o.n) +
          "</button>"
        );
      })
      .join("");
    return '<div class="chips">' + (chips || '<span class="muted small">（没有可选值）</span>') + "</div>";
  }

  function renderFilterGroups() {
    var html = "";
    ENUM_COLS.forEach(function (c) {
      html += groupHtml(c[0], c[1], chipsHtml(c[0]));
    });
    // ===== 套装（可整体移除）=====
    // 「只看套装」是**筛选**不是第三种视图：套装在语义上属于画册（它也是有图的东西），
    // 单开一档等于把"筛选"伪装成"视图"，以后想加"只看在售"又要开一档。这里做成一个圆片组，
    // 与品类/系列/状态那些完全同构，跟别的条件 AND 叠加 —— 复用同一套 matchEnum，没有新逻辑。
    var kindSet = state.filters.enum.kind || {};
    var setN = 0;
    var plainN = 0;
    state.products.forEach(function (p) {
      if (num(p.kind) === 1) {
        setN++;
      } else {
        plainN++;
      }
    });
    html += groupHtml(
      "kind",
      "类型",
      '<div class="chips">' +
        '<button type="button" class="chip' +
        (kindSet["1"] ? " on" : "") +
        '" data-field="kind" data-v="1">套装 ' +
        setN +
        "</button>" +
        '<button type="button" class="chip' +
        (kindSet["0"] ? " on" : "") +
        '" data-field="kind" data-v="0">普通 ' +
        plainN +
        "</button>" +
        "</div>",
    );
    // 「图片」：有图 / 无图 互斥，用来找还没传图的商品去补图。
    // 数量要后端扫目录才知道，扫完之前只给两个不带数字的圆片。
    var imgSet = state.filters.enum.img || {};
    var n0 = 0;
    var n1 = 0;
    if (state.imgStatsLoaded) {
      state.products.forEach(function (p) {
        if (num(state.imgStats[p.code]) > 0) {
          n1++;
        } else {
          n0++;
        }
      });
    }
    html += groupHtml(
      "img",
      "图片",
      '<div class="chips">' +
        '<button type="button" class="chip' +
        (imgSet["0"] ? " on" : "") +
        '" data-field="img" data-v="0">无图' +
        (state.imgStatsLoaded ? " " + n0 : "") +
        "</button>" +
        '<button type="button" class="chip' +
        (imgSet["1"] ? " on" : "") +
        '" data-field="img" data-v="1">有图' +
        (state.imgStatsLoaded ? " " + n1 : "") +
        "</button>" +
        (state.imgStatsLoaded ? "" : '<span class="muted small">（正在数图片…）</span>') +
        "</div>",
    );
    NUM_COLS.forEach(function (c) {
      var field = c[0];
      var r = state.filters.num[field] || { min: "", max: "" };
      html += groupHtml(
        field,
        c[1],
        '<div class="rng">' +
          '<input class="inline" type="number" inputmode="decimal" data-num="' +
          field +
          '" data-side="min" placeholder="最小" value="' +
          esc(r.min) +
          '" />' +
          '<span class="muted">~</span>' +
          '<input class="inline" type="number" inputmode="decimal" data-num="' +
          field +
          '" data-side="max" placeholder="最大" value="' +
          esc(r.max) +
          '" /></div>',
      );
    });
    return html;
  }

  /** 点标题：只切 class，**不重画面板**（重画会把正在输的区间数字冲掉） */
  function toggleGroup(fg) {
    if (!fg) {
      return;
    }
    var field = fg.dataset.fg;
    var open = !state.openGroups[field];
    if (open) {
      state.openGroups[field] = 1;
    } else {
      delete state.openGroups[field];
    }
    fg.classList.toggle("folded", !open);
  }

  /** 圆片点完，把这一组标题右边的摘要同步一下（折着的时候它就是唯一线索） */
  function updateGroupSummary(fg) {
    if (!fg) {
      return;
    }
    var sum = fg.querySelector(".fsum");
    if (!sum) {
      return;
    }
    var s = groupSummary(fg.dataset.fg);
    sum.textContent = s.text;
    sum.classList.toggle("on", s.on);
  }

  // ---------- 搜索行：按「搜哪一列」换右侧控件 ----------
  // 桌面端早就有这个套路（#keywordScope 选「状态/品类/等级」时换成 #keywordSelect 那个下拉），
  // 这里把同一套口径补齐。换的只是**控件形态**，条件本身还是存在同一份 state 里
  // （离散列 → state.filters.enum[列]，编号 → state.q），所以筛选面板与搜索行天然联动。

  /**
   * 状态 / 品类 / 等级：取值封闭，**统一用一个下拉**（选完立即生效，不用按回车）。
   * 选项按当前列重建；值从 `state.filters.enum[列]` 读回来 —— 跟筛选面板是同一份数据，天然联动。
   * 桌面端就是一个 #keywordSelect，这里是同一套口径（client-product.js 的 scopeSelectOptions）。
   *
   * ⚠️ 下拉只能**单选**，面板那边是**多选**。面板里勾了两个以上时这里只显示第一个
   *    （`Object.keys(...)[0]`，桌面端也是这个取舍）。宁可只显示一个，也不能因为它显示不出来
   *    就把条件偷偷留着 / 或者显示"全部"却还在筛 —— 那叫界面说谎。多选的那几个在列表上方的
   *    条件胶囊条里都写着，一条也不丢。
   *
   * ⚠️ 品类里"取值是空串"那一档（`enumValues` 里标成「（空）」）**不列进来**：
   *    空串跟"全部"撞在同一个 value 上，放进来就成了不可选中的死选项。
   *    要筛"品类为空"的商品，去筛选面板勾（那边的圆片还在）。
   */
  function renderScopeValue(scope) {
    var sel = $("scopeValue");
    if (!sel) {
      return;
    }
    var label = SCOPE_LABEL[scope] || scope;
    var opts = [{ v: "", t: "全部" + label }];
    if (scope === "status") {
      opts.push({ v: "on", t: "在售" }, { v: "off", t: "已下架" });
    } else {
      enumValues(scope).forEach(function (o) {
        if (o.k === "") {
          return; // 见上面那条说明：空串和"全部"撞 value
        }
        // 带上"这一类有多少个"——原来圆片上就有这个数（全量统计，不受当前筛选影响），
        // 改成下拉别把它弄丢
        opts.push({ v: o.k, t: o.n === undefined ? o.label : o.label + "（" + o.n + "）" });
      });
    }
    sel.innerHTML = opts
      .map(function (o) {
        return '<option value="' + esc(o.v) + '">' + esc(o.t) + "</option>";
      })
      .join("");
    var set = state.filters.enum[scope] || {};
    var keys = Object.keys(set);
    sel.value = keys.length ? keys[0] : "";
    sel.title =
      keys.length > 1
        ? "共 " + keys.length + " 个" + label + "条件（面板里勾的），这里只显示第一个"
        : "按" + label + "筛：选完立即生效，不用按回车";
  }

  /** 编号模式下的提示。2026-11-28 老板：常态提示（写法示例/「✓ 认得」）太长不要了 ——
   *  写法说明交给 placeholder（A1~A33）和悬浮 title；只留「这句读不通」的红字一句，
   *  不然写岔了没反应像坏了。空框 / 认得 → 整行 hidden，一格像素都不占。 */
  function updateQHint(raw) {
    var hint = $("qHint");
    if (!hint || state.scope !== "code") {
      return;
    }
    var txt = String(raw === undefined || raw === null ? "" : raw).trim();
    var parsed = txt ? parseCodeQuery(txt) : null;
    if (parsed && parsed.bad) {
      hint.textContent = parsed.msg || "这句编号写法读不通，先改一下";
      hint.classList.add("bad");
      hint.hidden = false;
      return;
    }
    hint.classList.remove("bad");
    hint.hidden = true;
  }

  /** 编号表达式提交（回车 / 失焦）。见 $("q").oninput 那段说明为什么不当场筛 */
  function commitQ() {
    state.q = $("q").value;
    updateQHint(state.q);
    state.page = 0;
    renderList();
  }

  /**
   * 按当前 scope 把搜索行右侧换成对应控件；顺带同步值。
   * 幂等 —— 任何地方改完离散条件都可以调它一次（clearOne / 下拉选择 / 回包）。
   */
  function applyScope() {
    var scope = state.scope;
    var q = $("q");
    var sel = $("scopeValue");
    var hint = $("qHint");
    if (!q || !sel || !hint) {
      return;
    }
    var isSelectCol = !!SCOPE_SELECT_COLS[scope];
    q.hidden = isSelectCol;
    // q 外面包了层 .q-wrap（放清空 ✕）—— 收要整层收，不然 q 隐了还剩个空壳占位
    var qw = q.closest(".q-wrap");
    if (qw) {
      qw.hidden = isSelectCol;
    }
    sel.hidden = !isSelectCol;
    hint.hidden = scope !== "code";
    if (scope === "code") {
      q.placeholder = "A1~A33";
      q.title = "编号范围：写区间比打子串快。回车或点别处生效";
      updateQHint(q.value);
    } else {
      q.placeholder = "🔍 搜…";
      q.title = "";
    }
    if (isSelectCol) {
      // 字段名就是 scope 本身（SCOPE_SELECT_COLS 里存的是标记，不是中文名）
      renderScopeValue(scope);
    }
  }

  /** 只刷控件上的值（不动形态）—— 条件被别处改了（点胶囊、清除全部）时调 */
  function syncScopeControls() {
    if (SCOPE_SELECT_COLS[state.scope]) {
      renderScopeValue(state.scope);
    }
  }

  /**
   * 点一个离散圆片：亮的灭、灭的亮（img 那组互斥）。
   * ⚠️ 只有**筛选面板**在用。搜索行那排圆片 2026-10-12 改成下拉了（商家不要圆圈圈），
   *    所以这里不再是"面板与搜索行共用"。
   */
  function toggleEnumChip(field, v) {
    var set = state.filters.enum[field];
    if (set[v]) {
      delete set[v];
    } else {
      set[v] = 1;
      if (field === "img") {
        // 有图 / 无图 是互斥的，别让两个都亮着（那只会筛出空表）
        Object.keys(set).forEach(function (k) {
          if (k !== v) {
            delete set[k];
          }
        });
      }
    }
  }

  /**
   * 筛选面板里是不是有输入类控件正拿着焦点（正在打字）。
   * 用来让「异步回来的美化更新」避让用户输入 —— 数字区间那两个框
   * （进价/售价/库存 最小~最大）也会被 refreshFilterGroups 重建，
   * 手机上数图片的回包落在打字中间时，同样会把刚敲的字冲掉。
   */
  function filterBodyHasFocus() {
    var body = $("filterBody");
    var el = document.activeElement;
    if (!body || !el || !body.contains(el)) {
      return false;
    }
    var tag = (el.tagName || "").toLowerCase();
    return tag === "input" || tag === "textarea" || el.isContentEditable === true;
  }

  /**
   * 把重画好的分组贴回面板。折叠状态在 `state.openGroups` 里，所以重画不会把展开状态弄丢。
   * （编号那组已经并进搜索行，这里不再有"原地不动"的特例了。）
   */
  function refreshFilterGroups() {
    var body = $("filterBody");
    if (!body) {
      return;
    }
    body.querySelectorAll(".fgroup").forEach(function (n) {
      n.remove();
    });
    var holder = document.createElement("div");
    holder.innerHTML = renderFilterGroups();
    while (holder.firstChild) {
      body.appendChild(holder.firstChild);
    }
  }

  // ---------- 规则与设置（只读） ----------
  function kvRows(pairs) {
    return pairs
      .map(function (p) {
        return '<div class="kvr"><span class="k">' + esc(p[0]) + '</span><span class="v">' + esc(String(p[1])) + "</span></div>";
      })
      .join("");
  }

  /**
   * 「服务」卡片里那几行访问地址（老板要的：设置页能直接复制发人）。
   *
   * 2026-11-14 分成两种收件人：
   *   · 内网 = 家里/店里 Wi-Fi 用；
   *   · 外网 = 员工在外面用（要密码）；
   *   · 客户目录 = 发**客户**的只读页（同一个域名 + `/c`，只显示在售的编号/名称/封面）。
   * 地址可能很长（外网那串是三词域名），别用 nowrap —— `.kv .v` 已经有 break-all 兜住了。
   */
  /** 多久以前 → 「刚刚 / 12 分钟前 / 3 小时前 / 2 天前」 */
  function agoText(ms) {
    var m = Math.floor(Math.max(0, ms) / 60000);
    if (m < 1) {
      return "刚刚";
    }
    if (m < 60) {
      return m + " 分钟前";
    }
    var h = Math.floor(m / 60);
    if (h < 24) {
      return h + " 小时前";
    }
    return Math.floor(h / 24) + " 天前";
  }

  function urlRows(j) {
    var out = "";
    var lan = j && j.lanUrls && j.lanUrls.length ? j.lanUrls[0] : "";
    if (lan) {
      out += urlRow("内网", lan);
      // 内网 https（2026-10-19 方案 B）：摄像头扫码只有 https 才开，单独给一行可复制的。
      // 地址不另问接口 —— ping 里已经带了 httpsPort，照内网那行的主机名拼就行。
      // 拼不出来（httpsPort=0 / 内网行缺席）就不显示，别放一个死地址在上面。
      var hp = Number(j && j.httpsPort) || 0;
      var m = /^http:\/\/([^:/]+):\d+/.exec(lan);
      if (hp > 0 && m) {
        out += urlRow("扫码用", "https://" + m[1] + ":" + hp);
      }
    }
    var t = j && j.tunnel;
    if (t && t.state === "up" && t.url) {
      // 2026-11-14 老板：「不要用外网表示员工，干脆直接些」—— 标签就写全，
      // 让别人（和他自己）一眼知道哪条发员工、哪条发客户。
      out += urlRow("员工外网网址", t.url, true);
      // 客户页路径由服务端给（随机后缀），不要自己拼 "/c"
      var cpath = (j && j.catalogPath) || "";
      if (cpath && (!j || j.catalogReady !== false)) {
        out += urlRow("客户外网网址", t.url + cpath, true);
      }
      out +=
        '<p class="muted small" style="margin:6px 0 0">员工网址：手机/电脑上干活用，要用户名（tiantian）+ 密码；' +
        "客户网址：发给客户的只读页，只显示在售的编号 / 名称 / 封面。</p>";
    } else if (t && t.state === "starting") {
      // ⚠️ 这里要显示后端原话：断开重连时它带着「第几次 / 多少秒后」，
      //    旧写法一律"正在连接…"把关键信息吞了（面板那边同一个毛病，一起修了）。
      out +=
        '<div class="kvr"><span class="k">外网隧道</span><span class="v muted">' +
        esc(t.error || "正在连接…") +
        "</span></div>";
    } else if (t && t.state === "error") {
      out +=
        '<div class="kvr"><span class="k">外网隧道</span><span class="v muted">没开起来：' +
        esc(t.error || "原因不明") +
        "</span></div>";
    } else if (t && t.state === "off") {
      out += '<div class="kvr"><span class="k">外网隧道</span><span class="v muted">已关闭（配置里 tunnel: false）</span></div>';
    }
    // 客户页来过几个人（2026-11-14）：跟隧道开没开无关 —— 手机走内网看设置页也能看到。
    // 服务端对外网请求会把这一项置空，所以客户自己看不到。
    var cv = j && j.catalogVisits;
    if (cv && cv.last) {
      out +=
        '<div class="kvr"><span class="k">客户访问</span><span class="v muted">' +
        "今天 " +
        (Number(cv.today) || 0) +
        " 次 · " +
        agoText(Date.now() - cv.last.t) +
        (cv.last.dev ? " · " + esc(cv.last.dev) : "") +
        (cv.last.ip ? " · " + esc(cv.last.ip) : "") +
        "</span></div>";
    }
    return out;
  }

  /**
   * 一行「标签 + 地址 + 复制」。
   *
   * `stacked` = 标签单独占一行、地址和按钮在下一行。给「员工外网网址」「客户外网网址」
   * 这种**六个字的标签**用：手机竖屏只有 375px，六字标签按老写法要吃掉小半行，
   * 那条 https 地址会被挤成三四行（地址本身断在任意处，看着像乱码）。
   */
  function urlRow(label, url, stacked) {
    return (
      '<div class="kvr urlrow' +
      (stacked ? " lbl-top" : "") +
      '"><span class="k">' +
      esc(label) +
      '</span><span class="v">' +
      esc(url) +
      '</span><button type="button" class="urlcopy" data-copy="' +
      esc(url) +
      '">复制</button></div>'
    );
  }

  /**
   * 复制一段文字。按钮上给个"已复制"的回执（1.2 秒）——不然点完没反应，会以为没成。
   *
   * ⚠️ 局域网是 http，`navigator.clipboard` 在非 https 下**不存在**（安全上下文要求），
   * 所以必须留 textarea + execCommand 这条降级路，否则他在家用 Wi-Fi 打开就复制不了。
   */
  function copyText(text, btn) {
    var flash = function (ok) {
      if (!btn) {
        return;
      }
      var old = btn.textContent;
      btn.textContent = ok ? "已复制" : "复制失败";
      setTimeout(function () {
        btn.textContent = old;
      }, 1200);
    };
    var fallback = function () {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try {
        ok = document.execCommand("copy");
      } catch (e) {
        ok = false;
      }
      document.body.removeChild(ta);
      flash(ok);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        flash(true);
      }, fallback);
    } else {
      fallback();
    }
  }

  /**
   * 被封的 IP（错满 10 次密码 → 关 24 小时，2026-10-17 晚）。
   *
   * ⚠️ 这一块**只有局域网打开才看得见**：外网来的 `/api/ping` 里 `gateLocks` 恒为空数组，
   * 点「解除」也只会收到 403。要放人进来必须在店里/家里（他们说「必须后台操作」就是这个意思）。
   */
  function lockRows(j) {
    var list = (j && j.gateLocks) || [];
    if (!list.length) {
      return "";
    }
    var out = "";
    list.forEach(function (l) {
      out +=
        '<div class="kvr urlrow"><span class="k">封禁</span><span class="v">' +
        esc(l.ip) +
        '<br><span class="muted small">还剩 ' +
        esc(leftText(l.leftMs)) +
        "</span></span>" +
        '<button type="button" class="urlcopy" data-unlock="' +
        esc(l.ip) +
        '">解除</button></div>';
    });
    if (list.length > 1) {
      out +=
        '<div class="kvr urlrow"><span class="k">全部</span><span class="v muted">一共 ' +
        esc(String(list.length)) +
        ' 个</span><button type="button" class="urlcopy" data-unlock="">全解</button></div>';
    }
    return out;
  }

  /** 「还剩 23 小时」/「还剩 4 分钟」 */
  function leftText(ms) {
    var min = Math.max(1, Math.ceil((ms || 0) / 60000));
    return min >= 60 ? Math.ceil(min / 60) + " 小时" : min + " 分钟";
  }

  /** 解除封禁：空着 ip = 全部解除 */
  function unlockOne(ip) {
    fetch("/api/gate/unlock" + (token ? "?token=" + encodeURIComponent(token) : ""), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(ip ? { ip: ip } : {}),
    })
      .then(function (r) {
        return r.json();
      })
      .then(function (j) {
        if (j && j.ok) {
          toast(j.unlocked ? "已解除，他能进来了" : "名单里没有这个人");
          renderSettings();
        } else {
          toast((j && j.error) || "解除失败", true);
        }
      })
      .catch(function () {
        toast("解除失败：连不上服务", true);
      });
  }

  function renderSettings() {
    var rows = state.rules
      .map(function (r) {
        var tail = r.tail_mode && r.tail_mode !== "none" ? " · 尾数 " + r.tail_mode + " " + (r.tail_value === undefined || r.tail_value === null ? "" : r.tail_value) : "";
        return '<div class="kvr"><span class="k">' + esc(gradeLabel(r.grade)) + '</span><span class="v">' + esc(String(r.expr || "（无表达式）")) + esc(tail) + "</span></div>";
      })
      .join("");
    $("ruleTable").innerHTML = rows || '<div class="muted small">（还没有等级规则：去电脑版「规则与设置」里加）</div>';
    $("settingTable").innerHTML = kvRows([
      ["库存预警阈值", state.settings.stock_alert === undefined ? "—" : state.settings.stock_alert],
      ["当前编号段", activePrefix() + " 段（裸数字归这段，电脑版可切）"],
      ["商品总数", state.products.length],
    ]);
    fetch("/api/ping" + (token ? "?token=" + encodeURIComponent(token) : ""))
      .then(function (r) {
        return r.json();
      })
      .then(function (j) {
        $("serverTable").innerHTML =
          kvRows([
            ["数据目录", j.storageDir || "—"],
            ["图片目录", j.imageDir || "—"],
            ["图片目录可用", j.imageDirReady ? "是" : "否"],
            ["需要口令", j.tokenRequired ? "是" : "否（局域网内不校验）"],
          ]) + urlRows(j) + lockRows(j);
        // 这块每逢切页签/刷新就被重画一次，所以每次重画完都要重新挂 onclick。
        // 地址从 data-copy 取，不塞闭包 —— 重画以后旧闭包就丢了。
        $("serverTable")
          .querySelectorAll("[data-copy]")
          .forEach(function (b) {
            b.onclick = function () {
              copyText(b.getAttribute("data-copy"), b);
            };
          });
        $("serverTable")
          .querySelectorAll("[data-unlock]")
          .forEach(function (b) {
            b.onclick = function () {
              unlockOne(b.getAttribute("data-unlock") || "");
            };
          });
      })
      .catch(function () {
        $("serverTable").innerHTML = '<div class="muted small">（读不到服务信息）</div>';
      });
    renderPageConfig();
  }

  /**
   * 「页面配置」页签：这台设备的观感设置（存 localStorage，跟设备走，不写共享库）。
   * 一档一个按钮 —— 档位就六档，直接点比 A−/A＋ 少几下。
   */
  function renderPageConfig() {
    $("galleryZoomRow").innerHTML = zoomTierButtons("gallery", galleryZoom);
    $("tableZoomRow").innerHTML = zoomTierButtons("table", zoom);
    // 每页多少款（2026-11-25）：五档，当前档实心绿
    var pzRow = $("pageSizeRow");
    if (pzRow) {
      pzRow.innerHTML = PAGE_SIZES.map(function (n) {
        return (
          '<button type="button" class="zoomtier' + (n === pageSize ? " on" : "") +
          '" data-pagesize="' + n + '">' + n + "</button>"
        );
      }).join("");
    }
    // 进价隐藏开关（2026-11-23）：本机开关，点了立即生效并重画列表
    var btn = $("costHideBtn");
    if (btn) {
      btn.textContent = costHidden() ? "进价已隐藏，点这里恢复" : "隐藏进价（显示 **）";
      btn.classList.toggle("on", costHidden());
      btn.onclick = function () {
        setCostHidden(!costHidden());
        renderPageConfig();
        renderList();
        toast(costHidden() ? "进价已隐藏（显示 **）" : "进价已恢复显示", false);
      };
    }
  }

  function zoomTierButtons(kind, cur) {
    return ZOOMS.map(function (z) {
      var on = Math.abs(num(z) - num(cur)) < 0.001;
      return (
        '<button type="button" class="zoomtier' +
        (on ? " on" : "") +
        '" data-kind="' +
        kind +
        '" data-z="' +
        z +
        '">' +
        Math.round(z * 100) +
        "%</button>"
      );
    }).join("");
  }

  /**
   * 设置页的三个页签：sys=系统配置（只读），page=页面配置（本机观感），
   * log=日志（2026-10-12 从"底部细条弹的浮层"并进来当第三个页签）。
   */
  function showSettingsTab(name) {
    var panes = { sys: $("tabSys"), page: $("tabPage"), log: $("tabLog") };
    Object.keys(panes).forEach(function (k) {
      panes[k].style.display = k === name ? "" : "none";
    });
    var tabs = $("setTabs").querySelectorAll(".tab");
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].classList.toggle("on", tabs[i].dataset.tab === name);
    }
    // 日志平时是攒着不画的（见 pushLog 的注释）：切进来的这一刻必须补画一次，
    // 否则在这一页上看到的是"切进来之前"那一次的内容 —— 看着像日志不更新。
    if (name === "log") {
      renderLogs();
    }
    // 记在内存里：从列表页再进设置时停在上次那个页签，刷新回到「系统配置」
    state.setTab = name;
  }

  /**
   * 翻页条。2026-10-12 第 2 批收成三控件（原来六个：`«` / `‹ 上一页` / 跳页下拉 / 条数 /
   * `下一页 ›` / `»` —— 300px 一排挤六个太密，见 docs/手机版-界面重构示意.html）：
   *
   *   [1/7 页 ▾]（底栏正中）+ 两侧悬浮圆钮 .pgfab（‹ ›，2026-11-25 老板改定：乙=偏下拇指热区）
   *
   * 中间那颗就是原来的跳页下拉（#pageJump）：只是**外观做成胶囊、选项文字写成「N/M 页」**。
   * 这样"收起时看到的那行字"和"点开后的页列表"是同一份东西，**不用另做浮层**，
   * 手机上弹的还是系统自带的页列表（本来就用它跳页，不用数字键盘）。
   * 代价：`«` / `»`（第一页 / 最后一页）撤了 —— 跳页还在（收进中间那颗），只是"一键到末页"要多点一下。
   * 条数（第 X–Y 条 · 共 N 条）不写在这儿了：内容区顶上小 tab 那一行的右边已经有
   * 「筛出来的 / 一共多少条」，同一件事写两遍反而像两个数。
   * ≤1 页：分页胶囊整条 hidden（跳页和两颗圆钮一起藏；总数看页签行那格 #count）。
   *
   * ⚠️ `total` 只用来写悬停提示（手机上没悬停，主要是桌面端鼠标停上去能看到总数）。
   */
  function renderPager(total, pages) {
    var one = pages <= 1;
    var pager = $("pager");
    var prev = $("pagePrev");
    var next = $("pageNext");
    var jump = $("pageJump");
    if (pager) {
      pager.hidden = one;
    }
    // ≤1 页：两颗悬浮圆钮跟分页条一起藏（一颗都不显示）
    if (prev) {
      prev.hidden = one;
    }
    if (next) {
      next.hidden = one;
    }
    prev.disabled = one || state.page <= 0;
    next.disabled = one || state.page >= pages - 1;
    jump.disabled = one;
    // 页数变了才重填下拉：每次渲染都重建会把用户刚展开的页列表收回去
    if (jump.dataset.pages !== String(pages)) {
      jump.dataset.pages = String(pages);
      var opts = "";
      for (var i = 0; i < pages; i++) {
        opts += '<option value="' + i + '">' + (i + 1) + "/" + pages + " 页</option>";
      }
      jump.innerHTML = opts;
    }
    jump.value = String(state.page);
    jump.title =
      total === 0
        ? "共 0 条"
        : "共 " + total + " 条 · 第 " + (state.page + 1) + "/" + pages + " 页（点这里跳到别的页）";
  }

  function fillCategoryList() {
    var seen = {};
    state.products.forEach(function (p) {
      if (p.category) {
        seen[p.category] = 1;
      }
    });
    $("catList").innerHTML = Object.keys(seen)
      .sort()
      .map(function (c) {
        return "<option value=\"" + esc(c) + '"></option>';
      })
      .join("");
  }

  function fillGradeSelect() {
    var sel = $("nGrade");
    var opts = state.rules
      .map(function (r) {
        return (
          '<option value="' +
          r.grade +
          '">' +
          esc((r.label ? r.label + "（等级 " + r.grade + "）" : "等级 " + r.grade) + "：" + r.expr) +
          "</option>"
        );
      })
      .join("");
    sel.innerHTML = opts + '<option value="0">自定义（售价手动定）</option>';
    // 默认「自定义」：售价就按手填的走，不会被规则悄悄改掉。新建时多数是已经知道卖多少，
    // 让它按规则算反而每次都要确认「算出来的对不对」；要用规则定价时自己选等级即可。
    sel.value = "0";
    updateRuleHint();
  }

  function updateRuleHint() {
    var g = num($("nGrade").value);
    var r = null;
    for (var i = 0; i < state.rules.length; i++) {
      if (num(state.rules[i].grade) === g) {
        r = state.rules[i];
      }
    }
    $("ruleHint").textContent = r
      ? "售价会按等级 " + g + " 的规则自动算：" + r.expr + "（cost = 进价）。填了售价就按你填的算。"
      : "这个等级没有规则，也不会自动算售价：请在「售价」里手填（或去电脑版加一条等级规则）。";
  }

  /**
   * 详情页的等级下拉。与新建页同源（选项都来自 state.rules），但有三处不一样：
   *  ① 选中这个商品**当前**的等级；
   *  ② `price_manual=1`（售价手动定）时选中的是「自定义」—— 与列表那一格、与电脑版同一口径，
   *     否则格子上写着"自定义"、下拉里却选着"等级 1"，人就会以为改不动；
   *  ③ 商品挂着一个"规则已经没了"的等级时临时补一个选项 —— 否则 select 显示空白，
   *     用户随手一存就把等级改成了别的东西。
   */
  function fillDetailGradeSelect(cur, manual) {
    var sel = $("fGrade");
    if (!sel) {
      return;
    }
    var g = num(manual) === 1 ? 0 : num(cur);
    var has = false;
    var opts = state.rules
      .map(function (r) {
        if (num(r.grade) === g) {
          has = true;
        }
        return (
          '<option value="' +
          r.grade +
          '">' +
          esc((r.label ? r.label + "（等级 " + r.grade + "）" : "等级 " + r.grade) + "：" + r.expr) +
          "</option>"
        );
      })
      .join("");
    if (g > 0 && !has) {
      opts = '<option value="' + g + '">等级 ' + g + "（没有规则，售价不会被自动算）</option>" + opts;
    }
    sel.innerHTML = opts + '<option value="0">自定义（售价手动定）</option>';
    sel.value = String(g);
  }

  // ===== 套装（可整体移除）=====
  // 手机版这一整块：详情页的"合计 + 子商品清单 + 添加/移出"、子商品页的"属于哪些套装"。
  // 想整体去掉套装：删本块 + 上面 state 里带同标记的几行 + handlePost 里两个分支
  // + index.html/style.css 里带同标记的那几处 + 后端 handlers/sets.ts（见 docs/套装-设计方案.md）。

  /** 套装的合计（后端每次现算；还没拿到就返回 null，调用方自己兜底） */
  function setSumOf(code) {
    return state.setSummaries[code] || null;
  }

  /** 当前详情这个商品的 kind（0 普通 / 1 套装） */
  function detailKindOf(id) {
    var p = findProduct(id);
    return p ? num(p.kind) : 0;
  }

  /** 左滑露出「移出」的宽度（px）—— 与 style.css 的 .setrow-x 宽度必须一致 */
  var SET_SWIPE_W = 76;

  /**
   * 套装的两块数据分两处放（照 docs/套装-设计方案.md 五·5.1 的页签分工）：
   *   · 合计区   → 「价格库存」页，**售价正下方**（#dSetSum）
   *   · 子商品清单 → 「基本信息」页，表单卡下面（#dSetListCard）
   * 为什么分开放：合计进价/合计售价/比合计是**钱**的信息，跟售价挤在同一页才有用；
   * 清单回答的是"这一套由什么组成"，跟名称/品类/系列是一类信息。硬塞成一屏的后果，
   * 就是「比合计 = 售价 − 合计售价」这两个最该相邻的数中间隔了别的东西（改版前隔着备注页）。
   *
   * 为什么合计是现算的：套装的进价/合计根本不是"存在某个字段里的值"，而是子商品当前值的和。
   * 只要落了库，子商品一调价这边就是旧数字 —— 这类系统的经典坑，所以一律现算、只读展示。
   * 比合计 = 本套装售价 − 子商品合计售价：负数是让利（绿），正数是比拆开买还贵（红）。
   */

  /** 合计区那三个数。差额只在两边都有数的时候说，否则"比合计 ¥0.00"会被当成结论 */
  function renderSetSum() {
    var sum = $("dSetSum");
    if (!sum) {
      return;
    }
    var items = state.setItems || [];
    var sumCost = 0;
    var sumSale = 0;
    items.forEach(function (it) {
      sumCost += num(it.cost_price);
      sumSale += num(it.sale_price);
    });
    sumCost = Math.round(sumCost * 100) / 100;
    sumSale = Math.round(sumSale * 100) / 100;
    var mySale = num($("fSale") ? $("fSale").value : 0);
    var diff = Math.round((mySale - sumSale) * 100) / 100;
    var diffHtml = "";
    if (mySale > 0 && sumSale > 0) {
      if (diff === 0) {
        diffHtml = '<div class="v">同价</div>';
      } else if (diff < 0) {
        diffHtml = '<div class="v g">− ' + money(-diff) + "</div>";
      } else {
        diffHtml = '<div class="v r">+ ' + money(diff) + "</div>";
      }
      diffHtml = '<div class="b"><div class="k">比合计</div>' + diffHtml + "</div>";
    }
    sum.innerHTML =
      '<div><div class="k">合计进价</div><div class="v">' +
      (costHidden() ? "**" : money(sumCost)) +
      "</div></div>" +
      '<div><div class="k">合计售价</div><div class="v">' +
      money(sumSale) +
      "</div></div>" +
      diffHtml;
  }

  /**
   * 子商品清单。**只改「N 件」那个数和行的容器** —— 标题行、添加框、底部那句提示
   * 都是 index.html 里静态的。这样重画清单不会把输入框的焦点和「＋ 添加编号」的展开状态
   * 冲掉：原来的写法是整块 innerHTML 重建，用户正在输子商品编号时回包就会打断他。
   */
  /**
   * 展开 / 收起某一行子商品的详情块（2026-10-26）。
   * **只切 class，不重画列表** —— 跟补货跟踪的 toggleOpenRow 一个道理：
   * 重画 = 列表里所有 <img> 重新请求 + 解码 = 整列闪一下，行越多越明显。
   * 同时只开一行：展开新的就把旧的那行 class 摘掉（state.setOpenCode 记着是谁开着）。
   * ⚠️ state.setOpenCode 必须维护：renderSetList 重画时要按它把 .open-info 补回来，
   *    不然"传了张图 / 改了售价"触发重画之后，展开块就无声无息收起来了。
   */
  function toggleSetInfo(code) {
    var next = state.setOpenCode === code ? "" : code;
    var prev = state.setOpenCode;
    state.setOpenCode = next;
    var list = $("dSetList");
    if (!list) {
      return;
    }
    if (prev) {
      var p = list.querySelector('.setrow[data-code="' + prev + '"]');
      if (p) {
        p.classList.remove("open-info");
      }
    }
    if (next) {
      var n = list.querySelector('.setrow[data-code="' + next + '"]');
      if (n) {
        n.classList.add("open-info");
      }
    }
  }

  function renderSetList() {
    var list = $("dSetList");
    if (!list) {
      return;
    }
    var items = state.setItems || [];
    var cnt = $("dSetCount");
    if (cnt) {
      cnt.textContent = "子商品 · " + items.length + " 件";
    }
    var openCode = state.setOpenCode || "";
    list.innerHTML = items.length
      ? items
          .map(function (it) {
            var code = esc(it.code);
            // 展开块是不是这一行的：**只体现在 class 上**（跟补货跟踪同一个做法）——
            // 展开块每行都画出来、CSS 默认收着，点行只切 .open，不重画列表。
            // 重画列表 = 所有 <img> 重新请求+解码 = 整列闪一下（10-17 在补货跟踪撞过）。
            var isOpen = openCode === String(it.code);
            return (
              '<div class="setrow' +
              (isOpen ? " open-info" : "") +
              '" data-code="' +
              code +
              '">' +
              // ⚠️ **.setrow-lane 这一层不能省**（2026-10-26 栽过）：
              //    「移出」是 position:absolute + height:100%，它的定位父级是 .setrow。
              //    展开块（.setrow-info）也在 .setrow 里 → .setrow 变高，「移出」就跟着长高、
              //    把展开块右边那 76px 盖住 —— 看着就是"一点开就冒出个红色移出"，
              //    更糟的是点在展开块右侧会**误触移出把子商品删掉**。
              //    所以把「第一行 + 移出」关进 .setrow-lane（position:relative，只占一行高），
              //    展开块留在 lane 外面、跟在它下面。
              '<div class="setrow-lane">' +
              // ⚠️ 进详情的入口**只在编号上**（data-open-child 挂在 .sc 上，不在整行）——
              // 整行可点太容易误触（2026-10-11 三改）。点行的其它地方是**就地展开**（见下面的
              // .setrow-info），2026-10-26 老板定的：看图看信息不用跳页。
              '<div class="setrow-in">' +
              '<span class="sc" data-open-child="' +
              code +
              '">' +
              code +
              "</span>" +
              '<span class="sn">' +
              esc(it.name || "") +
              "</span>" +
              '<span class="sp">进 ' +
              (costHidden() ? "**" : money(it.cost_price)) +
              " / 售 " +
              money(it.sale_price) +
              "</span>" +
              "</div>" +
              '<button type="button" class="setrow-x" data-remove="' +
              code +
              '">移出</button>' +
              "</div>" +
              setInfoHtml(it) +
              "</div>"
            );
          })
          .join("")
      : '<p class="muted small">还没加子商品 —— 点右上「编辑」，把这一套由哪几件组成填进来。</p>';
  }

  /**
   * 子商品行**就地展开**的详情块（2026-10-26 老板："点击那一行…就可以看它的详细信息，
   * 跟补货跟踪一样，看到它里面的图片，省得还要点击跳转"）。
   *
   * 数据来源：setItems 只带编号/名称/进价/售价/状态，所以品类、系列、等级、库存这些
   * 回 state.products 里再查一次（那份是全量在本地，不用发请求）。查不到就整块少显示几行，
   * 别留一堆「—」占地方。
   *
   * 图：直接用 /api/image 的 thumb —— 跟补货跟踪的认货照同一个接口。
   * 取不到时 onerror 把自己 remove 掉，露出底下的「无图」占位（不留破图）。
   */
  function setInfoHtml(it) {
    var code = String(it.code || "");
    var p =
      state.products.find(function (x) {
        return String(x.code || "").toUpperCase() === code.toUpperCase();
      }) || {};
    var rows = [];
    function row(k, v, cls) {
      if (v === undefined || v === null || String(v).trim() === "") {
        return;
      }
      rows.push('<span class="sif-k">' + k + '</span><span class="sif-v ' + (cls || "") + '">' + esc(String(v)) + "</span>");
    }
    row("品类", p.category);
    row("系列", p.series);
    // 等级只对普通商品有意义（套装没有等级）
    row("等级", num(p.grade) || p.grade === 0 ? p.grade : "");
    // ⚠️ 字段名是 stock_manual，不是 stock（查过 PRAGMA table_info）。
    //    status 的语义跟列表/详情一致：**=== 1 是"已下架"**，0 才是在售（别写反）。
    row("库存", p.stock_manual);
    row("状态", num(it.status) === 1 || num(p.status) === 1 ? "已下架" : "在售", num(it.status) === 1 || num(p.status) === 1 ? "off" : "");
    return (
      '<div class="setrow-info">' +
      // ⚠️ 图**不带** data-open-child（2026-10-26 老板："点图片还是会跳转，就不需要了，
      //    还是只需要点那个子编号能跳转就行，其他就不要跳转了，不然太多跳转了"）。
      //    展开块是"就地看完就走"的地方，里面任何东西都不该再跳走 ——
      //    跳转的唯一入口只有上面那一行的编号（.setrow .sc）。
      //    所以这里是个普通 div，不是 button。
      '<div class="sif-pic">' +
      '<span class="sif-noph">无图</span>' +
      '<img src="' +
      esc(imgUrl(code, "", "thumb")) +
      '" alt="" loading="lazy" onerror="this.remove()" />' +
      "</div>" +
      '<div class="sif-body">' +
      '<div class="sif-t">' +
      esc(it.name || "(这个商品没写名称)") +
      "</div>" +
      '<div class="sif-grid">' +
      (rows.length ? rows.join("") : '<span class="sif-k">—</span>') +
      "</div>" +
      "</div>" +
      "</div>"
    );
  }

  /**
   * 两处一起刷。清单变了合计必然也变，但反过来不成立 —— 只改了售价时只调 renderSetSum
   * 就够（见 applyDelta），不必顺手把清单重画一遍。
   */
  function renderSet() {
    renderSetSum();
    renderSetList();
  }

  /** 数据还没回来时的占位：合计区别显示 ¥0.00 —— 那看着像个结论，其实还没读到 */
  function renderSetLoading() {
    var sum = $("dSetSum");
    if (sum) {
      sum.innerHTML = '<span class="muted small">合计读取中…</span>';
    }
    var cnt = $("dSetCount");
    if (cnt) {
      cnt.textContent = "子商品";
    }
    var list = $("dSetList");
    if (list) {
      list.innerHTML = '<p class="muted small">子商品读取中…</p>';
    }
  }

  /** 换成普通商品：把上一件套装留下的内容清掉。CSS 已经把这两块藏了，这里只是不留脏数据 */
  function clearSetBox() {
    var sum = $("dSetSum");
    if (sum) {
      sum.innerHTML = "";
    }
    var cnt = $("dSetCount");
    if (cnt) {
      cnt.textContent = "";
    }
    var list = $("dSetList");
    if (list) {
      list.innerHTML = "";
    }
  }

  /** 子商品详情页顶部：它被哪些套装用了。每个编号可点，点了跳到那个套装。 */
  function renderSetOf() {
    var el = $("dSetOf");
    if (!el) {
      return;
    }
    var sets = state.setOf || [];
    if (!sets.length) {
      el.style.display = "none";
      el.innerHTML = "";
      return;
    }
    el.style.display = "";
    el.innerHTML =
      '<span class="muted small">属于：</span>' +
      sets
        .map(function (c) {
          return '<button type="button" class="pill-link" data-goto="' + esc(c) + '">' + esc(c) + "</button>";
        })
        .join("");
  }

  /**
   * 进详情时按 kind 切换形态：
   *  · 套装：三个页签**照常显示**（2026-10-11 改定），页签里的分工是
   *          基本信息 = 名称/品类/系列 + 子商品清单；价格库存 = 状态/售价 + 合计区；备注说明 = 备注。
   *          另外去后端要子商品清单 —— 合计和清单都是从它算出来的。
   *  · 普通：页签照旧；只多问一句"它被哪些套装用了"，有才显示。
   *
   * **两个分支都停在第一页「基本信息」** —— 跟普通商品一致，不给套装做"第一页是价格"那种特例
   * （否则手机版和电脑端都要各记一套"第一页是哪页"）。代价是进套装改价要多点一次。
   *
   * 为什么套装不另做一套表单：DETAIL_FIELDS 和"失焦即存"那套机制绑在固定的 DOM id 上
   * （fName/fSale/fRemark）。重做一套等于把"改完自动保存"再实现一遍。
   *
   * 那两块的显隐**交给 CSS**（style.css 的 #screen-detail.set 那几条），JS 不碰它们的 display ——
   * 这里少写一处 state，就少一个"忘记复位"的地方。
   */
  /** 详情页上次停在哪一页（会话内记住）：翻「下一个」商品时还停在同一页，
   *  不被打回「基本信息」—— 填价格库存时一个一个翻着改，每件都弹回第一页很烦
   *  （2026-11-21 老板要的）。**不开 localStorage**：关掉网页版回默认第一页，开机行为不变。 */
  var detailLastPane = "";

  function applyDetailKind(p) {
    var isSet = num(p.kind) === 1;
    $("screen-detail").classList.toggle("set", isSet);
    state.setItems = [];
    state.setOf = [];
    // 换了商品（或换了个套装），上一件"展开着的那行"没有意义了 —— 一起复位
    state.setOpenCode = "";
    var of = $("dSetOf");
    of.style.display = "none";
    of.innerHTML = "";
    // 换商品带回上次停的那一页（detailLastPane，2026-11-21 改）：
    // 原先是「回到第一页、不把上一件的页带过来」，老板翻着填价格时每件都被打回基本信息，
    // 改成会话内记住。没有记录时（刚进网页版）仍是第一页。
    var wantPane = detailLastPane || "dPaneBase";
    ["dPaneBase", "dPanePrice", "dPaneRemark"].forEach(function (id) {
      $(id).style.display = id === wantPane ? "" : "none";
    });
    var tabs = $("dTabs").querySelectorAll(".tab");
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].classList.toggle("on", tabs[i].dataset.pane === wantPane);
    }
    // 编辑态也退出，别把上一件留下的展开状态带过来（顺带复位按钮文字、清掉没输完的编号）
    setSetEditing(false);
    if (isSet) {
      renderSetLoading();
      invoke("setMembers", { code: p.code }).catch(function () {
        /* 连不上时 invoke 已经写过日志了 */
      });
    } else {
      clearSetBox();
      invoke("setOfCode", { code: p.code }).catch(function () {
        /* 同上 */
      });
    }
  }

  /** 把子商品加进当前这个套装（后端会校验：存在 / 不是套装 / 不是自己 / 不重复） */
  function addSetMember() {
    var d = state.detail;
    var inp = $("setAddCode");
    if (!d || !inp) {
      return;
    }
    var child = inp.value.trim();
    if (!child) {
      toast("先填子商品编号", true);
      return;
    }
    invoke("setAddMember", { code: d.code, childCode: child }).catch(function () {
      /* 失败原因已进日志并弹 toast */
    });
    inp.value = "";
  }

  /** 从套装里移出（**只删关联，不删商品**；不在高频动线上，所以确认一次） */
  function removeSetMember(childCode) {
    var d = state.detail;
    if (!d) {
      return;
    }
    if (!window.confirm("把 " + childCode + " 从 " + d.code + " 移出？\n（只是不再属于这个套装，商品本身不会被删）")) {
      return;
    }
    invoke("setRemoveMember", { code: d.code, childCode: childCode }).catch(function () {
      /* 同上 */
    });
  }

  /**
   * 进出编辑态。**一个 .editing class 管三件事**（添加区显示 / 左滑能不能跑 / 行点击认不认），
   * 所以进出只改这一个 class —— 别在别处再各记一个状态位（那样就会出现"能左滑但不能加"）。
   * 切进编辑态**不自动 focus 输入框**：编辑态同时服务"移出"和"添加"，
   * 为移出而来的人不该被弹出来的键盘怼一脸。
   */
  function setSetEditing(on) {
    var card = $("dSetListCard");
    if (!card) {
      return;
    }
    card.classList.toggle("editing", !!on);
    var btn = $("setEditToggle");
    if (btn) {
      btn.textContent = on ? "取消编辑" : "编辑";
    }
    if (!on) {
      // 退出编辑：把推开的行、没输完的编号都收干净
      closeSetRows();
      var inp = $("setAddCode");
      if (inp) {
        inp.value = "";
      }
      closeSetMenu();
    }
  }

  /** 有没有"鼠标"这种精细指针（决定右键菜单要不要放行；触屏长按也会触发 contextmenu，得挡住） */
  function hasFinePointer() {
    return (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(hover: hover) and (pointer: fine)").matches
    );
  }

  /**
   * 摆出电脑端右键菜单。**只有"编辑态 + 点在某一行的行上"才会走到这里**（见 contextmenu），
   * 所以菜单永远只有一项：「移出 编号」。
   * （不给"添加子商品"：编辑态下面本来就有输入框，右键再给一遍是重复；
   *   浏览态则压根不出菜单 —— 这就是 A 方案，跟手机端"进了编辑态才左滑得出移出"一致。）
   */
  function openSetMenu(x, y, code) {
    var menu = $("setMenu");
    if (!menu) {
      return;
    }
    menu.innerHTML =
      '<button type="button" data-menu="remove" data-code="' +
      esc(code) +
      '" class="danger">移出 ' +
      esc(code) +
      "</button>";
    // 先显示再量尺寸，然后把坐标 clamp 进可视区（在右下角右键时别让菜单跑出屏幕）
    menu.style.display = "block";
    var maxX = window.innerWidth - menu.offsetWidth - 6;
    var maxY = window.innerHeight - menu.offsetHeight - 6;
    menu.style.left = Math.max(6, Math.min(x, maxX)) + "px";
    menu.style.top = Math.max(6, Math.min(y, maxY)) + "px";
  }

  /** 关掉右键菜单（点别处 / Esc / 滚动 / 退出编辑态时都调它） */
  function closeSetMenu() {
    var menu = $("setMenu");
    if (menu && menu.style.display !== "none") {
      menu.style.display = "none";
    }
  }

  /** 关掉所有"左滑推开"的行（点别处、翻商品、切页签时都要收回去） */
  function closeSetRows() {
    var list = $("dSetList");
    if (!list) {
      return;
    }
    list.querySelectorAll(".setrow.open").forEach(function (n) {
      n.classList.remove("open");
    });
  }

  // ---------- 详情 ----------
  /** 从画册/列表点进来：先在**当前筛选结果**里定位 —— 前后翻就按这个顺序走，不是按全库顺序。 */
  function openDetail(id) {
    var all = filtered();
    for (var i = 0; i < all.length; i++) {
      if (num(all[i].id) === num(id)) {
        openDetailAt(i);
        return;
      }
    }
  }

  function openDetailAt(idx) {
    var all = filtered();
    var p = all[idx];
    if (!p) {
      return;
    }
    // 翻过页边界时把列表页也带过去：从详情返回时，列表停在他正在看的位置
    var want = Math.floor(idx / pageSize);
    if (want !== state.page) {
      state.page = want;
      renderList();
    }
    renderDetail(p, idx, false);
  }

  /**
   * 真正把一屏详情画出来。
   * `off = true` 表示这个商品**不在当前筛选结果里**（从套装点进来的子商品就可能这样）：
   * 这时「上一个/下一个」没有意义，两个按钮都停掉（返回键永远是回列表，见 openDetailByCode）。
   */
  function renderDetail(p, idx, off) {
    state.detail = {
      id: p.id,
      code: p.code,
      idx: off ? -1 : idx,
      off: !!off,
      // ===== 套装（可整体移除）===== 记下类型：delta 回来时要据此决定动不动套装那块
      kindOf: num(p.kind),
      status: p.status === 1 ? 1 : 0,
      imgs: [], // 这个商品的图片文件名（loadImages 填），灯箱左右切换要用
      orig: {
        code: p.code || "",
        name: p.name || "",
        cost_price: num(p.cost_price),
        sale_price: num(p.sale_price),
        // 等级按"显示出来的那个值"记：售价手动定就是 0（自定义），与下拉里选中的一致
        grade: gradeCur(p),
        stockTotal: num(p.stockTotal),
        category: p.category || "",
        series: p.series || "",
        // 备注是唯一允许空格的文本字段；留空当"没改"
        remark: p.remark || "",
      },
    };
    $("dTitle").textContent = p.code + " " + (p.name || "");
    // 编号可改：它是图片目录名/导入锚点，改号时后端会把图片文件夹一起改名（格式/重复这里先拦）。
    $("fCode").value = p.code || "";
    $("fName").value = p.name || "";
    $("fCost").value = costHidden() ? "**" : num(p.cost_price);
    $("fCost").disabled = costHidden(); // 隐藏时连改都不让改，不然一点输入框数字就露出来了
    $("fSale").value = num(p.sale_price);
    fillDetailGradeSelect(p.grade, p.price_manual);
    $("fStock").value = num(p.stockTotal);
    $("fCategory").value = p.category || "";
    $("fSeries").value = p.series || "";
    $("fRemark").value = p.remark || "";
    syncStatusBtn();
    closeSetRows(); // ===== 套装（可整体移除）===== 翻到下一件时把上一件留下的"左滑推开"收回去
    applyDetailKind(p); // ===== 套装（可整体移除）===== 按 kind 决定页签形态 + 拉子商品清单/所属套装
    updateDetailNav();
    // 封面**不要**在这里先塞一张：此刻还不知道第一张叫什么，只能发"不带文件名"的 URL，
    // 而清单回来后又会换成带文件名的 —— 等于每次进详情把那张大图下载两遍（好几 MB）。
    // 留空，等 loadImages 拿到清单一次性放上去（那时 URL 带文件名，既准又只下一次）。
    var cv = $("dCover");
    if (cv) {
      cv.innerHTML = '<span class="muted small">封面读取中…</span>';
    }
    show("screen-detail");
    loadImages(p.code);
    loadShowImages(p.code); // 尾卡「买家秀 ×N」的张数（独立于卖家图清单）
  }

  // ===== 套装（可整体移除）=====
  /**
   * 按编号开详情（可能不在当前筛选结果里，所以绕开 filtered）。
   *
   * ⚠️ **这里没有"来路栈"**（2026-10-12 删掉，跟电脑端保持一致）：原先从套装点进子商品会把
   * 套装的编号压进一个 `detailBack` 栈，返回键先回栈顶。问题是套装和子商品能互相点
   * （A→B→A→B），堆几次之后用户根本不知道那个 ‹ 会把他带到哪儿 —— 还会有"按十来下才回得到列表"
   * 的观感。现在的规矩简单到没有歧义：
   *   **‹ 永远是"回商品列表"**；想看回套装就点子商品页顶部的「属于 T001」。
   * 电脑端一直就是这个规矩（见 docs/套装-使用说明.md：那边"没有返回上一步按钮，别找"）。
   */
  function openDetailByCode(code) {
    var want = String(code || "").toUpperCase();
    var p = null;
    for (var i = 0; i < state.products.length; i++) {
      if (String(state.products[i].code || "").toUpperCase() === want) {
        p = state.products[i];
        break;
      }
    }
    if (!p) {
      toast("找不到 " + code, true);
      return;
    }
    // 在当前筛选结果里能找到就还按老路走（保住「上一个/下一个」），找不到就单独开一屏
    var all = filtered();
    for (var j = 0; j < all.length; j++) {
      if (num(all[j].id) === num(p.id)) {
        openDetailAt(j);
        return;
      }
    }
    renderDetail(p, -1, true);
  }

  function updateDetailNav() {
    var d = state.detail;
    if (!d) {
      return;
    }
    // ===== 套装（可整体移除）===== 不在筛选结果里（从套装点进来的子商品）：翻页无意义，停掉
    if (d.off) {
      $("dPos").textContent = "—";
      $("dProg").style.width = "0%";
      $("btnPrevItem").disabled = true;
      $("btnNextItem").disabled = true;
      return;
    }
    var all = filtered();
    $("dPos").textContent = d.idx + 1 + " / " + all.length;
    // 底条那根细进度条：翻到哪一目了然（位置指示光有数字不够直观）
    $("dProg").style.width = all.length > 0 ? ((d.idx + 1) * 100) / all.length + "%" : "0%";
    $("btnPrevItem").disabled = d.idx <= 0;
    $("btnNextItem").disabled = d.idx >= all.length - 1;
  }

  /** loadAll 之后顺序可能变、商品可能被别人删掉：按 id 重新定位，别让「下一个」翻到别的商品 */
  function resyncDetailPos() {
    var d = state.detail;
    if (!d) {
      return;
    }
    var all = filtered();
    for (var i = 0; i < all.length; i++) {
      if (num(all[i].id) === num(d.id)) {
        d.idx = i;
        d.off = false; // ===== 套装（可整体移除）===== 之前是"绕开筛选"开的屏，现在能找到了就归位
        updateDetailNav();
        return;
      }
    }
    // ===== 套装（可整体移除）===== 兜底：整表重读后这个商品已经不在筛选结果里了
    d.off = true;
    updateDetailNav();
  }

  function syncStatusBtn() {
    var off = state.detail && state.detail.status === 1;
    var b = $("fStatus");
    // 按钮现在长得像开关（轨道+圆点，见 style.css），文字只留状态本身；
    // 动作说明（"点一下上/下架"）太长得塞不下，也啰嗦，去掉。
    b.textContent = off ? "已下架" : "在售";
    b.className = "toggle" + (off ? " off" : "");
  }

  function loadImages(code) {
    // 缩略图条整个撤了（2026-11-21 老板：丑丑的，封面直接左滑右滑切换 + x/N 提示更直观）。
    // 这里的职责只剩：拿文件名清单 → 摆封面 → 封面上的买家秀角标张数由 loadShowImages 管。
    // 把 promise 交出去：下拉刷新要等清单真的回来了才收提示条
    return fetch("/api/images?code=" + encodeURIComponent(code) + (token ? "&token=" + encodeURIComponent(token) : ""))
      .then(function (r) {
        return r.json();
      })
      .then(function (j) {
        var names = (j && j.names) || [];
        // ⭐ 当前显示哪一张：滑切/灯箱看过的那张优先；清单刷新后它还在就不跳回第一张
        //   （文件名带编号前缀，跨商品不会撞；真撞了 indexOf 兜底回第一张）
        var prev = state.detail && state.detail.code === code ? state.detail.cur : "";
        var cur = prev && names.indexOf(prev) >= 0 ? prev : names[0] || "";
        if (state.detail && state.detail.code === code) {
          state.detail.imgs = names;
          state.detail.cur = cur;
          // 清单到手就顺便把大图换掉（带文件名，见 setCoverImg 的注释）。
          // 打开详情时那次是"不知道第一张叫什么"的临时占位，这里才是准确的。
          if (cur) {
            setCoverImg(code, cur);
          } else {
            setCoverEmpty();
          }
        }
      })
      .catch(function () {
        /* 清单读不到就维持现状：封面还挂着上次的图，等下次刷新 */
      });
  }

  // ---------- 买家秀（2026-11-21）----------
  // 存放在商品夹内的「买家秀」子夹（生命周期跟商品走：删商品整树删、改号整夹改名都自动带上）；
  // 入口 = 缩略图条末尾的尾卡（老板拍板 A），点开直接进灯箱翻（直播时拿着手机给人看，路径要短）；
  // 上传跟卖家图同一条路（同一个系统选择器），只是落盘目录是子夹；
  // 保存出去 = 灯箱里长按图片走系统菜单（iOS「存储图像」），不拼图、零成本。
  /** 买家秀清单：单独拉一次（/api/images?show=1），只更新封面角标上的张数，不动缩略图条 */
  function loadShowImages(code) {
    return fetch("/api/images?code=" + encodeURIComponent(code) + "&show=1" + (token ? "&token=" + encodeURIComponent(token) : ""))
      .then(function (r) {
        return r.json();
      })
      .then(function (j) {
        if (state.detail && state.detail.code === code) {
          state.detail.showImgs = (j && j.names) || [];
        }
        renderShowBadge();
      })
      .catch(function () {
        /* 读不到就当没有：角标还在，点进去是空态可以传 */
        renderShowBadge();
      });
  }

  /** 封面角标（骨架在 index.html 的 #dCoverWrap 里，不会被封面 innerHTML 重画冲掉）：
   *  没图 = 「＋买家秀」；有图 = 「买家秀 ×N」。点击行为见 bind() 里的 #dShowBadge */
  function renderShowBadge() {
    var b = $("dShowBadge");
    if (!b) {
      return;
    }
    var n = state.detail && state.detail.showImgs ? state.detail.showImgs.length : 0;
    b.textContent = n ? "买家秀 ×" + n : "＋买家秀";
  }

  /** 买家秀灯箱：独立的图序列（不带卖家图），复用现有灯箱的翻图/缩放/删除 */
  function openShowViewer(code, name, namesOverride) {
    // namesOverride：买家秀快查屏（showcase.js）自己拉好的清单——它不经过详情页，
    // state.detail 不是这个商品，得把清单带进来（2026-12-04）
    var names =
      namesOverride ||
      (state.detail && state.detail.code === code && state.detail.showImgs) ||
      [];
    if (!names.length) {
      return;
    }
    var idx = name ? names.indexOf(name) : 0;
    if (idx < 0) {
      idx = 0;
    }
    showViewerImage({ code: code, names: names, idx: idx, cover: false, show: true });
  }

  /** 买家秀上传：跟卖家图同一条 sendImages 路，只是 target=show 落到子夹 */
  function uploadShowFiles(files) {
    var d = state.detail;
    if (!d) {
      return;
    }
    sendImages(d.code, files, true);
  }

  function openViewer(code, name) {
    // name 为空 = 看封面（夹里第一张）。切到具体某张时用文件名，删图才不会删错
    var names = (state.detail && state.detail.code === code && state.detail.imgs) || [];
    // 一张图都没有：别开灯箱。空封面也是一块可点的区域（.cover-empty），
    // 不拦的话点下去是**一块全黑的空屏**（src 拿到 404），看着像卡死了。
    if (!names.length) {
      return;
    }
    var idx = name ? names.indexOf(name) : 0;
    if (idx < 0) {
      idx = 0;
    }
    showViewerImage({ code: code, names: names, idx: idx, cover: !name });
  }

  // ---------- 灯箱缩放：滚轮 / 双指捏合 / 双击 / 放大后拖着看 ----------
  // 为什么不复用表格那套（ZOOMS 档位 + --zoom）：那套是为几十行数据重排定的，走的是档位；
  // 灯箱里只有一张图，缩放要**连续**才跟手，重排也不存在。
  // 灯箱是全屏覆盖层，本来就没东西可滚，所以裸滚轮直接当缩放用、不用按 Ctrl；
  // 按 Ctrl 也一样处理 —— 否则浏览器顺手把整页放大，黑底和按钮会一起变形。
  // 前提：.viewer 的 touch-action 必须是 none（见 style.css）。留 pan-y 的话双指会被
  // 浏览器判成"滚页面"并在合成器里先跑掉，JS 的 preventDefault 根本拦不到，捏合永不触发。
  var VZ_MIN = 0.5, VZ_MAX = 5, VZ_DOUBLE = 2.5;
  var vz = { s: 1, x: 0, y: 0 }; // 倍率 + 平移（translate 写在外层，不受 scale 影响）

  function vzCenter() {
    var r = $("viewer").getBoundingClientRect();
    return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
  }

  /** 把 vz 落到 DOM 上。倍率不是 100% 才显示百分比，别平白占一块地方 */
  function vzApply() {
    var im = $("viewerImg");
    if (im) {
      im.style.transform = "translate(" + vz.x + "px," + vz.y + "px) scale(" + vz.s + ")";
    }
    var lab = $("viewerZoom");
    if (lab) {
      lab.style.display = Math.abs(vz.s - 1) < 0.01 ? "none" : "";
      lab.textContent = Math.round(vz.s * 100) + "%";
    }
  }

  /** 换图 / 开灯箱一律复位：不该带着上一张的倍率和偏移进来 */
  function vzReset() {
    vz.s = 1;
    vz.x = 0;
    vz.y = 0;
    vzApply();
  }

  /**
   * 以屏幕点 (px,py) 为中心缩放到 s。
   *
   * 这一步是"缩放不跑偏"的关键：CSS 里 `translate(x,y) scale(s)` 把图片内一点 u 摆到
   * `center + t + s·u`，要使某个屏幕点 p 在缩放前后钉在原处，解出来是 `t' = k·t + (1−k)·p`
   * （k = 新旧倍率之比）。少了它，滚轮一滚图就朝左上角往外扩，看着像在乱跑。
   */
  function vzSetScale(s, px, py) {
    var ns = Math.min(VZ_MAX, Math.max(VZ_MIN, s));
    var k = ns / vz.s;
    var c = vzCenter();
    vz.x = k * vz.x + (1 - k) * ((px == null ? c.cx : px) - c.cx);
    vz.y = k * vz.y + (1 - k) * ((py == null ? c.cy : py) - c.cy);
    vz.s = ns;
    if (vz.s <= 1.001) {
      // 缩回 100% 以内就把偏移收掉：否则平移残量会让图歪着，用户还得手动拽回来
      vz.s = 1;
      vz.x = 0;
      vz.y = 0;
    }
    vzApply();
  }

  // 滚轮：触控板双指捏合在 Chrome 里发的正是 `wheel + ctrlKey`，所以桌面端捏合自动就有，
  // 不用另写一套。走 exp 是为了"手感不受步长影响"（一格 100 和触控板的 3 都能平滑）。
  $("viewer").addEventListener(
    "wheel",
    function (e) {
      e.preventDefault();
      var d = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY; // 行模式（少数浏览器）给的是行数不是像素
      var rate = e.ctrlKey || e.metaKey ? -d * 0.01 : -d * 0.002;
      vzSetScale(vz.s * Math.exp(rate), e.clientX, e.clientY);
    },
    { passive: false }
  );

  // 放大后必须能拖：不然放大到 250% 只看得到中间一块，跟卡死没区别。
  // 用 pointer 一套覆盖鼠标和触屏单指；双指走下面的捏合，所以这里只跟第一根指针。
  var vzDrag = null;
  $("viewer").addEventListener("pointerdown", function (e) {
    if (vzDrag || e.target.closest("button")) {
      return; // 按的是 ✕ ‹ › 🗑 这些按钮，别把拖拽挂上去（capture 会把 click 抢走）
    }
    if (e.pointerType === "mouse" && e.button !== 0) {
      return;
    }
    vzDrag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, tx: vz.x, ty: vz.y };
    try {
      $("viewer").setPointerCapture(e.pointerId); // 拖出屏幕也还跟手
    } catch (err) {
      /* 个别浏览器不给设就算了，最差是拖出边界会断，不影响用 */
    }
  });
  $("viewer").addEventListener("pointermove", function (e) {
    if (!vzDrag || e.pointerId !== vzDrag.id || vz.s <= 1.001) {
      return; // 没放大就不许拖：图会莫名其妙跑偏，用户还拽不回来
    }
    vz.x = vzDrag.tx + (e.clientX - vzDrag.x0);
    vz.y = vzDrag.ty + (e.clientY - vzDrag.y0);
    vzApply();
  });
  ["pointerup", "pointercancel", "pointerleave"].forEach(function (n) {
    $("viewer").addEventListener(n, function (e) {
      if (vzDrag && e.pointerId === vzDrag.id) {
        // 未放大（100%）时单指横滑 = 翻图（2026-11-21 老板：别让人去够左右箭头）。
        // 横移 ≥50px 且横 > 竖才翻；放大的拖动（s>1）是平移，不翻；双指捏合 vzDrag 已被清。
        // 按钮上起手的滑动 pointerdown 就排除了，不会误翻。
        if (n === "pointerup" && vz.s <= 1.001) {
          var dx = e.clientX - vzDrag.x0;
          var dy = e.clientY - vzDrag.y0;
          if (Math.abs(dx) >= 50 && Math.abs(dx) > Math.abs(dy)) {
            stepViewer(dx < 0 ? 1 : -1);
          }
        }
        vzDrag = null;
      }
    });
  });

  // 触屏双指捏合：自己按两指距离比算。浏览器的默认行为是**整页**缩放（连黑底和按钮一起放大），
  // 所以必须 preventDefault 按死，否则会两段一起放大、越捏越乱。
  var vzPinch = null;
  function vzTouchDist(t) {
    var dx = t[0].clientX - t[1].clientX;
    var dy = t[0].clientY - t[1].clientY;
    return Math.sqrt(dx * dx + dy * dy);
  }
  $("viewer").addEventListener(
    "touchstart",
    function (e) {
      if (e.touches.length === 2) {
        vzPinch = { d: vzTouchDist(e.touches), s: vz.s };
        vzDrag = null; // 两指落下，别再按单指平移算
      }
    },
    { passive: true }
  );
  $("viewer").addEventListener(
    "touchmove",
    function (e) {
      if (!vzPinch || e.touches.length !== 2) {
        return;
      }
      e.preventDefault(); // 不拦就是浏览器整页跟着缩放
      vzSetScale(vzPinch.s * (vzTouchDist(e.touches) / vzPinch.d), (e.touches[0].clientX + e.touches[1].clientX) / 2, (e.touches[0].clientY + e.touches[1].clientY) / 2);
    },
    { passive: false }
  );
  ["touchend", "touchcancel"].forEach(function (n) {
    $("viewer").addEventListener(
      n,
      function (e) {
        if (e.touches.length < 2) {
          vzPinch = null;
        }
      },
      { passive: true }
    );
  });

  // iOS Safari 不吃 touch 的 preventDefault，双指走的是自家的 gesture 事件（另见 2756 行
  // document 上那套：那边管的是整站，这里只管灯箱内，免得放大被 document 那层抢走）。
  ["gesturestart", "gesturechange", "gestureend"].forEach(function (n) {
    $("viewer").addEventListener(
      n,
      function (e) {
        e.preventDefault();
        if (n === "gesturestart") {
          vzPinch = { d: 1, s: vz.s };
        } else if (n === "gesturechange" && vzPinch) {
          var r = $("viewer").getBoundingClientRect();
          var px = typeof e.clientX === "number" ? e.clientX : r.left + r.width / 2;
          var py = typeof e.clientY === "number" ? e.clientY : r.top + r.height / 2;
          vzSetScale(vzPinch.s * e.scale, px, py);
        }
      },
      { passive: false }
    );
  });

  // 双击 = 放大/还原到 2.5 倍（以双击那一点为中心，手不用去找中心点）
  $("viewer").addEventListener("dblclick", function (e) {
    if (vz.s > 1.01) {
      vzReset();
    } else {
      vzSetScale(VZ_DOUBLE, e.clientX, e.clientY);
    }
  });

  /**
   * 灯箱里显示第 idx 张。多张时给左右箭头（手机上滑来滑去容易误触，按钮更明确）；
   * 只有一张就藏起来 —— 摆两个按不动的箭头比没有更让人困惑。
   * 桌面浏览器上还能用 ← → 翻、Esc 关（见 bind 里的 keydown）。
   */
  function showViewerImage(v) {
    viewerImg = v;
    vzReset(); // 换图就回到 100%：不然从放大状态翻到下一张，图是歪着的
    var total = v.names.length;
    var name = total ? v.names[v.idx] : "";
    $("viewerImg").src = imgUrl(v.code, name, "full", v.show);
    // ⚠️ 2026-10-13：从封面进来（name 为空、cover=true）**也给删**。
    //    原来这里是「不给删，封面那张的删除入口在缩略图上」，而缩略图现在：
    //    ① 只有 1 张图时压根不出现；② 多图时也不再挂 ✕（删除口统一收到灯箱这里）。
    //    那句的前提整个没了 —— 单图商品要有办法删掉唯一那张，只能靠这里。
    //    删了封面那张之后 loadImages 会把封面换成下一张（或空态），行为是自洽的。
    var deletable = !!name;
    $("viewerDel").style.display = deletable ? "" : "none";
    $("viewerRetake").style.display = "none"; // 已上传的图没有「重拍」一说
    // 买家秀模式才露「＋ 加买家秀」：看着买家秀就能继续加，不用退出去找入口。
    // ⚠️ 买家秀快查屏（showcase.js）也会开这个灯箱，但它的 state.detail 不是这个商品 ——
    //    这里要是照旧露出来，uploadShowFiles 会拿 state.detail.code 把图传到**别的商品**去。
    //    所以只在详情页正开着同一款时才露（快查屏有自己的导入按钮）。
    $("viewerAdd").style.display =
      v.show && state.detail && state.detail.code === v.code ? "" : "none";
    var multi = total > 1;
    $("viewerPrev").style.display = multi ? "" : "none";
    $("viewerNext").style.display = multi ? "" : "none";
    $("viewerPos").textContent = multi ? v.idx + 1 + " / " + total : "";
    $("viewer").classList.add("show");
  }

  /** 灯箱左右翻：到头就绕回去（九张图来回看时不用退出来重点） */
  function stepViewer(dir) {
    var v = viewerImg;
    if (!v || !v.names || v.names.length < 2) {
      return;
    }
    var n = v.names.length;
    var idx = ((v.idx + dir) % n + n) % n;
    showViewerImage({ code: v.code, names: v.names, idx: idx, cover: false, show: v.show });
  }

  /** 新建页看刚拍的照片：还没上传，所以给「重拍」而不是「删除这张」 */
  function openLocalViewer(i) {
    var s = pendingNewShots[i];
    if (!s) {
      return;
    }
    viewerImg = { local: true, shot: i };
    $("viewerImg").src = s.url;
    vzReset();
    $("viewerDel").style.display = "none";
    $("viewerRetake").style.display = "";
    // 还没上传的照片：左右切换先不给（下面那排小图本来就能直接点），但把序号显示出来
    $("viewerPrev").style.display = "none";
    $("viewerNext").style.display = "none";
    $("viewerPos").textContent = i + 1 + " / " + pendingNewShots.length;
    $("viewer").classList.add("show");
  }

  /** 重拍 = 丢掉这张 + 把选择器重新调起来（省一步「先删再点加图」） */
  function retakeShot() {
    var v = viewerImg;
    if (!v || !v.local) {
      return;
    }
    var i = v.shot;
    $("viewer").classList.remove("show");
    $("viewerImg").src = "";
    $("viewerRetake").style.display = "none";
    viewerImg = null;
    removeNewShot(i);
    // 选择器本身就带「相机 / 相册」两项，重拍直接再调它一次
    $("newFilePickGallery").click();
  }

  var viewerImg = null; // 灯箱当前这张：{ code, names, idx, cover } 或 { local, shot }
  /** 灯箱里删当前这张：后端走 deleteImageFile（按文件名删，不按序号，避免删错） */
  function deleteViewerImage() {
    var v = viewerImg;
    var name = v && v.names ? v.names[v.idx] : "";
    if (!v || !name) {
      return;
    }
    if (!window.confirm("删除「" + name + "」这张图？删了就找不回来了。")) {
      return;
    }
    pushLog("⏳删除 " + name + "…");
    toast("删除中…");
    // show=true = 删买家秀（后端落点在 <编号>/买家秀/ 子夹，不碰封面）
    invoke("deleteImageFile", { code: v.code, name: name, target: v.show ? "show" : "" })
      .then(function (j) {
        if (imgDeleteFailed(j)) {
          // 后端已经发过一条红字 toast 了（带具体是哪张图），这里别再盖一层
          if (!j.__opFailed) {
            pushLog("❌没删掉，图片还在（原因见上面一行）");
            toast("没删掉，图片还在（多半正被占用，稍等再试）", true);
          }
          return;
        }
        toast("已删除 " + name);
        $("viewer").classList.remove("show");
        viewerImg = null;
        afterImageDeleted(v.code, name, v.show);
        return;
      })
      .catch(function () {
        pushLog("❌删除失败（可能被别的机器占用）");
        toast("删除失败（可能被别的机器占用）", true);
      });
  }

  /**
   * 删图成功后的统一收尾（灯箱删 / 详情页长按删都走这一条）。
   * 分开写的原因：「删完刷新哪儿」这套规则只该有一处，两边各抄一份迟早跑偏。
   */
  function afterImageDeleted(code, name, isShow) {
    if (isShow) {
      // 买家秀不进封面/缩略图条：只刷尾卡张数（和下次打开的序列），别动卖家图那套
      if (state.detail && state.detail.code === code) {
        loadShowImages(code);
      }
      notifyShowChanged(code); // 买家秀快查屏（showcase.js）正看着的话，让它重拉清单
      return;
    }
    state.imgStatsLoaded = false; // 图数变了，下次用「有无图片」筛选时重新统计
    // 自己刚改的图 → 换这个商品的号（只换它一个，不影响别的商品），这一屏立刻看到真相
    bumpImg(code);
    if (state.detail && state.detail.code === code) {
      loadImages(code);
      renderList();
      // 抢先占位一张（loadImages 是异步的，等它回来封面会空一下），但只能用 mid：
      // 先用 full 占位等于为了几十毫秒的空白白下一张 7.9MB 原图，随即被 setCoverImg 顶掉。
      // 占位与正路同尺寸，切换时不跳变；等清单到手 setCoverImg 会换成带文件名的那张。
      // ⚠️ onerror 自删：**删掉的要是最后一张**，这个不带 name 的 URL 会 404，
      //    不留碎图占位符 —— 随后 loadImages 会把封面换成空态。
      $("dCover").innerHTML = '<img src="' + imgUrl(code, "", "mid") + '" alt="" onerror="this.remove()" />';
    }
    invoke("loadAll");
  }

  /**
   * 详情页封面的长按菜单（2026-11-23 老板：「之前只能点开图才能删，我想在信息页长按就弹
   * 保存这张 / 删除这张 / 保存水印」）。
   * 为什么接管长按：iOS 系统菜单给不了这三件事；代价是系统「存储图像」没了，
   * 所以「保存」自己走下载（跟进货单导 Excel 同一条 Blob 路）。
   */
  function openImgSheet() {
    var d = state.detail;
    if (!d || !d.cur) {
      return;
    }
    var names = d.imgs || [];
    var i = names.indexOf(d.cur);
    var t = $("dImgTitle");
    if (t) {
      t.textContent =
        d.code + " · " + d.cur +
        (names.length > 1 ? " · 第 " + (i >= 0 ? i + 1 : 1) + " / " + names.length + " 张" : "");
    }
    $("dImgSheet").classList.add("show");
  }
  function closeImgSheet() {
    $("dImgSheet").classList.remove("show");
  }

  /** Blob → 手机下载（同进货单 purchase.js 的 triggerDownload：a[download] + 10s 回收） */
  function saveBlobAs(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = name || "image.jpg";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 10000);
  }
  /** base64 → Blob 下载（水印图的回包是 b64：二进制不能当字符串塞） */
  function saveB64As(b64, name, mime) {
    var bin = atob(String(b64 || ""));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    saveBlobAs(new Blob([bytes], { type: mime || "image/jpeg" }), name);
  }

  /** 长按菜单第 1、2 行：kind="raw" 原图 / kind="wm" 后端加水印那张 */
  function saveCoverImage(kind) {
    var d = state.detail;
    if (!d || !d.cur) {
      return;
    }
    var code = d.code;
    var name = d.cur;
    if (kind === "raw") {
      toast("准备下载…");
      fetch(imgUrl(code, name, "full"))
        .then(function (r) {
          if (!r.ok) throw new Error("HTTP " + r.status);
          return r.blob();
        })
        .then(function (b) {
          saveBlobAs(b, name);
          toast("已保存 " + name);
        })
        .catch(function () {
          toast("保存失败，稍后再试", true);
        });
      return;
    }
    toast("生成水印中…");
    invoke("watermarkImage", { code: code, name: name })
      .then(function (j) {
        var m = null;
        var ps = (j && j.posts) || [];
        for (var i = 0; i < ps.length; i++) {
          if (ps[i] && ps[i].type === "wmImage") {
            m = ps[i];
            break;
          }
        }
        if (!m || !m.b64) {
          // 后端已经发过红 toast 就不用再盖一层
          if (!j.__opFailed) {
            toast("生成水印失败，稍后再试", true);
          }
          return;
        }
        saveB64As(m.b64, m.name || code + "_水印.jpg", "image/jpeg");
        toast("已保存 " + (m.name || code + "_水印.jpg"));
      })
      .catch(function () {
        toast("生成水印失败，稍后再试", true);
      });
  }

  /**
   * 长按菜单「复制这张」（2026-12-04 老板：保存这张/保存水印旁边加个复制）：
   * 原图转 PNG 塞进剪贴板。剪贴板只认 PNG、盘里是 jpg → canvas 转一道。
   * Safari/iOS 有手势窗口的规矩：write() 必须在用户点的同一拍里发起，等 canvas
   * 出 blob 再写会被判「非手势」拒掉 —— 所以先把 Promise 整个塞进 ClipboardItem
   * （值允许是 Promise：先挂上、图到账才真正落剪贴板）；不认 Promise 值的浏览器
   * （老 Chrome）在构造时就同步抛错，退回「blob 到手再写」。
   */
  function copyCoverImage() {
    var d = state.detail;
    if (!d || !d.cur) {
      return;
    }
    if (!navigator.clipboard || !navigator.clipboard.write || !window.ClipboardItem) {
      // 非 https（局域网 IP 直开）没有剪贴板 API，跟采购那边 execCommand 兜底一个道理
      toast("这个浏览器不支持复制图片（用 Edge/Chrome，或走外网 https）", true);
      return;
    }
    var code = d.code;
    var name = d.cur;
    toast("复制中…");
    var blobReady = new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () {
        var cv = document.createElement("canvas");
        cv.width = img.naturalWidth;
        cv.height = img.naturalHeight;
        cv.getContext("2d").drawImage(img, 0, 0);
        cv.toBlob(function (b) {
          if (b) {
            resolve(b);
          } else {
            reject(new Error("toblob"));
          }
        }, "image/png");
      };
      img.onerror = function () {
        reject(new Error("load"));
      };
      img.src = imgUrl(code, name, "full");
    });
    var writing;
    try {
      writing = navigator.clipboard.write([new ClipboardItem({ "image/png": blobReady })]);
    } catch (err) {
      writing = blobReady.then(function (b) {
        return navigator.clipboard.write([new ClipboardItem({ "image/png": b })]);
      });
    }
    writing
      .then(function () {
        toast("已复制 " + name);
      })
      .catch(function () {
        toast("复制失败，稍后再试", true);
      });
  }

  // ---------- 宽屏批量操作（2026-11-24）----------
  // 勾选列只在电脑浏览器宽屏（≥820px，跟抽屉同一断点）出现；状态只在本页内存。
  /** 勾了几个 */
  function selCount() {
    var n = 0;
    for (var k in state.selIds) {
      if (state.selIds[k]) {
        n++;
      }
    }
    return n;
  }
  /** 勾中的编号，按当前筛选结果的顺序（复制/导出都按这个顺序走） */
  function selCodes() {
    var out = [];
    var seen = {};
    var all = filtered();
    for (var i = 0; i < all.length; i++) {
      if (state.selIds[all[i].id] && !seen[all[i].id]) {
        out.push(all[i].code);
        seen[all[i].id] = 1;
      }
    }
    return out;
  }
  /** 勾选行/卡的原地同步：不整块重画（重画会把横滑位置、焦点都冲掉） */
  function syncSelRow(id) {
    var content = $("content");
    var tr = content.querySelector('tr[data-id="' + id + '"]');
    if (tr) {
      tr.classList.toggle("sel", !!state.selIds[id]);
      var box = tr.querySelector(".selbox");
      if (box) box.classList.toggle("on", !!state.selIds[id]);
    }
    var card = content.querySelector('.card[data-id="' + id + '"]');
    if (card) {
      card.classList.toggle("sel", !!state.selIds[id]);
      var ring = card.querySelector(".selring");
      if (ring) ring.classList.toggle("on", !!state.selIds[id]);
    }
  }
  function toggleSel(id) {
    if (state.selIds[id]) {
      delete state.selIds[id];
    } else {
      state.selIds[id] = 1;
    }
    syncSelRow(id);
    // 「只看已勾选」视图下把最后一款取消掉，selIds 归零却没走 renderList，
    // selOnly 复位只在 renderActive 里做、而列表那趟已经算完了 → 卡成空表。
    // 这里补一次 renderList：它开头会复位 selOnly 再算列表，退回"全部"不空。
    if (state.selOnly && !selCount()) {
      renderList();
    } else {
      renderActive(); // 「已勾选 N」的 N 要跟手（其它路径都走 renderList，这里没有）
    }
  }
  /** 本页所有行/卡的 id（表格是 tr，画册是 .card，都带 data-id） */
  function pageIds() {
    var rows = $("content").querySelectorAll("[data-id]");
    var out = [];
    for (var i = 0; i < rows.length; i++) {
      out.push(num(rows[i].dataset.id));
    }
    return out;
  }
  /** 本页全勾 / 全不勾（只动这一页，见下面 toggleSelAll 的注释） */
  function setPageSel(on) {
    var ids = pageIds();
    for (var i = 0; i < ids.length; i++) {
      if (on) {
        state.selIds[ids[i]] = 1;
      } else {
        delete state.selIds[ids[i]];
      }
    }
    renderList();
    return ids.length;
  }
  /** 表头那格：全选/全不选**当前页**（不是整个筛选结果 —— 见下面注释） */
  function toggleSelAll() {
    // **只勾当前页**（2026-11-25 老板：「为啥全选就是真的全选而不是仅改页全选」）：
    // 筛选后可能几百款，全勾上再导出会去处理根本不在眼前的东西；已勾满本页 = 取消本页。
    var ids = pageIds();
    var every = ids.length > 0;
    for (var i = 0; i < ids.length; i++) {
      if (!state.selIds[ids[i]]) {
        every = false;
        break;
      }
    }
    var n = setPageSel(!every);
    toast(every ? "已取消本页勾选" : "已勾选本页 " + n + " 款");
  }
  function clearSelAll() {
    state.selIds = {};
    renderList();
  }
  /** subtabs 行右端的「✕ 取消勾选(N)」（2026-11-28 老板加）：勾了 ≥1 才出现，
   *  点了立即清空 —— 不用确认，重新勾就行（可逆操作）。显隐跟数挂在 renderActive，
   *  那里是所有勾选变化（toggleSel / setPageSel / clearSelAll / applyDelta 重画）的汇合点。 */
  function syncClrSel() {
    var b = $("btnClearSel");
    if (!b) {
      return;
    }
    var n = selCount();
    b.classList.toggle("show", n >= 1);
    b.textContent = n >= 1 ? "✕ 取消勾选(" + n + ")" : "";
  }
  // ---------- 宽屏右键菜单（2026-11-25）----------
  // 网页没有「原生自定义右键菜单」这回事：拦掉浏览器菜单、自己画一个浮层（项目里套装行同款）。
  // 只在宽屏 + 鼠标有效，手机没有右键事件、完全不受影响。
  // 勾了 2 款以上才多一条「批量操作 ›」子菜单（老板：勾了多个才有批量）。
  // 底部那条批量栏已经撤了（老板：有右键菜单就不用右下角那排按钮）。
  var ctxTarget = 0; // 右键点中的商品 id
  var ctxCol = -1; // 右键点中的是第几列（-1 = 点在行上但不在可复制的格里：勾选列/图片列）
  function closeCtxSub() {
    var s = $("ctxSub");
    if (s && !s.hidden) {
      s.hidden = true;
      s.innerHTML = "";
    }
  }
  function closeCtxMenu() {
    var m = $("ctxMenu");
    if (m && !m.hidden) {
      m.hidden = true;
      m.innerHTML = "";
    }
    closeCtxSub();
  }
  /** 菜单项 HTML：父菜单和子菜单同一套画法（sub=右边带 › 的那条） */
  function ctxItemHtml(it) {
    if (it.sep) {
      return '<div class="ctxsep"></div>';
    }
    var cls = "ctxi" + (it.disabled ? " dis" : "") + (it.sub ? " has-sub" : "") + (it.danger ? " danger" : "");
    return (
      '<button type="button" class="' + cls + '" data-ctx="' + it.act + '" data-sub="' + (it.sub ? "1" : "") + '"' +
      (it.disabled ? " disabled" : "") + (it.title ? ' title="' + esc(it.title) + '"' : "") + ">" + esc(it.label) + "</button>"
    );
  }
  /** 一格 → 干净文本（¥ 和千分位去掉，粘进 Excel 是数字；整行/单格/整列共用这一套） */
  function cellText(td) {
    var t = String((td && td.textContent) || "").trim();
    if (/^¥[\d,]+$/.test(t)) {
      t = t.replace("¥", "").replace(/,/g, "");
    }
    return t;
  }
  /** 表格一行 → TSV 一行（跳过勾选列、图片列） */
  function rowCells(tr) {
    var out = [];
    var tds = tr.querySelectorAll("td");
    for (var i = 0; i < tds.length; i++) {
      var td = tds[i];
      if (td.classList.contains("selc") || td.classList.contains("pic")) {
        continue;
      }
      out.push(cellText(td));
    }
    return out;
  }
  function rowTsv(id) {
    var tr = $("content").querySelector('tr[data-id="' + id + '"]');
    return tr ? rowCells(tr).join("\t") : "";
  }
  /** 复制整行（一条）/ 批量复制整行（多条，按列表顺序）：TSV，一行一条 */
  function copyRows(ids) {
    var lines = [];
    for (var i = 0; i < ids.length; i++) {
      var tsv = rowTsv(ids[i]);
      if (tsv) {
        lines.push(tsv);
      }
    }
    if (!lines.length) {
      toast("当前视图没有可复制的行（画册视图请切回列表）", true);
      return;
    }
    copyText(lines.join("\n"));
    toast(lines.length > 1 ? "已复制 " + lines.length + " 行" : "已复制这一行");
  }
  /** 复制这一格（右键点在哪格就复制哪格） */
  function copyCellText(id, col) {
    var tr = $("content").querySelector('tr[data-id="' + id + '"]');
    var tds = tr ? tr.querySelectorAll("td") : [];
    var v = tds[col] ? cellText(tds[col]) : "";
    if (!v) {
      toast("这一格是空的", true);
      return;
    }
    copyText(v);
    toast("已复制这一格");
  }
  /** 列名（表头文字；拿不到就写"这一列"） */
  function colName(idx) {
    var th = $("content").querySelectorAll("thead th")[idx];
    return th ? String(th.textContent || "").trim() : "";
  }
  /** 复制这一列：本页所有行该列的值，一行一个（空行也占位，粘出去能跟别的列对齐） */
  function copyColumn(idx) {
    var trs = $("content").querySelectorAll("tr[data-id]");
    var out = [];
    for (var i = 0; i < trs.length; i++) {
      var tds = trs[i].querySelectorAll("td");
      if (tds[idx]) {
        out.push(cellText(tds[idx]));
      }
    }
    if (!out.length) {
      toast("这一列没东西可复制", true);
      return;
    }
    copyText(out.join("\n"));
    var nm = colName(idx);
    toast("已复制" + (nm ? "「" + nm + "」" : "这一列") + " " + out.length + " 行");
  }

  /** 完整名称：跟电脑端 fullName 一个模板（name_template，默认 {name}{series}{grade}{code}） */
  function shortGradeLabel(g) {
    for (var i = 0; i < state.rules.length; i++) {
      if (num(state.rules[i].grade) === num(g)) {
        return String(state.rules[i].label || "等级" + num(g));
      }
    }
    return "等级" + num(g);
  }
  function displayGradeText(p) {
    return p && num(p.price_manual) === 1 ? "自定义" : shortGradeLabel(p && p.grade);
  }
  function fullNameOf(p) {
    var tpl = String((state.settings && state.settings.name_template) || "{name}{series}{grade}{code}");
    return tpl
      .replace(/\{name\}/g, p.name || "")
      .replace(/\{category\}/g, p.category || "")
      .replace(/\{series\}/g, p.series || "")
      .replace(/\{grade\}/g, displayGradeText(p))
      .replace(/\{code\}/g, p.code || "");
  }
  /** 批量复制完整名称：一行一个，不截断 */
  function copyFullNames(list) {
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var n = fullNameOf(list[i]);
      if (n) {
        out.push(n);
      }
    }
    if (!out.length) {
      toast("没东西可复制", true);
      return;
    }
    copyText(out.join("\n"));
    toast("已复制 " + out.length + " 个完整名称");
  }
  /** 勾中的商品对象，按当前筛选结果的顺序（复制/导出都按这个顺序走） */
  function selProducts() {
    var out = [];
    var all = filtered();
    for (var i = 0; i < all.length; i++) {
      if (state.selIds[all[i].id]) {
        out.push(all[i]);
      }
    }
    return out;
  }
  function ctxAction(act) {
    var id = ctxTarget;
    var p = findProduct(id);
    var ps = selProducts();
    closeCtxMenu();
    if (act === "bSelAll") {
      var cnt = setPageSel(true);
      toast("已勾选本页 " + cnt + " 款");
      return;
    }
    if (act === "bSelNone") {
      clearSelAll();
      toast("已取消全部勾选");
      return;
    }
    if (!p) {
      return;
    }
    if (act === "copyRow") {
      copyRows([id]);
      return;
    }
    if (act === "copyCell") {
      copyCellText(id, ctxCol);
      return;
    }
    if (act === "copyCol") {
      copyColumn(ctxCol);
      return;
    }
    if (act === "copyName") {
      // 2026-11-25 老板：单条也是「完整名称」（跟批量那个同一套模板），不是只复制 name
      var fn = fullNameOf(p);
      copyText(fn);
      toast(fn ? "已复制完整名称" : "这一款还没有名称");
      return;
    }
    if (act === "wm") {
      exportWmCodes([p.code]);
      return;
    }
    if (act === "wmSq") {
      exportWmCodes([p.code], true);
      return;
    }
    if (act === "toB") {
      turnToB(id);
      return;
    }
    if (act === "clrimg") {
      clearImagesOne(p);
      return;
    }
    if (act === "del") {
      deleteOneProduct(p);
      return;
    }
    if (act === "bCopyRows") {
      var ids = [];
      for (var i = 0; i < ps.length; i++) {
        ids.push(ps[i].id);
      }
      copyRows(ids);
      return;
    }
    if (act === "bCopyNames") {
      copyFullNames(ps);
      return;
    }
    if (act === "bWm") {
      exportWmCodes(selCodes());
      return;
    }
    if (act === "bWmSq") {
      exportWmCodes(selCodes(), true);
      return;
    }
    if (act === "bDel") {
      batchDeleteSelected(ps);
      return;
    }
    if (act === "bClrImg") {
      batchClearImagesSel(ps);
      return;
    }
  }

  /**
   * 单个删除（2026-11-27 老板加）：右键主菜单里那颗「删除」，只删右键这一行。
   * 确认框跟批量删除同一套话术：编号 + 连带 + 硬删除不可撤销。
   * 后端 deleteProduct 自带备份 + 清图片夹 + 套装代价汇总；回包 productsDelta 带 removed，
   * 现有 applyDelta 认领刷新，不用自己 loadAll。
   */
  function deleteOneProduct(p) {
    if (!p) {
      return;
    }
    var setNote =
      num(p.kind) === 1
        ? "这是个套装，成员关联一并清除。"
        : "若被套装引用会一并摘出。";
    if (!window.confirm("确认删除 " + p.code + "？\n\n连带：对应图片文件夹一起删除；" + setNote + "\n\n⚠️ 硬删除、不可撤销（操作前有整库备份）。")) {
      return;
    }
    invoke("deleteProduct", { id: p.id })
      .then(function (j) {
        if (j && (j.ok === false || j.__opFailed)) {
          throw new Error(opFailedText(j) || j.error || "删除失败");
        }
        pushLog("🗑已删除 " + p.code);
        toast("已删除 " + p.code);
      })
      .catch(function (err) {
        var why = err && err.message ? err.message : "网络或服务端出错";
        pushLog("❌删除失败：" + why);
        toast("没删成：" + why, true);
      });
  }

  /**
   * 清空图片文件夹（单个，2026-11-28 老板加）：右键主菜单里那颗。文件真删、不碰数据库
   * （后端 clearImages：无文件夹就记一条日志，不算失败）。跟电脑端右键同一话术。
   */
  function clearImagesOne(p) {
    if (!p) {
      return;
    }
    if (!window.confirm("确认清空 " + p.code + " 的图片文件夹？（文件会真的删除）")) {
      return;
    }
    invoke("clearImages", { code: p.code })
      .then(function (j) {
        if (j && (j.ok === false || j.__opFailed)) {
          throw new Error(opFailedText(j) || j.error || "清空失败");
        }
        pushLog("🗑已清空 " + p.code + " 的图片文件夹");
        toast("已清空 " + p.code + " 的图片文件夹");
        // 图片残留收尾（2026-11-28 老板：「列表清空文件夹后图还显示」）：文件删了，
        // 但屏幕上的 <img> 还挂着旧缩略图，不重画就一直是"有图"的假象。
        // 跟详情页删图同一条收尾（afterImageDeleted）：bumpImg 换号 + loadAll 重画，
        // 重画出的 /api/image 404 → onerror 变「暂无图片」。
        afterImageDeleted(p.code);
      })
      .catch(function (err) {
        var why = err && err.message ? err.message : "网络或服务端出错";
        pushLog("❌清空图片文件夹失败：" + why);
        toast("没清成：" + why, true);
      });
  }

  /**
   * 批量清空图片文件夹（2026-11-28 老板加）：批量子菜单里，跟电脑端 batchClearImages 同接口
   * （clearImagesBatch {codes}）。确认框列数量 + 编号样例。
   */
  function batchClearImagesSel(ps) {
    if (!ps || !ps.length) {
      toast("先勾选要清空图片的商品");
      return;
    }
    var codes = ps.map(function (x) { return x.code; });
    var sample = codes.slice(0, 8).join("、") + (codes.length > 8 ? " 等" : "");
    if (!window.confirm("确认清空选中的 " + codes.length + " 个商品的图片文件夹？\n" + sample + "\n（文件会真的删除，清完找不回来）")) {
      return;
    }
    invoke("clearImagesBatch", { codes: codes })
      .then(function (j) {
        if (j && (j.ok === false || j.__opFailed)) {
          throw new Error(opFailedText(j) || j.error || "清空失败");
        }
        pushLog("🗑已批量清空 " + codes.length + " 个商品的图片文件夹：" + sample);
        toast("已清空 " + codes.length + " 个商品的图片文件夹");
        // 批量同款收尾（残留修复 2026-11-28）：每个编号都换号，loadAll 只发一次（别 N 发）；
        // 详情抽屉开着且正好在被清的编号里，顺手把详情的图也刷掉。
        codes.forEach(bumpImg);
        state.imgStatsLoaded = false;
        if (state.detail && codes.indexOf(state.detail.code) >= 0) {
          loadImages(state.detail.code);
        }
        invoke("loadAll");
      })
      .catch(function (err) {
        var why = err && err.message ? err.message : "网络或服务端出错";
        pushLog("❌批量清空失败：" + why);
        toast("没清成：" + why, true);
      });
  }

  /**
   * 批量删除（2026-11-27 老板加）：右键批量子菜单里，二次确认后才动。
   * 硬删除不可撤销 —— 确认框把「删几款 / 哪些编号 / 连带丢什么」列清楚，别让人只看到一句「确定吗」。
   * 后端 deleteProducts 自带整库备份 + 清图片文件夹 + 套装引用汇总，前端不重复造。
   */
  function batchDeleteSelected(ps) {
    if (!ps || !ps.length) {
      toast("先勾选要删除的商品");
      return;
    }
    var codes = ps.map(function (x) { return x.code; });
    var setsAffected = {};
    ps.forEach(function (x) {
      if (num(x.kind) === 1) {
        setsAffected[x.code] = 1;
      }
    });
    // 套装成员关系前端没有全量反查表（后端 setsOfCode 才给得起），这里只点出「其中 N 个是套装」
    var setCount = Object.keys(setsAffected).length;
    var sample = codes.slice(0, 8).join("、") + (codes.length > 8 ? " 等" : "");
    var lines = [
      "确认删除选中的 " + codes.length + " 款？",
      "",
      "编号：" + sample,
      "连带：对应图片文件夹会一起删除；" + (setCount ? "其中 " + setCount + " 个是套装（成员引用一并清掉）" : "若有套装引用也会一并清掉"),
      "",
      "⚠️ 硬删除、不可撤销（操作前有整库备份）。",
    ];
    if (!window.confirm(lines.join("\n"))) {
      return;
    }
    var ids = ps.map(function (x) { return x.id; });
    invoke("deleteProducts", { ids: ids })
      .then(function (j) {
        if (j && (j.ok === false || j.__opFailed)) {
          throw new Error(opFailedText(j) || j.error || "删除失败");
        }
        clearSelAll();
        // 后端 productsDelta 带 removed，现有 applyDelta 会认领并刷新列表 —— 不用自己 loadAll
        pushLog("🗑已批量删除 " + codes.length + " 款：" + sample);
        toast("已删除 " + codes.length + " 款");
      })
      .catch(function (err) {
        var why = err && err.message ? err.message : "网络或服务端出错";
        pushLog("❌批量删除失败：" + why);
        toast("没删成：" + why, true);
      });
  }
  function openCtxMenu(x, y, id, col) {
    var m = $("ctxMenu");
    if (!m) {
      return;
    }
    ctxTarget = id;
    ctxCol = typeof col === "number" ? col : -1;
    closeCtxSub();
    var n = selCount();
    var items = [];
    // 批量操作排**第一条**，而且常驻（2026-11-27 老板：不勾选时右键也要能开子菜单，
    // 好看到有哪些批量功能）。没勾选时子菜单里依赖勾选的项置灰，只留「批量勾选」可点。
    items.push({ act: "__batch", label: n >= 1 ? "批量操作（已选 " + n + " 款）" : "批量操作", sub: true });
    items.push({ sep: true });
    // 复制那一组：复制（这一格）→ 复制整行 → 复制整列 → 复制完整名称；
    // 「导出水印」另起一组（2026-11-27 老板：复制完整名称下面划一道线再说导出水印）。
    if (ctxCol >= 0) {
      var tr = $("content").querySelector('tr[data-id="' + id + '"]');
      var tds = tr ? tr.querySelectorAll("td") : [];
      items.push({ act: "copyCell", label: "复制", title: tds[ctxCol] ? cellText(tds[ctxCol]) : "" });
      items.push({ act: "copyRow", label: "复制整行" });
      items.push({ act: "copyCol", label: "复制整列（本页 " + pageIds().length + " 行）" });
    } else {
      items.push({ act: "copyRow", label: "复制整行" });
    }
    items.push({ act: "copyName", label: "复制完整名称" });
    items.push({ sep: true });
    items.push({ act: "wm", label: "导出水印" });
    // 导出水印 1:1（2026-11-26 老板加）：同一条链路带 square，文件名 *_水印方.jpg
    items.push({ act: "wmSq", label: "导出水印 1:1" });
    // 单个操作（2026-11-27 老板加）：转B / 删除都只对右键这一行生效。⚠️ 转B**不进批量操作
    // 子菜单**（老板明令：转B只能一个个来），删除的批量版在子菜单里，两不耽误。
    items.push({ sep: true });
    items.push({ act: "toB", label: "转B系列" });
    items.push({ act: "clrimg", label: "清空图片文件夹", danger: true });
    items.push({ act: "del", label: "删除", danger: true });
    m.innerHTML = items.map(ctxItemHtml).join("");
    m.hidden = false;
    // 先量出来再定位：贴边时往里收，别跑到屏幕外
    var w = m.offsetWidth;
    var h = m.offsetHeight;
    var left = Math.max(8, Math.min(x, window.innerWidth - w - 8));
    var top = Math.max(8, Math.min(y, window.innerHeight - h - 8));
    m.style.left = left + "px";
    m.style.top = top + "px";
  }
  /** 子菜单：贴在「批量操作」那条右边，贴边就翻到左边 */
  function openCtxSub(anchor) {
    var s = $("ctxSub");
    if (!s || !anchor) {
      return;
    }
    // 顺序按老板给的：勾选 →（划线）→ 复制 →（划线）→ 水印 →（划线）→ 删除。
    // 「批量操作」常驻了，不勾选也能开这个子菜单；各动作自己兜住「没勾选」的空情况。
    s.innerHTML = [
      { act: "bSelAll", label: "批量勾选" },
      { act: "bSelNone", label: "批量取消勾选" },
      { sep: true },
      { act: "bCopyRows", label: "批量复制整行" },
      { act: "bCopyNames", label: "批量复制完整名称" },
      { sep: true },
      { act: "bWm", label: "批量导出水印" },
      { act: "bWmSq", label: "批量导出水印 1:1" },
      { sep: true },
      { act: "bClrImg", label: "批量清空图片文件夹", danger: true },
      { act: "bDel", label: "批量删除", danger: true },
    ]
      .map(ctxItemHtml)
      .join("");
    s.hidden = false;
    var r = anchor.getBoundingClientRect();
    var w = s.offsetWidth;
    var h = s.offsetHeight;
    var left = r.right + 2;
    if (left + w > window.innerWidth - 8) {
      left = Math.max(8, r.left - w - 2);
    }
    var top = Math.max(8, Math.min(r.top - 6, window.innerHeight - h - 8));
    s.style.left = left + "px";
    s.style.top = top + "px";
  }

  /** 导出水印（单款/批量共用）：后端打好 zip 存起来、回一个下载链接，浏览器直接下载（不弹文件夹框、不扛 base64） */
  function exportWmCodes(codes, square) {
    if (!codes || !codes.length) {
      toast("先勾选商品");
      return;
    }
    toast("生成水印包中…（" + codes.length + " 款，图多要等几秒）");
    invoke("watermarkImagesZip", { codes: codes, square: square === true })
      .then(function (j) {
        var m = null;
        var ps = (j && j.posts) || [];
        for (var i = 0; i < ps.length; i++) {
          if (ps[i] && ps[i].type === "wmZip") {
            m = ps[i];
            break;
          }
        }
        if (!m || (!m.b64 && !m.url)) {
          // 后端已经发过红 toast 就不用再盖一层
          if (!j.__opFailed) {
            toast("导出失败，稍后再试", true);
          }
          return;
        }
        var dlName = m.name || "水印图片.zip";
        if (m.url) {
          // D：走后端给的一次性下载链接（同源 <a download>，安卓/iOS/桌面都稳）。
          // token 配了就拼在 query 上（服务端支持 ?token=）；密码门的 cookie 浏览器会自动带。
          var u = m.url + (token ? "&token=" + encodeURIComponent(token) : "");
          var a = document.createElement("a");
          a.href = u;
          a.download = dlName;
          document.body.appendChild(a);
          a.click();
          a.remove();
          toast(m.single ? "已开始下载 " + dlName : "已开始下载 " + dlName + "（" + (m.count || "?") + " 张）");
        } else {
          // 老后端（还没更新）仍回 base64 —— 留着兼容，不把它删死
          saveB64As(m.b64, dlName, "application/zip");
          toast("已保存 " + dlName + "（" + (m.count || "?") + " 张）");
        }
      })
      .catch(function () {
        toast("导出失败，稍后再试", true);
      });
  }

  /** 长按菜单第 3 行：删掉封面当前这张（后端与收尾都跟灯箱删同一套） */
  function deleteCoverImage() {
    var d = state.detail;
    if (!d || !d.cur) {
      return;
    }
    var name = d.cur;
    if (!window.confirm("删除「" + name + "」这张图？删了就找不回来了。")) {
      return;
    }
    pushLog("⏳删除 " + name + "…");
    toast("删除中…");
    invoke("deleteImageFile", { code: d.code, name: name, target: "" })
      .then(function (j) {
        if (imgDeleteFailed(j)) {
          if (!j.__opFailed) {
            pushLog("❌没删掉，图片还在（原因见上面一行）");
            toast("没删掉，图片还在（多半正被占用，稍等再试）", true);
          }
          return;
        }
        toast("已删除 " + name);
        afterImageDeleted(d.code, name, false);
      })
      .catch(function () {
        pushLog("❌删除失败（可能被别的机器占用）");
        toast("删除失败（可能被别的机器占用）", true);
      });
  }

  /**
   * 灯箱关掉时，把封面和缩略图的选中态同步到**刚才看到的那张**。
   * 不然会出现：在灯箱里翻到第 5 张 → 关掉 → 上面那张大的还停在进去之前的那张。
   * 只在真是「看已上传图片」的灯箱（非 local）且就是当前这个商品时才动。
   */
  function syncCoverFromViewer() {
    var v = viewerImg;
    // 买家秀不是封面序列（v.show）、本地照片不是已上传的图（v.local）：都不动封面
    if (!v || v.local || v.show || !v.names || !v.names.length) {
      return;
    }
    var d = state.detail;
    if (!d || d.code !== v.code) {
      return;
    }
    var name = v.names[v.idx];
    if (!name || d.cur === name) {
      return;
    }
    d.cur = name;
    setCoverImg(d.code, name);
  }

  /**
   * 后端删图失败时只打一行日志、不抛错（HTTP 照样 200），所以前端必须自己判成败 ——
   * 否则会打出「🗑已删除」而图还在那儿，看着就像「点了没反应」。
   *
   * 首选判据是后端显式发的红字 toast（`j.__opFailed`，invoke() 里设的）；
   * 下面扫日志那套是老代码的兜底，留着只为兼容还在跑的旧服务端，迟早可以删。
   */
  function imgDeleteFailed(j) {
    if (j && j.__opFailed) {
      return true;
    }
    var logs = (j && j.logs) || [];
    for (var i = 0; i < logs.length; i++) {
      var t = String(logs[i]);
      if (t.indexOf("删不掉") >= 0 || t.indexOf("没有第") >= 0 || t.indexOf("❌") >= 0) {
        return true;
      }
    }
    return false;
  }

  /**
   * 文本字段的最终清洗（失焦提交那一刻的最后一道）。
   *
   * 空格在这一层是**去掉并说一声**，不是驳回 —— 与 wireNoSpaceInput 的口径一致。
   * 若这里改成"报错退回原值"，就会出现两层打架：用户在输入框里打的空格已被当场去掉、
   * 值正常提交，而程序化塞进去的空格却让整格回滚，用户看到的是"我明明改好了它自己变回去了"。
   *
   * @returns { ok, value, changed, msg } changed = 是否动过值（用来给提示）
   */
  function normalizeNoSpaceText(key, raw) {
    if (!NO_SPACE_TEXT_FIELDS[key]) {
      return { ok: true, value: raw, changed: false, msg: "" };
    }
    var cleaned = String(raw).replace(/\s+/g, "");
    var n = String(raw).length - cleaned.length;
    return {
      ok: true,
      value: cleaned,
      changed: n > 0,
      msg: n > 0 ? (FIELD_LABEL[key] || key) + "已去掉 " + n + " 个空格（导入是按空白分列的）" : "",
    };
  }

  /**
   * 详情页改完一格就存一格（失焦即存），不再有「保存修改」按钮。
   * 刻意不 loadAll 整表回读：回读会重填整个表单，把用户正在改、还没保存的其它格子冲掉。
   * 后端改完会回一条 productsDelta，售价被规则重算后的新值从那里拿（见 syncDetailFromDelta）。
   */
  function commitDetailField(cfg) {
    var d = state.detail;
    if (!d) {
      return;
    }
    var el = $(cfg[0]);
    var key = cfg[1];
    // 进价隐藏时锁编辑（输入框已置灰，这里兜一道）
    if (key === "cost_price" && costHidden()) {
      toast("进价已隐藏，先到 设置 → 页面配置 里恢复", true);
      return;
    }
    var kind = cfg[2];
    var typed = String(el.value || "");
    var raw = typed.trim();
    var cur = d.orig[key];
    var val;
    // 编号：先本地规范 + 查重再发。后端还会再查一遍（并把图片文件夹一起改名），
    // 但「格式不对 / 撞号」在这格就说得清，不用等一趟往返；当场把 7 显示成 A007。
    if (key === "code") {
      var canon = canonicalCode(raw, activePrefix());
      if (!canon) {
        toast("编号格式不对（1 个字母 + 数字，最多 4 位，如 A001 / L007）", true);
        el.value = String(cur || "");
        return;
      }
      var owner = findCodeOwner(canon);
      if (owner && num(owner.id) !== num(d.id)) {
        toast("编号 " + canon + " 已被" + (owner.name ? "「" + owner.name + "」" : "别的商品") + "占用", true);
        el.value = String(cur || "");
        return;
      }
      typed = canon;
      raw = canon;
      el.value = canon;
    }
    if (kind === "text") {
      if (NO_SPACE_TEXT_FIELDS[key]) {
        // 名称/品类/系列：首尾与内部空白一律**去掉并说一声**（导入按空白分列，有空格会整行列位错开）。
        // 只走 normalizeNoSpaceText 这一个出口 —— 空格规则只有这一处实现，
        // 免得"首尾"和"内部"两条提示各写一遍、日后改一条漏一条。
        var norm = normalizeNoSpaceText(key, typed);
        if (norm.changed) {
          pushLog("✂️" + norm.msg);
          toast("已去掉 " + (typed.length - norm.value.length) + " 个空格", false);
          el.value = norm.value;
        }
        val = norm.value;
      } else {
        // 备注等自由文本：只去首尾（句子里的空格有意义，不能洗）。去掉了说一声，
        // 免得用户以为值被改了。
        if (typed !== raw) {
          pushLog("✂️" + (FIELD_LABEL[key] || key) + "首尾的空格已自动去掉");
          el.value = raw;
        }
        val = raw;
      }
    } else {
      val = Number(raw);
      if (raw === "" || !Number.isFinite(val)) {
        pushLog("⚠️「" + raw + "」不是一个数字，没改");
        el.value = String(cur);
        return;
      }
      if (kind === "int") {
        val = Math.trunc(val);
      }
    }
    if (val === cur) {
      return; // 值没变就不发请求
    }
    d.orig[key] = val; // 乐观更新：delta 回来还会再校准一次
    var msg = key === "stockTotal" ? "setStockQty" : "updateProductField";
    var payload = key === "stockTotal" ? { id: d.id, qty: val } : { id: d.id, field: key, value: val };
    invoke(msg, payload)
      .then(function (j) {
        // 同列表那条路：业务层的失败是 ok:false（HTTP 还是 200），不当失败处理就会静默退回原值
        if (j && (j.ok === false || j.__opFailed)) {
          throw new Error(opFailedText(j) || j.error || "写入失败");
        }
      })
      .catch(function (err) {
        d.orig[key] = cur;
        el.value = String(cur);
        var why = err && err.message ? err.message : "网络或服务端出错";
        pushLog("❌保存失败，已退回原值：" + why);
        toast("没改成：" + why, true);
      });
  }

  /** 离开详情页前把焦点上那一格结算掉：点返回/翻上一个时，输入框的 change 不一定来得及触发 */
  function flushDetailEdits() {
    var a = document.activeElement;
    if (!a || !a.id || !$("screen-detail").classList.contains("show")) {
      return;
    }
    DETAIL_FIELDS.forEach(function (f) {
      if (f[0] === a.id) {
        commitDetailField(f);
        a.blur();
      }
    });
  }

  /**
   * 给文本输入格挂一个「× 一键清空」。
   *
   * 老板的诉求（2026-11-14）：手机上一格字要一个个删，改个名字得按十几次退格。
   *
   * 三条口径：
   *  ① 只给**文本**字段（名称/品类/系列/备注）。数字格（进价/售价/库存）故意不挂 ——
   *     误触把售价清空、再被"失焦即存"存成 0，代价比省那几下大得多。
   *  ② 只在「这一格有焦点 **且** 不为空」时出现，不是有值就常驻：详情页五格全挂 ×，
   *     看着像每格都在报错。
   *  ③ 点它时**不许失焦**：pointerdown 先 preventDefault。否则 blur 会先跑一遍
   *     commitDetailField（把旧值存一次）、清空后又存一次，两次写库还可能先后颠倒。
   *     清完自己派一个 change，让详情页那套"失焦即存"照常提交；新建页没有 change
   *     处理，派了也只是一次空转，天然无副作用。
   */
  function attachClearButtons(ids) {
    ids.forEach(function (id) {
      var el = $(id);
      if (!el || !el.parentElement) {
        return;
      }
      var host = el.parentElement;
      if (host.querySelector('.cf-x[data-for="' + id + '"]')) {
        return; // 重复 init 不重复插
      }
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "cf-x";
      btn.dataset.for = id;
      btn.textContent = "✕";
      btn.setAttribute("aria-label", "清空这一格");
      host.appendChild(btn);

      function sync() {
        btn.classList.toggle("on", document.activeElement === el && String(el.value || "") !== "");
      }
      el.addEventListener("focus", sync);
      el.addEventListener("input", sync);
      el.addEventListener("blur", function () {
        // 推到下一拍再判：点 × 时 pointerdown 已经把焦点保住了，这里不该当成"失焦"
        setTimeout(sync, 0);
      });
      btn.addEventListener("pointerdown", function (e) {
        e.preventDefault(); // 保住焦点：键盘别收、也别让 blur 抢在清空前存一次旧值
      });
      btn.addEventListener("click", function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (String(el.value || "") === "") {
          return;
        }
        el.value = "";
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        el.focus();
        sync();
      });
      sync();
    });
  }

  // ---------- 新建 ----------
  /**
   * 「不许有空格」的输入框接线。
   *
   * ⚠️ 这里踩过一个坑，别再改回去：**不要在 input 事件里实时改 el.value**。
   * 第一版是「挂 input，一发现空格就当场 replace 并写回输入框」。看着很合理，实际把中文输入法
   * 打散了 —— 拼音输入时 el.value 属于**组合（composition）中间态**，程序往里写一次值就等于告诉
   * 浏览器"这次组合结束了"，输入法把当前拼音直接上屏、后面的键又从头开始组合，
   * 用户看到的就是「打一句话多出好多字、完全没法用」。
   *
   * 所以改成**离开这个输入框时再去掉**（blur）—— 那时组合早就结束了，改值是安全的：
   *
   *  ① 打字：keydown 吃掉空格键（打不进空格）。**必须放过输入法组合期**：
   *     拼音选词就是按空格/数字确认的，组合中拦掉它等于打不了中文。
   *     `e.isComposing` 与 keyCode 229 是各浏览器通用的组合中标志。
   *  ② 粘贴：keydown 拦不住 Ctrl+V / 长按粘贴 / 输入法上屏，所以交给 blur 那一步统一洗。
   *  ③ 兜底：失焦提交时 normalizeNoSpaceText() 还会再洗一遍（程序化赋值、自动填充）。
   *
   * 为什么必须做：粘贴导入是按**空白**分列的（rowParse.ts 的 splitCells 用 `[,;，；\s]+`），
   * 「每日销售」批量粘贴更是拿空格当分隔符 —— 名称里一个空格，导入时那一行会从空格处劈开、
   * 后面所有列整体错位。所以这不是审美要求，是导入的前提。
   *
   * @param label 出提示时怎么称呼这个字段（"名称"/"系列"…）
   */
  function wireNoSpaceInput(id, label) {
    var el = $(id);
    if (!el) {
      return;
    }
    el.addEventListener("keydown", function (e) {
      // 输入法组合中一律不碰：拼音选词那几个键（空格/数字/回车）归输入法自己管
      if (e.isComposing || e.keyCode === 229) {
        return;
      }
      // 空格 / Tab / 回车不让直接打进输入框：会毁掉导入的就是这几类空白
      if (e.key === " " || e.key === "Spacebar" || e.key === "Tab" || e.key === "Enter") {
        e.preventDefault();
      }
    });
    // 离开这一格才处理（那时输入法组合已结束）。改值 + 说一声，别默默改。
    el.addEventListener("blur", function () {
      if (!/\s/.test(el.value)) {
        return;
      }
      var before = el.value;
      el.value = before.replace(/\s+/g, "");
      var n = before.length - el.value.length;
      if (n > 0) {
        pushLog("✂️" + label + "已去掉 " + n + " 个空格（导入是按空白分列的）");
        toast("已去掉 " + n + " 个空格", false);
      }
    });
  }

  /**
   * 「用下一个空号」：沿用当前输入里已有的字母段，没写字母就按 **A** 段。
   *
   * 默认必须是 A 不是 L —— 全仓库的编号默认前缀就是 A：
   * `pricing.ts` 的 `canonicalCode()`（裸数字补前缀走它）、桌面版新建占位符写的是「如 A001 / L007」。
   * 手机版这里原来写死 "L"，于是同一套库上手机点「用下一个空号」给的是 L001、电脑给的是 A001，
   * 用户看到的就是「怎么冒出个 L」。
   */
  /**
   * 找这个前缀下一个没用过的编号。
   * `prefix` 可传：新建页切到「套装」时要直接找 T 段的下一个空号（套装编号必须 T 开头）。
   * 不传就沿用输入框里当前那个前缀 —— 与老行为一致（打了 L007 就顺着 L 段往下找）。
   */
  function nextFreeCode(prefix) {
    var code = computeFreeCode(prefix);
    if (code) {
      $("nCode").value = code;
    }
  }

  /** 算一个库里没有的空号（不写进任何输入框），给「🆕 新建子编号」预填用 */
  function computeFreeCode(prefix) {
    var raw = String($("nCode").value || "").trim().toUpperCase();
    // 2026-11-28 老板规则：框里打了字母（哪怕还没打数字，比如只打了个 W）就算认了这个段，
    // 「下一个空号」就顺着这个段找；框是空的才回落到当前编号段。
    // 原来的正则要求「字母+数字」整段匹配，只打个 W 匹配失败 → 静默落回 A 段（就是这个 bug）。
    var m = /^([A-Z])/.exec(raw);
    if (!prefix) {
      prefix = m ? m[1] : activePrefix();
    }
    var used = {};
    state.products.forEach(function (p) {
      used[String(p.code || "").toUpperCase()] = 1;
    });
    for (var n = 1; n <= 9999; n++) {
      var code = prefix + String(n).padStart(3, "0");
      if (!used[code]) {
        return code;
      }
    }
    pushLog("❌这个前缀的编号用满了");
    return "";
  }

  /**
   * 转B系列（2026-11-27 老板加）：把这一个商品的编号改成 B 段第一个空号，图片文件夹一起改。
   * 一次只转一个 —— 不批量（老板：「只一个个的做」）。后端 updateProductField 收到 field=code
   * 时自带 renameImageFolder：目标夹有东西就整单取消（不覆盖图片），前端不用重复造这套校验。
   * 确认文案把「包含图片文件夹」写明，别让人以为只改数据库。
   */
  function turnToB(id) {
    var p = findProduct(id);
    if (!p) {
      return;
    }
    if (num(p.kind) === 1) {
      toast("套装不转B系列（T 段是套装专用）", true);
      return;
    }
    if (/^B/i.test(String(p.code || ""))) {
      toast(p.code + " 已经是 B 段编号", true);
      return;
    }
    var used = {};
    state.products.forEach(function (x) {
      used[String(x.code || "").toUpperCase()] = 1;
    });
    var to = "";
    for (var n = 1; n <= 9999; n++) {
      var code = "B" + String(n).padStart(3, "0");
      if (!used[code]) {
        to = code;
        break;
      }
    }
    if (!to) {
      toast("B 段的号用满了（B001~B9999）", true);
      return;
    }
    if (!window.confirm("是否转成 " + to + "（包含图片文件夹）？\n\n原编号 " + p.code + " → " + to + "；图片文件夹会一起改名。目标编号下若已有图片会取消本次转换。")) {
      return;
    }
    invoke("updateProductField", { id: id, field: "code", value: to })
      .then(function (j) {
        if (j && (j.ok === false || j.__opFailed)) {
          throw new Error(opFailedText(j) || j.error || "改号失败");
        }
        // 成功不用自己改 DOM：后端 productsDelta 回来会走 applyDelta 整行校准（含图片夹改名结果）
        pushLog("✅已转B系列：" + p.code + " → " + to + "（图片文件夹同步）");
        toast("已转成 " + to);
      })
      .catch(function (err) {
        var why = err && err.message ? err.message : "网络或服务端出错";
        pushLog("❌转B失败：" + why);
        toast("没转成：" + why, true);
      });
  }

  /**
   * 当前编号段（2026-11-19 换段机制）：settings 表 active_code_prefix，settingsLoaded 广播进来。
   * 裸数字（如 356）归这段；带字母的输入永远精确。没读到/不合法退回 A。独立功能文件走 Cherysis 缝拿它。
   */
  function activePrefix() {
    var p = String((state.settings && state.settings.active_code_prefix) || "").trim().toUpperCase();
    return /^[A-Z]$/.test(p) && p !== "T" ? p : "A";
  }

  /**
   * 编号规范：与后端 pricing.ts 的 canonicalCode 同一口径 ——
   * 1 个字母前缀 + 数字补零到 3 位（1~9999），裸数字跟「当前编号段」；只 trim，不剥内部分隔符。
   * 例：L7→L007、a7→A007、356→B356（当前段 B 时）；A-001 / L 7 一律不合法（返回 null）。
   */
  function canonicalCode(raw, def) {
    var s = String(raw === undefined || raw === null ? "" : raw).trim();
    var m = /^([A-Za-z])(\d{1,4})$/.exec(s);
    var prefix = "A";
    var digits;
    if (m) {
      prefix = m[1].toUpperCase();
      digits = m[2];
    } else {
      m = /^(\d{1,4})$/.exec(s);
      if (!m) {
        return null;
      }
      var d = String(def === undefined || def === null ? "" : def).trim().toUpperCase();
      prefix = /^[A-Z]$/.test(d) && d !== "T" ? d : "A";
      digits = m[1];
    }
    var n = Number(digits);
    if (!isFinite(n) || Math.floor(n) !== n || n < 1 || n > 9999) {
      return null;
    }
    return prefix + String(n).padStart(3, "0");
  }

  /**
   * 建号前先查重：后端当然也会拒（编号唯一），但那是一条日志，用户看不见。
   * 录入到一半才被告知编号冲突很恼人，所以在这一格打完字就立刻说。
   */
  function findCodeOwner(code) {
    var key = String(code || "").trim().toUpperCase();
    if (!key) {
      return null;
    }
    for (var i = 0; i < state.products.length; i++) {
      if (String(state.products[i].code || "").trim().toUpperCase() === key) {
        return state.products[i];
      }
    }
    return null;
  }

  /** 编号框的 ✕（2026-11-28 老板加）：有字才显示，点了清空 —— 跟搜索框 #qWipe 同一套做法。
   *  显隐统一挂在 checkNewCode（输入/失焦/进页/点「下一个空号」/保存成功清框都经过它）。 */
  function syncCodeWipe() {
    var b = $("nCodeWipe");
    if (b) {
      b.style.display = String($("nCode").value || "").trim() ? "" : "none";
    }
  }

  /** 编号框下面那行提示：占号就红字点名是谁，不占号就收起来 */
  function checkNewCode() {
    var el = $("nCodeHint");
    if (!el) {
      return null;
    }
    syncCodeWipe();
    var owner = findCodeOwner($("nCode").value);
    if (owner) {
      var who = String(owner.name || "").trim();
      el.textContent =
        "⚠️编号已存在：" + String(owner.code) + (who ? "（" + who + "）" : "") + "。换一个，或点「用下一个空号」。";
      el.style.display = "";
    } else {
      el.textContent = "";
      el.style.display = "none";
    }
    return owner;
  }

  // ===== 套装（可整体移除）=====
  /**
   * 新建页：切「普通商品 / 套装」。
   * 只做两件事：① 决定发给后端的 kind（后端只认 kind，不认编号长得像不像 T）；
   * ② 切换表单 —— 套装自动填 T 段下一个空号，并把等级/进价/期初库存三格收掉。
   * 编号和类型**当场对齐**：错开一格就发出去，后端会拒（这是刻意的，两边都守同一口径）。
   */
  // ===== 套装（可整体移除）===== 新建套装当场填子编号（2026-10-26 手机端）。
  // 本地先验一道（库里没有/是套装/是自己/重复就不让加），发后端 childCodes 再验一遍。
  var newSetChildren = [];

  function setNewHint(msg) {
    var el = $("nSetHint");
    if (!el) {
      return;
    }
    el.textContent = msg || "";
    el.style.display = msg ? "" : "none";
  }

  function renderNewSetTags() {
    var box = $("nSetTags");
    if (!box) {
      return;
    }
    box.innerHTML = newSetChildren
      .map(function (c, i) {
        return (
          '<span class="nset-tag">' +
          esc(c) +
          '<button class="nset-tag-x" type="button" data-nset-x="' + i + '" title="移除">✕</button></span>'
        );
      })
      .join("");
    box.style.display = newSetChildren.length ? "" : "none";
    // 分组标题上的计数（2026-10-26 UI 重排：「子商品 · 已加 3 件」）
    var cnt = $("nSetCount");
    if (cnt) {
      cnt.textContent = "· 已加 " + newSetChildren.length + " 件";
    }
    renderNewSetSum();
  }

  /**
   * 新建页套装形态的「合计进价 / 比合计」两行（2026-10-26 UI 重排）。
   * 清单里每件到 state.products 查现价求和 —— 跟详情页的合计同一口径（**现算不落库**），
   * 子商品一调价这里立刻跟着变。比合计 = 手填售价 − 合计售价（负=让利绿，正=比拆开买还贵红）。
   */
  function renderNewSetSum() {
    var costEl = $("nSetSumCost");
    var diffEl = $("nSetSumDiff");
    if (!costEl || !diffEl) {
      return;
    }
    var sumCost = 0;
    var sumSale = 0;
    var known = 0;
    newSetChildren.forEach(function (c) {
      var p = state.products.find(function (x) {
        return String(x.code || "").toUpperCase() === c;
      });
      if (!p) {
        return;
      }
      known++;
      sumCost += num(p.cost_price);
      sumSale += num(p.sale_price);
    });
    sumCost = Math.round(sumCost * 100) / 100;
    sumSale = Math.round(sumSale * 100) / 100;
    // ⚠️ money() 自己就带 "¥"（见文件顶部），前面**绝不能再拼 "¥ "** ——
    // 2026-10-26 晚这里拼重了，页面上显示成「¥ ¥5」，老板一眼看出来。
    // 口径跟详情页 renderSetSum 一致：符号只由 money() 出，这一层只加正负号和说明。
    costEl.textContent = known ? (costHidden() ? "**" : money(sumCost)) : "—";
    var mySale = num($("nSale") ? $("nSale").value : 0);
    diffEl.className = "nval";
    if (!known || mySale <= 0) {
      diffEl.textContent = "—";
      return;
    }
    var diff = Math.round((mySale - sumSale) * 100) / 100;
    if (diff === 0) {
      diffEl.textContent = "同价";
    } else if (diff < 0) {
      diffEl.className = "nval g";
      diffEl.textContent = "− " + money(-diff) + "（让利）";
    } else {
      diffEl.className = "nval r";
      diffEl.textContent = "+ " + money(diff);
    }
  }

  function resetNewSetChildren() {
    newSetChildren = [];
    renderNewSetTags();
    setNewHint("");
    var inp = $("nSetAdd");
    if (inp) {
      inp.value = "";
    }
    // 「🆕 新建子编号」面板跟清单一起收（切类型/保存成功都会走到这）
    // ⚠️ 核对卡（ncpBuilt）**不在这清**——老板要新建的常驻展示，套装保存成功才清。
    closeNcp();
  }

  function addNewSetChild() {
    var inp = $("nSetAdd");
    var raw = String(inp.value || "").trim();
    if (!raw) {
      return;
    }
    var c = canonicalCode(raw, activePrefix());
    if (!c) {
      setNewHint("「" + raw + "」编号格式不对");
      return;
    }
    if (c === String($("nCode").value || "").trim().toUpperCase()) {
      setNewHint("不能把套装自己加进来");
      return;
    }
    var owner = findCodeOwner(c);
    if (!owner) {
      setNewHint(c + " 不在库里，先建普通商品再组套装");
      return;
    }
    if (num(owner.kind) === 1) {
      setNewHint(c + " 本身是套装，套装不能套套装");
      return;
    }
    if (newSetChildren.indexOf(c) >= 0) {
      setNewHint(c + " 已经加过了");
      return;
    }
    newSetChildren.push(c);
    inp.value = "";
    setNewHint("");
    renderNewSetTags();
    inp.focus();
  }

  // ===== 「🆕 新建子编号」面板（2026-10-26 讨论 5 轮定稿）=====
  // 独立小面板，跟套装表单互不碰：编号自动预填库里没有的 A 码，只填名称/进价/售价 + 一张图。
  // 建成 → 图按编号目录上传（复用 sendImages）→ 编号自动进 newSetChildren → 绿条 + 带图核对卡。
  var ncpFile = null; // 面板里选的那张图（File）
  var ncpThumbUrl = ""; // 预览 objectURL，收面板/重选时要 revoke

  function setNcpHint(msg) {
    var el = $("ncpHint");
    if (!el) {
      return;
    }
    el.textContent = msg || "";
    el.style.display = msg ? "" : "none";
  }

  function openNcp() {
    var panel = $("nChildPanel");
    if (!panel) {
      return;
    }
    var code = computeFreeCode("A");
    if (code) {
      $("ncpCode").value = code;
    }
    panel.hidden = false;
    $("ncpName").focus();
  }

  function closeNcp() {
    var panel = $("nChildPanel");
    if (!panel) {
      return;
    }
    panel.hidden = true;
    ["ncpCode", "ncpName", "ncpCost", "ncpSale"].forEach(function (id) {
      $(id).value = "";
    });
    setNcpHint("");
    ncpClearImg();
  }

  function ncpClearImg() {
    if (ncpThumbUrl) {
      URL.revokeObjectURL(ncpThumbUrl);
      ncpThumbUrl = "";
    }
    ncpFile = null;
    var t = $("ncpThumb");
    if (t) {
      t.src = "";
      t.hidden = true;
      // 只设 hidden 不够：.ncp-thumb 自己写了 display:block，会把 [hidden] 的 display:none 顶掉
      // （项目里的老坑）。所以显式把 display 关掉，别指望 hidden 属性。
      t.style.display = "none";
    }
  }

  /** 建好后的回显：**常驻**（2026-10-26 老板：新建的要一直下面展示，方便核对）。
      每建一件累积一张卡（图用本地 objectURL 秒出），只在套装真正保存成功后才清。 */
  var ncpBuilt = [];

  function renderNcpDone() {
    var box = $("ncpDone");
    if (!box) {
      return;
    }
    box.innerHTML = ncpBuilt
      .map(function (it, i) {
        return (
          '<div class="ncp-card">' +
          '<img class="ncp-card-img" src="' +
          (it.thumbUrl || imgUrl(it.code, "", "mid")) +
          '" alt="" />' +
          '<div class="ncp-card-info"><div class="ncp-card-t">' +
          esc(it.code) +
          " · " +
          esc(it.name) +
          "</div>" +
          '<div class="ncp-card-p">进价 ' +
          money(it.cost) +
          " · 售价 " +
          money(it.sale) +
          "</div></div>" +
          '<button class="ncp-card-x" type="button" data-ncp-built="' +
          i +
          '" title="从套装清单里摘掉（商品还在库里）">✕</button>' +
          "</div>"
        );
      })
      .join("");
    box.hidden = ncpBuilt.length === 0;
  }

  function clearNcpBuilt() {
    ncpBuilt.forEach(function (it) {
      if (it.thumbUrl) {
        URL.revokeObjectURL(it.thumbUrl);
      }
    });
    ncpBuilt = [];
    renderNcpDone();
  }

  function ncpSave() {
    var code = canonicalCode(String($("ncpCode").value || "").trim(), activePrefix());
    var name = String($("ncpName").value || "").trim();
    if (!code) {
      setNcpHint("编号格式不对");
      return;
    }
    if (findCodeOwner(code)) {
      setNcpHint(code + " 库里已经有了，换个编号");
      return;
    }
    if (!name) {
      setNcpHint("名称必填");
      return;
    }
    if (newSetChildren.indexOf(code) >= 0) {
      setNcpHint(code + " 已经在套装清单里了");
      return;
    }
    var payload = {
      code: code,
      name: name,
      category: "",
      series: "",
      grade: 0,
      costPrice: num($("ncpCost").value),
      salePrice: String($("ncpSale").value || "").trim() === "" ? 0 : num($("ncpSale").value),
      initialStock: 0,
      purchaseLink: "",
      remark: "套装子商品（随 " + String($("nCode").value || "").trim().toUpperCase() + " 建的）",
      kind: 0, // 从这里建的永远是普通商品（套装不能套套装）
    };
    var file = ncpFile;
    $("ncpSave").disabled = true;
    invoke("addProduct", payload)
      .then(function (j) {
        $("ncpSave").disabled = false;
        var ok = (j.posts || []).some(function (m) {
          return m && m.type === "toast" && String(m.text || "").indexOf("已新建") >= 0;
        });
        if (!ok) {
          var why = ((j && j.logs) || []).filter(function (t) {
            return String(t).indexOf("❌") >= 0;
          })[0];
          setNcpHint(why ? String(why).replace(/^❌/, "") : "没建成，看看日志里的原因");
          return;
        }
        state.imgStatsLoaded = false;
        // 编号自动进清单（跟手输添加一个待遇）
        newSetChildren.push(code);
        renderNewSetTags();
        var thumbUrl = ncpThumbUrl;
        ncpThumbUrl = ""; // 预览 URL 移交给核对卡（常驻展示用），不 revoke
        ncpClearImg();
        ncpFile = null;
        var inputs = ["ncpCode", "ncpName", "ncpCost", "ncpSale"];
        var nextCode = computeFreeCode("A");
        inputs.forEach(function (id) {
          $(id).value = "";
        });
        $("ncpCode").value = nextCode; // 接着建下一件：又自动挑一个空号
        setNcpHint("");
        ncpBuilt.push({
          code: code,
          name: name,
          cost: payload.costPrice,
          sale: payload.salePrice,
          hasImg: !!file,
          thumbUrl: thumbUrl,
        });
        renderNcpDone();
        if (file) {
          // 图随后台走：编号目录已经有了，直接传
          sendImages(code, [file]);
        }
      })
      .catch(function () {
        $("ncpSave").disabled = false;
        setNcpHint("网络不对，没建成，再试一次");
      });
  }

  /**
   * 定类型：这一屏到底是普通商品还是套装。
   * ⚠️ 2026-10-26 晚老板改口径了（原话："不想做这两个 tab 页了……感觉做不是很好，容易出问题"）：
   *   类型**不再在新建页里切**，而是点「＋」时先弹 #newKindSheet 选一次，选完进页、进页即锁死。
   *   所以这里只做"摆一次表单"，不负责"改口径" —— 换类型唯一的路是返回再点「＋」。
   *   原来那条"切类型要把编号清掉/补 T 码"的逻辑跟着页内开关一起撤了：锁死之后没有"切"这回事。
   */
  function applyNewKind(k) {
    state.newKind = k === 1 ? 1 : 0;
    var isSet = state.newKind === 1;
    if ($("nTitle")) {
      $("nTitle").textContent = isSet ? "新建套装" : "新建商品";
    }
    // 类型标识条：只报"在建什么"，不给改的入口（要换就返回重选）
    var note = $("nKindNote");
    if (note) {
      note.textContent = isSet
        ? "在建套餐 / 套装　·　要改成普通商品，返回重新点「＋」"
        : "在建普通商品　·　要改成套餐 / 套装，返回重新点「＋」";
      note.style.display = isSet ? "" : "none";
    }
    var sc = $("screen-new");
    if (sc) {
      sc.querySelectorAll("[data-set-hide]").forEach(function (n) {
        n.style.display = isSet ? "none" : "";
      });
      // 与 data-set-hide 相反的那批（子编号块）：只在套装形态露出来
      sc.querySelectorAll("[data-set-show]").forEach(function (n) {
        n.style.display = isSet ? "" : "none";
      });
    }
    if ($("nSale")) {
      $("nSale").placeholder = isSet ? "手填（打包价）" : "留空按规则";
    }
    /**
     * 兜底：编号框里如果留着**跟本次类型对不上**的号，直接清掉（进页时 enterNewScreen 会重算空号）。
     * 口径（2026-10-26 晚查过真实库定的）：**普通商品 = A 段、套装 = T 段**。
     *   真实库里 556 件：A 536 / T 18（全是 kind=1 套装）/ L 1 / B 1。
     *   所以不再"放行其他字母段"—— 别的前缀（L/B/手滑打成别的）都算对不上，一律重算。
     * 只清不算：重算交给 enterNewScreen，免得这里和那边各算一次、两处口径将来漂开。
     */
    var codeEl = $("nCode");
    if (codeEl) {
      var ap = activePrefix();
      var cur = String(codeEl.value || "").trim().toUpperCase();
      var curIsT = /^T/.test(cur);
      // 普通商品的口径从「死守 A 段」改成「跟当前编号段」（2026-11-19 换段机制）
      if (cur && (isSet ? !curIsT : curIsT || cur.slice(0, 1) !== ap)) {
        codeEl.value = "";
      }
      // ⚠️ placeholder 必须跟着类型走（2026-10-26 老板："编号的 placeholder 是 A001，
      // 套装那边不应该显示 T 开头吗，会容易误导"）。写死成 A001 时，人把编号删空
      // 看到的就是"这里应该填 A 开头"，跟套装页自相矛盾。跟 nSale 的 placeholder 同一套做法。
      codeEl.placeholder = isSet ? "T001" : ap + "001";
    }
    if (isSet) {
      $("ruleHint").textContent = "";
    } else {
      updateRuleHint();
    }
    syncCodeWipe(); // 编号框可能刚被清掉/填过，✕ 跟着显隐
  }

  /** 点「＋」之后要选的东西全在这一格：选完再进新建页（先定后填）。
   *  2026-11-28 老板改版：不再用屏幕底部的大板子，改成锚在「＋」正下方的小菜单
   *  （跟常见软件一致）。位置每次打开时按按钮实况算（fixed 定位），不用建遮罩层。 */
  function openKindSheet() {
    var s = $("newKindSheet");
    var b = $("btnNew");
    if (s && b) {
      var r = b.getBoundingClientRect();
      s.style.top = Math.round(r.bottom + 6) + "px";
      s.style.right = Math.max(8, Math.round(window.innerWidth - r.right)) + "px";
      s.classList.add("show");
    }
  }
  function closeKindSheet() {
    var s = $("newKindSheet");
    if (s) {
      s.classList.remove("show");
    }
  }

  /**
   * 进新建页：**先摆类型、再算空号**，顺序不能反。
   * applyNewKind 会把编号框按类型对齐（套装必须 T 开头），所以必须先定类型。
   *
   * ⚠️⚠️ 空号这里**必须无条件重算**，不能"只在框是空的时候才填" —— 2026-10-26 晚栽过：
   *   上一次退出新建页（点返回）编号框里的 A001 没清，下次选「套装」进来，
   *   因为框"不空"就跳过了填号，于是套装顶着 A001 进了页 —— 老板说的
   *   「新建套装永远都是 A」。当时还骗过了肉眼看代码，是抽函数跑用例才复现出来的。
   *   现在没有"需要保留的半成品"这回事（每次都是新开一页），所以一律按本次类型重算。
   */
  function enterNewScreen(isSet) {
    closeKindSheet();
    applyNewKind(isSet ? 1 : 0);
    // 普通商品跟「当前编号段」走（2026-11-19 换段机制）；套装死守 T 段
    nextFreeCode(isSet ? "T" : activePrefix());
    checkNewCode();
    show("screen-new");
  }

  // 新建页先选好照片，保存成功后再传（没编号就传不了，图片挂在编号目录下）。
  // 每项 { file, url }：url 是本地预览用的 objectURL —— 拍完当场就能看见效果、能删能重拍，
  // 不用等上传完才知道拍糊了。移除或上传完必须 revoke，否则那张原图一直占着内存。
  // 2026-10-26 老板拍板：**一套队列共用**——切类型图片跟着走不清空，普通/套装都能看见。
  var pendingNewShots = [];

  function revokeShots(list) {
    (list || []).forEach(function (s) {
      if (s && s.url) {
        URL.revokeObjectURL(s.url);
      }
    });
  }

  /** 追加一批照片（不是替换：拍完还能接着加） */
  function addNewShots(files) {
    var added = 0;
    Array.prototype.forEach.call(files || [], function (f) {
      pendingNewShots.push({ file: f, url: URL.createObjectURL(f) });
      added++;
    });
    renderNewShots();
    return added;
  }

  function removeNewShot(i) {
    var s = pendingNewShots[i];
    if (!s) {
      return;
    }
    revokeShots([s]);
    pendingNewShots.splice(i, 1);
    renderNewShots();
  }

  /** 拍完立刻能看到的那一排小图：点图看大效果，✕ 删掉 */
  function renderNewShots() {
    var box = $("newShots");
    if (!box) {
      return;
    }
    box.innerHTML = pendingNewShots
      .map(function (s, i) {
        return (
          '<span class="thumbw">' +
          '<img class="shot" src="' +
          s.url +
          '" alt="" data-shot="' +
          i +
          '" />' +
          '<button class="thumb-x" type="button" data-rm="' +
          i +
          '" title="删掉这张">✕</button>' +
          "</span>"
        );
      })
      .join("");
    box.style.display = pendingNewShots.length ? "" : "none";
    var pickGal = $("btnNewPickGallery");
    if (pickGal) {
      pickGal.textContent = pendingNewShots.length ? "📷 再加图片" : "📷 加图片";
    }
    var el = $("newPickInfo");
    if (el) {
      el.textContent = pendingNewShots.length
        ? "已选 " + pendingNewShots.length + " 张，保存后自动上传。点小图看效果，✕ 删掉重拍。"
        : "可以先拍照或从相册选，建成后自动上传（也可以建成后再去详情页传）。";
    }
  }

  function createProduct() {
    var code = $("nCode").value.trim();
    if (!code) {
      toast("先填编号", true);
      return Promise.resolve();
    }
    if (findCodeOwner(code)) {
      // 输入框下面已经有红字了，这里再弹一次是因为「保存」是明确的动作，得有个回应
      toast("编号 " + code + " 已经有了，换一个", true);
      return Promise.resolve();
    }
    // ===== 套装（可整体移除）=====
    // 前缀和类型必须在**发出去之前**就对上：后端两道都校验（T 开头必须是套装、套装必须 T 开头），
    // 本地先拦一次省得白跑一趟，也让错误当场出现而不是回来才弹。
    var isSet = state.newKind === 1;
    var codeIsT = /^T(\d{1,4})$/i.test(code);
    if (isSet && !codeIsT) {
      toast("套装的编号要以 T 开头（现在是 " + code + "）", true);
      return Promise.resolve();
    }
    if (!isSet && codeIsT) {
      toast(code + " 是 T 开头的编号，T 是套装专用：请把上面切到「套装」，或换个编号", true);
      return Promise.resolve();
    }
    var payload = {
      code: code,
      name: $("nName").value.trim(),
      category: $("nCategory").value.trim(),
      series: $("nSeries").value.trim(),
      grade: num($("nGrade").value),
      costPrice: num($("nCost").value),
      salePrice: $("nSale").value.trim() === "" ? 0 : num($("nSale").value),
      initialStock: num($("nStock").value),
      purchaseLink: "",
      remark: "",
      kind: isSet ? 1 : 0,
    };
    // ===== 套装（可整体移除）===== 新建套装时一并带上当场校验过的子编号（后端再验一遍）
    if (isSet && newSetChildren.length) {
      payload.childCodes = newSetChildren.slice();
    }
    return invoke("addProduct", payload).then(function (j) {
      // 成功的判据：handler 会 post 一条 toast「✅已新建 …」，失败只写日志
      var ok = (j.posts || []).some(function (m) {
        return m && m.type === "toast" && String(m.text || "").indexOf("已新建") >= 0;
      });
      if (!ok) {
        // 后端拒绝时只写日志（编号格式、名称为空、售价非法都在这里），挑第一条 ❌ 说给用户听
        var why = ((j && j.logs) || []).filter(function (t) {
          return String(t).indexOf("❌") >= 0;
        })[0];
        toast(why ? String(why).replace(/^❌/, "") : "没建成，看看日志里的原因", true);
        return;
      }
      var files = pendingNewShots.map(function (s) {
        return s.file;
      });
      revokeShots(pendingNewShots); // 预览用的 objectURL 到此为止，别一直占着内存
      pendingNewShots = [];
      $("nCode").value = "";
      $("nName").value = "";
      $("nCost").value = "";
      $("nSale").value = "";
      $("nStock").value = "0";
      resetNewSetChildren(); // ===== 套装（可整体移除）===== 子编号清单随表单一起清
      clearNcpBuilt(); // 套装保存成功，常驻核对卡的使命结束
      checkNewCode(); // 清掉编号框下面那行红字
      renderNewShots();
      state.imgStatsLoaded = false; // 新商品还没图，之前统计的不算数
      toast("已新建 " + code);
      show("screen-list");
      // 先让表里真的有这条，否则紧接着建下一个时「编号已存在」查不到它
      return invoke("loadAll").then(function () {
        if (files.length) {
          sendImages(code, files); // 新建完顺手把选好的照片传上去
        }
      });
    });
  }

  // ---------- 上传（手机拍照 / 相册） ----------
  /** 详情页用：传当前这个商品 */
  function uploadFiles(files) {
    var d = state.detail;
    if (!d) {
      return;
    }
    sendImages(d.code, files);
  }

  /** 真正的上传：按编号传（新建页也是这一条路，只是编号是刚建出来的）。
   *  show=true = 买家秀：落盘到 <编号>/买家秀/ 子夹，成功后刷买家秀清单、不动封面 */
  function sendImages(code, files, show) {
    if (!code || !files || !files.length) {
      return;
    }
    var items = [];
    var reads = Array.prototype.map.call(files, function (f) {
      return new Promise(function (resolve) {
        var fr = new FileReader();
        fr.onload = function () {
          items.push({ name: f.name || "photo.jpg", data: String(fr.result || "") });
          resolve();
        };
        fr.onerror = function () {
          resolve();
        };
        fr.readAsDataURL(f);
      });
    });
    Promise.all(reads).then(function () {
      if (!items.length) {
        pushLog("⚠️没读到图片数据");
        toast("没读到图片数据", true);
        return;
      }
      pushLog("⏳上传 " + items.length + " 张…");
      toast("上传 " + items.length + " 张…");
      invoke("receiveImageData", { code: code, items: items, target: show ? "show" : "" })
        .then(function () {
          // 自己刚传的图 → 换这个商品的号（只换它一个），封面立刻换成新的
          bumpImg(code);
          toast("已上传 " + items.length + " 张");
          state.imgStatsLoaded = false; // 这个编号现在有图了，之前统计的作废
          if (state.detail && state.detail.code === code) {
            if (show) {
              // 买家秀不进封面/缩略图条：只刷尾卡上的张数（和灯箱里的序列）
              // ⚠️ 灯箱正开着买家秀的话，要把它手里的序列**换成最新的**——viewerImg.names
              //    是打开那一刻的快照，不换的话左滑翻不到刚传的（退出重进才能看到）。
              //    跳到第一张新传的那张（原来 N 张就从下标 N 开始）；删图场景下标收在界内。
              loadShowImages(code).then(function () {
                if (
                  viewerImg &&
                  viewerImg.show &&
                  viewerImg.code === code &&
                  state.detail &&
                  state.detail.code === code &&
                  (state.detail.showImgs || []).length
                ) {
                  var names = state.detail.showImgs;
                  var idx = viewerImg.idx;
                  if (names.length > viewerImg.names.length) {
                    idx = viewerImg.names.length; // 第一张新传的
                  }
                  showViewerImage({
                    code: code,
                    names: names,
                    idx: Math.min(idx, names.length - 1),
                    cover: false,
                    show: true,
                  });
                }
              });
              return;
            }
            // 同 deleteImageAt：占位只放 mid（full 原图 7.9MB，白下一顿），清单到手由 setCoverImg 换准
            $("dCover").innerHTML = '<img src="' + imgUrl(code, "", "mid") + '" alt="" />';
            loadImages(code);
          }
          return invoke("loadAll");
        })
        .catch(function () {
          toast("上传失败，请再试一次", true);
        });
    });
  }

  // ---------- 屏幕切换 ----------
  /**
   * 宽屏（≥820px）= 详情走右侧抽屉，列表留在左边；窄屏（手机）= 详情整屏。
   *
   * 判断用**宽度**，不判断"是不是电脑"：这件事说的是"有没有地方并排显示"。
   * 平板横屏、电脑上把窗口拉宽，都该享受抽屉；手机竖屏自然落到全屏那一支。
   * （别用 navigator.userAgent 猜设备：iPad 会把自己报成 Mac，最不可靠。）
   */
  function isWide() {
    return !!(window.matchMedia && window.matchMedia("(min-width: 820px)").matches);
  }

  // ---------- 独立功能文件的接入点 ----------
  // 手机版是**静态直出、没有模块系统**：每个功能各占一个 .js 文件（如 purchase.js = 进货单），
  // 靠下面这点极薄的东西跟主页面通话（见文件末尾的 window.Cherysis）。
  // ⚠️ 功能自己的状态 / 渲染 / 样式都放在它自己的文件里，**不要再往 app.js 里堆** ——
  //    以后想整体摘掉一个功能，删那个文件（和它的 css / html 骨架）就够了。
  /** 屏幕 id → 底部哪一格 tab 亮（功能文件用 registerScreen 自己登记，见 show） */
  var TAB_OF_SCREEN = {
    "screen-list": "tabProducts",
    "screen-detail": "tabProducts",
    "screen-new": "tabProducts",
    "screen-settings": "tabSettings",
  };
  /** 消息类型 → [回调]：功能文件订阅自己的回包（在 handlePost 开头被喂到） */
  var msgHooks = {};

  /** 宽屏（≥820px）下走「右侧抽屉」的屏：列表留在左边、面板从右滑出。
      ⚠️ 加屏只改这张表；style.css 的 @media(min-width:820px) 里那份同名单要跟着加，
         否则 JS 当成抽屉、CSS 还按整屏画（左边会留一片空白）。
      详情/新建/设置/直播/进货（含进货详情）/工具（含对账）—— 2026-11-23 老板：
      「手机版大小刚刚好，网页版被拉长」，直播先改，进货和工具「同理」。 */
  var DRAWER_SCREENS = {
    "screen-detail": 1,
    "screen-new": 1,
    "screen-settings": 1,
    "screen-live": 1,
    "screen-purchase": 1,
    "screen-purchase-detail": 1,
    "screen-pb": 1, // 板子屏（2026-11-29 老板：宽屏跟手机一样大小，别全屏）
    "screen-tools": 1,
    "screen-retcheck": 1,
    "screen-export": 1,
    "screen-import": 1,
    "screen-showcase": 1, // 买家秀快查（2026-12-04 老板：宽屏别全屏铺满，跟其他工具一样右侧抽屉）
  };
  function show(id) {
    // 宽屏看详情/新建/设置/直播时列表**不关**：面板从右边滑出来，左边那份列表还在
    // （挑下一件、边看边建都不用退出去）
    var keepList = !!DRAWER_SCREENS[id] && isWide();
    // 筛选抽屉和它们抢同一块地方，不并存
    if (keepList && state.panelOpen) {
      setFilterOpen(false);
    }
    // 屏幕清单**现查**，不写死成一串字面量：独立功能文件自己往页面里放 .screen，
    // show() 不用认识它们，天生就能切过去（加一屏不用回这儿改代码）。
    var screens = document.querySelectorAll(".screen");
    for (var i = 0; i < screens.length; i++) {
      var sid = screens[i].id;
      screens[i].classList.toggle("show", sid === id || (sid === "screen-list" && keepList));
    }
    document.body.classList.toggle("drawer", keepList);
    // 底部 tab 栏的高亮：哪个屏归哪一格看 TAB_OF_SCREEN。
    // 详情 / 新建都算「商品」那一格（它们是从商品页点进去的），进货那两屏算「进货」那一格 ——
    // 底下亮着「设置」而人正在看商品详情，那才是真的怪。
    var wantTab = TAB_OF_SCREEN[id] || "tabProducts";
    // 工具页记忆（2026-12-04 老板：点了工具里某一个功能 → 切商品 → 回工具 tab，
    // 应该回到刚才那个子屏而不是列表页；「其他工具也是一样的」）：
    // 任何工具子屏（含 screen-tools 本身）都记下来，toolkit.js 点工具 tab 时回这里。
    if (wantTab === "tabTools") {
      state.lastToolScreen = id;
    }
    var tabs = document.querySelectorAll("#tabbar .tb");
    for (var j = 0; j < tabs.length; j++) {
      tabs[j].classList.toggle("on", tabs[j].id === wantTab);
    }
    if (id === "screen-list") {
      state.detail = null;
    }
  }

  /** 关掉右侧面板（详情 / 新建）：抽屉模式和整屏模式都走这一条 */
  function closePanel() {
    if ($("screen-detail").classList.contains("show")) {
      flushDetailEdits(); // 详情是"失焦即存"，关之前先把焦点那一格结算掉
    }
    show("screen-list");
  }

  // 窗口从宽变窄（或反过来）时，按当前宽度重新决定"抽屉 or 整屏"。
  // addEventListener 在旧 Safari 上没有，退回 addListener。
  (function watchWidth() {
    if (!window.matchMedia) {
      return;
    }
    var mq = window.matchMedia("(min-width: 820px)");
    var onChange = function () {
      // 哪个抽屉屏开着就按新宽度重排哪一个（不写死 id：加一屏不用回这儿改）
      var openId = null;
      for (var sid in DRAWER_SCREENS) {
        if ($(sid) && $(sid).classList.contains("show")) { openId = sid; break; }
      }
      if (openId || document.body.classList.contains("drawer") || state.detail) {
        show(openId || "screen-detail");
      }
      // 筛选：宽→窄要退回"内联展开"，窄→宽要变成右侧抽屉
      if (state.panelOpen) {
        document.body.classList.toggle("filterdrawer", isWide());
      }
    };
    if (mq.addEventListener) {
      mq.addEventListener("change", onChange);
    } else if (mq.addListener) {
      mq.addListener(onChange);
    }
  })();

  /**
   * 开/收筛选面板。三个入口共用：顶栏那个漏斗按钮、"点面板外面自动收起"、抽屉上的「关闭」。
   *
   * 宽屏（≥820px）时它也从**右边**滑出来（跟详情/新建一个套路）：列表留在左边，
   * 改条件时能看着列表实时变；手机仍然是"在当前屏内展开"（那种更合用，见定论 §十二·补）。
   */
  function setFilterOpen(open) {
    state.panelOpen = open;
    $("filterPanel").classList.toggle("show", open);
    $("btnFilter").classList.toggle("on", open);
    document.body.classList.toggle("filterdrawer", open && isWide());
    if (open) {
      renderFilter();
      requestImgStats(); // 一打开就把「无图 N / 有图 M」数出来，省得用户自己猜
      // 宽屏下筛选与详情/新建都占右边那一块，不并存：先把那个收起来
      if (document.body.classList.contains("drawer")) {
        show("screen-list");
      }
    }
  }

  // ---------- 事件绑定 ----------
  function bind() {
    $("viewGallery").onclick = function () {
      exitSetView();
      state.view = "gallery";
      $("viewGallery").classList.add("on");
      $("viewList").classList.remove("on");
      applyZoom(); // 画册固定最小档
      renderList();
    };
    $("viewList").onclick = function () {
      exitSetView();
      state.view = "list";
      $("viewList").classList.add("on");
      $("viewGallery").classList.remove("on");
      applyZoom(); // 回到表格恢复上次的档位
      renderList();
    };
    // ===== 套装（可整体移除）===== 「套装」快捷页签：画册 + 只看套装
    $("viewSet").onclick = function () {
      if (setViewChild) {
        return; // 已在套装视图
      }
      setViewChild = true;
      setViewPrevView = state.view;
      // 记住进来之前的 kind 筛选（手机端枚举存的是键 "1"，跟电脑端的中文名不是一套，别照抄）
      var cur = state.filters.enum.kind;
      setViewPrevKind = cur ? JSON.parse(JSON.stringify(cur)) : null;
      state.filters.enum.kind = { "1": true };
      state.view = "gallery";
      $("viewSet").classList.add("on");
      $("viewGallery").classList.remove("on");
      $("viewList").classList.remove("on");
      applyZoom();
      renderList();
    };
    // subtabs 行右端「✕ 取消勾选(N)」：一键清全部勾选（显隐/计数在 renderActive 里同步）
    $("btnClearSel").onclick = clearSelAll;
    var reload = function () {
      // **故意不 bumpImg**：换号 = 换 URL = 手机缓存里没有这个新地址 = 一屏几十张缩略图
      // 全部 200 全量重下（实测一张 thumb 26KB，一屏就是大几百 KB）。
      // 不换号也没问题：服务端是 max-age=0 + ETag，重绘出来的 <img> 会带 If-None-Match
      // 去问 —— 没变 304（零字节）、变了 200、被别人删了 404（onerror 抹掉）。
      // 这正好就是"先判断是不是一样"，判断的成本只有几十字节的请求头。
      pushLog("⏳重新读取…");
      return invoke("loadAll"); // 交给下拉刷新判断何时收提示条
    };
    $("btnReload2").onclick = reload;
    // 筛选不再另起一屏：就在列表页里展开，改的时候下面那张表一直看得见
    $("btnFilter").onclick = function () {
      setFilterOpen(!state.panelOpen);
    };
    // 宽屏抽屉上的「关闭」（手机上这个标题栏是隐藏的）
    $("btnFilterClose").onclick = function () {
      setFilterOpen(false);
    };
    // 点面板外面就收起来：面板一展开会占掉半屏，看完/点完条件想收起来时
    // 不该再要求用户回顶栏点一次那个按钮（手机上拇指够不着）
    document.addEventListener("click", function (e) {
      if (!state.panelOpen) {
        return;
      }
      if (e.target.closest("#filterPanel") || e.target.closest("#btnFilter")) {
        return;
      }
      setFilterOpen(false);
    });
    // 底部 tab 栏：商品 / 设置。两个大模块互相切 —— 原来「设置」是顶栏里的一个 ⚙ 图标，
    // 现在顶栏那一行留给"找东西"，⚙ 挪到底部变成一格；「返回」那个按钮也一并撤了
    // （底部「商品」格就是它的返回：详情/新建开着时先结算再回列表）。
    $("tabProducts").onclick = function () {
      closePanel();
    };
    $("tabSettings").onclick = function () {
      renderSettings();
      showSettingsTab(state.setTab || "sys"); // 停在上次那个页签
      show("screen-settings");
    };
    // 页签切换 + 「页面配置」里的档位按钮（都是每次重画，所以走容器上的委托）
    $("setTabs").onclick = function (e) {
      var b = e.target.closest(".tab");
      if (b) {
        showSettingsTab(b.dataset.tab);
      }
    };
    // 「清空」日志：清的只是本机上这一份展示副本（state.logs，在内存里，最多 300 条）——
    // 服务端那台机器上的日志文件不动，别人那台手机上也不受影响。
    // 纯展示的东西，清错了再操作一次就又有了，所以不弹确认框（为这点事拦一道不值），
    // 清完给个提示就够。
    // 注意 renderSettings() 只重画 ruleTable/settingTable/serverTable，不会重建 #tabLog，
    // 所以这个绑定不会被重画冲掉。
    $("btnClearLog").onclick = function () {
      state.logs.length = 0;
      renderLogs();
      toast("日志已清空");
    };
    $("tabPage").onclick = function (e) {
      var pz = e.target.closest("[data-pagesize]");
      if (pz) {
        setPageSize(num(pz.getAttribute("data-pagesize")));
        renderPageConfig(); // 重画一遍高亮
        toast("每页 " + pageSize + " 款（已回到第 1 页）");
        return;
      }
      var b = e.target.closest(".zoomtier");
      if (!b) {
        return;
      }
      var z = num(b.dataset.z);
      var isTable = b.dataset.kind === "table";
      if (isTable) {
        setZoom(z);
      } else {
        setGalleryZoom(z);
      }
      renderPageConfig(); // 重画一遍高亮
      toast((isTable ? "表格" : "画册") + "大小 " + Math.round(z * 100) + "%");
    };
    $("zoomOut").onclick = function () {
      stepZoom(-1);
    };
    $("zoomIn").onclick = function () {
      stepZoom(1);
    };
    $("zoomReset").onclick = function () {
      setZoom(1);
    };
    // 双指捏合在这里一律**拦下来自己处理**：浏览器默认的是整页缩放，会把顶栏/搜索/筛选/
    // 分页条一起缩小（那不是要的效果）。但只有表格视图真的改 --zoom；画册里拦了却不做任何
    // 事 —— 用户明确不要画册缩放，那就让双指在画册里彻底没反应，而不是交给浏览器整页放大。
    // 详情页是另一个 <section>，根本不在这个容器里，所以它保留浏览器自己的双指缩放。
    var pinch = null;
    function pinchDist(t) {
      var dx = t[0].clientX - t[1].clientX;
      var dy = t[0].clientY - t[1].clientY;
      return Math.sqrt(dx * dx + dy * dy) || 1;
    }
    var contentEl = $("content");
    // 下拉刷新**只装在详情页**（只刷这一个商品的图片，绝不动正在填的表单）。
    //
    // 列表/画册不装，两个原因：
    //   ① 那一屏本来就没出过"刷新了还是旧的"这种问题 —— 它有 SSE 自动刷新兜着，
    //      另有「🔄 有改动」角标和设置里的「重新从数据库读一遍」两个手动入口；
    //   ② 更要紧的是**装不住**：#content 每次渲染都是 innerHTML 整块重写，
    //      插在最前面的提示条第一次渲染就被冲掉了，而 touch 监听还挂着没卸 ——
    //      结果是"看不见提示条、下拉却偷偷触发了整表重读"，比没有更糟。
    //      （详情页那个容器只替换里面的封面区（#dCoverWrap）和表单，容器本身不动，所以它能活。）
    // 以后真要给列表装，得先把提示条挪出 .content（外面套一层），否则同上。
    setupPullToRefresh(document.querySelector("#screen-detail .content"), function (done) {
      whenDone(refreshDetailMedia(), done);
    });
    // 保底：万一页面已经被放大了（iOS 会自动放大聚焦的输入框、或者用户在别处捏过），
    // 就放行系统手势让他捏回来 —— 否则「只缩内容区」的拦截会把人困在放大状态里出不来。
    function pageZoomed() {
      return !!(window.visualViewport && window.visualViewport.scale > 1.01);
    }
    contentEl.addEventListener(
      "touchstart",
      function (e) {
        if (e.touches.length === 2) {
          pinch = { d: pinchDist(e.touches), z: zoom };
        }
      },
      { passive: true }
    );
    contentEl.addEventListener(
      "touchmove",
      function (e) {
        if (e.touches.length !== 2 || !pinch || pageZoomed()) {
          return;
        }
        e.preventDefault(); // 单指滚动不受影响（只有两指才拦）
        if (!zoomActive()) {
          return; // 画册：拦下来就行，不改任何东西
        }
        var z = snapZoom(pinch.z * (pinchDist(e.touches) / pinch.d));
        if (z !== zoom) {
          setZoom(z);
        }
      },
      { passive: false }
    );
    contentEl.addEventListener("touchend", function (e) {
      if (e.touches.length < 2) {
        pinch = null;
      }
    });
    // iOS Safari 的双指缩放走的是 gesture 事件（不听 touchmove 的 preventDefault、也不听
    // touch-action），只能靠这里拦。挂在 document 上：详情页、新建页、设置页、大图都不给捏，
    // 全站一致 —— 只有表格用自己的缩放（且是改 --zoom，不是整页放大）。
    ["gesturestart", "gesturechange", "gestureend"].forEach(function (n) {
      document.addEventListener(
        n,
        function (e) {
          if (!pageZoomed()) {
            e.preventDefault();
          }
        },
        { passive: false }
      );
    });
    // 双击放大是另一条路：touch-action 的 pan-* 只管捏合，管不住「连点两下」。
    // 判据是「320ms 内 + 落点几乎没动」，所以快速连点两个不同按钮不受影响；
    // 输入框里不拦 —— 那里双击是选词，是本该保留的手势。
    //
    // ⚠️ 这一下 preventDefault 会把第二拍的 click **一起吃掉**，而"点第二下弹 sheet"
    // 正是靠那次 click —— 于是手机上只有**慢慢点两下**（间隔 >320ms）才能进编辑，
    // 快速双击什么都没发生（电脑上没有 touchend，两次 click 都发得出去，所以一直是好的）。
    // 所以：吃掉 click 的同时，把"第二拍该做的事"顺手自己做掉。
    var lastTap = { t: 0, x: 0, y: 0 };
    document.addEventListener(
      "touchend",
      function (e) {
        var t = e.changedTouches && e.changedTouches[0];
        if (!t) {
          return;
        }
        var el = e.target;
        var tag = el && el.tagName ? String(el.tagName) : "";
        if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || (el && el.isContentEditable)) {
          return;
        }
        var now = Date.now();
        var near = Math.abs(t.clientX - lastTap.x) < 30 && Math.abs(t.clientY - lastTap.y) < 30;
        if (now - lastTap.t < 320 && near) {
          e.preventDefault();
          // 状态列除外：它点一下直接切上下架，双击会被切两下 = 等于没切
          var cell = el && el.closest ? el.closest("td[data-ed]") : null;
          if (cell && cell.dataset.ed !== "status") {
            tapCell(el);
          }
        }
        lastTap = { t: now, x: t.clientX, y: t.clientY };
      },
      { passive: false }
    );
    // ---- 改一个值的 sheet ----
    $("fsSave").onclick = function () {
      commitEdit(true);
    };
    $("fsCancel").onclick = function () {
      commitEdit(false);
    };
    $("fsDetail").onclick = function () {
      var id = editing ? editing.id : 0;
      commitEdit(false); // 顺手结算（值没变等于没改，不会写库）
      if (id) {
        openDetail(id);
      }
    };
    // 改值的 sheet：输入框是每次重建的，事件走 sheet 这一层的委托。
    // 等级那一列选项点了就定（写进隐藏的 #fsInput 再走 commitEdit，与输入框同一条路）
    $("fieldSheet").addEventListener("click", function (e) {
      var opt = e.target && e.target.closest ? e.target.closest(".opt") : null;
      if (!opt) {
        return;
      }
      var input = $("fsInput");
      if (input) {
        input.value = String(opt.dataset.v);
      }
      commitEdit(true);
    });
    $("fieldSheet").addEventListener("keydown", function (e) {
      // Esc 什么时候都能放弃（等级那条路没有输入框可聚焦，所以不能只看 e.target）
      if (e.key === "Escape") {
        e.preventDefault();
        commitEdit(false);
        return;
      }
      if (!e.target || e.target.id !== "fsInput") {
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        commitEdit(true);
      }
    });
    // iOS 上键盘弹出时 fixed 元素不会被顶起来，底部 sheet 会被键盘整个压住 ——
    // 用 visualViewport 量出键盘占了多少，从 sheet 下面垫上去（Android 会自己 resize，量出来是 0）
    if (window.visualViewport) {
      var vv = window.visualViewport;
      var liftSheet = function () {
        var kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
        $("fieldSheet").style.setProperty("--kb", kb + "px");
      };
      vv.addEventListener("resize", liftSheet);
      vv.addEventListener("scroll", liftSheet);
    }
    // 点 sheet 外面那层半透明区 = 放弃（宁可没改成，也别把没看清的数写进去）
    $("fieldSheet").onclick = function (e) {
      if (e.target === $("fieldSheet")) {
        commitEdit(false);
      }
    };
    $("sortBy").onchange = function () {
      state.sort = $("sortBy").value;
      state.page = 0;
      renderList();
    };
    // 条件条：点 ✕ 撤那一条；点「+N」只是把收起来的那些摊开（不是撤条件，别走 clearOne）
    $("activeBar").onclick = function (e) {
      var pill = e.target.closest(".pill");
      if (!pill || !pill.dataset.clr) {
        return;
      }
      if (pill.dataset.clr === "more") {
        state.pillExpand = !state.pillExpand;
        renderActive();
        return;
      }
      clearOne(pill.dataset.clr);
    };
    // 补块里那些条件同样是「点 ✕ 撤这一条」。撤完条数会变，renderActive 会把补块跟着收起来
    $("activeDrawer").onclick = function (e) {
      var pill = e.target.closest(".pill");
      if (!pill || !pill.dataset.clr) {
        return;
      }
      clearOne(pill.dataset.clr);
    };
    // 面板里的改动立刻生效（背后那张列表跟着变），「完成」只是返回
    $("filterBody").onclick = function (e) {
      // 点组标题 = 展开/收起，只切 class（不重画：重画会冲掉正在输的区间数字）
      var title = e.target.closest(".ftitle");
      if (title) {
        toggleGroup(title.parentNode);
        return;
      }
      var chip = e.target.closest(".chip");
      if (!chip) {
        return;
      }
      var field = chip.dataset.field;
      toggleEnumChip(field, chip.dataset.v);
      chip.classList.toggle("on");
      var g = chip.closest(".fgroup");
      if (field === "img") {
        // 互斥后另一个圆片要灭掉：整块重画最省事，也顺带刷新「无图 N」那个数字。
        // 折叠状态在 state.openGroups 里，重画不会把展开的那组折回去。
        refreshFilterGroups();
        g = $("filterBody").querySelector('.fgroup[data-fg="img"]');
      }
      // 折着的时候标题右边那行摘要就是唯一线索，点完必须跟着变
      updateGroupSummary(g);
      // 搜索行那边可能正开着同一列的下拉（品类/等级/状态是同一个 #scopeValue），一起同步
      syncScopeControls();
      state.page = 0;
      renderList();
    };
    $("filterBody").oninput = function (e) {
      var el = e.target;
      if (el.dataset && el.dataset.num) {
        var f = el.dataset.num;
        var r = state.filters.num[f] || { min: "", max: "" };
        r[el.dataset.side] = el.value;
        state.filters.num[f] = r;
        // 区间变了，这一组的摘要也要跟着变（折着时只看得到摘要）
        updateGroupSummary(el.closest(".fgroup"));
        state.page = 0;
        renderList();
      }
    };
    $("scope").onchange = function () {
      state.scope = $("scope").value;
      // 切到「点选/区间」那几列时，右边换成对应控件；文字框的旧值不参与过滤（见 scopeUsesText）
      applyScope();
      state.page = 0;
      renderList();
    };
    // 状态 / 品类 / 等级：搜索行右侧那个下拉（三列共用一个控件，选项按当前列重建）。
    // 下拉没有"回车才生效"的说法，选完就是选完了（跟桌面端一致）。
    // **单选** —— 写进 state.filters.enum[列] 那一份，所以跟筛选面板是同一个条件，天然联动；
    // 要多选就去面板里勾（那边的圆片还在）。
    $("scopeValue").onchange = function () {
      var set = state.filters.enum[state.scope];
      Object.keys(set).forEach(function (k) {
        delete set[k];
      });
      if ($("scopeValue").value) {
        set[$("scopeValue").value] = 1;
      }
      // 面板里那一组也亮起来
      if (state.panelOpen) {
        renderFilter();
      }
      state.page = 0;
      renderList();
    };
    // ⚠️ 编号模式**不能边打边筛**：区间语法有中间态（A → A1 → A1~），
    // 一路 renderList() 会让列表来回闪。所以打字时只更新下面那行写法提示，
    // 提交走回车 / 失焦（见 commitQ）。桌面端的编号表达式也是"输完点确定"才生效，口径一致。
    // 清空 ✕：有字才露。点它=清值 + 走一遍 input 链路（列表复原、联想收起），焦点还给框
    var syncQWipe = function () {
      $("qWipe").hidden = !$("q").value;
    };
    syncQWipe();
    $("q").oninput = function () {
      syncQWipe();
      if (state.scope === "code") {
        updateQHint($("q").value);
        return;
      }
      state.q = $("q").value;
      state.page = 0; // 筛完条数变了，停在第 3 页没有意义
      renderList();
    };
    $("q").onkeydown = function (e) {
      if (state.scope === "code" && e.key === "Enter") {
        e.preventDefault();
        commitQ();
      }
    };
    // 手机上"回车"不是习惯动作，点别处也该生效 —— 否则就是当年那条「编号筛选填了没反应」
    $("q").onblur = function () {
      if (state.scope === "code") {
        commitQ();
      }
    };
    // 清空 ✕ 不再模拟打字：编号档的 oninput 故意不提交（区间语法有中间态），
    // 模拟打字只会清了输入框、留着已提交的 state.q → 点 ✕ 列表不回全表。
    // 统一走 clearOne("q") —— 条件条那颗 ✕ 和「清除全部」本来就是这条路径，名称/编号同口径。
    $("qWipe").onclick = function () {
      clearOne("q"); // 清 state.q + 输入框、写法提示、列表、条件条、页码一次到位
      syncQWipe();
      $("q").focus();
    };
    $("pagePrev").onclick = function () {
      if (state.page > 0) {
        state.page--;
        renderList();
        $("content").scrollTop = 0;
      }
    };
    $("pageNext").onclick = function () {
      state.page++;
      renderList();
      $("content").scrollTop = 0;
    };
    // 跳页：中间那颗胶囊（#pageJump 下拉）。`« 第一页` / `» 最后一页` 两个按钮
    // 2026-10-12 撤了（六个控件收成三），一键到末页没了 —— 跳页本身还在，收进这颗胶囊里。
    $("pageJump").onchange = function () {
      state.page = num($("pageJump").value);
      renderList();
      $("content").scrollTop = 0;
    };
    /**
     * 表格里"点一格"的全部逻辑。**两个入口共用**：普通的 click，和手机上双击的第二拍
     * （那一拍的 click 被"禁双击放大"吃掉了，见 touchend 那段——所以这里必须能被直接调用，
     * 否则手机上只有慢慢点两下才能进编辑）。
     * 返回 true = 这一下已经被处理掉了。
     */
    function tapCell(target) {
      // 行不能写死成 tr：画册是 div[data-id]，写死了画册点卡片就不进详情了
      var hitRow = target.closest("[data-id]");
      var hitCell = target.closest("td[data-ed]");
      // 保存后整行会被重画，e.target 上的引用就成了孤儿节点 —— 一律按 id 重新取
      var row = hitRow ? $("content").querySelector('[data-id="' + hitRow.dataset.id + '"]') : null;
      var cell = row && hitCell ? row.querySelector('td[data-ed="' + hitCell.dataset.ed + '"]') : null;
      if (!cell || !row) {
        return false;
      }
      // 状态例外：它是二选一，没有输入框也不会顶出键盘，误触了再点一下就换回来，
      // 为它多加一拍不划算
      if (cell.dataset.ed === "status") {
        var sp = findProduct(num(row.dataset.id));
        if (sp) {
          toggleStatus(sp, row);
        }
        return true;
      }
      var id = num(row.dataset.id);
      var field = cell.dataset.ed;
      // 同一格点第二下 = 确认要改；点别处只是换选中。
      // ⚠️ 宽屏第二下**不弹 sheet**，直接在这一格里改（2026-11-25）：原来这里一律
      // openFieldSheet，双击的第二拍先把弹层顶出来了，就地编辑根本轮不到 —— 老板说"没看见"。
      if (selected && num(selected.id) === id && selected.field === field) {
        clearSelected();
        if (isWide()) {
          startInlineEdit(row, cell, findProduct(id));
          return true;
        }
        openFieldSheet(row, cell);
        return true;
      }
      clearSelected();
      selected = { id: id, field: field };
      cell.classList.add("sel");
      pushLog("已选中 " + (FIELD_LABEL[field] || field) + (isWide() ? "，双击这一格就能改" : "，再点一下就能改"));
      return true;
    }

    $("content").onclick = function (e) {
      // 宽屏下"新建"面板正开着：列表里的点击先别当交易 ——
      // 不然点一下商品就把填了一半的新建表单换成那个商品的详情，输入全丢
      if (document.body.classList.contains("drawer") && $("screen-new").classList.contains("show")) {
        return; // 交给 document 那层的"点面板外面就收起"
      }
      // 操作列三颗按钮（2026-11-27，删除 2026-11-29）：先于勾选/编辑分发 —— 点了不进详情、不改勾选。
      var delHit = e.target.closest("[data-del]");
      if (delHit) {
        var delP = findProduct(num(delHit.dataset.del));
        if (delP) {
          deleteOneProduct(delP);
        }
        return;
      }
      var tobHit = e.target.closest("[data-tob]");
      if (tobHit) {
        turnToB(num(tobHit.dataset.tob));
        return;
      }
      var opStatusHit = e.target.closest("[data-opstatus]");
      if (opStatusHit) {
        var osId = num(opStatusHit.dataset.opstatus);
        var osRow = opStatusHit.closest("tr[data-id]");
        var osP = findProduct(osId);
        if (osP && osRow) {
          toggleStatus(osP, osRow);
        }
        return;
      }
      // 宽屏勾选列/勾选圈（2026-11-24）：先于一切分发 —— 点了只切换勾选，
      // 不进详情、不算「改一个值」的第一下（那两套选中态互不相干）
      var selAllHit = e.target.closest("[data-selall]");
      if (selAllHit) {
        toggleSelAll();
        return;
      }
      var selHit = e.target.closest("[data-sel]");
      if (selHit) {
        var selRow = selHit.closest("[data-id]");
        if (selRow) {
          toggleSel(num(selRow.dataset.id));
        }
        return;
      }
      if (tapCell(e.target)) {
        return;
      }
      // 点到表格里的空白（不在任何一格上）：取消选中
      clearSelected();
      // 只有带 data-open 的才进详情：表格里是编号列，画册里是整张卡片
      var row = e.target.closest("[data-id]");
      if (row && e.target.closest("[data-open]")) {
        openDetail(num(row.dataset.id));
      }
    };
    // 双击进详情已经去掉了：改成「点两下改一个值」之后它就彻底冲突（第二下是弹输入框）。
    // 进详情现在只有三个明确入口：点编号、sheet 里的「详情 ›」、画册点卡片。
    //
    // 但**双击进编辑**要留着，而且写成显式的：电脑上"双击某一格 → 直接改"是本能动作
    // （原来只是"两下 click"顺带产生的效果，不稳定也不明显）。
    // 手机上不需要判断：双击已经被"禁双击放大"那段 touchend preventDefault 拦掉了，
    // 所以这个监听实际只服务鼠标。
    $("content").addEventListener("dblclick", function (e) {
      var hitCell = e.target.closest("td[data-ed]");
      if (!hitCell || hitCell.dataset.ed === "status") {
        return; // 状态是点一下直接切，没有输入框
      }
      var hitRow = e.target.closest("[data-id]");
      var row = hitRow ? $("content").querySelector('[data-id="' + hitRow.dataset.id + '"]') : null;
      var cell = row ? row.querySelector('td[data-ed="' + hitCell.dataset.ed + '"]') : null;
      if (!row || !cell) {
        return;
      }
      var id = num(row.dataset.id);
      var field = cell.dataset.ed;
      // 第一下 click 已经把 sheet 弹出来了（选中 → 再点一下）：那就什么都不用做，
      // 否则 openFieldSheet 会先把刚打开的那个结算掉再重开一遍（白闪一下 + 多一条日志）
      if (editing && editing.id === id && editing.field === field) {
        return;
      }
      clearSelected();
      // 宽屏（≥820px）双击 = 格子里就地改（像 Excel，少一跳）；手机仍弹底部 sheet
      if (isWide()) {
        startInlineEdit(row, cell, findProduct(id));
        return;
      }
      selected = { id: id, field: field };
      cell.classList.add("sel");
      openFieldSheet(row, cell);
    });
    $("btnBack").onclick = function () {
      // ⚠️ 这一下**永远是"回商品列表"**，不做"返回上一步"（2026-10-12 改，跟电脑端一致）。
      // 原先从套装点进子商品后这里会回那个套装（来路栈），但套装和子商品能互相点几次，
      // 用户根本不知道这一下会退到哪儿。想看回套装，子商品页顶部有「属于 T001」。
      // 焦点那一格由 closePanel() 自己结算（它内部会先 flushDetailEdits）。
      closePanel();
    };
    // 详情页签：基本信息 / 价格库存 / 备注说明（套装也是这三个）。切页前把正在编辑的那一格结算掉
    // （点页签也会让输入框失焦，但 iOS 上先补一道，别把改动丢了）。
    $("dTabs").onclick = function (e) {
      var b = e.target.closest(".tab");
      if (!b) {
        return;
      }
      flushDetailEdits();
      // 离开/进入清单那一页时把"左滑推开"的行收回去：不然推开着切走、再切回来，
      // 那一行还是推开的，看着像是界面自己动过
      closeSetRows();
      var tabs = this.querySelectorAll(".tab");
      for (var i = 0; i < tabs.length; i++) {
        tabs[i].classList.toggle("on", tabs[i] === b);
      }
      // 记住这一页：下一个商品进来还停在这（applyDetailKind 里取用）
      detailLastPane = b.dataset.pane;
      ["dPaneBase", "dPanePrice", "dPaneRemark"].forEach(function (id) {
        $(id).style.display = id === b.dataset.pane ? "" : "none";
      });
    };
    // ===== 套装（可整体移除）=====
    // 子商品清单的交互。全部**委派**到 #dSetListCard 上（不是每一行）：清单的行是
    // renderSetList 用 innerHTML 重建的，逐个元素挂事件每次重建都会掉。
    // 委派挂在**卡**上而不是行容器上，「编辑」和「添加」按钮也在同一张卡里，
    // 一个监听就够；点在卡里但不在行上的地方（标题行、提示语）不会触发左滑（见下面的判断）。
    //
    // 两个状态（2026-10-11 三改）：卡上有 `.editing` = 编辑态，**一个 class 管三件事** ——
    // 添加区显示（CSS）、左滑能不能跑（touchstart 先看它）、行点击要不要认（click 里看它）。
    (function () {
      var card = $("dSetListCard");
      if (!card) {
        return;
      }
      var drag = null; // { x0, y0, row, inner, base, moved }
      var justSwiped = false; // 刚左滑过 → 紧接着那下 click 不该当"点进子商品"
      var SWIPE = SET_SWIPE_W;
      function isEditing() {
        return card.classList.contains("editing");
      }

      card.addEventListener(
        "touchstart",
        function (e) {
          // 只有编辑态才响应左滑：浏览态是"干净的只读样子"，左滑不该出东西。
          // （电脑端根本不会触发 touchstart —— 鼠标没有触摸事件，所以移出只走右键菜单。
          //  原先那条"有指针就整段不跑"的 NO_SWIPE 判断，随常驻样式一起删了。）
          if (!isEditing()) {
            drag = null;
            return;
          }
          var row = e.target.closest(".setrow");
          // 展开的信息块（.setrow-info）里不许起左滑：那是"看图看信息"的地方，
          // 在图上横着划一下不该把「移出」拽出来（2026-10-26）。
          if (!row || e.target.closest(".setrow-x") || e.target.closest(".setrow-info")) {
            drag = null;
            return;
          }
          var t = e.touches[0];
          drag = {
            x0: t.clientX,
            y0: t.clientY,
            row: row,
            inner: row.querySelector(".setrow-in"),
            base: row.classList.contains("open") ? -SWIPE : 0,
            moved: false,
          };
        },
        { passive: true },
      );
      card.addEventListener(
        "touchmove",
        function (e) {
          if (!drag) {
            return;
          }
          var t = e.touches[0];
          var dx = t.clientX - drag.x0;
          var dy = t.clientY - drag.y0;
          // 竖向为主 = 用户在滚清单，不是左滑：直接放弃这次手势。
          // 这里**绝不 preventDefault**（也不敢），横向的主动权交给 CSS 的 touch-action:
          // pan-y —— 它告诉浏览器"横向这块我自己处理"，所以横拖时页面不会跟着滚。
          if (!drag.moved && Math.abs(dy) > Math.abs(dx)) {
            drag = null;
            return;
          }
          if (Math.abs(dx) < 8) {
            return;
          }
          drag.moved = true;
          var off = drag.base + dx;
          if (off > 0) {
            off = 0;
          }
          if (off < -SWIPE) {
            off = -SWIPE;
          }
          drag.inner.classList.add("dragging");
          drag.inner.style.transform = "translateX(" + off + "px)";
        },
        { passive: true },
      );
      card.addEventListener(
        "touchend",
        function () {
          if (!drag) {
            return;
          }
          var d = drag;
          drag = null;
          if (!d.moved) {
            return; // 只是点了一下，交给 click 处理
          }
          justSwiped = true;
          setTimeout(function () {
            justSwiped = false;
          }, 300);
          var at = d.inner.style.transform || "";
          var m = /translateX\((-?[\d.]+)px\)/.exec(at);
          var off = m ? Number(m[1]) : 0;
          d.inner.classList.remove("dragging");
          d.inner.style.transform = "";
          // 推过一半就"卡住"开着，否则弹回去
          d.row.classList.toggle("open", off < -SWIPE / 2);
        },
        { passive: true },
      );

      card.addEventListener("click", function (e) {
        // ①「移出」：这是**关联**，商品本身不删。不在高频动线上，确认一次（决策 12）
        var x = e.target.closest("[data-remove]");
        if (x) {
          removeSetMember(x.dataset.remove);
          return;
        }
        // ②「编辑 / 取消编辑」：切编辑态（切进去不自动 focus 输入框，理由见 setSetEditing）
        if (e.target.closest("#setEditToggle")) {
          setSetEditing(!isEditing());
          return;
        }
        // ③「添加」
        if (e.target.closest("#setAddBtn")) {
          addSetMember();
          return;
        }
        // ④ 点**编号** → 跳那个子商品的详情。**这是本清单里唯一的跳转入口** ——
        //    展开块（图、名称、字段）一律不跳（老板 2026-10-26："还是只需要那个点那个子编号
        //    能跳转就行，其他就不要跳转了，不然太多跳转了"）。
        //    编辑态里**整行点击一律无效**：要进详情先退出编辑。
        var go = e.target.closest("[data-open-child]");
        if (go) {
          if (isEditing() || justSwiped) {
            return;
          }
          var row = go.closest(".setrow");
          if (row && row.classList.contains("open")) {
            row.classList.remove("open"); // 已经推开着，点一下先收回去，别跳
            return;
          }
          openDetailByCode(go.dataset.openChild);
          return;
        }
        // ④′ 点**行的其它地方** → 就地展开/收起这一行的详情（2026-10-26 老板：
        //     "点击那一行就可以看它的详细信息，跟补货跟踪一样，省得还要点击跳转"）。
        //     ⚠️ 浏览态才认；编辑态点行什么都不做（那时行是用来左滑/右键移出的）。
        //     ⚠️ **只切 class，不重画列表** —— 重画会让所有 <img> 重新请求+解码，整列闪一下。
        var infoRow = e.target.closest(".setrow");
        if (infoRow && !isEditing() && !justSwiped) {
          toggleSetInfo(infoRow.dataset.code || "");
          return;
        }
        // ⑤ 点空白处：把推开的行收回去
        closeSetRows();
      });
      // 添加框里按回车 = 点「添加」（手机上单手输完号直接回车最顺）
      card.addEventListener("keydown", function (e) {
        if (e.target && e.target.id === "setAddCode" && e.key === "Enter") {
          e.preventDefault();
          addSetMember();
        }
      });

      // 电脑端右键：子商品行的「移出」在这里（手机版页面在鼠标设备上没有左滑手势）。
      // ⚠️ 触屏设备长按也会触发 contextmenu —— 用"精细指针 + 能悬停"把触屏挡在外面，
      //    否则手机上长按一行会平白冒出一个菜单。
      // ⚠️ **只有编辑态才出菜单**（A 方案）：跟手机端一致 —— 手机也是进了编辑态才左滑得出
      //    「移出」。浏览态右键只是把浏览器原生菜单挡掉，不出东西（不然 Web App 里会弹出
      //    "另存为 / 查看源代码"，比没反应还怪）。
      card.addEventListener("contextmenu", function (e) {
        if (!hasFinePointer()) {
          return;
        }
        e.preventDefault();
        var row = e.target.closest(".setrow");
        if (!isEditing() || !row) {
          return; // 浏览态（或没点在行上）→ 不出菜单
        }
        openSetMenu(e.clientX, e.clientY, row.dataset.code);
      });
    })();

    // ===== 套装（可整体移除）=====
    // 右键菜单本体。菜单是静态 DOM（index.html 的 #setMenu），这里只管"点菜单项干活"和"什么时候关掉"。
    (function () {
      var menu = $("setMenu");
      if (!menu) {
        return;
      }
      menu.addEventListener("click", function (e) {
        var it = e.target.closest("button[data-menu]");
        if (!it) {
          return;
        }
        var code = it.dataset.code || "";
        closeSetMenu(); // 先收菜单再干活：确认框弹出来时菜单不该还糊在上面
        removeSetMember(code);
      });
      // 点别处 / 按 Esc / 滚页面 → 关掉
      document.addEventListener("click", closeSetMenu);
      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape") {
          closeSetMenu();
        }
      });
      window.addEventListener("scroll", closeSetMenu, true);
    })();
    // 子商品详情页顶部「属于 T001」：点一下跳到那个套装（**回套装只有这一条路** ——
    // 返回键永远是回列表，见 openDetailByCode 的说明）
    $("dSetOf").onclick = function (e) {
      var b = e.target.closest("[data-goto]");
      if (!b) {
        return;
      }
      openDetailByCode(b.dataset.goto);
    };
    $("btnPrevItem").onclick = function () {
      flushDetailEdits();
      if (state.detail) {
        openDetailAt(state.detail.idx - 1);
      }
    };
    $("btnNextItem").onclick = function () {
      flushDetailEdits();
      if (state.detail) {
        openDetailAt(state.detail.idx + 1);
      }
    };
    // 点「＋」不再直接进新建页：先弹「新建什么？」（普通商品 / 套餐·套装），选完才进。
    // 老板的口径（2026-10-26）：类型在**填之前**就定死，页里不给改 —— 填到一半换类型的坑全没了。
    $("btnNew").onclick = function () {
      if (!$("nGrade").options.length) {
        fillGradeSelect();
      }
      openKindSheet();
    };
    $("btnNewBack").onclick = function () {
      closePanel();
    };
    $("btnCreate").onclick = function () {
      createProduct().catch(function () {
        /* 日志里已经有原因 */
      });
    };
    $("nGrade").onchange = updateRuleHint;
    // 失焦即存：change 事件在「值变了且离开这一格」时才触发，正好是想要的时机
    DETAIL_FIELDS.forEach(function (f) {
      $(f[0]).onchange = function () {
        commitDetailField(f);
      };
      // 不许有空格的字段（名称/品类/系列）：打字直接打不进空格、粘贴当场去掉。
      // 备注不在 NO_SPACE_TEXT_FIELDS 里，所以它不受影响，空格照常能打。
      if (NO_SPACE_TEXT_FIELDS[f[1]]) {
        wireNoSpaceInput(f[0], FIELD_LABEL[f[1]] || f[1]);
      }
    });
    // 文本格尾部的「× 一键清空」：详情页四格（名称/品类/系列/备注）+ 新建页三格。
    // 编号/进价/售价/库存一律不挂 —— 见 attachClearButtons 的注释。
    attachClearButtons(["fName", "fCategory", "fSeries", "fRemark", "nName", "nCategory", "nSeries"]);
    $("fStatus").onclick = function () {
      var d = state.detail;
      if (!d) {
        return;
      }
      var next = d.status === 1 ? 0 : 1;
      var before = d.status;
      d.status = next;
      syncStatusBtn();
      // 与列表保持一致：点一下立刻生效，不用等「保存修改」
      invoke("setStatus", { id: d.id, status: next }).catch(function () {
        d.status = before;
        syncStatusBtn();
        pushLog("❌改上下架失败，已退回");
      });
    };
    // ---------- 详情页封面：左右滑切换图片（2026-11-21 老板定稿保留）----------
    // 缩略图条撤了，封面自己就是翻图器：横滑 ≥40px 且横 > 竖 = 上一张/下一张
    // （= 换「当前显示的那张」，跟原来点缩略图选封面同一语义）；竖滑不受影响（正常滚页面）。
    // 滑完封面顶部中央闪一个「2/4」，1.2 秒自己收掉——多少张一眼就知道（老板点名的）。
    // 买家秀角标在封面右下角，跟滑动不冲突；点封面仍是开灯箱（横滑后浏览器不会派发 click，
    // 下面还有个 coverSwipedAt 兜底，双保险）。
    var coverTouch = null; // { x0, y0 }：单指按下时的起点
    var coverSwipedAt = 0;
    // 长按 500ms 弹菜单用（见下面的 touchstart）：手指一动或提前抬手就清掉
    var coverPressT = null; // 刚横滑翻过图的时间戳：300ms 内的 click（若有）不当作「开灯箱」
    /** 封面滑到上一张/下一张（绕回），滑完闪 x/N 提示 */
    function stepCover(dir) {
      var d = state.detail;
      if (!d || !d.imgs || d.imgs.length < 2) {
        return;
      }
      var n = d.imgs.length;
      var idx = d.imgs.indexOf(d.cur);
      if (idx < 0) {
        idx = 0;
      }
      var next = ((idx + dir) % n + n) % n;
      d.cur = d.imgs[next];
      setCoverImg(d.code, d.cur);
      // 提示常驻元素（#dCoverPos 在骨架里），摆当前是第几张；1.2s 后收掉
      var pos = $("dCoverPos");
      if (pos) {
        pos.textContent = next + 1 + " / " + n;
        pos.style.display = "";
        clearTimeout(stepCover._t);
        stepCover._t = setTimeout(function () {
          pos.style.display = "none";
        }, 1200);
      }
    }
    $("dCover").addEventListener(
      "touchstart",
      function (e) {
        if (e.touches.length !== 1) {
          coverTouch = null;
          clearTimeout(coverPressT);
          coverPressT = null;
          return; // 双指 = 想捏合放大封面？封面没有缩放，别把滑动状态留下
        }
        var t = e.touches[0];
        coverTouch = { x0: t.clientX, y0: t.clientY };
        // 长按 0.5s = 弹「保存这张 / 保存水印 / 删除这张」（2026-11-23）。
        // 和左滑翻图、点开灯箱共存：一动就取消（touchmove 那条），抬手也取消。
        clearTimeout(coverPressT);
        coverPressT = setTimeout(function () {
          coverPressT = null;
          // 吃掉紧随的 click：不然松手同时还会开灯箱
          coverSwipedAt = Date.now();
          openImgSheet();
        }, 500);
      },
      { passive: true }
    );
    $("dCover").addEventListener("touchend", function (e) {
      clearTimeout(coverPressT);
      coverPressT = null;
      if (!coverTouch) {
        return;
      }
      var t = e.changedTouches[0];
      var dx = t.clientX - coverTouch.x0;
      var dy = t.clientY - coverTouch.y0;
      coverTouch = null;
      if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy)) {
        coverSwipedAt = Date.now();
        stepCover(dx < 0 ? 1 : -1); // 往左滑 = 看下一张（跟灯箱、跟朋友圈方向感一致）
      }
    });
    // 手指一挪就说明是在滑图/滚页，不是长按
    $("dCover").addEventListener(
      "touchmove",
      function (e) {
        if (!coverPressT || !coverTouch || !e.touches.length) {
          return;
        }
        var t = e.touches[0];
        if (Math.abs(t.clientX - coverTouch.x0) > 10 || Math.abs(t.clientY - coverTouch.y0) > 10) {
          clearTimeout(coverPressT);
          coverPressT = null;
        }
      },
      { passive: true }
    );
    // 电脑浏览器：右键当长按（手机上走上面那条 500ms）
    $("dCover").addEventListener("contextmenu", function (e) {
      var d = state.detail;
      if (!d || !d.cur) {
        return;
      }
      e.preventDefault();
      openImgSheet();
    });
    $("dCover").onclick = function () {
      // 刚横滑翻过图：个别浏览器滑动后仍会派发 click，别把它当「点封面开灯箱」
      if (Date.now() - coverSwipedAt < 300) {
        return;
      }
      var d = state.detail;
      if (!d) {
        return;
      }
      // 带**当前那张**的文件名：灯箱从它开始翻，而且删除按钮才在（!!name 才可删）
      openViewer(d.code, d.cur || "");
    };
    $("viewerClose").onclick = function () {
      syncCoverFromViewer(); // 看完关掉：封面/选中态停在刚才那张（不然还停在进去之前那张）
      $("viewer").classList.remove("show");
      $("viewerImg").src = "";
      $("viewerRetake").style.display = "none";
      $("viewerAdd").style.display = "none";
      viewerImg = null;
    };
    $("viewerDel").onclick = deleteViewerImage;
    // 详情页封面长按菜单（2026-11-23；2026-12-04 加「复制这张」）
    $("dImgSave").onclick = function () {
      closeImgSheet();
      saveCoverImage("raw");
    };
    $("dImgCopy").onclick = function () {
      closeImgSheet();
      copyCoverImage();
    };
    $("dImgWm").onclick = function () {
      closeImgSheet();
      saveCoverImage("wm");
    };
    $("dImgDel").onclick = function () {
      closeImgSheet();
      deleteCoverImage();
    };
    // 点面板外面那层半透明区 = 收起（2026-11-24 老板：点到其他地方就取消）。
    // 跟 fieldSheet / newKindSheet 同一套判法：target 就是遮罩本身才算，点面板里不算。
    $("dImgSheet").onclick = function (e) {
      if (e.target === $("dImgSheet")) {
        closeImgSheet();
      }
    };
    // 宽屏右键菜单（2026-11-25）：只服务鼠标，手机没有右键事件
    $("content").addEventListener("contextmenu", function (e) {
      if (!isWide()) {
        return;
      }
      var row = e.target.closest("[data-id]");
      if (!row) {
        return;
      }
      e.preventDefault();
      // 点在可复制的格子上才给"这一格/这一列"：勾选列、图片列没内容可复制
      var td = e.target.closest("td");
      var col = td && !td.classList.contains("selc") && !td.classList.contains("pic") ? td.cellIndex : -1;
      openCtxMenu(e.clientX, e.clientY, num(row.dataset.id), col);
    });
    $("ctxMenu").addEventListener("click", function (e) {
      var b = e.target.closest("[data-ctx]");
      if (!b || b.disabled) {
        return;
      }
      // 「批量操作 ›」只负责展开子菜单（触屏/键盘也能点开，不只靠 hover）
      if (b.getAttribute("data-sub") === "1") {
        openCtxSub(b);
        return;
      }
      ctxAction(b.getAttribute("data-ctx"));
    });
    $("ctxSub").addEventListener("click", function (e) {
      var b = e.target.closest("[data-ctx]");
      if (b && !b.disabled) {
        ctxAction(b.getAttribute("data-ctx"));
      }
    });
    // 鼠标移到「批量操作」那条就展开子菜单（VS Code 那套手感）；移到别的项上就收起来
    $("ctxMenu").addEventListener("mouseover", function (e) {
      var b = e.target.closest("[data-ctx]");
      if (!b) {
        return;
      }
      if (b.getAttribute("data-sub") === "1") {
        openCtxSub(b);
      } else {
        closeCtxSub();
      }
    });
    document.addEventListener("click", function (e) {
      if (!e.target.closest("#ctxMenu") && !e.target.closest("#ctxSub")) {
        closeCtxMenu();
      }
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        closeCtxMenu();
      }
    });
    $("content").addEventListener("scroll", closeCtxMenu, true);

    $("viewerRetake").onclick = retakeShot;
    // 左右切图：多张图时不用退出来再点下一张
    $("viewerPrev").onclick = function () {
      stepViewer(-1);
    };
    $("viewerNext").onclick = function () {
      stepViewer(1);
    };
    // 桌面浏览器上用键盘看更顺：← → 翻图、Esc 关掉。Esc 在抽屉模式下还负责关抽屉。
    // 只在灯箱/抽屉开着时管这几个键，别影响列表里打字
    document.addEventListener("keydown", function (e) {
      if ($("viewer").classList.contains("show")) {
        if (e.key === "ArrowLeft") {
          stepViewer(-1);
        } else if (e.key === "ArrowRight") {
          stepViewer(1);
        } else if (e.key === "Escape") {
          $("viewerClose").onclick();
        }
        return;
      }
      if (e.key !== "Escape") {
        return;
      }
      // 改值的 sheet 开着时 Esc 归它（放弃这次改动），别顺手把别的也关了
      if ($("fieldSheet").classList.contains("show")) {
        return;
      }
      // 新建前那个「新建什么？」选择层同理：Esc 先关它
      if ($("newKindSheet").classList.contains("show")) {
        closeKindSheet();
        return;
      }
      // 筛选抽屉 → 详情/新建抽屉（一次只关一层）
      if (state.panelOpen) {
        setFilterOpen(false);
        return;
      }
      if (document.body.classList.contains("drawer")) {
        closePanel();
      }
    });
    // 宽屏抽屉（详情 / 新建）：点列表里的空白处就收起来
    // （点商品卡片 = 换成那一件、点在格子上 = 就地改，都不关）。
    // 只认 #content 里的点击：分页/搜索/筛选这些操作不该把面板关掉。
    document.addEventListener("click", function (e) {
      if (!document.body.classList.contains("drawer")) {
        return;
      }
      if (e.target.closest("#screen-detail") || e.target.closest("#screen-new") || e.target.closest("#screen-settings")) {
        return;
      }
      if (!e.target.closest("#content")) {
        return;
      }
      // 新建面板开着时，列表里点哪儿都只是"收起面板"（点商品也一样：
      // 免得填了一半的表单被换成那个商品的详情、输入全丢）
      if (!$("screen-new").classList.contains("show")) {
        if (e.target.closest("[data-open]") || e.target.closest("[data-ed]")) {
          return;
        }
      }
      closePanel();
    });
    // 只留一个加图入口：它对应的 input **刻意不带 capture**，
    // 这样系统会弹出自己的「相机 / 照片图库」选择器，拍照和相册两条路都在里面。
    /**
     * 把一个 file input 接到按钮上：点按钮 → 开选择器 → 拿到文件 → 回调 → 清空 value。
     * 清空 value 是必须的：同一个文件连选两次不触发 change（用户想再传一遍同一张）。
     */
    function wirePicker(btnId, inputId, onFiles) {
      var btn = $(btnId);
      var inp = $(inputId);
      if (!btn || !inp) {
        return;
      }
      btn.onclick = function () {
        inp.click();
      };
      inp.onchange = function () {
        onFiles(inp.files);
        inp.value = "";
      };
    }

    wirePicker("btnUploadPick", "filePickGallery", uploadFiles);
    // ---- 买家秀（2026-11-21）----
    // 封面角标（骨架元素，绑一次就够）：有图 = 进灯箱翻；没图 = 直接调上传选择器。
    // 直播展示的动线就是「点商品 → 点角标 → 全屏」，两步到。
    $("dShowBadge").onclick = function () {
      if (!state.detail) {
        return;
      }
      if ((state.detail.showImgs || []).length) {
        openShowViewer(state.detail.code);
      } else {
        $("showFilePick").click();
      }
    };
    // 上传 input 没有对应的按钮（入口是封面角标和灯箱里的「＋」），单独接 change。
    // ⚠️ **先调用再清 value**（跟 wirePicker 同一顺序）：清 value 会把 FileList 一起清空，
    //    先存引用再清值 = 传上去的 files.length 已经是 0 → 无声早退，「拍照选图了没反应」
    //    就是这么来的（2026-11-21 老板当场踩到）。同一个文件连选两次不触发 change，所以
    //    上传起步后仍要清 value。
    $("showFilePick").onchange = function () {
      uploadShowFiles(this.files);
      this.value = "";
    };
    // 灯箱里的「＋ 加买家秀」：调起同一个选择器
    $("viewerAdd").onclick = function () {
      $("showFilePick").click();
    };
    // ---- 新建页 ----
    // 先选类型（普通商品 / 套餐·套装）→ 选定即进页，页里类型锁死
    $("nkNormal").onclick = function () {
      enterNewScreen(false);
    };
    $("nkSet").onclick = function () {
      enterNewScreen(true);
    };
    // 第三项「快速记一笔」（2026-11-29 老板定的，琥珀色）：跳板子屏（#screen-pb 独立屏，
    // 2026-11-29 甲方案：快速记一笔是「其他界面」，不抢「进货」格——show() 对未知屏默认亮「商品」）。
    // 2026-11-29 二轮老板：不弹弹层 —— 要记的点右下角悬浮＋号。
    $("nmQuick").onclick = function () {
      closeKindSheet();
      show("screen-pb");
      invoke("purchaseList");
      if (window.Cherysis.pbQuickNote) {
        window.Cherysis.pbQuickNote();
      }
    };
    // 小菜单没有遮罩层：点菜单和「＋」以外的任何地方就收。pointerdown 比 click 先跑，
    // 「＋」本身不放行 —— 那一下的 click 会让 onclick 正常走（菜单开着时再点＋仍是开，同旧行为）。
    document.addEventListener("pointerdown", function (e) {
      var s = $("newKindSheet");
      if (!s || !s.classList.contains("show")) {
        return;
      }
      if (s.contains(e.target) || (e.target.closest && e.target.closest("#btnNew"))) {
        return;
      }
      closeKindSheet();
    });
    // ===== 套装（可整体移除）===== 新建套装的子编号块：按钮/回车都加，✕ 删
    $("nSetAddBtn").onclick = addNewSetChild;
    $("nSetAdd").onkeydown = function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        addNewSetChild();
      }
    };
    // 「🆕 新建子编号」面板：开关 + 选图 + 保存
    $("nSetNewBtn").onclick = openNcp;
    $("ncpClose").onclick = closeNcp;
    $("ncpSave").onclick = ncpSave;
    wirePicker("ncpImgBtn", "ncpImgFile", function (files) {
      var f = files && files[0];
      if (!f) {
        return;
      }
      if (ncpThumbUrl) {
        URL.revokeObjectURL(ncpThumbUrl);
      }
      ncpFile = f;
      ncpThumbUrl = URL.createObjectURL(f);
      var t = $("ncpThumb");
      t.src = ncpThumbUrl;
      t.hidden = false;
      t.style.display = "block"; // 见 ncpClearImg：display 得显式管
    });
    $("ncpCode").onblur = function () {
      var c = canonicalCode(String($("ncpCode").value || "").trim(), activePrefix());
      if (c && findCodeOwner(c)) {
        setNcpHint(c + " 库里已经有了，换个编号");
      }
    };
    // 核对卡上的 ✕ = 把这件从套装清单里摘掉（商品本身还在库里）
    $("ncpDone").onclick = function (e) {
      var x = e.target.closest("[data-ncp-built]");
      if (!x) {
        return;
      }
      var i = num(x.dataset.ncpBuilt);
      if (i < 0 || i >= ncpBuilt.length) {
        return;
      }
      var c = ncpBuilt[i].code;
      ncpBuilt.splice(i, 1);
      renderNcpDone();
      var k = newSetChildren.indexOf(c);
      if (k >= 0) {
        newSetChildren.splice(k, 1);
        renderNewSetTags();
      }
    };
    $("nSetTags").onclick = function (e) {
      var x = e.target.closest("[data-nset-x]");
      if (!x) {
        return;
      }
      var i = num(x.dataset.nsetX);
      if (i >= 0 && i < newSetChildren.length) {
        newSetChildren.splice(i, 1);
        renderNewSetTags();
      }
    };
    $("nCode").oninput = checkNewCode;
    $("nCode").onblur = checkNewCode;
    // 编号框的 ✕：清空后红字提示也一并收掉，焦点留在框里接着打
    $("nCodeWipe").onclick = function () {
      $("nCode").value = "";
      checkNewCode();
      $("nCode").focus();
    };
    // 售价一动，「比合计」跟着重算（套装形态才有那两行，普通商品时无副作用）
    $("nSale").oninput = renderNewSetSum;
    // 新建页的名称同样不许有空格（导入是按空白分列的）
    wireNoSpaceInput("nName", FIELD_LABEL.name);
    $("btnNextCode").onclick = function () {
      nextFreeCode();
      checkNewCode();
    };
    function addShotsAndToast(files) {
      var n = addNewShots(files);
      if (n) {
        toast("加了 " + n + " 张，保存后上传");
      }
    }
    wirePicker("btnNewPickGallery", "newFilePickGallery", addShotsAndToast);
    // 小图那一排：点图看大效果，✕ 删掉
    $("newShots").onclick = function (e) {
      var rm = e.target.closest("[data-rm]");
      if (rm) {
        removeNewShot(num(rm.dataset.rm));
        return;
      }
      var img = e.target.closest("[data-shot]");
      if (img) {
        openLocalViewer(num(img.dataset.shot));
      }
    };
    renderNewShots();
  }

  // 记住上次的大小：手机上表格字号是要反复调的东西，每次进来都回到 100% 很烦
  try {
    var z0 = Number(localStorage.getItem(ZOOM_KEY));
    if (z0) {
      setZoom(snapZoom(z0)); // 存的可能是旧档位值，吸附一下
    }
    // 画册卡片大小（设置 → 页面配置里选的）：默认仍是最小档，没存过就不动
    var gz = Number(localStorage.getItem(GALLERY_ZOOM_KEY));
    if (gz) {
      setGalleryZoom(snapZoom(gz));
    }
  } catch (e) {
    /* 读不到就用默认值 */
  }
  applyZoom(); // 无论有没有存过：按当前视图决定这三个按钮在不在

  // ---------- 独立功能文件的接入缝（进货单等）----------
  // 只暴露「主页面独有的」：取元素 / 发消息 / 弹提示 / 切屏 / 查商品 / 图片地址 / 注册屏幕 / 订阅回包。
  // 功能自己的状态与渲染都在它自己的文件里，不进这里 —— 这条缝很窄，是为了以后能整体摘掉一个功能。

  /** 买家秀变化通知缝（2026-12-04 买家秀快查屏）：灯箱里删了图，正开着这块数据的
      独立屏（showcase.js）注册一个回调就能重拉清单。没注册 = 什么都不发生。 */
  var showChangedCbs = [];
  function notifyShowChanged(code) {
    for (var i = 0; i < showChangedCbs.length; i++) {
      try {
        showChangedCbs[i](code);
      } catch (e) {
        /* 回调炸了别拖垮主链 */
      }
    }
  }

  window.Cherysis = {
    $: $,
    esc: esc,
    num: num,
    invoke: invoke,
    toast: toast,
    log: pushLog,
    show: show,
    imgUrl: imgUrl,
    /** 页面地址里带的 token（服务端配了 token 时，独立功能文件自己的 fetch/图片 URL 要带上它） */
    token: token,
    /** 登记一个新屏幕：screenId 显示时，底部 tabId 那一格点亮 */
    registerScreen: function (screenId, tabId) {
      TAB_OF_SCREEN[screenId] = tabId || "tabProducts";
    },
    /** 订阅一种回包消息（可挂多个；同类型消息也会照常走主链） */
    on: function (type, fn) {
      (msgHooks[type] || (msgHooks[type] = [])).push(fn);
    },
    /**
     * 买家秀快查的搜索：复用商品列表的匹配规则（parseCodeQuery/matchCodeQuery、名称档
     * 空格 OR、全部档跨列 OR + KEYWORD_FIELDS），但**只读 state.products，不碰
     * state.q/scope/filters/sort** —— 买家秀搜过的东西不会把商品列表的筛选状态搅乱，
     * 反过来列表那边筛剩几款也不影响这里全库搜索（2026-12-04 老板选的 B）。
     * @param scope code=编号口径（支持 A1~A33 区间）/ name=名称口径；
     *        all=跨列整句（界面已撤掉「全部」档，只留给多命中回查按编号反查用）
     */
    searchProducts: function (q, scope) {
      var raw = String(q === undefined || q === null ? "" : q).trim();
      if (!raw) {
        return [];
      }
      var list = state.products || [];
      var sc = String(scope || "all");
      if (sc === "code") {
        var cq = parseCodeQuery(raw);
        if (cq.bad) {
          return [];
        }
        return list.filter(function (p) {
          return matchCodeQuery(p.code, cq);
        });
      }
      if (sc === "name") {
        // 跟列表名称档同口径：空格分词 OR，命中词多的排前（平手保持原顺序）
        var terms = raw.toLowerCase().split(/[\s\u3000]+/).filter(Boolean);
        var scored = [];
        for (var i = 0; i < list.length; i++) {
          var nm = String(
            list[i].name === undefined || list[i].name === null ? "" : list[i].name,
          ).toLowerCase();
          var hit = 0;
          for (var t = 0; t < terms.length; t++) {
            if (nm.indexOf(terms[t]) >= 0) {
              hit++;
            }
          }
          if (hit) {
            scored.push({ p: list[i], h: hit });
          }
        }
        scored.sort(function (a, b) {
          return b.h - a.h;
        });
        return scored.map(function (x) {
          return x.p;
        });
      }
      // 全部：整句子串跨列 OR（跟列表「关键词」档一致；不拆空格）
      var low = raw.toLowerCase();
      return list.filter(function (p) {
        for (var i = 0; i < KEYWORD_FIELDS.length; i++) {
          var v = String(
            p[KEYWORD_FIELDS[i]] === undefined || p[KEYWORD_FIELDS[i]] === null
              ? ""
              : p[KEYWORD_FIELDS[i]],
          ).toLowerCase();
          if (v.indexOf(low) >= 0) {
            return true;
          }
        }
        return false;
      });
    },
    /** 编号档的表达式错在哪（区间写反/前缀混用等）；返回空串=没问题 */
    codeQueryError: function (q) {
      var cq = parseCodeQuery(String(q === undefined || q === null ? "" : q));
      return cq.bad ? cq.msg : "";
    },
    /** 打开买家秀灯箱（跟详情页同一套：翻图/缩放/删除）；names 由调用方给
        （买家秀快查屏自己的清单快照，2026-12-04）。 */
    openShowViewer: function (code, name, names) {
      openShowViewer(code, name, names);
    },
    /** 订阅买家秀变化（灯箱里删图后）—— 买家秀快查屏据此重拉清单 */
    onShowChanged: function (cb) {
      showChangedCbs.push(cb);
    },
    /** 最近一次看过的工具屏（show() 里记的）—— 点工具 tab 回这里而不是列表页 */
    lastToolScreen: function () {
      return state.lastToolScreen || "screen-tools";
    },
    /** 把 base64 存成本地文件（导入导出屏下载 xlsx 用；跟水印 zip 同一个出口） */
    saveB64As: function (b64, name, mime) {
      saveB64As(b64, name, mime);
    },
    /** 当前筛选（含排序）后的编号，顺序跟列表一致 —— 导出「当前筛选结果」用它 */
    filteredCodes: function () {
      return filtered().map(function (p) {
        return p.code;
      });
    },
    /** 库里一共多少款（导出屏「全部 N」用它；不受筛选影响） */
    totalCount: function () {
      return state.products.length;
    },
    /** 按编号查商品（不分大小写；查不到返回 null）—— 进货板/独立功能文件用（2026-11-29） */
    productByCode: function (code) {
      var c = String(code || "").trim().toUpperCase();
      for (var i = 0; i < state.products.length; i++) {
        if (String(state.products[i].code || "").trim().toUpperCase() === c) {
          return state.products[i];
        }
      }
      return null;
    },
    /** 算一个当前没被占用的空号（纯计算，不碰任何输入框）—— 进货板建档弹层预填编号用 */
    suggestCode: function (prefix) {
      return computeFreeCode(String(prefix || "A")) || "";
    },
    /** 售价等级规则清单（[{grade,label,expr}]）—— 进货板建档弹层的等级下拉跟
     *  新建商品页同一份（fillGradeSelect 的数据源），默认「自定义」那边自己拼 */
    gradeOptions: function () {
      return (state.rules || []).slice();
    },
    /** 现在有没有筛选条件（排序不算）—— 导出屏据此禁用「当前筛选」 */
    filterActive: function () {
      return activePills().length > 0;
    },
    /** 当前勾选（宽屏勾选列）的编号，按列表顺序 —— 导出「已勾选」用它 */
    selectedCodes: function () {
      return selCodes();
    },
    /** 按编号找商品（进货单要拿它显示名称）；找不到回 null */
    findProductByCode: function (code) {
      var c = String(code === undefined || code === null ? "" : code).trim().toUpperCase();
      if (!c) {
        return null;
      }
      for (var i = 0; i < state.products.length; i++) {
        if (String(state.products[i].code || "").toUpperCase() === c) {
          return state.products[i];
        }
      }
      return null;
    },
    /**
     * 全量商品清单（点单排款名称搜索用，2026-11-22）。回的是内部数组的**引用**，
     * 拿去只读过滤，别 sort/splice —— 改了等于改主列表的底层数据。
     */
    allProducts: function () {
      return state.products;
    },
    /** 金额格式化（自带 ¥，调用处绝不能再拼）；独立功能文件显示价格用 */
    money: money,
    /**
     * 「有改动」小红点点亮。独立功能（直播排品）自己也改数据，改完同样得亮
     * —— 否则「设置」格上那一点永远只有列表页会点，看着像只有商品会变。
     */
    /** 当前编号段（裸数字归这段）；live.js/purchase.js 现场输入要用 */
    activePrefix: activePrefix,
    markStale: markStale,
    /**
     * 离开输入框后，把被按住的那次「别人改过 → 自动刷新」补上。
     * 原来这 60ms 的补刷只挂在 app.js 自己的 focusout 上，可是**焦点的转移被
     * 独立功能拦下来处理**之后（直播屏是捕获阶段收走 focusout）顺序就不一定了，
     * 干脆让改完数据的那个功能自己叫一次，稳。
     */
    refreshIfStale: function () {
      if (stale) {
        tryAutoRefresh();
      }
    },
  };

  bind();
  $("scope").value = state.scope;
  applyScope(); // 搜索行右侧按当前 scope 摆一次（默认「全部」= 文字框）
  applyNewKind(state.newKind); // ===== 套装（可整体移除）===== 新建页按当前类型摆一次（默认普通）
  // 实时推送在读完第一遍之后再连：先让页面有数据可看，连不上也不耽误用
  connectEvents();
  pushLog("⏳读取商品…");
  invoke("loadAll").catch(function () {
    $("content").innerHTML =
      '<p class="muted">读不到商品。检查：服务是否在跑、地址里的 token 对不对、服务端有没有配 --image-dir。</p>';
  });
})();
