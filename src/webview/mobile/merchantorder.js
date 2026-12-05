/**
 * ===== 工具箱 · 商家进货单（2026-12-05 晚老板改版三轮）=====
 *
 * 一句话：一次性发给商家的要货单草稿。**不是真实进货**——只有「需」，没有拿/差、没有采购新货页。
 * 勾选哪几行，导出长图就带哪几行（同一张草稿勾不同的行发给不同商家）。
 *
 * ⭐ 界面/交互**照抄「进货」tab 的行结构**（老板：「为啥界面不能和进货单那边一样」）：
 *   .pit/.pit-row/.pi-code/.pi-need/.pit-x 这些类名直接复用 purchase.css —— 长得一模一样，
 *   这里只补勾选框一颗（.mo-chk）。行为也同款：
 *     · **搜索行默认收起**：顶部操作条里一颗放大镜开关（灰↔绿，进货单同款），
 *       点开展示搜索行、再点收起（收起连词一起清掉）。搜编号或名称，包含匹配不区分大小写。
 *     · 右下角「＋」＝**加商品面板**：输编号直接建行（数量去行上「需」改）；已在单里 →
 *       toast + 高亮已有那行；库里没有 → 提示没有、**不给建行**（老板终版口径，2026-12-05 晚）
 *     · 行内改编号：库里没有 → toast 拦下并还原；重复 → toast + 高亮已有那行
 *     · 点行展开备注 + 垃圾桶删除（展开块**每行都画**、只切 .open 不重画 —— 进货单「图片闪一下」的教训）
 *   与进货单的差异：勾选框（这张单的核心）、展开块**不显示进价/售价**（发给商家的单，价格是内部信息）。
 *
 * ⭐ 操作条**吸顶在顶部**（老板：「放在顶部 不是底部」）：批量 / 导出长图 / 清空 / 搜索开关
 *   固定在屏幕顶上，长单翻到哪都不滚走；右下角「＋」在默认位置。
 *   「批量」弹菜单：批量全选 / 批量取消勾选 / 批量删除（删勾选的行，删前 confirm）。
 *
 * ⭐ 商品表是异步来的：手机端启动时商家单的回包经常比 productsLoaded 先到，
 *   那一会儿 findProduct 全是 null —— 名称一律先显示「商品表读取中…」，等商品表到了
 *   再重画（没在打字才重画），**别把"还没读到"误标成"无此编号"**（老板手机上踩过）。
 *
 * 导出只有一条路：**长图**（前端 canvas 现画，只画勾选行，图框 260×300 比进货单的大）——
 * 老板拍板「不需要导出 excel，直接导出长图」。后端只管草稿的存取（merchantOrderSave/Clear/List）。
 *
 * 存哪儿：merchant_order_item 表（单张草稿）。名称/图片**不落库**按编号现查。
 * ⚠️ app.js 的全局 handlePost 不认识模块消息（merchantOrderState 等），
 *    每个 invoke 回包**必须自己 scan(j.posts) 逐条认领** —— 漏扫=功能静默不动。
 */
