// 手机版「点单排款」—— **独立功能文件**，2026-11-16。
//
// 挂在直播屏（#screen-live）里、跟排品表切着看的第二个视图：
// 骨架是 index.html 里的 #loSeg（页签）+ #loView（点单），样式在 liveorder.css。
// live.js 完全不动 —— 两个文件互不搭话，只共享排品那张库表的口径。
// 想整体摘掉：删本文件 + liveorder.css + index.html 那块骨架 + 两行引入，app.js 不用动。
//
// 口径（老板 2026-11-16 原话，经 AskUserQuestion 确认两处）：
//   · 输编号加入（如 A351），**先填先排**（seq 递增，按它从小到大排）
//   · 相同的不再加入，但**提示「已在点单里」**；库里没有的编号**提示不加入**
//   · 过完一个**点卡片置灰**；⚠️ 置灰**可反悔**（再点一下还原），不是删除 —— 删除走 ✕
//   · 卡片 = 左边图片、右边编号名称，「像小卡片一样」
//   · 存储：**存库**（live_order 表），全设备同步（老板选的「存库」档）
//
// ⭐ 数据**搭 liveState 广播的车**：后端 postLiveState 现在带 orders，本文件只监听
//    "liveState"，不发自己的读请求 —— live.js 每次进屏本来就会 load() 一遍，白拿。
//    「这一笔加没加上、为什么没加上」另有一条 liveOrderResult 回点按钮的那一端（toRequester）。
//
// ⚠️⚠️ **绝不整块重绘**（直播屏血教训，2026-10-18「每改一格感觉全刷新」）：
//    renderOrders 走 reconcile —— 已有的卡片按 data-code 找回来只改状态/名字，
//    换序用 appendChild **挪节点**（不重建，img 不会重新请求），多的才删、缺的才补。

