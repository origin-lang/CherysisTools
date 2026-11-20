/*
 * 客户页（随机路径 /p-xxxxxxxx）的前端逻辑。
 *
 * 只有三件事：拉一次数据、在本地筛选、分页显示。刻意**没有**：
 *   · 任何写请求（改字段/上下架/删图都不存在这条路上）；
 *   · 任何第三方脚本、图表库、框架 —— 客户网络不一定好，越轻越好。
 *
 * 筛选在本地做：几百件商品一次拉全（就 code + name 两个字段，几十 KB），
 * 打字时不用等网络，比每敲一个字打一次接口快得多。图是懒加载的，往下翻才拉。
 *
 * 分页（2026-11-14 老板要的）：548 件一屏铺下来手机上要滑很久，而且 Safari 对
 * 五百多个 <img> 会明显发烫。一页 60 件（3 列 × 20 行），DOM 仍然全量建好、
 * 只切 display —— 搜索 / 翻页都不用重建节点，也不会重复请求图片。
 */
(function () {
  var $ = function (id) {
    return document.getElementById(id);
  };

  var PAGE = 60;

  var state = {
    all: [],
    cards: [],
    q: "",
    total: 0,
    updatedAt: "",
    page: 1,
    pages: 1,
    // tab = 当前页签（cat=目录 / live=排品）；plan = 排品数据（进排品页签时拉一次）
    tab: "cat",
    plan: { groups: [], loaded: false },
  };

  function renderCard(it) {
    var el = document.createElement("article");
    el.className = "card";

    var shot = document.createElement("div");
    shot.className = "shot";
    var img = document.createElement("img");
    img.loading = "lazy";
    img.decoding = "async";
    img.alt = "";
    // 没有图 / 图读不到：留灰底 + 「无图」，别让卡片塌成半截
    img.addEventListener("error", function () {
      shot.classList.add("noimg");
    });
    img.src = it.cover;
    var none = document.createElement("span");
    none.className = "none";
    none.textContent = "无图";
    shot.appendChild(img);
    shot.appendChild(none);

    var meta = document.createElement("div");
    meta.className = "meta";
    var code = document.createElement("b");
    code.textContent = it.code;
    var name = document.createElement("span");
    name.textContent = it.name || "（未命名）";
    meta.appendChild(code);
    meta.appendChild(name);

    el.appendChild(shot);
    el.appendChild(meta);

    // 预先算好搜索串：筛选时只做一次字符串比较，不再碰 DOM 文本
    el.dataset.s = (String(it.code) + " " + String(it.name || "")).toUpperCase();
    return el;
  }

  function paintCount(shown) {
    var sub = $("sub");
    if (state.q) {
      sub.textContent = "筛出 " + shown + " / 共 " + state.total + " 件";
    } else {
      sub.textContent = "共 " + state.total + " 件";
    }
  }

  /**
   * 画翻页条（固定在屏幕底部）。
   * 版式与员工端列表页那条**完全一致**：`‹ 上一页` · `[1/7 页 ▾]` · `下一页 ›`。
   * 中间那颗是**跳页下拉**，不是页码格子：手机上弹系统自带的页列表（不用敲数字键盘），
   * 页数到几十页也不会把这一行撑爆 —— 老板说"员工网址那种更好用"，那就照搬，别再各做一套。
   *
   * ⚠️ 选项只在页数变了时才重填：每次渲染都重建 innerHTML，会把用户刚展开的页列表收回去。
   * ⚠️ 一页时不显示整条，同时摘掉 body 上的 has-pager —— 那个 class 是给列表留底部
   *    空间的，留着就是一片凭空多出来的空白。
   */
  function paintPager(shown) {
    var pager = $("pager");
    var on = state.pages > 1;
    var sel = $("pnum");
    pager.hidden = !on;
    document.body.classList.toggle("has-pager", on);
    $("prev").disabled = !on || state.page <= 1;
    $("next").disabled = !on || state.page >= state.pages;
    sel.disabled = !on;
    if (sel.dataset.pages !== String(state.pages)) {
      sel.dataset.pages = String(state.pages);
      var opts = "";
      for (var i = 1; i <= state.pages; i++) {
        opts += '<option value="' + i + '">' + i + "/" + state.pages + " 页</option>";
      }
      sel.innerHTML = opts;
    }
    sel.value = String(state.page);
    sel.title =
      "共 " + shown + " 件 · 第 " + state.page + "/" + state.pages + " 页（点这里跳到别的页）";
  }

  /**
   * 筛选 + 分页。
   * `reset` = 条件变了（打字 / 清空），回到第 1 页；单纯翻页传 false，
   * 否则一按「下一页」就被打回第一页 —— 那种 bug 用户只会觉得"点了没反应"。
   */
  function filter(reset) {
    if (reset) {
      state.page = 1;
    }
    var q = state.q.trim().toUpperCase();

    var hits = [];
    for (var i = 0; i < state.cards.length; i++) {
      if (!q || state.cards[i].dataset.s.indexOf(q) >= 0) {
        hits.push(state.cards[i]);
      }
    }

    state.pages = Math.max(1, Math.ceil(hits.length / PAGE));
    if (state.page > state.pages) {
      state.page = state.pages;
    }
    if (state.page < 1) {
      state.page = 1;
    }
    var from = (state.page - 1) * PAGE;
    var pageSet = new Set(hits.slice(from, from + PAGE));
    for (var j = 0; j < state.cards.length; j++) {
      state.cards[j].hidden = !pageSet.has(state.cards[j]);
    }

    paintCount(hits.length);
    paintPager(hits.length);

    var empty = $("empty");
    if (!state.total) {
      empty.hidden = false;
      empty.textContent = "这里还没有内容。";
    } else if (!hits.length) {
      empty.hidden = false;
      empty.textContent = "没有找到「" + state.q.trim() + "」。";
    } else {
      empty.hidden = true;
    }
    $("clear").hidden = !state.q;
  }

  function paintFoot() {
    var when = "";
    var t = Date.parse(state.updatedAt);
    if (!isNaN(t)) {
      var d = new Date(t);
      var p = function (n) {
        return (n < 10 ? "0" : "") + n;
      };
      when =
        p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
    }
    $("foot").textContent = when ? "数据更新于 " + when : "";
  }

  function showError(msg) {
    $("err").hidden = false;
    $("grid").hidden = true;
    $("empty").hidden = true;
    $("pager").hidden = true;
    document.body.classList.remove("has-pager");
    $("sub").textContent = msg || "连不上";
  }

  function load() {
    $("err").hidden = true;
    $("grid").hidden = false;
    $("sub").textContent = "正在读取…";
    fetch("/api/catalog", { cache: "no-store" })
      .then(function (r) {
        return r.json();
      })
      .then(function (j) {
        if (!j || j.ok === false) {
          throw new Error((j && j.error) || "读取失败");
        }
        state.all = j.items || [];
        state.total = state.all.length;
        state.updatedAt = j.updatedAt || "";
        var frag = document.createDocumentFragment();
        state.cards = state.all.map(function (it) {
          var c = renderCard(it);
          frag.appendChild(c);
          return c;
        });
        $("grid").innerHTML = "";
        $("grid").appendChild(frag);
        paintFoot();
        filter(true);
      })
      .catch(function () {
        // 网络断了 / 服务没起 / 隧道断了：给一句人话 + 重试，别留给浏览器白屏
        showError("暂时连不上");
      });
  }

  /**
   * 跳到第 n 页（页码按钮和「上一页/下一页」都走这里）。
   * 翻完滚回顶部 —— 不滚的话停在原来的位置，会以为没翻动。
   */
  function jump(n) {
    if (n < 1 || n > state.pages || n === state.page) {
      return;
    }
    state.page = n;
    filter(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function go(delta) {
    jump(state.page + delta);
  }

  // ===== 排品页签（2026-11-16）：只读展示这次直播排版 =====

  /** 排品格子：一张图 + 底部编号条，整格就是「下载原图」的链接 */
  function liveCellEl(item) {
    var a = document.createElement("a");
    a.className = "lcell";
    if (!item) {
      // 空格子：3×3 要摆够九个位置，没填的就是一块留白
      a.classList.add("off");
      return a;
    }
    a.href = item.dl;
    a.setAttribute("download", "");
    // 同源 <a download>：安卓直接存；iOS 会整图打开（长按也能存），两条路都通
    a.title = (item.name || item.code) + "（点住/点击下载原图）";
    var img = document.createElement("img");
    img.loading = "lazy";
    img.decoding = "async";
    img.alt = item.code;
    img.src = item.cover;
    img.addEventListener("error", function () {
      a.classList.add("noimg");
    });
    var b = document.createElement("b");
    b.textContent = item.code;
    a.appendChild(img);
    a.appendChild(b);
    return a;
  }

  /** 3×3 组布局：只画一次（搜索时只切显隐，不重建 —— 重建会让所有图重新请求） */
  function renderLiveGroups() {
    var box = $("liveGroups");
    box.innerHTML = "";
    state.plan.groups.forEach(function (g) {
      var card = document.createElement("section");
      card.className = "lgroup";
      var head = document.createElement("div");
      head.className = "lhead";
      head.textContent = "第 " + g.groupNo + " 组";
      var gridEl = document.createElement("div");
      gridEl.className = "lgrid";
      // 接口只回有货的格子，先按 slot_no 摊平成 1..9，空位补留白格
      var slots = new Array(10);
      g.cells.forEach(function (c) {
        slots[c.slot_no] = c;
      });
      for (var s = 1; s <= 9; s++) {
        gridEl.appendChild(liveCellEl(slots[s] || null));
      }
      card.appendChild(head);
      card.appendChild(gridEl);
      box.appendChild(card);
    });
  }

  /** 搜索结果里的单款卡片：图 + 编号/名称 + 明确的「下载原图」按钮 */
  function liveHitCard(it) {
    var el = document.createElement("article");
    el.className = "card";
    var shot = document.createElement("div");
    shot.className = "shot";
    var img = document.createElement("img");
    img.loading = "lazy";
    img.decoding = "async";
    img.alt = it.code;
    img.src = it.cover;
    img.addEventListener("error", function () {
      shot.classList.add("noimg");
    });
    var none = document.createElement("span");
    none.className = "none";
    none.textContent = "无图";
    shot.appendChild(img);
    shot.appendChild(none);

    var meta = document.createElement("div");
    meta.className = "meta";
    var code = document.createElement("b");
    code.textContent = it.code;
    var name = document.createElement("span");
    name.textContent = it.name || "（未命名）";
    meta.appendChild(code);
    meta.appendChild(name);
    if (it.hasImg !== false) {
      var dl = document.createElement("a");
      dl.className = "dl";
      dl.href = it.dl;
      dl.setAttribute("download", "");
      dl.textContent = "下载原图";
      meta.appendChild(dl);
    }

    el.appendChild(shot);
    el.appendChild(meta);
    return el;
  }

  /**
   * 排品页的筛选：无关键词 = 3×3 排版；有关键词 = 摊平成卡片，**只在排品里搜**
   * （编号 + 名称；排品外的商品不出现 —— 老板的原话："只能搜索这一个直播排品页面的编码"）。
   */
  function liveFilter() {
    var q = state.q.trim().toUpperCase();
    var flat = [];
    state.plan.groups.forEach(function (g) {
      g.cells.forEach(function (c) {
        flat.push(c);
      });
    });
    var groupsOn = !q;
    $("liveGroups").hidden = !groupsOn;
    $("liveHits").hidden = groupsOn;

    var empty = $("liveEmpty");
    if (groupsOn) {
      $("sub").textContent = state.plan.groups.length + " 组 · " + flat.length + " 款";
      empty.hidden = flat.length > 0;
      if (!flat.length) {
        empty.textContent = "还没有排品。";
      }
      return;
    }
    var hits = flat.filter(function (c) {
      return (String(c.code) + " " + String(c.name || "")).toUpperCase().indexOf(q) >= 0;
    });
    $("sub").textContent = "筛出 " + hits.length + " / " + flat.length + " 款";
    var box = $("liveHits");
    box.innerHTML = "";
    hits.forEach(function (c) {
      box.appendChild(liveHitCard(c));
    });
    empty.hidden = hits.length > 0;
    if (!hits.length) {
      empty.textContent = "排品里没有「" + state.q.trim() + "」。";
    }
  }

  /**
   * 排品「最近更新日期」常驻显示（2026-11-19，老板定的：今天也显示）——
   * 今天 → 「今天排的单」（灰调），非今天 → 「这是 M月D日 排的单」（琥珀提醒）。
   * 没排过/时间戳无效才藏。只比日期不比时刻（老板：不用时间点）。
   */
  function paintStamp(iso) {
    var el = $("liveStamp");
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

  function loadPlan() {
    fetch("/api/liveplan", { cache: "no-store" })
      .then(function (r) {
        return r.json();
      })
      .then(function (j) {
        if (!j || j.ok === false) {
          throw new Error((j && j.error) || "读取失败");
        }
        state.plan.groups = j.groups || [];
        paintStamp(j.planUpdated);
        state.plan.loaded = true;
        renderLiveGroups();
        liveFilter();
      })
      .catch(function () {
        state.plan.loaded = true;
        $("liveEmpty").hidden = false;
        $("liveEmpty").textContent = "暂时连不上，稍后再试。";
      });
  }

  /** 页签切换：目录 / 排品。搜索框是同一个，跟着页签换搜索范围 */
  function setTab(tab) {
    if (state.tab === tab) {
      return;
    }
    state.tab = tab;
    $("tabCat").classList.toggle("on", tab === "cat");
    $("tabLive").classList.toggle("on", tab === "live");
    var cat = tab === "cat";
    $("liveView").hidden = cat;
    $("grid").hidden = !cat;
    if (cat) {
      // 回目录：让 filter 把计数 / 翻页条 / 空态全部摆回来
      $("err").hidden = true;
      $("liveEmpty").hidden = true;
      filter(false);
    } else {
      // 排品没有翻页：整条收起来，连 body 让位用的 class 一起摘
      $("pager").hidden = true;
      document.body.classList.remove("has-pager");
      $("empty").hidden = true;
      if (!state.plan.loaded) {
        loadPlan();
      } else {
        liveFilter();
      }
    }
  }

  $("q").addEventListener("input", function (e) {
    state.q = e.target.value || "";
    if (state.tab === "live") {
      liveFilter();
    } else {
      filter(true);
    }
  });
  $("clear").addEventListener("click", function () {
    $("q").value = "";
    state.q = "";
    if (state.tab === "live") {
      liveFilter();
    } else {
      filter(true);
    }
    $("q").focus();
  });
  $("tabCat").addEventListener("click", function () {
    setTab("cat");
  });
  $("tabLive").addEventListener("click", function () {
    setTab("live");
  });
  $("prev").addEventListener("click", function () {
    go(-1);
  });
  $("next").addEventListener("click", function () {
    go(1);
  });
  // 中间那颗下拉：选完就跳（值就是页码，从 1 起）
  $("pnum").addEventListener("change", function (e) {
    jump(parseInt(e.target.value, 10) || 1);
  });
  $("retry").addEventListener("click", load);

  load();
})();
