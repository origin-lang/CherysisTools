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

  var state = {
    view: "plan", // plan = 排品表（live.js 的地盘） / order = 点单排款（本文件的地盘）
    orders: [], // [{code, seq, done, created_at}]（seq 先填先排）
    clearArmed: false, // 清空按钮的「再点一次」状态
    clearTimer: null,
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
    var addbar = document.querySelector("#screen-live .lv-addbar");
    var orderView = $("loView");
    if (groups) {
      groups.hidden = !plan;
    }
    if (sub) {
      sub.hidden = !plan;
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
    // 切到点单这边才画列表（在排品那边收到的广播只记数据不画，见 applyOrders）
    if (!plan) {
      disarmClear();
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
      "</span></span>" +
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
    var b = $("loClearBtn");
    if (!el) {
      return;
    }
    var n = state.orders.length;
    if (!n) {
      el.textContent = "还没有点单，输个编号加进去";
      if (b && !state.clearArmed) {
        b.hidden = true;
      }
      return;
    }
    var todo = 0;
    for (var i = 0; i < n; i++) {
      if (!state.orders[i].done) {
        todo++;
      }
    }
    el.textContent = "共 " + n + " 款 · 待讲 " + todo;
    // 有单子才露「清空点单」（没单子时它没有意义）；正在等第二下确认时不抢状态
    if (b && !state.clearArmed) {
      b.hidden = false;
    }
  }

  /** liveState 广播进来（orders 搭车）。在排品那边只记数据，切过来才画 */
  function applyOrders(m) {
    state.orders = Array.isArray(m && m.orders) ? m.orders : [];
    if (state.view !== "order") {
      return;
    }
    renderOrders();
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

  // ---------- 清空（要点两次） ----------
  function disarmClear() {
    state.clearArmed = false;
    if (state.clearTimer) {
      clearTimeout(state.clearTimer);
      state.clearTimer = null;
    }
    var b = $("loClearBtn");
    if (b) {
      b.classList.remove("armed");
      b.textContent = "清空点单";
      // 没单子时连入口都不该在（清空后广播回来也会再走一遍 paintMeta）
      b.hidden = state.orders.length === 0;
    }
  }

  function armClear() {
    state.clearArmed = true;
    var b = $("loClearBtn");
    if (b) {
      b.hidden = false;
      b.classList.add("armed");
      b.textContent = "再点一次，确认清空";
    }
    // 3 秒不点第二下就自己撤（别让"确认"一直红着等人）
    if (state.clearTimer) {
      clearTimeout(state.clearTimer);
    }
    state.clearTimer = setTimeout(disarmClear, 3000);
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
          add();
          inp.blur(); // 收键盘，别让整屏被顶着上下跳
        }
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

    var clearBtn = $("loClearBtn");
    if (clearBtn) {
      clearBtn.onclick = function () {
        if (!state.clearArmed) {
          armClear();
          return;
        }
        disarmClear();
        API.invoke("clearLiveOrders").catch(function (err) {
          API.toast("没清掉：" + ((err && err.message) || err), true);
        });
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
      // 有加上的就清输入框；全失败就留着让他改（别把刚打的编号也吃了）
      if (got) {
        var box = $("loInput");
        if (box) {
          box.value = "";
        }
      }
    });

    // 单条加入的回执：新页面已经全走批量那条，这里留着是给**还没刷新的旧页面**兜底
    API.on("liveOrderResult", function (m) {
      if (m && m.ok) {
        var box = $("loInput");
        if (box) {
          box.value = "";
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
