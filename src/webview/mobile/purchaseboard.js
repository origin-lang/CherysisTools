/**
 * ===== 进货板：「补货 · 进货」新首页（2026-11-29 一期，老板逐条拍板） =====
 *
 * 进货屏默认进来是**板子**，不再是旧的进货单列表：
 *   页签「补货」= 持续缺货清单：把进货单里所有 kind=0 且没拿齐的行**跨单聚合**（按编号），
 *                「＋记拿」对着清单记这次拿几件（输件数 → 确认金额 → 落账），
 *                按最早的单优先分配，拿够自动置 done=1 退场；昨天没完成的今天接着挂。
 *   页签「进货」= 未建档新品卡片（现场记的 kind=1 行）：拍照 + 名称 + 进价 + 件数，
 *                **不按日期存、一直挂着**；「建档 ›」跳新建页预填（编号取 A 段空号），
 *                建成后这行写上编号、置 done，卡片挪进底部「已建档」折叠区；也能人为删除。
 *
 * 旧的东西**一行没删**：
 *   · 旧页签（进货单 / 补货跟踪）藏掉（purchaseboard.css 两条 display:none）；
 *   · 「进货单」整块（含月历 + 历史账）从右上角「日历 ›」进，顶部有一条返回；
 *   · 「补货跟踪」（快递缺件，restock.js）从「缺件 ›」进；
 *   · purchase.js / restock.js 逻辑没动，回包照常各画各的。
 *
 * 数据流（零后端改动）：purchaseList → purchaseState 回包（跟 purchase.js 并排听同一份）；
 * 写走 purchaseSaveOrder（整单替换，行 filter 空行）；照片走 receiveImageData 挂临时号
 * （_n 开头的文件夹名，跟 purchase.js 的认货照同一路）。
 * 建档入账也是零后端：API.newFromNote 进新建页预填 → createProduct 成功后回调
 * API.pbNoteDone 把行转正（写编号、置 done）→ purchaseSaveOrder 落账，照片顺手挪到新编号名下。
 */