(function () {
  "use strict";

  // 主页面（app.js）结尾那条缝。拿不到说明脚本顺序不对（本文件必须排在 app.js 之后）
  var API = window.Cherysis;
  if (!API) {
    return;
  }
  var $ = API.$;
  var esc = API.esc;

  /**
   * 编号归一。⚠️⚠️ **口径出处 ＝ `src/tools/shopTool/pricing.ts` 的 `canonicalCode()`**，别自己发明。
   * 这里是第三份抄本（live.js / purchase.js 各有一份），改这里**必须同步**那两处 ——
   * 自检里有拿后端编译产物逐例比对的断言钉着。
   */
  function canonicalCode(raw) {
    var s = String(raw === undefined || raw === null ? "" : raw).trim();
    var m = s.match(/^([A-Za-z])(\d{1,4})$/);
    var prefix = "A";
    var digits;
    if (m) {
      prefix = m[1].toUpperCase();
      digits = m[2];
    } else {
      m = s.match(/^(\d{1,4})$/);
      if (m) {
        prefix = "A";
        digits = m[1];
      } else {
        return null;
      }
    }
    var n = Number(digits);
    if (!Number.isInteger(n) || n < 1 || n > 9999) {
      return null;
    }
    return prefix + String(n).padStart(3, "0");
  }

  /** 进价/售价显示开关（⚙ 设置里切，2026-11-22 老板：「做成两个开关」不想绑死一个）：
      各存各的 localStorage 键，纯本机显示偏好，不进库不同步 */
  var COST_KEY = "lo_show_cost";
  var SALE_KEY = "lo_show_sale";

  var state = {
    view: "plan", // plan = 排品表（live.js 的地盘） / order = 点单排款（本文件的地盘）
    orders: [], // [{code, seq, done, qty, created_at}]（seq 先填先排）
    mode: "code", // 输入模式：code = 编号（现状）/ name = 名称搜索（2026-11-22）
    showCost: localStorage.getItem(COST_KEY) === "1", // 点单卡片显示进价（默认关）
    showSale: localStorage.getItem(SALE_KEY) === "1", // 点单卡片显示售价（默认关）
  };

  /** 按编号找单子里那一笔 */
  function orderOf(code) {
    for (var i = 0; i < state.orders.length; i++) {
      if (state.orders[i].code === code) {
        return state.orders[i];
      }
    }
    return null;
  }

  // ---------- 视图切换 ----------
  /**
   * 切「排品表 / 点单排款」。⭐ 只切 hidden，不碰 live.js 的任何状态；
   * 排品那一侧要藏的三个（组 / 顶提示 / 加组底栏）都有自己写了 display 的，
   * [hidden] 必须配 CSS（liveorder.css 末尾那段），不然藏不住。
   */
  function setView(v) {
    state.view = v;
    var plan = v === "plan";
    var groups = $("liveGroups");
    var sub = document.querySelector("#screen-live .lv-sub");
    // 2026-12-03：编号怎么标只在排品表出现，点单排款藏掉
    var labelBox = $("liveLabelBox");
    // 2026-11-25 晚：底栏撤了，排品视图那颗「加一组」变成右下角悬浮圆钮（.lv-fab），
    // 切到点单视图也得一起藏（不然它浮在点单列表上，点一下就凭空多一组）
    var addbar = document.querySelector("#screen-live .lv-fab");
    var orderView = $("loView");
    // ⚙ 状态色按视图区分：点单视图菜单关着=灰、开着=绿（2026-12-03 老板要的状态反馈）。
    // 切视图先清掉「开」态，免得从点单切回排品时 ⚙ 还留着绿。
    var loSeg = $("loSeg");
    if (loSeg) {
      loSeg.classList.toggle("view-order", !plan);
    }
    var cfgBtn0 = $("liveCfgBtn");
    if (cfgBtn0) {
      cfgBtn0.classList.remove("cfg-on");
    }
    // ⚙ 现在两个视图都常驻（老板 2026-11-17 晚定的）：
    //   排品表那边 = live.js 装的「生成设置」弹层；点单这边 = 清空所有点单（见 bind 里的分发）。
    //   之前点单视图把它藏起来的做法撤了（老板：点单也要有个设置按钮，别把清空放列表尾巴）。
    if (groups) {
      groups.hidden = !plan;
    }
    if (sub) {
      sub.hidden = !plan;
    }
    if (labelBox) {
      labelBox.hidden = !plan;
    }
    if (addbar) {
      addbar.hidden = !plan;
    }
    // ⚠️⚠️ 注意这里跟上面三个是**反的**：排品那边是「!plan 才藏」，点单视图是「plan 才藏」。
    //    2026-11-16 第一版写成了 `!plan`（跟上面抄齐了），结果点了页签页签会变绿、
    //    下面的输入框却永远 display:none —— 老板当场报「有点单排款，但是没输入点单的键入」。
    if (orderView) {
      orderView.hidden = plan;
    }
    var segPlan = $("loSegPlan");
    var segOrder = $("loSegOrder");
    if (segPlan) {
      segPlan.classList.toggle("on", plan);
    }
    if (segOrder) {
      segOrder.classList.toggle("on", !plan);
    }
    // 「再点一次确认」的口径撤了（2026-11-17 晚老板：「都已经点到这边按钮，还叫我点两下」）——
    // 改成跟排品表「清空所有格子」同款：点一下弹一次确认框，确认才清。
    if (!plan) {
      renderOrders();
    }
  }

  // ---------- 画 ----------
  /** 一张卡片的 HTML。⚠️ 图片是纯展示，点整卡 = 置灰/还原，✕ 才是移出 */
  function cardHtml(o) {
    var p = API.findProductByCode(o.code);
    var name = p && p.name ? p.name : "库里没有这个编号了";
    return (
      '<div class="lo-card" data-code="' +
      esc(o.code) +
      '">' +
      '<img class="lo-img" src="' +
      esc(API.imgUrl(o.code)) +
      '" alt="" loading="lazy" />' +
      '<span class="lo-info"><span class="lo-code">' +
      esc(o.code) +
      '</span><span class="lo-name">' +
      esc(name) +
      "</span>" +
      (state.showCost || state.showSale ? pricesHtml(o.code) : "") +
      "</span>" +
      qtyHtml(o) +
      '<span class="lo-x" data-x="' +
      esc(o.code) +
      '" title="移出">✕</span>' +
      "</div>"
    );
  }

  /** 累计次数徽标：点过 1 次以上就是默认，画出来全是噪音；**置灰后 qty=0 也不显示** */
  function qtyHtml(o) {
    var n = Number(o.qty) || 0;
    if (n <= 1) {
      return "";
    }
    return '<span class="lo-qty">×' + n + "</span>";
  }

  /**
   * 卡片上的价格行（⚙ 设置里开了才显示，2026-11-22）：进/售**各受各的开关管**——
   * 只开进价就只出「进 ¥45.00」，两个都开才出「进 ¥45.00 · 售 ¥89.00」。
   * money 自带 ¥，前面别再拼；库里没价（套装/空值）或对应开关没开，那一段就不显示。
   */
  function pricesHtml(code) {
    var p = API.findProductByCode(code);
    if (!p) {
      return "";
    }
    var parts = [];
    if (
      state.showCost &&
      p.cost_price !== undefined &&
      p.cost_price !== null &&
      p.cost_price !== ""
    ) {
      parts.push("进 " + esc(API.money(p.cost_price)));
    }
    if (
      state.showSale &&
      p.sale_price !== undefined &&
      p.sale_price !== null &&
      p.sale_price !== ""
    ) {
      parts.push("售 " + esc(API.money(p.sale_price)));
    }
    return parts.length
      ? '<span class="lo-prices">' + parts.join(" · ") + "</span>"
      : "";
  }

  /**
   * 开关切换后，已有卡片**就地**补/摘价格行 —— 不整列重绘（重绘 = 所有 <img>
   * 重新请求 = 整列闪，直播屏的血教训，renderOrders 的注释里钉着同一条）。
   */
  function paintPrices() {
    var list = $("loList");
    if (!list) {
      return;
    }
    var cards = list.querySelectorAll(".lo-card");
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      var info = card.querySelector(".lo-info");
      if (!info) {
        continue;
      }
      var old = card.querySelector(".lo-prices");
      var html =
        state.showCost || state.showSale
          ? pricesHtml(card.getAttribute("data-code") || "")
          : "";
      if (!html) {
        if (old) {
          old.parentNode.removeChild(old);
        }
        continue;
      }
      if (old) {
        old.outerHTML = html; // 价格行上没挂监听器，outerHTML 换节点安全
      } else {
        info.insertAdjacentHTML("beforeend", html);
      }
    }
  }

  /** ⚙ 设置里开关行的指示胶囊：跟着开关摆「开/关」和颜色 */
  function paintCfgState(stateElId, on) {
    var st = $(stateElId);
    if (st) {
      st.textContent = on ? "开" : "关";
      st.classList.toggle("on", on);
    }
  }

  /** 已存在卡片上的徽标就地更新（不重建节点 —— 重建会让封面图重新请求） */
  function paintQty(card, o) {
    var n = Number(o.qty) || 0;
    var badge = card.querySelector(".lo-qty");
    if (n <= 1) {
      if (badge) {
        badge.parentNode.removeChild(badge);
      }
      return;
    }
    if (!badge) {
      var wrap = document.createElement("div");
      wrap.innerHTML = qtyHtml(o);
      badge = wrap.firstElementChild;
      // 插在 ✕ 前面（跟 cardHtml 里的顺序一致）
      var x = card.querySelector(".lo-x");
      card.insertBefore(badge, x || null);
      return;
    }
    badge.textContent = "×" + n;
  }

  /**
   * reconcile 式更新：**不整块重绘**（重绘 = 所有 <img> 重新请求 = 整列闪，直播屏栽过）。
   * 先按 seq 顺序走一遍：已有卡片只改状态/名字 + appendChild 挪位（挪节点不重请求），
   * 缺的补、多的删，最后刷一下计数行。
   */
  function renderOrders() {
    var list = $("loList");
    if (!list) {
      return;
    }
    for (var i = 0; i < state.orders.length; i++) {
      var o = state.orders[i];
      var card = list.querySelector('.lo-card[data-code="' + o.code + '"]');
      if (!card) {
        var wrap = document.createElement("div");
        wrap.innerHTML = cardHtml(o);
        card = wrap.firstElementChild;
      }
      // 名字可能变了（改过商品名）→ 每次都刷；done 只切 class
      var nameEl = card.querySelector(".lo-name");
      if (nameEl) {
        var p = API.findProductByCode(o.code);
        nameEl.textContent = p && p.name ? p.name : "库里没有这个编号了";
      }
      card.classList.toggle("done", !!o.done);
      paintQty(card, o); // 累计次数（同一编号被点几次）——
      list.appendChild(card); // 已存在的就是挪位（保序），不会重新加载图片
    }
    // 单子里已经没有的（别的设备移出 / 清空广播过来）→ 摘掉
    var all = list.querySelectorAll(".lo-card");
    for (var j = 0; j < all.length; j++) {
      if (!orderOf(all[j].getAttribute("data-code"))) {
        all[j].parentNode.removeChild(all[j]);
      }
    }
    paintMeta();
  }

  /** 计数行：共 M 款 · 待讲 N；一张都没有时给一句空态话（不留一片白） */
  function paintMeta() {
    var el = $("loMeta");
    if (!el) {
      return;
    }
    var n = state.orders.length;
    if (!n) {
      el.textContent = "还没有点单，输个编号加进去";
      return;
    }
    var todo = 0;
    for (var i = 0; i < n; i++) {
      if (!state.orders[i].done) {
        todo++;
      }
    }
    el.textContent = "共 " + n + " 款 · 待讲 " + todo;
  }

  /** liveState 广播进来（orders 搭车）。在排品那边只记数据，切过来才画 */
  function applyOrders(m) {
    state.orders = Array.isArray(m && m.orders) ? m.orders : [];
    paintStale(m && m.planUpdated);
    if (state.view !== "order") {
      return;
    }
    renderOrders();
  }

  /**
   * 排品「最近更新日期」**常驻显示**（2026-11-19 改：老板「排品日期是今天也可以显示」）——
   * 有时间戳就挂一行，客户任何时候都知道这单是新是旧：今天 → 「今天排的单」（灰调），
   * 非今天 → 「这是 M月D日 排的单」（琥珀，沿用旧提醒色）。没排过/时间戳无效才藏。
   * 后端在 settings 表盖 livePlanUpdated（ISO），搭 liveState 进来；这里只比**日期**（老板：不用时间点）。
   */
  function paintStale(iso) {
    var el = $("liveStale");
    if (!el) {
      return;
    }
    var s = String(iso || "");
    var d = new Date(s);
    var label = "";
    var today = false;
    if (s && !isNaN(d.getTime())) {
      var now = new Date();
      today =
        d.getFullYear() === now.getFullYear() &&
        d.getMonth() === now.getMonth() &&
        d.getDate() === now.getDate();
      label = today
        ? "今天排的单"
        : "这是 " + (d.getMonth() + 1) + "月" + d.getDate() + "日 排的单";
    }
    el.textContent = label;
    el.classList.toggle("today", today);
    el.hidden = !label;
  }

  // ---------- 加 ----------
  /**
   * 加入（2026-11-16 下午老板：「允许连续键入，以空格为标记，如 351 353  354 允许多个空格」）。
   * 按空白拆开一次提交：一次事务、一次广播 —— 逐个发的话点 5 个编号就是 5 条 liveState，
   * 手机上整列会刷 5 遍（直播屏的血教训）。
   * ⚠️ \s 已经含全角空格和 Tab，别只按半角 " " 拆（手机输入法会吐全角）。
   */
  function add() {
    var inp = $("loInput");
    var raw = inp ? String(inp.value || "") : "";
    var parts = raw.split(/\s+/).filter(function (s) {
      return !!s;
    });
    if (!parts.length) {
      API.toast("先输个编号", true);
      return;
    }
    // 前端先粗筛一道：一眼就不是编号的当场拦掉（后端还会再归一一次）
    var good = [];
    var bad = [];
    for (var i = 0; i < parts.length; i++) {
      if (canonicalCode(parts[i])) {
        good.push(parts[i]);
      } else {
        bad.push(parts[i]);
      }
    }
    if (!good.length) {
      API.toast("编号格式不对：" + bad.join(" "), true);
      return;
    }
    API.invoke("addLiveOrders", { codes: good }).catch(function (err) {
      API.toast("没加进去：" + ((err && err.message) || err), true);
    });
    // 这批里混了格式不对的：先吱一声（剩下的照样提交）
    if (bad.length) {
      API.toast("这几个没看懂：" + bad.join(" "), true);
    }
  }

  // ---------- 编号/名称双模式（2026-11-22） ----------
  /**
   * 老板拍板：一个框**不混着猜**——「要么编号要么名称」。两档切开：
   * code = 编号（现状全保留：空格连输、一次批量提交）；name = 只搜名称，
   * 实时联想，点卡片**逐个**加入（走同一条 addLiveOrders，重复点 = 累计）。
   * 切模式清输入框：两边的输入语义不同，残留只会造成「编号被当搜索词」的怪状态。
   */
  function setMode(m) {
    if (state.mode === m) {
      return;
    }
    state.mode = m;
    var code = m === "code";
    var inp = $("loInput");
    var addBtn = $("loAddBtn");
    var sug = $("loSug");
    var bCode = $("loModeCode");
    var bName = $("loModeName");
    if (bCode) {
      bCode.classList.toggle("on", code);
    }
    if (bName) {
      bName.classList.toggle("on", !code);
    }
    // 名称模式没有「加入」键可点：点卡片就是加，点了就生效
    if (addBtn) {
      addBtn.hidden = !code;
    }
    if (inp) {
      inp.value = "";
      refreshClear(); // 换模式清了框，✕ 也得跟着藏
      inp.placeholder = code
        ? "输编号，空格可连输：A351 A353"
        : "搜名称，点卡片加入";
      // autocapitalize=characters 是给编号归一用的；搜中文名不需要，摘掉免得捣乱
      if (code) {
        inp.setAttribute("autocapitalize", "characters");
      } else {
        inp.removeAttribute("autocapitalize");
      }
    }
    if (sug) {
      sug.hidden = true;
      sug.innerHTML = "";
    }
  }

  /**
   * 名称搜索（名称模式用，2026-11-22 老板定稿：**只搜名称**，不捎带编号——
   * 「我搜了名称就是只能搜名称啊，编号只归编号模式管」）。不区分大小写。
   * 全量商品本地就有（API.allProducts），纯前端过滤、一趟循环、不发请求。
   * 联想层只露前 20 条——再多就要滚很久，直播时没人翻得过来。
   */
  function sugFilter(kw) {
    var s = String(kw === undefined || kw === null ? "" : kw).trim().toUpperCase();
    if (!s) {
      return [];
    }
    var all = API.allProducts ? API.allProducts() : [];
    var out = [];
    for (var i = 0; i < all.length; i++) {
      if (String(all[i].name || "").toUpperCase().indexOf(s) !== -1) {
        out.push(all[i]);
      }
    }
    return out.slice(0, 20);
  }

  /** 一张联想卡片的 HTML（2026-11-22 按老板要求改成舒展的「表格行」：
      图 | 编号+名称+价格行 | 已在点单徽标，行高跟点单卡一个级别。
      ⚠️ 价格排版老板二轮拍板：**跟点单卡片一模一样**——一行绿色「进 ¥26 · 售 ¥36」
      摆在名称下面，不是右侧竖排（「排版丑死了…顶格了」）。
      ⚠️ 图片是纯展示；点整卡 = 加入（数据走 data-code） */
  function sugHtml(p) {
    var o = orderOf(p.code);
    var qty = Number(o && o.qty) || 0;
    var badge = o
      ? '<span class="lo-sugbadge">' +
        (qty > 1 ? "已在点单 ×" + qty : "已在点单") +
        "</span>"
      : "";
    var prices = [];
    if (p.cost_price !== undefined && p.cost_price !== null && p.cost_price !== "") {
      prices.push("进 " + API.money(p.cost_price));
    }
    if (p.sale_price !== undefined && p.sale_price !== null && p.sale_price !== "") {
      prices.push("售 " + API.money(p.sale_price));
    }
    return (
      '<button class="lo-sugitem" type="button" data-code="' +
      esc(p.code) +
      '">' +
      '<img class="lo-img" src="' +
      esc(API.imgUrl(p.code)) +
      '" alt="" loading="lazy" />' +
      '<span class="lo-info"><span class="lo-code">' +
      esc(p.code) +
      '</span><span class="lo-name">' +
      esc(p.name || "") +
      "</span>" +
      (prices.length
        ? '<span class="lo-sugprices">' + esc(prices.join(" · ")) + "</span>"
        : "") +
      "</span>" +
      '<span class="lo-right">' +
      badge +
      "</span>" +
      "</button>"
    );
  }

  /** 输入框打字 → 刷联想层。空词收层；没搜到也要给一句人话，别装死 */
  function refreshSug() {
    var inp = $("loInput");
    var sug = $("loSug");
    if (!inp || !sug || state.mode !== "name") {
      return;
    }
    var kw = String(inp.value || "");
    if (!kw.trim()) {
      sug.hidden = true;
      sug.innerHTML = "";
      return;
    }
    var list = sugFilter(kw);
    sug.innerHTML = list.length
      ? list.map(sugHtml).join("")
      : '<p class="lo-sugempty">没搜到，换个词试试</p>';
    sug.hidden = false;
  }

  /**
   * 一键清空 ✕（2026-11-22 老板要的）：有字才露，点了清空、键盘不收——
   * 搜名字经常打一半重打，一个字一个字退格太磨人。两个模式共用这颗钮。
   */
  function refreshClear() {
    var inp = $("loInput");
    var clearBtn = $("loClear");
    if (!inp || !clearBtn) {
      return;
    }
    clearBtn.hidden = !String(inp.value || "");
  }

  function clearInput() {
    var inp = $("loInput");
    if (!inp) {
      return;
    }
    inp.value = "";
    refreshClear();
    refreshSug(); // 名称模式下顺手把联想层收了（空词它会自己藏）
    inp.focus(); // 键盘不收，接着打
  }

  // ---------- 设置菜单（⚙ 点单视图开的那个；2026-12-03 老板：也改成右上角下拉，
  //             跟排品表 #liveMenu 同款；清空由他自己点，以后还可能加功能）----------
  function openCfg() {
    var b = $("loCfg");
    if (b) {
      // 两个菜单互斥：开点单菜单时把排品表的收掉（同一个 ⚙，别同时冒两个）
      var planMenu = $("liveMenu");
      if (planMenu) {
        planMenu.hidden = true;
      }
      b.hidden = false;
    }
    // ⚙ 点开后变绿（状态反馈）
    var cfgBtn = $("liveCfgBtn");
    if (cfgBtn) {
      cfgBtn.classList.add("cfg-on");
    }
  }

  /** 关菜单：没有灰蒙层了，点菜单外面（或 ⚙）就收 */
  function closeCfg() {
    var b = $("loCfg");
    if (b) {
      b.hidden = true;
    }
    // ⚙ 恢复灰色
    var cfgBtn = $("liveCfgBtn");
    if (cfgBtn) {
      cfgBtn.classList.remove("cfg-on");
    }
  }

  // ---------- 接线 ----------
  function bind() {
    var segPlan = $("loSegPlan");
    var segOrder = $("loSegOrder");
    if (segPlan) {
      segPlan.onclick = function () {
        setView("plan");
      };
    }
    if (segOrder) {
      segOrder.onclick = function () {
        setView("order");
      };
    }

    var addBtn = $("loAddBtn");
    if (addBtn) {
      addBtn.onclick = add;
    }
    var inp = $("loInput");
    if (inp) {
      inp.addEventListener("keydown", function (e) {
        if (e.key === "Enter") {
          e.preventDefault();
          if (state.mode === "name") {
            // 名称模式回车不提交（防误触把搜索词当编号）：加东西只认点卡片
            inp.blur(); // 收键盘，别让整屏被顶着上下跳
            return;
          }
          add();
          inp.blur(); // 收键盘，别让整屏被顶着上下跳
        }
      });
      // 名称模式：打字实时刷联想层；✕（一键清空）两个模式都跟着有没有字走
      inp.addEventListener("input", function () {
        refreshClear();
        refreshSug();
      });
    }

    // 一键清空 ✕：点了清空、键盘不收（focus 回输入框），接着打
    var clearBtn = $("loClear");
    if (clearBtn) {
      clearBtn.onclick = clearInput;
    }

    // 编号/名称双模式切换（2026-11-22）
    var bCode = $("loModeCode");
    var bName = $("loModeName");
    if (bCode) {
      bCode.onclick = function () {
        setMode("code");
      };
    }
    if (bName) {
      bName.onclick = function () {
        setMode("name");
      };
    }

    // 联想卡片：点 = 立即单独加入。走 addLiveOrders 同一条路：
    // 重复点 = 累计（跟输编号重复加同口径），提示由 liveOrderBulkResult 统一说。
    // 输入框不动——搜索词留着，还能接着改、接着点下一张。
    var sug = $("loSug");
    if (sug) {
      sug.addEventListener("click", function (e) {
        var item = e.target.closest(".lo-sugitem");
        if (!item) {
          return;
        }
        var code = item.getAttribute("data-code");
        if (!code) {
          return;
        }
        API.invoke("addLiveOrders", { codes: [code] }).catch(function (err) {
          API.toast("没加进去：" + ((err && err.message) || err), true);
        });
      });
    }

    // 卡片列表：整卡点击 = 置灰/还原（可反悔），✕ = 移出（要 stopPropagation）
    var list = $("loList");
    if (list) {
      list.addEventListener("click", function (e) {
        var x = e.target.closest(".lo-x");
        if (x) {
          e.stopPropagation();
          API.invoke("delLiveOrder", { code: x.getAttribute("data-x") }).catch(function (err) {
            API.toast("没移出：" + ((err && err.message) || err), true);
          });
          return;
        }
        var card = e.target.closest(".lo-card");
        if (card) {
          var code = card.getAttribute("data-code");
          var o = orderOf(code);
          API.invoke("setLiveOrderDone", { code: code, done: !(o && o.done) }).catch(function (err) {
            API.toast("没改成：" + ((err && err.message) || err), true);
          });
        }
      });
    }

    // ---- 顶栏 ⚙ 按视图分发（2026-11-17 老板定的）----
    // live.js 在自己 bind 时给 ⚙ 装了右上角菜单开/关（脚本排在前面，先绑）。
    // 这里把那个处理器存下来，换成：点单视图 = 开设置子页面（里面他自己点清空）；
    // 排品表 = 照旧开右上角菜单。
    var cfgBtn = $("liveCfgBtn");
    if (cfgBtn) {
      var planCfg = cfgBtn.onclick; // live.js 装的原处理器（排品表的右上角菜单开/关）
      cfgBtn.onclick = function () {
        if (state.view === "order") {
          // 点单视图：⚙ 是 toggle —— 关着就开、开着就再点关（2026-12-03 老板要的状态反馈）
          var menu = $("loCfg");
          if (menu && !menu.hidden) {
            closeCfg();
          } else {
            openCfg();
          }
          return;
        }
        if (planCfg) {
          planCfg.call(cfgBtn);
        }
      };
    }

    // 设置菜单：清空 = 点一下弹**一次确认框**（跟排品表「清空所有格子」同款，
    // 老板 11-17 晚：「都已经点到这边按钮，还叫我点两下，没有必要」）；
    // 关闭 = 点菜单外面（2026-12-03 改右上角下拉后没有灰蒙层了）。
    var cfgClear = $("loCfgClear");
    if (cfgClear) {
      cfgClear.onclick = function () {
        if (!state.orders.length) {
          API.toast("点单本来就是空的");
          return;
        }
        if (!window.confirm("清空所有点单？（排品表、商品本身不动）")) {
          return;
        }
        API.invoke("clearLiveOrders").catch(function (err) {
          API.toast("没清掉：" + ((err && err.message) || err), true);
        });
      };
    }
    // 点菜单外面收起（absolute 下拉、没有灰蒙层；跟 live.js 的 #liveMenu 同款口径）
    document.addEventListener("click", function (e) {
      var m = $("loCfg");
      if (!m || m.hidden) {
        return;
      }
      var t = e.target;
      if (t && t.closest && (t.closest("#loCfg") || t.closest("#liveCfgBtn"))) {
        return;
      }
      m.hidden = true;
    });

    // 进价/售价两个独立开关（2026-11-22 老板：「不想做一个开关」）：点一下切，
    // 指示胶囊跟着翻，已有卡片就地补/摘价格行（两行合在一个 .lo-prices 里，谁开着显示谁）
    var cfgCost = $("loCfgCost");
    if (cfgCost) {
      paintCfgState("loCfgCostState", state.showCost); // 初次摆一次（记住上次的选择）
      cfgCost.onclick = function () {
        state.showCost = !state.showCost;
        localStorage.setItem(COST_KEY, state.showCost ? "1" : "0");
        paintCfgState("loCfgCostState", state.showCost);
        paintPrices();
      };
    }
    var cfgSale = $("loCfgSale");
    if (cfgSale) {
      paintCfgState("loCfgSaleState", state.showSale);
      cfgSale.onclick = function () {
        state.showSale = !state.showSale;
        localStorage.setItem(SALE_KEY, state.showSale ? "1" : "0");
        paintCfgState("loCfgSaleState", state.showSale);
        paintPrices();
      };
    }

    // 批量加入的汇总回执（空格连输多个编号）：**一条说清**，别一个个弹
    API.on("liveOrderBulkResult", function (m) {
      if (!m) {
        return;
      }
      var added = Array.isArray(m.added) ? m.added : [];
      var bumped = Array.isArray(m.bumped) ? m.bumped : [];
      // 已置灰的品又被点到 → 后端会激活它（取消置灰、计数从 1 起），单独说一句
      var activated = Array.isArray(m.activated) ? m.activated : [];
      var missing = Array.isArray(m.missing) ? m.missing : [];
      var bad = Array.isArray(m.bad) ? m.bad : [];
      var got = added.length + bumped.length + activated.length;
      var msgs = [];
      if (got) {
        msgs.push("已加 " + got + " 个");
      }
      if (activated.length) {
        msgs.push("重新开始：" + activated.join(" "));
      }
      if (bumped.length) {
        // 累计的单独点名一句：老板要"知道急迫性"，加完得看见数字变了
        var b0 = bumped[0];
        msgs.push(b0.code + " 已加到 " + b0.qty + " 次" + (bumped.length > 1 ? " 等" : ""));
      }
      if (missing.length) {
        msgs.push("库里没有：" + missing.join(" "));
      }
      if (bad.length) {
        msgs.push("格式不对：" + bad.join(" "));
      }
      API.toast(msgs.join("；") || "没加上", !got || !!(missing.length || bad.length));
      // 有加上的就清输入框；全失败就留着让他改（别把刚打的编号也吃了）。
      // ⚠️ 只清编号模式：名称模式输入框里是搜索词，加了还要接着搜/接着点
      if (got && state.mode === "code") {
        var box = $("loInput");
        if (box) {
          box.value = "";
          refreshClear();
        }
      }
    });

    // 单条加入的回执：新页面已经全走批量那条，这里留着是给**还没刷新的旧页面**兜底
    API.on("liveOrderResult", function (m) {
      if (m && m.ok) {
        if (state.mode === "code") {
          var box2 = $("loInput");
          if (box2) {
            box2.value = "";
            refreshClear();
          }
        }
        // 同一编号再点一次 = 累计（老板要的"急迫性"）：明确说现在累计到几次
        if (m.reactivated) {
          // 已置灰的又被点 → 后端已把他激活，计数从 1 重新算
          API.toast(m.code + " 重新开始了（计数从 1 起）");
        } else if (m.bumped) {
          API.toast(m.code + " 已加到 " + m.qty + " 次");
        } else {
          API.toast("已加 " + m.code);
        }
        return;
      }
      var reason = m && m.reason;
      if (reason === "exists") {
        // 老后端（还没重启的那一版）会回这个 → 照旧提示，别掉成"格式不对"
        API.toast((m.code || "") + " 已在点单里", true);
      } else if (reason === "noproduct") {
        API.toast((m.code || "") + " 库里没有这个编号", true);
      } else {
        API.toast("编号格式不对：" + ((m && m.code) || ""), true);
      }
    });

    // 新单子走 liveState 广播（orders 搭车）。live.js 也监听同一条消息，各画各的
    API.on("liveState", function (m) {
      applyOrders(m);
    });
  }

  bind();
})();