(function () {
  "use strict";

  var API = window.Cherysis;
  if (!API) {
    return;
  }
  var $ = API.$;
  var esc = API.esc;
  var invoke = API.invoke;

  var state = {
    rows: [], // [{id,code,qty,note,picked,sort}]
    note: "", // 整单备注（一张草稿一份，随 merchantOrderSave 一起存；2026-12-05 晚老板要的）
    openRow: -1, // 摊开的那一行（点行只切 .open，不重画 —— 重画=整列图片闪一下）
    busy: false, // 正在导出（防重复点）
    saveSeq: 0, // 这次保存的回声号：广播回来时==它就是自己发的，别重画（跨端同步用）
    searchQ: "", // 草稿列表的搜索词（编号/名称包含匹配）
    searchOpen: false, // 搜索行露不露（放大镜开关，默认收起）
  };

  API.registerScreen("screen-merchantorder", "tabTools");

  function today() {
    var d = new Date();
    return (
      d.getFullYear() +
      "-" +
      String(d.getMonth() + 1).padStart(2, "0") +
      "-" +
      String(d.getDate()).padStart(2, "0")
    );
  }
  function num(v) {
    var n = Number(v);
    return isNaN(n) ? 0 : n;
  }
  /** invoke 回包 posts 里认领第一条指定 type */
  function pickPost(j, type) {
    var ps = (j && j.posts) || [];
    for (var i = 0; i < ps.length; i++) {
      if (ps[i] && ps[i].type === type) {
        return ps[i];
      }
    }
    return null;
  }
  /**
   * 编号归一 —— 口径出处 = src/tools/shopTool/pricing.ts 的 canonicalCode()，
   * 这份从 purchase.js 原样抄来（守「独立功能文件」约定，逻辑不进 app.js）。
   * ⚠️ 只能在 change（失焦/回车）里调：没输完的内容照样补零，边打边归一会敲 3 变 A003。
   */
  function canonicalCode(raw, def) {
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
        var d = String(def === undefined || def === null ? "" : def).trim().toUpperCase();
        prefix = /^[A-Z]$/.test(d) && d !== "T" ? d : "A";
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
  function findProduct(code) {
    return API.findProductByCode ? API.findProductByCode(code) : null;
  }
  /**
   * 商品表到没到（有货就当到了）。手机端启动时商家单回包常比 productsLoaded 先回来，
   * 这会儿 findProduct 全是 null —— 名称显示「商品表读取中…」，别误标「无此编号」。
   */
  function productsReady() {
    var all = API.allProducts ? API.allProducts() : [];
    return all.length > 0;
  }
  /** 搜索词（空 = 不筛，整张都显示） */
  function searchKeyword() {
    return String(state.searchQ || "").trim();
  }
  /** 这一行匹配搜索词吗：编号或**库里名称**包含就行，不区分大小写（进货单 rowMatches 同一口径；
   *  故意不做商品列表那套区间语法 —— 这边要的是"这单里有没有它"，包含匹配足够）。 */
  function rowMatches(it, kw) {
    if (!kw) {
      return true;
    }
    var k = kw.toLowerCase();
    if (String(it.code || "").toLowerCase().indexOf(k) >= 0) {
      return true;
    }
    var p = findProduct(it.code);
    return String(p && p.name ? p.name : "").toLowerCase().indexOf(k) >= 0;
  }

  // ---------- 读草稿 ----------
  function load() {
    invoke("merchantOrderList").then(function (j) {
      var m = pickPost(j, "merchantOrderState");
      if (m) {
        state.rows = m.rows || [];
        state.note = String(m.note ?? "");
      }
      render();
    });
  }

  // ---------- 跨端同步（跟样品做货单同一套回声机制） ----------
  API.on("merchantOrderState", function (m) {
    var echo = Number(m && m.echo) || 0;
    if (!echo || echo === state.saveSeq) {
      return;
    }
    state.rows = (m && m.rows) || [];
    state.note = String((m && m.note) ?? "");
    state.openRow = -1; // 别的端改过行序，摊开的位置已经没意义
    render();
  });

  // ---------- 商品表到了就把「读取中」的名字刷成真名 ----------
  // 商品表回包晚于商家单回包（手机端常见）：启动时那批「商品表读取中…」要在这里翻正。
  // ⚠️ 正在 #moTable 里打字就不重画（重画=冲掉输入，直播排品的教训），等下一次 render 自然带上。
  function editingInTable() {
    var ae = document.activeElement;
    var host = $("moTable");
    return !!(ae && host && host.contains && host.contains(ae));
  }
  API.on("productsLoaded", function () {
    if (state.busy || editingInTable()) {
      return;
    }
    render();
  });

  /** 忙时把底部通栏三颗钮禁用；导出钮文案临时变「导出中…」，回来恢复 */
  function setBusy(on, label) {
    state.busy = on;
    ["moAll", "moExport", "moClear"].forEach(function (id) {
      var b = $(id);
      if (b) {
        b.disabled = on;
      }
    });
    var ex = $("moExport");
    if (ex) {
      ex.textContent = on ? label || "导出中…" : "导出长图";
    }
  }

  /** 整表保存（加行/删行/改需改备注/勾选/编号，全走这一条）。空行不存（跟进货单同一口径） */
  function save() {
    var rows = [];
    for (var i = 0; i < state.rows.length; i++) {
      var r = state.rows[i];
      if (!String(r.code || "").trim()) {
        continue;
      }
      rows.push({
        code: String(r.code || ""),
        qty: num(r.qty),
        note: String(r.note || ""),
        picked: r.picked ? 1 : 0,
        sort: rows.length,
      });
    }
    state.saveSeq = Date.now(); // 回声号：merchantOrderSave 的广播带回去，自己不重画
    invoke("merchantOrderSave", { rows: rows, note: state.note, saveSeq: state.saveSeq });
  }

  // ---------- 渲染（行结构照抄 purchase.js 的 itemHtml，少「拿」那格；搜索词过滤显示） ----------
  function render() {
    var host = $("moTable");
    if (!host) {
      return;
    }
    if (!state.rows.length) {
      host.innerHTML =
        '<p class="mo-empty">还没有商品。点右下角「＋」加。</p>';
      return;
    }
    var kw = searchKeyword();
    var html =
      '<div class="pit-head"><span class="hchk"></span><span class="himg"></span><span class="hcode">编号</span>' +
      '<span class="hname">名称</span><span class="hnum">需</span></div>';
    var shown = 0;
    for (var i = 0; i < state.rows.length; i++) {
      var it = state.rows[i];
      // ⚠️ 搜索只"跳过不画"，**没有重排 rows** —— data-i 永远是真实下标（进货单同一条规矩，
      //    拿过滤后的序号去标会串到别的商品上）
      if (!rowMatches(it, kw)) {
        continue;
      }
      shown++;
      var hasCode = !!String(it.code || "").trim();
      var p = hasCode ? findProduct(it.code) : null;
      var nameTxt;
      var nameCls;
      if (!hasCode) {
        nameTxt = "（先输编号）";
        nameCls = "muted";
      } else if (p) {
        nameTxt = p.name || "(这个商品没写名称)";
        nameCls = "";
      } else if (!productsReady()) {
        // 商品表还没到（手机端启动瞬间常见）：先说读取中，别误报「无此编号」
        nameTxt = "商品表读取中…";
        nameCls = "muted";
      } else {
        nameTxt = "无此编号";
        nameCls = "warn";
      }
      var thumb = hasCode
        ? '<span class="pi-thumb"><span class="noph">无图</span><img src="' +
          esc(API.imgUrl(it.code, "", "thumb")) +
          '" alt="" loading="lazy" onerror="this.remove()" /></span>'
        : '<span class="pi-thumb"><span class="noph">编号</span></span>';
      html +=
        '<div class="pit' + (state.openRow === i ? " open" : "") + '" data-i="' + i + '">' +
        '<div class="pit-row">' +
        '<input class="mo-chk" type="checkbox" data-chk="' + i + '"' + (it.picked ? " checked" : "") +
        ' aria-label="勾选发给商家" />' +
        thumb +
        '<input class="pi-code" type="text" autocapitalize="characters" autocomplete="off" spellcheck="false" placeholder="编号" value="' +
        esc(it.code) + '" />' +
        '<span class="pit-name ' + nameCls + '"><span class="pit-nm">' + esc(nameTxt) + "</span></span>" +
        '<input class="pi-need" type="number" inputmode="decimal" min="0" step="1" placeholder="0" value="' +
        esc(String(num(it.qty))) + '" />' +
        "</div>" +
        // 展开块**每行都有**（CSS 默认收着）—— 点行只切 .open，不重画列表
        '<div class="pit-x">' +
        '<div class="pit-xrow">' +
        '<div class="pit-info">' +
        '<div class="pit-full">' +
        (hasCode ? esc(it.code) + " " + esc(p ? p.name || "(这个商品没写名称)" : "") : "先输编号，名称和图片自动带出来") +
        "</div>" +
        // ⚠️ 故意**不放进价/售价**：这张单要发给商家看，价格是内部信息，绝不能留在单子里
        (hasCode && !p && productsReady() ? '<div class="pit-sub muted small pit-sub-r">无此编号</div>' : "") +
        "</div>" +
        '<button class="pit-del" type="button" aria-label="删除这一行" title="删除这一行">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M3 6h18" />' +
        '<path d="M19 6v13a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />' +
        '<path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />' +
        '<path d="M10 11v6" />' +
        '<path d="M14 11v6" />' +
        "</svg></button>" +
        "</div>" +
        '<input class="pi-note" type="text" placeholder="备注（要交代商家的话）" value="' + esc(it.note) + '" />' +
        "</div>" +
        "</div>";
    }
    // 搜不到不留白屏（进货单同一条规矩）：有行但全被搜掉 → 专门说一句
    if (!shown) {
      html +=
        '<p class="mo-empty">搜不到带「' + esc(kw) + '」的行。</p>';
    }
    // 列表尾部：共 N 款 + 整单备注（进货单同款收法）。顺便把列表撑高——
    // 最后一样的「需」格不再被右下角「＋」压住（老板 19:55 踩到）
    html +=
      '<div class="mo-foot">' +
      '<p class="mo-foot-count">共 ' + state.rows.length + " 款</p>" +
      '<input class="mo-order-note" type="text" placeholder="整单备注（可空）" value="' +
      esc(state.note) + '" aria-label="整单备注" />' +
      "</div>";
    host.innerHTML = html;
  }

  /** 编号改了只更这一行的名称/小图/展开块文字（不动输入框、不重画 —— 免得整列图片闪） */
  function refreshRowName(i) {
    var host = $("moTable");
    if (!host || !host.querySelectorAll) {
      return;
    }
    var pits = host.querySelectorAll(".pit");
    var pit = pits[i];
    if (!pit) {
      return;
    }
    var it = state.rows[i];
    var hasCode = !!String(it.code || "").trim();
    var p = hasCode ? findProduct(it.code) : null;
    var nameTxt = !hasCode
      ? "（先输编号）"
      : p
        ? p.name || "(这个商品没写名称)"
        : productsReady() ? "无此编号" : "商品表读取中…";
    var nm = pit.querySelector(".pit-nm");
    if (nm) {
      nm.textContent = nameTxt;
    }
    var nameSpan = pit.querySelector(".pit-name");
    if (nameSpan && nameSpan.classList) {
      nameSpan.classList.toggle("muted", !hasCode || (!p && !productsReady()));
      nameSpan.classList.toggle("warn", !!hasCode && !p && productsReady());
    }
    if (hasCode && pit.querySelector) {
      var img = pit.querySelector(".pi-thumb img");
      if (img) {
        img.src = API.imgUrl(it.code, "", "thumb");
      } else {
        var thumb = pit.querySelector(".pi-thumb");
        if (thumb) {
          thumb.innerHTML =
            '<span class="noph">无图</span><img src="' +
            esc(API.imgUrl(it.code, "", "thumb")) +
            '" alt="" loading="lazy" onerror="this.remove()" />';
        }
      }
    }
    var full = pit.querySelector(".pit-full");
    if (full) {
      full.textContent = hasCode
        ? it.code + " " + (p ? p.name || "(这个商品没写名称)" : "")
        : "先输编号，名称和图片自动带出来";
    }
  }

  function delRow(i) {
    if (state.busy || !state.rows[i]) {
      return;
    }
    state.rows.splice(i, 1);
    if (state.openRow === i) {
      state.openRow = -1;
    } else if (state.openRow > i) {
      state.openRow--;
    }
    render();
    save();
  }

  // ---------- 重复/落位提示：高亮那一行（进货单 markRow 同款） ----------
  /** 摘掉已有的落位标记（同时只留一行亮着） */
  function clearHit() {
    var host = $("moTable");
    if (!host || !host.querySelectorAll) {
      return;
    }
    var els = host.querySelectorAll(".pit.hit");
    for (var i = 0; i < els.length; i++) {
      els[i].classList.remove("hit");
    }
  }
  /**
   * 标出"要找的那一行"（重复编号提醒 / 选货面板撞车）：**持续高亮**，不是闪一下
   * （进货单同一条经验：闪一下太浅，键盘一挡根本没看见）。⚠️ .pit.hit 样式在 purchase.css 里。
   * 手机键盘一挡 → 顺手滚一下，但只滚"看不见才滚"的最小距离（block:"nearest"）。
   */
  function markRow(i) {
    var host = $("moTable");
    if (!host || !host.querySelectorAll) {
      return;
    }
    var el = host.querySelectorAll(".pit")[i];
    if (!el || !el.classList) {
      return;
    }
    clearHit();
    el.classList.add("hit");
    // 落位那一下再"弹"一下（进货单同款：摘 class、逼一次重排、再加回，动画才会重播）
    el.classList.remove("fresh");
    void el.offsetWidth;
    el.classList.add("fresh");
    if (el.scrollIntoView) {
      try {
        el.scrollIntoView({ block: "nearest", behavior: "smooth" });
      } catch (e) {
        try {
          el.scrollIntoView();
        } catch (e2) {
          /* 老 WebView 不认参数就算了 —— 高亮还在，不影响他找 */
        }
      }
    }
  }

  // ---------- 搜索开关（进货单放大镜同款：点开搜索行，收起连词一起清掉） ----------
  function applySearchRow() {
    var bar = $("moSearchbar");
    if (bar) {
      bar.hidden = !state.searchOpen;
    }
    var btn = $("moSearchToggle");
    if (btn) {
      btn.classList.toggle("on", !!state.searchOpen);
      btn.setAttribute("aria-pressed", state.searchOpen ? "true" : "false");
    }
  }
  /** × 跟着输入框有没有字走：空着藏起来，打了字才露（× 在框内右侧） */
  function syncSearchClear() {
    var b = $("moSearchClear");
    if (b) {
      b.hidden = !$("moSearch").value;
    }
  }
  applySearchRow(); // 开屏先摆一次（默认收起）
  syncSearchClear();
  $("moSearchToggle").onclick = function () {
    state.searchOpen = !state.searchOpen;
    applySearchRow();
    if (state.searchOpen) {
      $("moSearch").focus();
    } else {
      // 收起连词一起清掉（进货单同口径）：关着还留着过滤词，列表看着像丢了行
      $("moSearch").value = "";
      state.searchQ = "";
      syncSearchClear();
      render();
    }
  };
  $("moSearch").addEventListener("input", function () {
    state.searchQ = this.value;
    syncSearchClear();
    render();
  });
  $("moSearchClear").onclick = function () {
    $("moSearch").value = "";
    state.searchQ = "";
    syncSearchClear();
    render();
    $("moSearch").focus();
  };

  // ---------- 行为绑定（事件委托照 purchase.js：render 只画、监听只挂一次） ----------
  /** 行下标：从事件目标往上找 .pit 拿 data-i */
  function rowIndex(el) {
    var row = el && el.closest ? el.closest(".pit") : null;
    return row ? Number(row.getAttribute("data-i")) : -1;
  }
  var moTable = $("moTable");
  if (moTable) {
    moTable.addEventListener("click", function (e) {
      // 删行：入口在展开块里（进货单同款，不弹确认——行删了随手能再加回来）
      var del = e.target.closest(".pit-del");
      if (del) {
        var di = rowIndex(del);
        if (di >= 0) {
          delRow(di);
        }
        return;
      }
      // 输入框/勾选框/按钮自己管自己 —— 点它们不算"展开这一行"
      if (e.target.closest("input,label,button")) {
        return;
      }
      // 点行展开/收起：**只切 class，不重画**（进货单「图片闪一下」的教训）
      var pit = e.target.closest(".pit");
      if (!pit) {
        return;
      }
      var i = Number(pit.getAttribute("data-i"));
      if (state.openRow === i) {
        state.openRow = -1;
        pit.classList.remove("open");
        return;
      }
      // 只收上一行、开这一行，别的行不动
      var prev = moTable.querySelectorAll(".pit.open")[0];
      if (prev && prev.classList) {
        prev.classList.remove("open");
      }
      state.openRow = i;
      pit.classList.add("open");
    });
    moTable.addEventListener("change", function (e) {
      var t = e.target;
      // 整单备注：不在任何 .pit 行里，先于行内字段处理（change 即存，随整单一起保存）
      if (t.classList && t.classList.contains("mo-order-note")) {
        state.note = String(t.value || "");
        save();
        return;
      }
      var i = rowIndex(t);
      var it = state.rows[i];
      if (!it) {
        return;
      }
      if (t.classList && t.classList.contains("mo-chk")) {
        it.picked = t.checked ? 1 : 0;
        save();
        return;
      }
      if (t.classList && t.classList.contains("pi-code")) {
        // 编号归一 + 拦下库里没有的（进货单同款）。⚠️ 只能在 change 里做，不能 oninput
        var v = String(t.value || "").replace(/\s+/g, "").toUpperCase();
        var cc = canonicalCode(v, API.activePrefix ? API.activePrefix() : "A") || v;
        if (t.value !== cc) {
          t.value = cc;
        }
        if (cc && !findProduct(cc)) {
          if (!productsReady()) {
            API.toast("商品表还在读取，稍等一下再改", true);
          } else {
            API.toast("没有 " + cc + " 这个编号", true);
          }
          t.value = it.code || ""; // 还原成原值，别把好数据抹了
          return;
        }
        if (cc === it.code) {
          return;
        }
        // 同一款已经在单里 → 提示 + 高亮已有那一行（老板拍的口径）。输入框还原，
        // 数量要改去那行自己改 —— 不自动并数量，免得悄悄改了他不知道。
        for (var k = 0; k < state.rows.length; k++) {
          if (k !== i && String(state.rows[k].code) === cc) {
            API.toast(cc + " 已经在单里了", true);
            t.value = it.code || "";
            markRow(k);
            return;
          }
        }
        it.code = cc;
        refreshRowName(i); // 只更这一行的名称/小图，不重画
        save();
        return;
      }
      if (t.classList && t.classList.contains("pi-need")) {
        it.qty = num(t.value);
        save();
        return;
      }
      if (t.classList && t.classList.contains("pi-note")) {
        it.note = String(t.value || "");
        save();
      }
    });
  }

  // ---------- 批量操作菜单（老板 2026-12-05 晚：「全选」做成批量操作；19:40 改成按钮右下角小浮层） ----------
  // 三项：批量全选 / 批量取消勾选 / 批量删除（删**勾上的行**——勾选=要发给商家的行，
  // 先勾要删的再删，跟常规多选操作同一习惯）。一次删多行不可随手恢复 → 删前 confirm 一次
  // （清空同一个口径；展开块里的单行垃圾桶才是不确认直接删）。
  function openBatch() {
    if (state.busy) {
      return;
    }
    if (!state.rows.length) {
      API.toast("单子还是空的");
      return;
    }
    $("moBatchPop").hidden = false;
  }
  function closeBatch() {
    $("moBatchPop").hidden = true;
  }
  $("moAll").onclick = function () {
    if ($("moBatchPop").hidden) {
      openBatch();
    } else {
      closeBatch();
    }
  };
  // 点按钮和菜单以外的地方收起（弹出菜单的常规手势）
  document.addEventListener("click", function (e) {
    var pop = $("moBatchPop");
    if (pop && !pop.hidden && e.target && pop.contains && !pop.contains(e.target)) {
      var btn = $("moAll");
      if (!(btn && btn.contains && btn.contains(e.target))) {
        closeBatch();
      }
    }
  });
  function batchPick(on, label) {
    if (state.busy || !state.rows.length) {
      return;
    }
    for (var i = 0; i < state.rows.length; i++) {
      state.rows[i].picked = on ? 1 : 0;
    }
    closeBatch();
    render();
    save();
    API.toast(label);
  }
  $("moBatchAll").onclick = function () {
    batchPick(true, "已全部勾选");
  };
  $("moBatchNone").onclick = function () {
    batchPick(false, "已全部取消勾选");
  };
  $("moBatchDel").onclick = function () {
    if (state.busy || !state.rows.length) {
      return;
    }
    var n = state.rows.filter(function (r) {
      return !!r.picked;
    }).length;
    if (!n) {
      API.toast("先勾上要删的行", true);
      return;
    }
    if (!window.confirm("删除勾选的 " + n + " 行？删了不可恢复。")) {
      return;
    }
    state.rows = state.rows.filter(function (r) {
      return !r.picked;
    });
    state.openRow = -1;
    closeBatch();
    render();
    save();
    API.toast("已删 " + n + " 行");
  };

  // ---------- 加商品面板（点「＋」弹出）：输编号直接建行 ----------
  // 2026-12-05 晚老板终版口径：输入编号就建立该行；已在单里 → toast + 高亮已有那行；
  // 库里没有 → 提示没有、不给建行。加一行面板就关（不用连续输入），新行亮一下。
  // 数量不在这里填——建行后去那行的「需」格改（老板：不需要添加数字）。
  function openPick() {
    if (state.busy) {
      return;
    }
    $("moPickCode").value = "";
    $("moPickSheet").classList.add("show");
    $("moPickCode").focus();
  }
  function closePick() {
    $("moPickSheet").classList.remove("show");
    $("moPickCode").blur();
  }
  function addByCode(rawCode) {
    if (state.busy) {
      return;
    }
    var cc = canonicalCode(
      String(rawCode || "").replace(/\s+/g, "").toUpperCase(),
      API.activePrefix ? API.activePrefix() : "A"
    );
    if (!cc) {
      API.toast("先输个编号", true);
      return;
    }
    if (!findProduct(cc)) {
      // 库里没有 → 提示没有，不给建行（老板口径）。面板留着，他改个号还能接着加
      API.toast(productsReady() ? "没有 " + cc + " 这个编号" : "商品表还在读取，稍等一下", true);
      return;
    }
    for (var k = 0; k < state.rows.length; k++) {
      if (String(state.rows[k].code) === cc) {
        API.toast(cc + " 已经在单里了", true);
        closePick(); // 收起面板，让他看见高亮的那一行（面板盖着就白亮了）
        markRow(k);
        return;
      }
    }
    state.rows.push({
      id: 0,
      code: cc,
      qty: 1, // 需要几件去那行的「需」格改
      note: "",
      picked: 1, // 新加的默认勾上：这张单默认就是要发出去的
      sort: state.rows.length,
    });
    render();
    save();
    API.toast("已加 " + cc);
    closePick(); // 加一行就关（老板：不用连续输入）——新行亮一下，长单里一眼看到
    markRow(state.rows.length - 1);
  }
  // 编号格里按回车＝添加（手机键盘的「前往」也是回车）。取消/完成撤了（老板 19:55）：
  // 关面板点面板外的黑蒙就行，加完自动关。
  $("moPickAdd").onclick = function () {
    addByCode($("moPickCode").value);
  };
  $("moPickCode").addEventListener("keydown", function (e) {
    if (e.key === "Enter" || e.keyCode === 13) {
      addByCode($("moPickCode").value);
    }
  });
  $("moPickSheet").onclick = function (e) {
    if (e.target === $("moPickSheet")) {
      closePick();
    }
  };

  // ---------- 底部通栏 + 右下角「＋」 ----------
  var fab = $("moFab");
  if (fab) {
    fab.onclick = openPick;
  }

  // ---------- 导出：直接生成长图（无弹层、无 Excel，只画勾选行） ----------
  /** 载一张商品原图；15 秒还没回来就当没图（导图别被一张坏图卡死） */
  function loadImage(url) {
    return new Promise(function (resolve) {
      var img = new Image();
      var done = false;
      var finish = function (ok) {
        if (done) {
          return;
        }
        done = true;
        clearTimeout(timer);
        resolve(ok ? img : null);
      };
      var timer = setTimeout(function () {
        finish(false);
      }, 15000);
      img.onload = function () {
        finish(true);
      };
      img.onerror = function () {
        finish(false);
      };
      img.src = url;
    });
  }

  /** 文本按宽度折行（中文逐字、英文整词尽量不拆）；显式 \n 保留。跟样品做货单同一个算法 */
  function wrapCanvasText(ctx, text, maxWidth) {
    var out = [];
    String(text || "").split(/\r?\n/).forEach(function (para) {
      if (!para) {
        out.push("");
        return;
      }
      var tokens = para.split(/\s+/).filter(Boolean);
      var cur = "";
      for (var t = 0; t < tokens.length; t++) {
        var pieces = [];
        if (ctx.measureText(tokens[t]).width > maxWidth) {
          var piece = "";
          for (var c = 0; c < tokens[t].length; c++) {
            var ch = tokens[t].charAt(c);
            if (piece && ctx.measureText(piece + ch).width > maxWidth) {
              pieces.push(piece);
              piece = ch;
            } else {
              piece += ch;
            }
          }
          if (piece) {
            pieces.push(piece);
          }
        } else {
          pieces.push(tokens[t]);
        }
        for (var p = 0; p < pieces.length; p++) {
          var joiner = cur && /[A-Za-z0-9]$/.test(cur) && /^[A-Za-z0-9]/.test(pieces[p]) ? " " : "";
          if (cur && ctx.measureText(cur + joiner + pieces[p]).width > maxWidth) {
            out.push(cur);
            cur = pieces[p];
          } else {
            cur = cur ? cur + joiner + pieces[p] : pieces[p];
          }
        }
      }
      out.push(cur);
    });
    return out;
  }

  /**
   * 导出长图 PNG（前端 canvas 现画，不经过后端）：只画**勾选且有编号**的行，
   * 四列 图片/名称/需/备注。图框 260×300 —— 老板：进货单那张图里的图太小。
   * 尽量**一张**长图：装不下先降清晰度（图小一点），特别长的单才切开（每张都带表头）。
   */
  function exportImage() {
    if (state.busy) {
      return;
    }
    var rows = state.rows.filter(function (r) {
      return !!r.picked && String(r.code || "").trim();
    });
    if (!rows.length) {
      API.toast("先勾选要发给商家的行", true);
      return;
    }
    setBusy(true, "导出中…");
    API.toast("正在生成长图…");
    var jobs = rows.map(function (r) {
      // imgUrl 签名是 (code, name, size, show)：原图是第 3 参 size="full"
      return loadImage(API.imgUrl(r.code, "", "full"));
    });
    Promise.all(jobs).then(function (imgs) {
      // 列宽（逻辑 px）：图片 / 名称 / 需 / 备注
      var W = 1200;
      var pad = 20;
      var cols = [300, 220, 70, 0];
      cols[3] = W - pad * 2 - cols[0] - cols[1] - cols[2] - 4 * 12;
      var lineH = 18;
      var headerH = 44;
      var rowPad = 12;
      var measureCtx = document.createElement("canvas").getContext("2d");
      measureCtx.font = "14px sans-serif";
      var noteLines = rows.map(function (r) {
        return wrapCanvasText(measureCtx, r.note, cols[3] - rowPad * 2);
      });
      var nameLines = rows.map(function (r) {
        var p = findProduct(r.code);
        return wrapCanvasText(measureCtx, p ? p.name || "" : "", cols[1] - rowPad * 2);
      });
      // 图片框统一尺寸：同框、不裁剪，原比例 contain 居中/留白。
      // 框高 300→240→200（老板 20:10 先缩到 240，20:24 再缩：240 看着完全够，再小点一张能装更多行）
      var IMG_FRAME_W = cols[0] - rowPad * 2;
      var IMG_FRAME_H = 200;
      var heights = rows.map(function (r, i) {
        var h = IMG_FRAME_H + rowPad * 2;
        h = Math.max(h, 20 + noteLines[i].length * lineH + rowPad * 2);
        h = Math.max(h, 20 + nameLines[i].length * lineH + rowPad * 2);
        return h;
      });
      // ⭐ 尽量**拼成一张**长图（老板 20:10：为啥有 2 张）。浏览器 canvas 有面积上限
      //   （iOS Safari ≈16.7M 像素²，超了画出来直接是白板）：先按 2x 试，装不下就把
      //   清晰度按比例降（老板：小一点点），降到 1x 还装不下（行数特别多）才切开。
      var MAX_PX = 15000000; // 留 ~10% 余量
      var totalAll = headerH + heights.reduce(function (a, b) { return a + b; }, 0) + pad;
      var scale = 2;
      var chunks = [rows.length]; // 每张图的行区间（这里只有一张 = 全部行）
      if (W * totalAll * scale * scale > MAX_PX) {
        scale = Math.sqrt(MAX_PX / (W * totalAll));
        if (scale < 1) {
          // 缩到 1x 仍装不下：按行切（每张最多放 maxRows 行，按最高的行算保准不超）
          scale = 1;
          var maxRowH = Math.max.apply(null, heights);
          var per = Math.max(1, Math.floor((MAX_PX / W - headerH - pad) / maxRowH));
          chunks = [];
          for (var s = 0; s < rows.length; s += per) {
            chunks.push(Math.min(per, rows.length - s));
          }
        }
      }
      var parts = [];
      var off = 0;
      for (var p = 0; p < chunks.length; p++) {
        var i0 = off;
        var i1 = off + chunks[p];
        off = i1;
        parts.push({
          rows: rows.slice(i0, i1),
          imgs: imgs.slice(i0, i1),
          heights: heights.slice(i0, i1),
          noteLines: noteLines.slice(i0, i1),
          nameLines: nameLines.slice(i0, i1),
          total: headerH + heights.slice(i0, i1).reduce(function (a, b) { return a + b; }, 0) + pad,
        });
      }
      function drawPart(part) {
        if (part.total * scale > 30000) {
          throw new Error("这张图超过浏览器 canvas 上限");
        }
        var canvas = document.createElement("canvas");
        canvas.width = Math.round(W * scale);
        canvas.height = Math.round(part.total * scale);
        var ctx = canvas.getContext("2d");
        ctx.scale(scale, scale);
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, W, part.total);
        ctx.font = "14px sans-serif";
        // 列左边界：x0(0)=图片列，x0(3)=备注列
        function x0(col) {
          var x = pad;
          for (var c = 0; c < col; c++) {
            x += cols[c] + 12;
          }
          return x;
        }
        // 表头
        ctx.fillStyle = "#eef5f2";
        ctx.fillRect(0, 0, W, headerH);
        ctx.fillStyle = "#1f2937";
        var labels = ["图片", "名称", "需", "备注"];
        var x = pad;
        for (var h = 0; h < labels.length; h++) {
          var w = h === labels.length - 1 ? cols[3] : cols[h];
          ctx.fillText(labels[h], h === 2 ? x + (w - ctx.measureText(labels[h]).width) / 2 : x, 28);
          x += w + 12;
        }
        // 行
        var y = headerH;
        for (var i = 0; i < part.rows.length; i++) {
          var r = part.rows[i];
          var rowH = part.heights[i];
          var lineY = y + 20;
          // 名称（左对齐，折行）
          ctx.fillStyle = "#111827";
          for (var n = 0; n < part.nameLines[i].length; n++) {
            ctx.fillText(part.nameLines[i][n], x0(1), lineY + n * lineH);
          }
          // 图片：统一框、原比例 contain，不裁剪；框内居中/留白
          var img = part.imgs[i];
          var boxX = x0(0);
          var boxY = y + rowPad;
          var boxW = IMG_FRAME_W;
          var boxH = IMG_FRAME_H;
          ctx.strokeStyle = "#e5e7eb";
          ctx.lineWidth = 1;
          ctx.strokeRect(boxX + 0.5, boxY + 0.5, boxW - 1, boxH - 1);
          if (img && img.naturalWidth && img.naturalHeight) {
            var ratio = Math.min(boxW / img.naturalWidth, boxH / img.naturalHeight);
            var dw = img.naturalWidth * ratio;
            var dh = img.naturalHeight * ratio;
            ctx.drawImage(img, boxX + (boxW - dw) / 2, boxY + (boxH - dh) / 2, dw, dh);
          } else {
            ctx.fillStyle = "#9ca3af";
            ctx.fillText("无图", boxX + (boxW - ctx.measureText("无图").width) / 2, boxY + boxH / 2);
          }
          // 需（居中，加粗字号大一点——发给商家看的就是这个数）
          ctx.fillStyle = "#111827";
          ctx.font = "bold 18px sans-serif";
          var qtyTxt = String(num(r.qty));
          ctx.fillText(qtyTxt, x0(2) + (cols[2] - ctx.measureText(qtyTxt).width) / 2, lineY + 2);
          ctx.font = "14px sans-serif";
          // 备注（左对齐，折行）
          ctx.fillStyle = "#111827";
          for (var k = 0; k < part.noteLines[i].length; k++) {
            ctx.fillText(part.noteLines[i][k], x0(3), lineY + k * lineH);
          }
          // 行分隔线
          ctx.fillStyle = "#e5e7eb";
          ctx.fillRect(0, y + rowH - 0.5, W, 0.5);
          y += rowH;
        }
        return canvas;
      }
      var files = parts.map(function (part, idx) {
        // 文件名前缀「甜甜商品进货单」（老板 20:24 拍的）
        var base = "甜甜商品进货单_" + today();
        if (parts.length > 1) {
          base += "_" + (idx + 1);
        }
        return {
          b64: drawPart(part).toDataURL("image/png").split(",")[1],
          name: base + ".png",
        };
      });
      // 一张一张下载：同一拍里连点多个 a[download]，有的浏览器只落第一个
      var dlOne = function (i) {
        if (i >= files.length) {
          setBusy(false);
          API.toast("已下载 " + files.length + " 张长图（" + rows.length + " 行）");
          return;
        }
        API.saveB64As(files[i].b64, files[i].name, "image/png");
        setTimeout(function () {
          dlOne(i + 1);
        }, 350);
      };
      dlOne(0);
    }).catch(function () {
      setBusy(false);
      API.toast("生成长图失败，稍后再试", true);
    });
  }
  $("moExport").onclick = function () {
    exportImage();
  };

  // ---------- 清空 ----------
  $("moClear").onclick = function () {
    if (state.busy) {
      return;
    }
    if (!state.rows.length) {
      API.toast("草稿已经是空的");
      return;
    }
    if (!window.confirm("清空整张商家进货单？" + state.rows.length + " 行都会删掉，不可恢复。")) {
      return;
    }
    state.saveSeq = Date.now(); // 清空也带回声号：别的端收到空草稿会跟着清
    invoke("merchantOrderClear", { saveSeq: state.saveSeq }).then(function () {
      state.rows = [];
      state.note = ""; // 整单备注跟着单子一起清
      state.openRow = -1;
      render();
      API.toast("已清空");
    }).catch(function () {
      API.toast("清空失败，稍后再试", true);
    });
  };

  // 进屏先读一次（切工具页回来数据还在；不缓存，后端是唯一真相）
  load();
})();