(function () {
  "use strict";

  var API = window.Cherysis;
  var $ = API.$;
  var esc = API.esc;
  var num = API.num;

  var state = {
    orders: [], // purchaseState 的全量单子（跟 purchase.js 各存各的，互不搭话）
    loaded: false,
    mode: "board", // board=新板子 | orders=旧进货单(日历/历史账) | restock=旧快递缺件
    subtab: "restock", // 板子上的页签：restock=补货 | new=进货
    takeInline: null, // 行内「拿了几件」展开的那一行编号（一次只开一行）
    closeInline: null, // 行内「结案·实拿几件」展开的那一行编号（跟 takeInline 互斥）
    takeMap: {}, // 编号 → 聚合行（列表点击委托用）
    cardMap: {}, // 渲染序号 → { order, it }（卡片点击委托用）
    notePhotos: null, // 快速记 sheet 里待传的照片 { file, url }
    archEntry: null, // 建档 sheet 正在办的那条 { order, it }
    searchOpen: false, // 补货页搜索行是否展开（2026-11-29 老板拍的 A 档）
    searchQ: "", // 搜索词（编号或名称，边打边筛）
  };

  // ---------- 小工具 ----------
  function todayStr() {
    var d = new Date();
    var m = d.getMonth() + 1;
    var day = d.getDate();
    return d.getFullYear() + "-" + (m < 10 ? "0" + m : m) + "-" + (day < 10 ? "0" + day : day);
  }
  /** 认货照临时号：跟 purchase.js 同一个口径（_n 开头，就是个文件夹名） */
  function tempImgCode() {
    return "_n" + Date.now().toString(36);
  }
  function fmtY(v) {
    v = Number(v) || 0;
    return "¥" + Math.round(v * 100) / 100;
  }
  function byDateAsc(a, b) {
    return String(a.date || "").localeCompare(String(b.date || ""));
  }
  /** 存库行形（跟 purchase.js save() 同一套字段，不添不减） */
  function persistItem(it) {
    return {
      code: String(it.code || ""),
      need: num(it.need),
      got: num(it.got),
      done: Number(it.done) ? 1 : 0,
      note: String(it.note || ""),
      name: String(it.name || ""),
      price: num(it.price),
      img: String(it.img || ""),
      kind: Number(it.kind) ? 1 : 0,
    };
  }
  /** 整单保存。串行排队：快速记连续记几笔时，同一张新建单不会被建成两张
   *  （id 还是 0 的单在上一笔存完、拿到真实 id 之后再发下一笔）。 */
  var saveChain = Promise.resolve();
  function saveOrder(o) {
    saveChain = saveChain.then(function () {
      var payload = {
        id: num(o.id),
        date: o.date || todayStr(),
        note: o.note || "",
        items: (o.items || []).map(persistItem),
      };
      return API.invoke("purchaseSaveOrder", payload).then(function (j) {
        var saved = ((j && j.posts) || []).filter(function (m) {
          return m && m.type === "purchaseSaved";
        })[0];
        if (saved && !num(o.id) && num(saved.id)) {
          o.id = num(saved.id); // 新单拿到真实 id，之后就是改这张而不是再插一张
        }
      });
    });
    return saveChain;
  }
  /** 找今天那张单（任何一张都行），没有就现造一张挂进本地 */
  function findOrCreateToday() {
    for (var i = 0; i < state.orders.length; i++) {
      if (String(state.orders[i].date) === todayStr()) {
        return state.orders[i];
      }
    }
    var o = { id: 0, date: todayStr(), note: "", items: [] };
    state.orders.push(o);
    return o;
  }


  // ---------- 弹层开合（跟 qcSheet 同款 .sheetbg/.show） ----------
  function openSheet(id) {
    $(id).classList.add("show");
  }
  function closeSheet(id) {
    $(id).classList.remove("show");
  }

  // ---------- 聚合 ----------
  /** 持续缺货：跨单聚合 kind=0、没拿齐、有编号的行。refs 按单日期从早到晚排（记拿按它分配） */
  function aggRestock() {
    var by = {};
    (state.orders || []).slice().sort(byDateAsc).forEach(function (o) {
      (o.items || []).forEach(function (it) {
        if (Number(it.kind) || Number(it.done)) {
          return;
        }
        var code = String(it.code || "").trim();
        if (!code) {
          return;
        }
        var need = num(it.need);
        var got = num(it.got);
        if (need <= got) {
          return;
        }
        var g = by[code] || (by[code] = { code: code, need: 0, got: 0, date: String(o.date || ""), refs: [] });
        g.need += need;
        g.got += got;
        if (String(o.date || "") < g.date) {
          g.date = String(o.date || "");
        }
        g.refs.push({ order: o, it: it });
      });
    });
    return Object.keys(by)
      .map(function (k) {
        return by[k];
      })
      .sort(function (a, b) {
        return a.date === b.date ? a.code.localeCompare(b.code) : a.date.localeCompare(b.date);
      });
  }
  /** 已完成（保留区，2026-11-29 三轮老板：拿够就消失不舒服——挪进折叠区保留近 7 天）。
   *  kind=0 且 done 的行，按单日期分组（新的在前），核对闭环等老板拍板后再加。 */
  function aggDone() {
    var byDate = {};
    var today = todayStr();
    (state.orders || []).forEach(function (o) {
      var d = String(o.date || "");
      if (!d || d < today) {
        if (d && daysAgo(d) > 7) {
          return;
        }
        if (d > today) {
          return;
        }
      }
      (o.items || []).forEach(function (it) {
        if (Number(it.kind) || !Number(it.done)) {
          return;
        }
        var code = String(it.code || "").trim();
        if (!code) {
          return;
        }
        var g = byDate[d] || (byDate[d] = {});
        var r = g[code] || (g[code] = { code: code, got: 0, need: 0, date: d, closed: false });
        // 已完成区显示「实际拿到」：拿优先、需兜底（老数据可能只填了 need 没填 got）。
        // 超量行 need 保持原值，若按需优先会少显示多拿的那几件。
        r.got += num(it.got) || num(it.need);
        r.need += num(it.need);
        // done=2 = 老板 2026-12-01 定的「结案」：实拿不足也强行退场，剩余标「不补」。
        if (Number(it.done) === 2) {
          r.closed = true;
        }
      });
    });
    return Object.keys(byDate)
      .sort()
      .reverse()
      .map(function (d) {
        return {
          date: d,
          rows: Object.keys(byDate[d])
            .map(function (k) {
              return byDate[d][k];
            })
            .sort(function (a, b) {
              return a.code.localeCompare(b.code);
            }),
        };
      });
  }
  /** 这个日期是几天前（拿去跟 7 天窗口比） */
  function daysAgo(dateStr) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ""));
    if (!m) {
      return 999;
    }
    return Math.round((new Date(todayStr()) - new Date(dateStr)) / 86400000);
  }
  /** 未建档新品：所有 kind=1 且没转正的行（不分日期，一直挂着） */
  function aggNew() {
    var out = [];
    (state.orders || []).slice().sort(byDateAsc).forEach(function (o) {
      (o.items || []).forEach(function (it) {
        if (!Number(it.kind) || Number(it.done)) {
          return;
        }
        out.push({ order: o, it: it });
      });
    });
    return out;
  }
  /** 已建档（折叠区）：kind=1 且 done 的行，新的在前 */
  function aggArched() {
    var out = [];
    (state.orders || []).forEach(function (o) {
      (o.items || []).forEach(function (it) {
        if (Number(it.kind) && Number(it.done)) {
          out.push({ order: o, it: it });
        }
      });
    });
    out.sort(function (a, b) {
      return String(b.order.date || "").localeCompare(String(a.order.date || ""));
    });
    return out;
  }

  // ---------- 渲染 ----------
  /** 小图格：404 时 onerror 抹掉 img 露出「无图」（跟 purchase.js 同一招） */
  function thumbHtml(imgOrCode) {
    var src = String(imgOrCode || "").trim();
    if (!src) {
      return '<span class="pb-thumb"><span class="noph">无图</span></span>';
    }
    return (
      '<span class="pb-thumb"><span class="noph">无图</span><img src="' +
      esc(API.imgUrl(src, "", "thumb")) +
      '" alt="" loading="lazy" onerror="this.remove()" /></span>'
    );
  }
  /** 补货页搜索（A 档）：按编号或**库里名称**匹配，跟 purchase.js 的 rowMatches 同一口径。
   *  只筛补货清单的聚合行 aggRestock()，不碰底部「已完成」保留区。 */
  function rowMatches(g, kw) {
    if (!kw) {
      return true;
    }
    if (String(g.code || "").toLowerCase().indexOf(kw) >= 0) {
      return true;
    }
    var p = API.productByCode(g.code);
    return String(p && p.name ? p.name : "").toLowerCase().indexOf(kw) >= 0;
  }
  /** 搜索行露不露、放大镜染色、输入框对齐 state —— 只动这三样，不重画列表本身 */
  function applySearchRow() {
    var row = $("pbSearchRow");
    if (row) {
      row.hidden = !state.searchOpen;
    }
    var btn = $("pbSearchBtn");
    if (btn) {
      btn.classList.toggle("on", !!state.searchOpen);
      btn.setAttribute("aria-pressed", state.searchOpen ? "true" : "false");
    }
    var inp = $("pbSearch");
    if (inp && inp.value !== state.searchQ) {
      inp.value = state.searchQ;
    }
  }
  function rowLite(g) {
    var p = API.productByCode(g.code);
    // 结案行（done=2）：显示「需 X · 实拿 Y · 剩 Z 不补」，一眼看清当初记了多少、最后补了多少。
    // 正常拿齐行照旧「拿齐 N 件」。超量行 got>need 时剩余为 0，不写「不补」。
    var sub = g.closed
      ? "需 " +
        g.need +
        " · 实拿 " +
        g.got +
        (g.need > g.got ? " · 剩 <b>" + (g.need - g.got) + "</b> 不补" : " · 拿齐")
      : "拿齐 " + g.got + " 件";
    return (
      '<div class="pb-row">' +
      thumbHtml(g.code) +
      '<div class="pb-main"><span class="pb-code">' +
      esc(g.code) +
      "</span>" +
      '<span class="pb-name">' +
      esc(p ? p.name || "(没写名称)" : "无此编号") +
      "</span>" +
      '<span class="pb-sub">' +
      sub +
      "</span></div></div>"
    );
  }
  function renderRestock() {
    var box = $("pbRestockList");
    if (!box) {
      return;
    }
    var gs = aggRestock();
    // 搜索只筛补货清单这一段（已完成保留区在下面，不受影响）。kw 是小写词，空词＝不过滤。
    var kw = state.searchOpen ? String(state.searchQ || "").trim().toLowerCase() : "";
    if (kw) {
      gs = gs.filter(function (g) {
        return rowMatches(g, kw);
      });
    }
    state.takeMap = {};
    gs.forEach(function (g) {
      state.takeMap[g.code] = g;
    });
    var h = "";
    if (!gs.length) {
      h = kw
        ? '<p class="pb-empty">没有匹配的缺货号（试试编号或名称）</p>'
        : '<p class="pb-empty">暂时没有要补的 —— 缺货都在进货单里记着，拿够就自动退场。</p>';
    } else {
      h = gs
        .map(function (g) {
          var p = API.productByCode(g.code);
          // 行内框两态互斥：拿货（记下）与结案（实拿几件确认）。
          // 2026-12-01 老板拍板：不要左滑，＋到货 / 结案 两颗钮并排常显；去掉「改成」——
          // 结案框填的实拿数本身就是覆盖（改成），没必要单独一颗。
          var inline = "";
          if (state.takeInline === g.code) {
            inline =
              '<div class="pb-takeinline">' +
              '<span>这次拿了几件</span>' +
              '<input id="pbTkInlineNum" type="number" inputmode="numeric" min="1" step="1" placeholder="件数" />' +
              '<button class="pb-tkok" type="button" data-tkok="' +
              esc(g.code) +
              '">记下</button>' +
              '<button class="pb-tkcancel" type="button" data-tkcancel>取消</button>' +
              "</div>";
          } else if (state.closeInline === g.code) {
            inline =
              '<div class="pb-takeinline pb-clinline">' +
              '<span>实拿几件（0=不补）</span>' +
              '<input id="pbClInlineNum" type="number" inputmode="numeric" min="0" step="1" placeholder="件数" />' +
              '<button class="pb-clok" type="button" data-closeok="' +
              esc(g.code) +
              '">结案</button>' +
              '<button class="pb-clcancel" type="button" data-clcancel>取消</button>' +
              "</div>";
          }
          return (
            '<div class="pb-row">' +
            thumbHtml(g.code) +
            '<div class="pb-main"><span class="pb-code">' +
            esc(g.code) +
            "</span>" +
            '<span class="pb-name">' +
            esc(p ? p.name || "(没写名称)" : "无此编号") +
            "</span>" +
            '<span class="pb-sub">需 ' +
            g.need +
            " · 已拿 " +
            g.got +
            ' · 还缺 <b>' +
            (g.need - g.got) +
            "</b> · 单 " +
            esc(g.date) +
            '</span></div><button class="pb-takebtn" type="button" data-take="' +
            esc(g.code) +
            '">＋到货</button>' +
            '<button class="pb-closebtn" type="button" data-sclose="' +
            esc(g.code) +
            '">结案</button></div>' +
            inline
          );
        })
        .join("");
    }
    var dn = aggDone();
    if (dn.length) {
      h +=
        '<details class="pb-done"><summary>已完成 · 近 7 天 ' +
        dn.reduce(function (n, g) {
          return n + g.rows.length;
        }, 0) +
        " 款</summary>" +
        dn
          .map(function (g) {
            return (
              '<p class="pb-day">' +
              esc(g.date.slice(5)) +
              (daysAgo(g.date) === 0 ? "（今天）" : "") +
              "</p>" +
              g.rows.map(rowLite).join("")
            );
          })
          .join("") +
        "</details>";
    }
    box.innerHTML = h;
  }
  /** 未建档新品：紧凑行（2026-11-29 老板：大卡片太占地方，改跟补货清单同款的行式） */
  function renderNew() {
    var box = $("pbNewList");
    if (!box) {
      return;
    }
    var cards = aggNew();
    state.cardMap = {};
    var h = "";
    if (!cards.length) {
      h =
        '<p class="pb-empty">还没有现场记的新品。点右下角「＋」，拍张照、写名称和进价就先记着，回头再建档。</p>';
    } else {
      h = cards
        .map(function (entry) {
          var k = "k" + Object.keys(state.cardMap).length;
          state.cardMap[k] = entry;
          var it = entry.it;
          var thumb = String(it.img || "").trim()
            ? '<span class="pb-thumb"><img src="' +
              esc(API.imgUrl(it.img, "", "thumb")) +
              '" alt="" loading="lazy" onerror="this.remove()" /></span>'
            : '<span class="pb-thumb"><span class="noph">无照片</span></span>';
          // 2026-12-01 老板：删除跟建档一样常显（两颗纯文字钮并排），撤掉左滑/右键。
          return (
            '<div class="pb-row">' +
            '<div class="pb-thumbw" data-nimg="' +
            k +
            '">' +
            thumb +
            "</div>" +
            '<div class="pb-main"><span class="pb-name">' +
            esc(it.name || "(没写名称)") +
            "</span>" +
            '<span class="pb-sub">进价 ' +
            (num(it.price) ? fmtY(it.price) : "—") +
            " · " +
            Math.max(1, Math.floor(num(it.got) || 1)) +
            " 件 · " +
            esc(String(entry.order.date || "").slice(5)) + // 只显月-日，行窄别折行
            '</span></div><button class="pb-arch" type="button" data-arch="' +
            k +
            '">建档</button>' +
            '<button class="pb-delbtn" type="button" data-sdel="' +
            k +
            '">删除</button></div>'
          );
        })
        .join("");
    }
    var ar = aggArched();
    if (ar.length) {
      h +=
        '<details class="pb-arched"><summary>已建档 ' +
        ar.length +
        " 个" +
        '<button class="pb-archclr" type="button" data-archclr title="这些记录已在商品库里，清掉进货单里的痕迹行">清空</button></summary>' +
        ar
          .map(function (r) {
            var p = API.productByCode(r.it.code);
            return (
              '<div class="pb-row">' +
              thumbHtml(r.it.code || r.it.img) +
              '<div class="pb-main"><span class="pb-code">' +
              esc(r.it.code || "") +
              "</span>" +
              '<span class="pb-name">' +
              esc((p ? p.name : "") || r.it.name || "") +
              "</span>" +
              '<span class="pb-sub">' +
              Math.max(1, Math.floor(num(r.it.got) || 1)) +
              " 件 · " +
              esc(String(r.order.date || "").slice(5)) +
              "</span></div></div>"
            );
          })
          .join("") +
        "</details>";
    }
    box.innerHTML = h;
  }
  function renderBoard() {
    renderRestock();
    renderNew();
  }

  // ---------- 页面模式：板子 / 日历(旧进货单) / 缺件(旧补货跟踪) ----------
  function paintTabs() {
    $("pbTabRestock").classList.toggle("on", state.subtab === "restock");
    $("pbTabNew").classList.toggle("on", state.subtab === "new");
    var onBoard = state.mode === "board";
    $("pbPaneRestock").hidden = !onBoard || state.subtab !== "restock";
    $("pbPaneNew").hidden = !onBoard || state.subtab !== "new";
    // 右下角「＋ 快速记一笔」悬浮圆钮（照直播拍品的 .lv-fab）：只在进货页签露
    $("pbFab").hidden = !onBoard || state.subtab !== "new";
    // 搜索放大镜只在「补货」页签有意义：切到进货页/离开板子就藏起来
    var sb = $("pbSearchBtn");
    if (sb) {
      sb.hidden = !onBoard || state.subtab !== "restock";
    }
    applySearchRow();
  }
  /** 2026-11-29 甲方案：板子独立成屏 #screen-pb（快速记一笔是「其他界面」，不抢进货归属）。
   *  board = 板子屏内部显隐；orders/restock = 从板子屏跨屏跳旧进货屏（带返回条）。 */
  function setMode(mode) {
    state.mode = mode;
    if (mode === "board") {
      paintTabs();
      if (!state.loaded) {
        API.invoke("purchaseList");
      }
      renderBoard();
      return;
    }
    // 跨屏跳旧进货屏：返回条露 + 对应 pane 露（页签亮对应格，跟底部进货进来的旧屏一个样）
    var orders = mode === "orders";
    $("pbBackOrder").hidden = !orders;
    $("pbBackRestock").hidden = orders;
    $("purchPaneOrder").hidden = !orders;
    $("purchPaneRestock").hidden = orders;
    $("purchTabOrder").classList.toggle("on", orders);
    $("purchTabRestock").classList.toggle("on", !orders);
    API.show("screen-purchase");
    if (orders) {
      API.invoke("purchaseList"); // 日历/历史账让 purchase.js 自己画（它的回包它收）
    } else {
      API.invoke("restockList");
    }
  }

  // ---------- 记到货（2026-11-29 老板：两步弹层砍掉，行上直接填「这次拿了几件」；
  //   多到的件数也记进这张单——need 抬到实拿数，行自动归「已完成」） ----------
  function takeKey(g) {
    return String(g && g.code ? g.code : "");
  }
  /** 打开/关闭行内「拿了几件」输入（不重画整屏，只重画补货清单）。跟结案框互斥。 */
  function toggleTakeInline(g) {
    var k = takeKey(g);
    state.closeInline = null;
    state.takeInline = state.takeInline === k ? null : k;
    renderRestock();
    if (state.takeInline) {
      var input = $("pbTkInlineNum");
      if (input && input.focus) {
        input.focus();
      }
    }
  }
  /** 打开行内「结案·实拿几件」输入（拿货框互斥，一次只开一行的一种框） */
  function openCloseInline(g) {
    state.takeInline = null;
    state.closeInline = takeKey(g);
    renderRestock();
    var input = $("pbClInlineNum");
    if (input && input.focus) {
      input.focus();
    }
  }
  /** 落账：按最早的单优先分配；拿够的单行置 done=1（自动退场），改动的单逐张保存。
   *  多到的件：全部加到最后一单那行的 got（实拿总数）—— need 保持刚需不变，不跟着抬。
   *  「需」是当初要补几件，「拿」是实际拿到几件，超量就两个数字不一样，如实记账。 */
  function applyTake(g, n) {
    var touched = {};
    var left = n;
    var last = null;
    (g.refs || []).forEach(function (r) {
      if (left <= 0) {
        return;
      }
      var need = num(r.it.need);
      var got = num(r.it.got);
      var room = need - got;
      if (room <= 0) {
        return;
      }
      var add = Math.min(room, left);
      r.it.got = got + add;
      left -= add;
      if (r.it.got >= need) {
        r.it.done = 1;
      }
      touched[r.order.id + ":" + r.order.date] = r.order;
      last = r.it;
    });
    if (left > 0 && last) {
      // 多到的件：全记进最后一张单那行的「拿到」（实际总数），「需」保持原样不动。
      // "需1到5" → 需1拿5（不是把需也改成5），这行拿够了归已完成。
      last.got = num(last.got) + left;
      last.done = 1;
    }
    Object.keys(touched).forEach(function (k) {
      saveOrder(touched[k]);
    });
    renderBoard(); // 本地先画（服务端 purchaseState 回来还会再画一遍）
  }

  /** 结案（老板 2026-12-01）：实拿 n（可为 0）后强行退场，剩余缺口标「不补」。
   *  done=2 —— 跟拿齐的 done=1 区分开，让已完成区能显示「需 X · 实拿 Y · 剩 Z 不补」。
   *  实拿按最早单优先分配进 got（need 不动）；n=0 = 一点没拿、全不补；n>=need 等同拿齐。
   *  跨单的 g.refs 每行都写 done=2（整条结案，不留半截在补货清单）。 */
  function applyClose(g, n) {
    n = Math.max(0, Math.floor(num(n)));
    var touched = {};
    var left = n;
    var last = null;
    (g.refs || []).forEach(function (r) {
      var add = Math.min(num(r.it.need), left);
      r.it.got = num(r.it.got) + add;
      left -= add;
      r.it.done = 2; // 结案：不管拿没拿齐，整行退场
      touched[r.order.id + ":" + r.order.date] = r.order;
      last = r.it;
    });
    if (left > 0 && last) {
      // 实拿超过刚需：多出的件记进最后一行 got，need 不动
      last.got = num(last.got) + left;
    }
    Object.keys(touched).forEach(function (k) {
      saveOrder(touched[k]);
    });
    renderBoard();
  }

  // ---------- 快速记一笔（进货 tab 的 sheet） ----------
  function setPhoto(f) {
    if (state.notePhotos && state.notePhotos.url) {
      URL.revokeObjectURL(state.notePhotos.url);
    }
    state.notePhotos = { file: f, url: URL.createObjectURL(f) };
    $("pbNtPhoto").innerHTML = '<img src="' + state.notePhotos.url + '" alt="" />';
  }
  function clearPhoto() {
    if (state.notePhotos && state.notePhotos.url) {
      URL.revokeObjectURL(state.notePhotos.url);
    }
    state.notePhotos = null;
    $("pbNtPhoto").innerHTML = "📷<span>拍照</span>";
  }
  function openNoteSheet() {
    clearPhoto();
    $("pbNtName").value = "";
    $("pbNtCost").value = "";
    $("pbNtQty").value = "";
    openSheet("pbNoteSheet");
  }
  /** 传一张照片到临时号下，成功回调把文件夹号给出去 */
  function uploadPhoto(f, cb) {
    var fr = new FileReader();
    fr.onload = function () {
      var code = tempImgCode();
      API.toast("照片上传中…");
      API.invoke("receiveImageData", {
        code: code,
        items: [{ name: (f && f.name) || "photo.jpg", data: String(fr.result || "") }],
      })
        .then(function () {
          cb(code);
        })
        .catch(function () {
          API.toast("照片没传上，这条先没记，再试一次", true);
        });
    };
    fr.onerror = function () {
      API.toast("这张读不出来，换一张试试", true);
    };
    fr.readAsDataURL(f);
  }
  function noteAdd() {
    var name = $("pbNtName").value.trim();
    if (!name) {
      API.toast("先写名称", true);
      return;
    }
    var qty = Math.max(1, Math.floor(num($("pbNtQty").value) || 1));
    var price = num($("pbNtCost").value);
    var ph = state.notePhotos;
    var go = function (img) {
      var o = findOrCreateToday();
      o.items.push({
        code: "",
        need: 0,
        got: qty,
        done: 0,
        note: "",
        name: name,
        price: price,
        img: img || "",
        kind: 1,
      });
      saveOrder(o);
      renderBoard(); // 本地先画，行当场出现
      clearPhoto();
      closeSheet("pbNoteSheet"); // 2026-11-29 三轮老板定的：记完一个当场关，不留着连记
      API.toast("记下了：" + name);
    };
    if (ph && ph.file) {
      uploadPhoto(ph.file, go);
    } else {
      go("");
    }
  }
  /** 卡片照片：点图重拍（同一行换认货照，跟 purchase.js 的 pickPhoto 同一路） */
  function repickCard(entry) {
    var it = entry.it;
    var o = entry.order;
    var inp = document.createElement("input");
    inp.type = "file";
    inp.accept = "image/*";
    inp.style.display = "none";
    document.body.appendChild(inp);
    inp.onchange = function () {
      var f = inp.files && inp.files[0];
      if (inp.parentNode) {
        inp.parentNode.removeChild(inp);
      }
      if (!f) {
        return;
      }
      var fr = new FileReader();
      fr.onload = function () {
        var code = String(it.img || "").trim() || tempImgCode();
        it.img = code;
        API.toast("照片上传中…");
        API.invoke("receiveImageData", {
          code: code,
          items: [{ name: f.name || "photo.jpg", data: String(fr.result || "") }],
        })
          .then(function () {
            saveOrder(o);
            renderBoard();
            if ($("pbArchSheet").classList.contains("show")) {
              refreshArchPhoto(); // 建档 sheet 里点的重拍：预览跟着换
            }
            API.toast("照片存好了");
          })
          .catch(function () {
            API.toast("照片没传上，再试一次", true);
          });
      };
      fr.onerror = function () {
        API.toast("这张读不出来，换一张试试", true);
      };
      fr.readAsDataURL(f);
    };
    inp.click();
  }
  // 左滑删除机制已撤（2026-12-01 老板：删除跟建档一样常显，两颗钮并排），详见 renderNew。
  function delCard(entry) {
    var nm = entry.it.name || "没写名称";
    if (!window.confirm("删除这条未建档记录？（" + nm + "）删了就找不回来。")) {
      return;
    }
    var o = entry.order;
    var i = o.items.indexOf(entry.it);
    if (i >= 0) {
      o.items.splice(i, 1);
    }
    var left = (o.items || []).some(function (x) {
      return String(x.code || "").trim() || String(x.name || "").trim();
    });
    if (!left && num(o.id) > 0) {
      API.invoke("purchaseDeleteOrder", { id: num(o.id) }); // 整单空了就删单，不留空壳
    } else {
      saveOrder(o);
    }
    renderBoard();
  }

  /** 清空已建档区（2026-11-29 四轮老板：越积累越多）：把所有 kind=1 且已转正的行
   *  从各自的进货单里删掉（商品本体都在库里，进货行只是流转痕迹）；清完变空的整单连单删。
   *  有二次确认，跟整单删除一个待遇。 */
  function clearArched() {
    var rows = aggArched();
    if (!rows.length) {
      return;
    }
    if (
      !window.confirm(
        "清空 " +
          rows.length +
          " 条已建档记录？商品都在库里，进货单里这些痕迹行会被删掉，找不回来。",
      )
    ) {
      return;
    }
    var touched = {};
    rows.forEach(function (r) {
      var i = r.order.items.indexOf(r.it);
      if (i >= 0) {
        r.order.items.splice(i, 1);
      }
      touched[r.order.id + ":" + r.order.date] = r.order;
    });
    Object.keys(touched).forEach(function (k) {
      var o = touched[k];
      var left = (o.items || []).some(function (x) {
        return String(x.code || "").trim() || String(x.name || "").trim();
      });
      if (!left && num(o.id) > 0) {
        API.invoke("purchaseDeleteOrder", { id: num(o.id) });
      } else {
        saveOrder(o);
      }
    });
    renderBoard();
    API.toast("已清空 " + rows.length + " 条");
  }

  /** 认货照转正：把临时号（_n 开头）文件夹里的照片搬到新编号名下（尽力而为，失败不拦建档） */
  function movePhotoToCode(tempCode, code) {
    if (!tempCode || String(tempCode).indexOf("_n") !== 0) {
      return;
    }
    fetch(API.imgUrl(tempCode, "", "mid"), { credentials: "same-origin" })
      .then(function (r) {
        return r.ok ? r.blob() : null;
      })
      .then(function (blob) {
        if (!blob) {
          return;
        }
        var fr = new FileReader();
        fr.onload = function () {
          API.invoke("receiveImageData", {
            code: code,
            items: [{ name: "photo.jpg", data: String(fr.result || "") }],
          }).catch(function () {
            /* 照片没挪成不拦建档：行已转正，图可以去详情页重传 */
          });
        };
        fr.readAsDataURL(blob);
      })
      .catch(function () {
        /* 同上，尽力而为 */
      });
  }

  // ---------- 建档（2026-11-29 重画）：不再跳商品模块的新建页 —— 就在进货屏里弹一层，  //  编号自动取 A 段空号（可改）、名称/进价/件数预填、照片预览，点「建档」当场完成：
  //  addProduct（件数→期初库存、进价→进价）→ 行写上编号、置 done → loadAll 刷新商品库 →
  //  照片挪到新编号名下。返回还在进货屏，没有跳来跳去的歧义。 ----------
  function openArch(entry) {
    state.archEntry = entry;
    var it = entry.it;
    $("pbArCode").value = API.suggestCode ? API.suggestCode("A") : "";
    $("pbArName").value = it.name || "";
    $("pbArCost").value = num(it.price) ? String(it.price) : "";
    $("pbArQty").value = String(Math.max(1, Math.floor(num(it.got) || 1)));
    $("pbArSale").value = ""; // 售价多半当场没定：空着 = 0（等级规则定价另说）
    fillArchGrade();
    refreshArchPhoto();
    openSheet("pbArchSheet");
  }
  /** 等级下拉：跟新建商品页同一份选项（app.js 的 gradeOptions 供的），默认「自定义」 */
  function fillArchGrade() {
    var sel = $("pbArGrade");
    var rules = (typeof API.gradeOptions === "function" && API.gradeOptions()) || [];
    sel.innerHTML =
      rules
        .map(function (r) {
          return (
            '<option value="' +
            r.grade +
            '">' +
            esc((r.label ? r.label + "（等级 " + r.grade + "）" : "等级 " + r.grade) + "：" + r.expr) +
            "</option>"
          );
        })
        .join("") + '<option value="0">自定义（售价手动定）</option>';
    sel.value = "0"; // 默认自定义：售价就按手填的走
  }
  function refreshArchPhoto() {
    var it = state.archEntry && state.archEntry.it;
    $("pbArPhoto").innerHTML =
      it && String(it.img || "").trim()
        ? '<img src="' + esc(API.imgUrl(it.img, "", "thumb")) + '" alt="" onerror="this.parentNode.textContent=\'无照片\'" />'
        : "无照片";
  }
  function doArch() {
    var entry = state.archEntry;
    if (!entry) {
      return;
    }
    var code = $("pbArCode").value.trim().toUpperCase();
    var name = $("pbArName").value.trim();
    if (!code) {
      API.toast("先填编号", true);
      return;
    }
    if (!name) {
      API.toast("先填名称", true);
      return;
    }
    var qty = Math.max(1, Math.floor(num($("pbArQty").value) || 1));
    var cost = num($("pbArCost").value);
    var sale = $("pbArSale").value.trim() === "" ? 0 : num($("pbArSale").value);
    var grade = num($("pbArGrade").value);
    var btn = $("pbArOk");
    btn.disabled = true;
    API.invoke("addProduct", {
      code: code,
      name: name,
      category: "",
      series: "",
      grade: grade,
      costPrice: cost,
      salePrice: sale,
      initialStock: qty,
      purchaseLink: "",
      remark: "",
      kind: 0,
    })
      .then(function (j) {
        btn.disabled = false;
        var ok = (j.posts || []).some(function (m) {
          return m && m.type === "toast" && String(m.text || "").indexOf("已新建") >= 0;
        });
        if (!ok) {
          var why = ((j && j.logs) || []).filter(function (t) {
            return String(t).indexOf("❌") >= 0;
          })[0];
          API.toast(why ? String(why).replace(/^❌/, "") : "没建成，看看日志里的原因", true);
          return;
        }
        // 转正：行写上编号、置 done；sheet 里改过的进价/件数也回写进行
        entry.it.code = code;
        entry.it.done = 1;
        entry.it.got = qty;
        entry.it.price = cost;
        saveOrder(entry.order);
        movePhotoToCode(entry.it.img, code);
        API.invoke("loadAll"); // 商品库刷新（列表/总数胶囊跟着对上）
        state.archEntry = null;
        closeSheet("pbArchSheet");
        renderBoard(); // 本地先画，服务端 purchaseState 回来还会再画一遍
        API.toast("已建档 " + code);
      })
      .catch(function () {
        btn.disabled = false;
        API.toast("没建成，再试一次", true);
      });
  }
  /** ＋子菜单第三项「快速记一笔」（app.js 接线后调）：跳进货屏、开「进货」页签。
   *  2026-11-29 老板：不弹弹层 —— 要记的点右下角悬浮＋号。 */
  API.pbQuickNote = function () {
    state.subtab = "new";
    setMode("board");
  };

  // ---------- 事件绑定 ----------
  function bind() {
    // 跟 purchase.js 并排听同一份回包（各自画各自的）
    API.on("purchaseState", function (m) {
      state.loaded = true;
      state.orders = Array.isArray(m.orders) ? m.orders : [];
      renderBoard();
    });
    // 2026-11-29 甲方案：板子在独立屏 #screen-pb，底部「进货」格 purchase.js/restock.js 自治，
    // 这边不用再追加任何 onclick —— 旧屏彻底交还旧代码。
    // 页签 + 右上入口 + 返回条
    $("pbTabRestock").onclick = function () {
      state.subtab = "restock";
      paintTabs();
      renderBoard();
    };
    $("pbTabNew").onclick = function () {
      state.subtab = "new";
      paintTabs();
      renderBoard();
    };
    // 补货页搜索（A 档）：放大镜点开/收起搜索行；收起连词一起清掉（跟 purchase.js 同口径：
    // 不然列表少了几行、搜索框又看不见，会以为单子坏了）。搜索行在列表外，重画不影响焦点。
    $("pbSearchBtn").onclick = function () {
      if (state.mode !== "board" || state.subtab !== "restock") {
        return;
      }
      state.searchOpen = !state.searchOpen;
      if (!state.searchOpen) {
        state.searchQ = "";
      }
      applySearchRow();
      renderRestock();
      if (state.searchOpen) {
        try {
          $("pbSearch").focus();
        } catch (e) {
          /* 某些 WebView 不让脚本聚焦，忽略 */
        }
      }
    };
    $("pbSearch").oninput = function () {
      state.searchQ = $("pbSearch").value;
      renderRestock();
    };
    $("pbSearchClear").onclick = function () {
      state.searchQ = "";
      applySearchRow();
      renderRestock();
      try {
        $("pbSearch").focus();
      } catch (e) {
        /* 同上 */
      }
    };
    $("pbBtnOrders").onclick = function () {
      setMode("orders");
    };
    $("pbBtnRestock").onclick = function () {
      setMode("restock");
    };
    $("pbBackOrderBtn").onclick = function () {
      API.show("screen-pb"); // 跨屏返回：旧进货屏 → 板子屏
      setMode("board");
    };
    $("pbBackRestockBtn").onclick = function () {
      API.show("screen-pb");
      setMode("board");
    };
    $("pbFab").onclick = openNoteSheet; // 右下角悬浮＋（照直播拍品）
    // 补货清单：点「＋到货」→ 行内展开「这次拿了几件」；点「结案」→ 展开实拿框；记下/结案/取消/回车全走这一条委托
    $("pbRestockList").onclick = function (e) {
      if (e.target.closest("[data-tkcancel]") || e.target.closest("[data-clcancel]")) {
        state.takeInline = null;
        state.closeInline = null;
        renderRestock();
        return;
      }
      // 行上常显的「结案」钮（手机/电脑都一样直接点）→ 展开结案框
      var sclose = e.target.closest("[data-sclose]");
      if (sclose) {
        var cg = state.takeMap[sclose.getAttribute("data-sclose")];
        if (cg) {
          openCloseInline(cg);
        }
        return;
      }
      var cok = e.target.closest("[data-closeok]");
      if (cok) {
        var cg2 = state.takeMap[cok.getAttribute("data-closeok")];
        var cin = $("pbClInlineNum");
        var cn = Math.floor(num(cin ? cin.value : 0));
        if (!cg2 || isNaN(cn) || cn < 0) {
          API.toast("填实拿件数，不补就填 0", true);
          return;
        }
        state.closeInline = null;
        applyClose(cg2, cn);
        API.toast("已结案：实拿 " + cn + " 件" + (cn < cg2.need ? "，剩 " + (cg2.need - cn) + " 不补" : ""));
        return;
      }
      var ok = e.target.closest("[data-tkok]");
      if (ok) {
        var g = state.takeMap[ok.getAttribute("data-tkok")];
        var input = $("pbTkInlineNum");
        var n = Math.floor(num(input ? input.value : 0));
        if (!g || n <= 0) {
          API.toast("先填件数", true);
          return;
        }
        var lack = g.need - g.got;
        state.takeInline = null;
        applyTake(g, n);
        API.toast("记下了 " + n + " 件" + (n > lack ? "（多到的也记进单里）" : ""));
        return;
      }
      var b = e.target.closest("[data-take]");
      if (!b) {
        return;
      }
      var row = state.takeMap[b.getAttribute("data-take")];
      if (row) {
        toggleTakeInline(row);
      }
    };
    // 行内输入框回车：拿货框=记下，结案框=结案
    $("pbRestockList").addEventListener("keydown", function (e) {
      if (!e.target || e.key !== "Enter") {
        return;
      }
      if (e.target.id === "pbTkInlineNum") {
        e.preventDefault();
        var ok = $("pbRestockList [data-tkok]");
        if (ok) {
          ok.click();
        }
      } else if (e.target.id === "pbClInlineNum") {
        e.preventDefault();
        var cok2 = $("pbRestockList [data-closeok]");
        if (cok2) {
          cok2.click();
        }
      }
    });
    // 进货行：建档 / 重拍 / 删除（三颗都常显，2026-12-01 老板）/ 「已建档」清空
    $("pbNewList").onclick = function (e) {
      var sdel = e.target.closest("[data-sdel]");
      if (sdel) {
        var se = state.cardMap[sdel.getAttribute("data-sdel")];
        if (se) {
          delCard(se);
        }
        return;
      }
      // 已建档折叠区的「清空」（summary 里的按钮：拦住 details 的开合）
      if (e.target.closest("[data-archclr]")) {
        e.preventDefault();
        clearArched();
        return;
      }
      var el = e.target.closest("[data-arch],[data-nimg]");
      if (!el) {
        return;
      }
      var entry = state.cardMap[el.getAttribute("data-arch") || el.getAttribute("data-nimg")];
      if (!entry) {
        return;
      }
      if (el.hasAttribute("data-arch")) {
        openArch(entry); // 建档就在进货屏里完成（2026-11-29 老板：跳商品模块的新建页有歧义，重画）
      } else {
        repickCard(entry);
      }
    };
    // 快速记 sheet：拍照 / 记下 / 关
    $("pbNtPhoto").onclick = function () {
      var inp = document.createElement("input");
      inp.type = "file";
      inp.accept = "image/*";
      inp.style.display = "none";
      document.body.appendChild(inp);
      inp.onchange = function () {
        var f = inp.files && inp.files[0];
        if (inp.parentNode) {
          inp.parentNode.removeChild(inp);
        }
        if (f) {
          setPhoto(f);
        }
      };
      inp.click();
    };
    $("pbNtAdd").onclick = noteAdd;
    $("pbNtDone").onclick = function () {
      closeSheet("pbNoteSheet");
    };
    $("pbNtCancel").onclick = function () {
      closeSheet("pbNoteSheet");
    };
    // 建档 sheet：确认 / 取消 / 点照片重拍（跟行上的小图同一套 repickCard）
    $("pbArOk").onclick = doArch;
    $("pbArCancel").onclick = function () {
      state.archEntry = null;
      closeSheet("pbArchSheet");
    };
    $("pbArPhoto").onclick = function () {
      if (state.archEntry) {
        repickCard(state.archEntry);
      }
    };
  }

  // ---------- 起手 ----------
  bind();
  // 板子屏 #screen-pb 骨架默认就是「补货」页签态（HTML 里 pane/fab 已带 hidden），
  // 不用 setMode —— 快速记一笔进来（app.js show("screen-pb") + pbQuickNote）才摆板子。
})();
