/**
 * 订单解析（2026-11-27）← 工具页「📊 订单解析」
 *
 * 把 VS Code 端「每日销售 · 订单统计」搬到网页版：平台导出的订单 Excel 传上来，
 * 拆名称列末段提编号、按数量列加权聚合，表格标红（库里没有）/标橙（多种写法）/灰字（无编号）。
 * 解析口径全在后端 handlers/orderstat.ts（那边有单测钉着），这里只管交互与渲染 —— 跟电脑端同一句话。
 *
 * 与电脑端的差异（网页/手机的物理差异，不是口径分歧）：
 *  · 选文件 = 浏览器 <input type=file> 读 base64 上传 → 后端 orderStatUpload 落临时文件；
 *    电脑端是文件对话框（orderStatPick）。之后 orderStatRun 拿同一个 path 重读，口径不变。
 *  · 导出 = orderStatExportB64 内存转 base64 回传，浏览器存文件（「不落盘导出照抄进货单」）。
 *  · 框选/列显隐 2026-11-27 老板点名补上（主要在电脑浏览器用）：拖框选只高亮、Ctrl+C /
 *    右键「复制选中」/ 双击单格复制（TSV，粘进 Excel 自动分列）—— 电脑端同款口径；
 *    列显隐小胶囊点一下藏/显、至少留一列、本机记住。粘贴文本类交互手机上没有，不搬。
 *
 * 宽屏：这屏**不进** app.js 的 DRAWER_SCREENS —— 老板要「宽屏打开跟商品一样全屏」，
 * 不是 440px 抽屉。屏是全屏的，但卡本体在宽屏收窄居中（按钮拉到 1400px 太宽，老板 2026-11-27 点名）。
 *
 * 摘掉这个功能：删本文件 + orderstat.css + index.html 里三处（css/script/section）+ toolkit.js 一张卡。
 */
(function () {
  var API = window.Cherysis;
  if (!API) {
    return;
  }
  var $ = API.$;
  var esc = API.esc;
  var invoke = API.invoke;
  var toast = API.toast;

  var st = {
    path: "", // 后端临时文件路径（orderStatLoaded 回来才有）
    name: "",
    columns: [],
    rows: [],
    stats: null,
    sortKey: "count",
    sortDir: -1, // 默认数量从高到低（电脑端同款口径）
    sel: null, // 框选区 {r1,c1,r2,c2}：行号（渲染顺序）× 可见列下标
    selAnchor: null,
    colPref: null, // 列显隐，本机记住
  };

  var COLS = ["code", "orderName", "count", "status"];
  var COL_LABEL = { code: "编号", orderName: "订单名称", count: "数量", status: "状态" };
  var COLS_KEY = "cherysis_ost_cols";

  /** 列显隐偏好：懒加载 + 兜底（读不到/写不进就退回全显，功能不受影响） */
  function colPref() {
    if (!st.colPref) {
      var p = {};
      try {
        p = JSON.parse(localStorage.getItem(COLS_KEY) || "{}") || {};
      } catch (e) {
        p = {};
      }
      p.hidden = p.hidden || {};
      st.colPref = p;
    }
    return st.colPref;
  }
  function colPrefSave() {
    try {
      localStorage.setItem(COLS_KEY, JSON.stringify(colPref()));
    } catch (e) {
      /* 本次会话内仍生效 */
    }
  }
  function colHidden(key) {
    return !!colPref().hidden[key];
  }
  /** 当前可见列：渲染 / 框选 / 复制都按它算 */
  function visibleCols() {
    return COLS.filter(function (k) {
      return !colHidden(k);
    });
  }

  // ===== 解析规则（与电脑端同款：改动落本机、随「开始统计」发给后端、后端白名单把关）=====
  var RULE_KEY = "cherysis_ost_rule";
  var RULE_DEFAULT = { seg: ";", tail: "-", pos: "tail", codeLen: 4, prefix: "", paren: true };
  var rule = null;
  function ruleGet() {
    if (!rule) {
      try {
        rule = JSON.parse(localStorage.getItem(RULE_KEY) || "null") || null;
      } catch (e) {
        rule = null;
      }
      rule = rule || JSON.parse(JSON.stringify(RULE_DEFAULT));
    }
    return rule;
  }
  function ruleSave() {
    try {
      localStorage.setItem(RULE_KEY, JSON.stringify(ruleFromUi()));
    } catch (e) {
      /* 记不住不影响功能 */
    }
  }
  function ruleFromUi() {
    var seg = $("ostRuleSeg").value;
    var tail = ($("ostRuleTail").value || "").trim().slice(0, 3) || "-";
    var pos = $("ostRulePos").value;
    var prefix = ($("ostRulePrefix").value || "").trim().slice(0, 1);
    return {
      seg: seg === ";" || seg === "、" || seg === "," ? seg : ";",
      tail: tail,
      pos: pos === "first" || pos === "all" ? pos : "tail",
      codeLen: $("ostRuleLen").value === "6" ? 6 : 4,
      prefix: /^[A-Za-z]$/.test(prefix) ? prefix.toUpperCase() : "",
      paren: $("ostRuleParen").checked,
    };
  }
  function ruleToUi(r) {
    $("ostRuleSeg").value = r.seg;
    $("ostRuleTail").value = r.tail;
    $("ostRulePos").value = r.pos;
    $("ostRulePrefix").value = r.prefix || "";
    $("ostRuleLen").value = String(r.codeLen || 4);
    $("ostRuleParen").checked = r.paren !== false;
  }

  // ===== 提示条 =====
  function hint(text, bad) {
    var el = $("ostHint");
    el.textContent = text;
    el.classList.toggle("bad", !!bad);
  }

  // ===== 回包分发（invoke 的 posts 里挑自己认识的）=====
  // ⚠️ 每个 invoke 的 .then 都要 scan(j) —— posts 不会自己认领，漏了功能就静默不动
  function scan(j) {
    var posts = j.posts || [];
    for (var i = 0; i < posts.length; i++) {
      var m = posts[i];
      if (!m || !m.type) {
        continue;
      }
      if (m.type === "orderStatLoaded") {
        onLoaded(m);
      } else if (m.type === "orderStatResult") {
        onResult(m);
      } else if (m.type === "orderStatTry") {
        onTry(m);
      } else if (m.type === "orderStatFile") {
        API.saveB64As(
          m.b64,
          m.name || "订单品项统计.xlsx",
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        );
        toast("已下载 " + (m.name || "订单品项统计.xlsx") + "（" + (m.count || "?") + " 条）");
      }
    }
    return posts;
  }

  // ===== 复制（各功能文件自持一份：https 用 clipboard，http 老路 textarea+execCommand）=====
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(
        function () {
          toast("已复制 ✅");
        },
        function () {
          copyFallback(text);
        },
      );
    } else {
      copyFallback(text);
    }
  }
  function copyFallback(text) {
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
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
    toast(ok ? "已复制 ✅" : "复制失败，手动选区复制", !ok);
  }

  // ===== 选文件 → 上传 =====
  function onFile() {
    var inp = $("ostFile");
    var f = inp.files && inp.files[0];
    inp.value = ""; // 同一个文件再选一次也要能触发 change
    if (!f) {
      return;
    }
    hint("读取中…");
    var fr = new FileReader();
    fr.onload = function () {
      var b64 = String(fr.result || "").replace(/^data:[^;]*;base64,/, "");
      hint("上传解析中…");
      invoke("orderStatUpload", { b64: b64, name: f.name })
        .then(function (j) {
          var got = scan(j).some(function (m) { return m && m.type === "orderStatLoaded"; });
          if (!got) {
            // 后端 log 已说明原因（扩展名/大小/读不了），提示条给一条兜底
            hint("没解析成功，看「设置」页的日志", true);
          }
        })
        .catch(function (err) {
          hint("上传失败：" + (err && err.message ? err.message : "网络出错"), true);
        });
    };
    fr.onerror = function () {
      hint("文件读不出来", true);
    };
    fr.readAsDataURL(f);
  }

  // orderStatLoaded：填两个下拉（自动猜的列已选中、都可换），清掉旧表
  function onLoaded(m) {
    st.path = String(m.path || "");
    st.name = String(m.name || "");
    st.columns = Array.isArray(m.columns) ? m.columns : [];
    var g = m.guess || {};
    fillSel($("ostNameCol"), st.columns, g.nameCol, true, "（未选）");
    fillSel($("ostQtyCol"), st.columns, g.qtyCol, true, "（无 = 每行记 1 件）");
    $("ostColsRow").hidden = false;
    $("ostRun").hidden = false;
    $("ostRun").disabled = false;
    // 换文件 = 旧表跟旧文件对应，清掉（电脑端同款口径）
    st.rows = [];
    st.stats = null;
    st.sel = null;
    st.selAnchor = null;
    $("ostExport").hidden = true;
    paintStats();
    renderToggles();
    renderTable();
    hint(
      "已读 " + st.name + "：" + (m.rowCount || 0) + " 行。名称列(X)与数量列(Y)是自动猜的、都能换；确认后点「开始统计」。",
    );
  }

  function fillSel(sel, columns, picked, allowEmpty, emptyLabel) {
    sel.innerHTML = "";
    if (allowEmpty) {
      var opt = document.createElement("option");
      opt.value = "";
      opt.textContent = emptyLabel || "（无）";
      sel.appendChild(opt);
    }
    for (var i = 0; i < columns.length; i++) {
      var o = document.createElement("option");
      o.value = columns[i];
      o.textContent = columns[i];
      sel.appendChild(o);
    }
    sel.value = picked && columns.indexOf(picked) >= 0 ? picked : allowEmpty ? "" : columns[0] || "";
  }

  // ===== 统计 =====
  function run() {
    if (!st.path) {
      hint("先选一份订单导出表", true);
      return;
    }
    if (!$("ostNameCol").value) {
      hint("名称列(X)必须选，编号是从它末段提的", true);
      return;
    }
    ruleSave();
    $("ostRun").disabled = true;
    hint("统计中…");
    invoke("orderStatRun", {
      path: st.path,
      nameCol: $("ostNameCol").value,
      qtyCol: $("ostQtyCol").value,
      rule: ruleFromUi(),
    })
      .then(function (j) {
        $("ostRun").disabled = false;
        scan(j);
        if (!(j.posts || []).some(function (m) { return m && m.type === "orderStatResult"; })) {
          hint("统计没跑成，看「设置」页的日志", true);
        }
      })
      .catch(function (err) {
        $("ostRun").disabled = false;
        hint("统计失败：" + (err && err.message ? err.message : "网络出错"), true);
      });
  }

  function onResult(m) {
    st.rows = Array.isArray(m.rows) ? m.rows : [];
    st.stats = m.stats || null;
    st.sel = null;
    st.selAnchor = null;
    st.sortKey = "count";
    st.sortDir = -1;
    $("ostExport").hidden = st.rows.length === 0;
    var s = st.stats || {};
    var t =
      "统计完成：" + (s.lineCount ?? "?") + " 行订单 → " + st.rows.length + " 个品项、共 " + (s.totalQty ?? "?") + " 件";
    if (s.unknownCount) {
      t += "；库里没有 " + s.unknownCount + " 条（标红）";
    }
    if (s.noCodeCount) {
      t += "；无编号 " + s.noCodeCount + " 条（灰字）";
    }
    t += "。框选后 Ctrl+C / 右键复制，双击单格直接复制。";
    hint(t);
    paintStats();
    renderToggles();
    renderTable();
  }

  // ===== 表格 =====
  function sortedRows() {
    var key = st.sortKey;
    var dir = st.sortDir;
    return st.rows.slice().sort(function (a, b) {
      if (key === "count") {
        return ((Number(a.count) || 0) - (Number(b.count) || 0)) * dir;
      }
      var av = String(a[key] ?? "");
      var bv = String(b[key] ?? "");
      return av.localeCompare(bv, "zh-CN") * dir;
    });
  }

  /** 行的颜色：红=库里没有、灰=无编号（电脑端同一套语义） */
  function rowClass(r) {
    if (!r.code) {
      return "os-nocode";
    }
    return r.known ? "" : "os-unknown";
  }
  function statusOf(r) {
    if (!r.code) {
      return "无编号";
    }
    if (!r.known) {
      return "库里没有";
    }
    return r.onSale ? "在售" : "已下架";
  }
  /** 悬浮看全文（多种写法逐行 + 库内对照）—— 电脑端 ostNameTitle 同款 */
  function nameTitle(r) {
    var names = r.names && r.names.length > 1 ? r.names : [r.orderName || ""];
    var lines = [];
    for (var i = 0; i < names.length; i++) {
      lines.push(names.length > 1 ? "写法" + (i + 1) + "：" + names[i] : names[i]);
    }
    if (r.code && r.known) {
      lines.push("库内：" + r.dbName + (r.onSale ? "（在售）" : "（已下架）"));
    }
    return lines.join("\n");
  }
  /** 单元格纯文本（复制用）：名称列多写法拼 " / "，装饰徽标不算数 —— 电脑端同款口径 */
  function cellText(r, key) {
    if (key === "orderName") {
      return (r.names || []).length > 1 ? r.names.join(" / ") : r.orderName || "";
    }
    if (key === "status") {
      return statusOf(r);
    }
    if (key === "code") {
      return r.code || "（无编号）";
    }
    return String(r.count ?? "");
  }

  /** 列显隐小胶囊（表格上方）：on=在显示、off=藏了（划线+半透明）—— 电脑端同款 */
  function renderToggles() {
    var tg = $("ostColToggles");
    if (!st.rows.length) {
      tg.hidden = true;
      tg.innerHTML = "";
      return;
    }
    tg.hidden = false;
    tg.innerHTML = COLS.map(function (k) {
      var hidden = colHidden(k);
      return (
        '<button type="button" class="os-tg' + (hidden ? " off" : "") + '" data-ost-tg="' + k + '">' +
        COL_LABEL[k] + "</button>"
      );
    }).join("");
    tg.querySelectorAll("[data-ost-tg]").forEach(function (b) {
      b.onclick = function () {
        var k = this.dataset.ostTg;
        var pref = colPref();
        if (pref.hidden[k]) {
          delete pref.hidden[k];
        } else {
          if (visibleCols().length <= 1) {
            hint("至少留一列，不然没表可看", true);
            return;
          }
          pref.hidden[k] = true;
        }
        colPrefSave();
        // 列一变 cellIndex 对的列就换了 —— 旧选区直接清，宁缺毋错（电脑端同款）
        st.sel = null;
        st.selAnchor = null;
        renderToggles();
        renderTable();
      };
    });
  }

  function renderTable() {
    var wrap = $("ostTableWrap");
    var rows = sortedRows();
    if (!rows.length) {
      wrap.hidden = true;
      wrap.innerHTML = "";
      return;
    }
    wrap.hidden = false;
    var s = st.stats || {};
    var cols = visibleCols();
    var head = cols
      .map(function (k) {
        var active = st.sortKey === k;
        var arrow = active ? (st.sortDir === 1 ? "▲" : "▼") : "▼";
        return (
          '<th><span>' + COL_LABEL[k] + '</span><button type="button" class="os-sort' +
          (active ? " on" : "") + '" data-ost-sort="' + k + '">' + arrow + "</button></th>"
        );
      })
      .join("");
    var body = rows
      .map(function (r, i) {
        var multi = (r.names || []).length > 1;
        // ⚠️ 这里拼的是**整颗 td**，外层不许再包 <td> —— 包了两层 HTML 解析会错位，
        // 列全偏（nth-child 取到别的列），2026-11-27 E2E 抓过
        var tds = cols
          .map(function (k) {
            if (k === "code") {
              return "<td>" + (r.code ? "<b>" + esc(r.code) + "</b>" : "（无编号）") + "</td>";
            }
            if (k === "orderName") {
              return (
                '<td class="os-namecell"><span class="os-name" title="' + esc(nameTitle(r)) + '">' +
                esc(r.orderName || "") + "</span>" +
                (multi ? '<span class="os-badge">' + r.names.length + " 种写法</span>" : "") +
                "</td>"
              );
            }
            if (k === "count") {
              return "<td>" + String(Number(r.count) || 0) + "</td>";
            }
            return "<td>" + esc(statusOf(r)) + "</td>";
          })
          .join("");
        return '<tr class="' + rowClass(r) + '" data-ost-i="' + i + '">' + tds + "</tr>";
      })
      .join("");
    var footCells = cols
      .map(function (k) {
        if (k === "code") {
          return "<td>合计</td>";
        }
        if (k === "orderName") {
          return (
            "<td>" + rows.length + " 个品项" +
            (s.unknownCount ? " · 库里没有 " + s.unknownCount : "") +
            (s.noCodeCount ? " · 无编号 " + s.noCodeCount + " 条 " + (s.noCodeQty || 0) + " 件" : "") +
            "</td>"
          );
        }
        if (k === "count") {
          return "<td>" + (s.totalQty ?? "?") + "</td>";
        }
        return "<td></td>";
      })
      .join("");
    wrap.innerHTML = "<table><thead><tr>" + head + "</tr></thead><tbody>" + body + "</tbody><tfoot><tr>" + footCells + "</tr></tfoot></table>";
    // 排序箭头重挂（innerHTML 重建了 DOM，旧闭包全没了）
    wrap.querySelectorAll("[data-ost-sort]").forEach(function (b) {
      b.onclick = function () {
        var k = this.dataset.ostSort;
        if (st.sortKey === k) {
          st.sortDir = -st.sortDir;
        } else {
          st.sortKey = k;
          st.sortDir = k === "count" ? -1 : 1;
        }
        // 排序打乱行序，旧选区对着的是旧排列 —— 直接清掉，宁缺毋错（电脑端同款）
        st.sel = null;
        st.selAnchor = null;
        renderTable();
      };
    });
    applySel();
  }

  // ===== 框选（电脑端同款：拖选只高亮，复制走 Ctrl+C / 右键 / 双击单格）=====
  function cellOf(el) {
    var td = el && el.closest ? el.closest("td") : null;
    var tr = td && td.closest ? td.closest("tr[data-ost-i]") : null;
    if (!td || !tr || !$("ostTableWrap").contains(td)) {
      return null;
    }
    return { r: Number(tr.dataset.ostI), c: td.cellIndex, td: td };
  }
  function applySel() {
    var wrap = $("ostTableWrap");
    wrap.querySelectorAll("td.os-sel").forEach(function (td) {
      td.classList.remove("os-sel");
    });
    var s = st.sel;
    if (!s) {
      return;
    }
    var r1 = Math.min(s.r1, s.r2);
    var r2 = Math.max(s.r1, s.r2);
    var c1 = Math.min(s.c1, s.c2);
    var c2 = Math.max(s.c1, s.c2);
    wrap.querySelectorAll("tr[data-ost-i]").forEach(function (tr) {
      var r = Number(tr.dataset.ostI);
      if (r < r1 || r > r2) {
        return;
      }
      tr.querySelectorAll("td").forEach(function (td) {
        var c = td.cellIndex;
        if (c >= c1 && c <= c2) {
          td.classList.add("os-sel");
        }
      });
    });
  }
  /** 选区拼 TSV（列间 \t、行间 \n），粘进 Excel 自动分列。列按**可见列**取（电脑端同款） */
  function selectionText() {
    var s = st.sel;
    if (!s) {
      return "";
    }
    var rows = sortedRows();
    var cols = visibleCols();
    var r1 = Math.min(s.r1, s.r2);
    var r2 = Math.max(s.r1, s.r2);
    var c1 = Math.min(s.c1, s.c2);
    var c2 = Math.max(s.c1, s.c2);
    var lines = [];
    for (var r = r1; r <= r2; r++) {
      var row = rows[r];
      if (!row) {
        continue;
      }
      var cells = [];
      for (var c = c1; c <= c2; c++) {
        cells.push(cellText(row, cols[c] || "code"));
      }
      lines.push(cells.join("\t"));
    }
    return lines.join("\n");
  }

  // ===== 右键小菜单（复制选中）：app.js 的 #ctxMenu 是商品表自己的，这里自持一颗小窗 =====
  var ctxMenu = null;
  function ensureMenu() {
    if (ctxMenu) {
      return ctxMenu;
    }
    ctxMenu = document.createElement("div");
    ctxMenu.className = "os-ctx";
    ctxMenu.innerHTML =
      '<button type="button" data-ost-copy-range="sel">复制选中（TSV）</button>';
    document.body.appendChild(ctxMenu);
    ctxMenu.querySelectorAll("button").forEach(function (b) {
      b.onclick = function () {
        hideMenu();
        // 框选了多少就复制多少；单个格子的复制走双击 / Ctrl+C，菜单里不重复给入口
        var t = selectionText();
        if (t) {
          copyText(t);
        }
      };
    });
    return ctxMenu;
  }
  function hideMenu() {
    if (ctxMenu) {
      ctxMenu.style.display = "none";
    }
  }

  function bindTable() {
    var wrap = $("ostTableWrap");
    wrap.onmousedown = function (e) {
      hideMenu();
      // 排序箭头是按钮，不参与框选
      if (e.target.closest && e.target.closest("[data-ost-sort]")) {
        return;
      }
      var cell = cellOf(e.target);
      if (!cell || e.button !== 0) {
        return;
      }
      e.preventDefault(); // 拖选时别让浏览器选正文
      st.selAnchor = cell;
      st.sel = { r1: cell.r, c1: cell.c, r2: cell.r, c2: cell.c };
      applySel();
    };
    wrap.onmouseover = function (e) {
      if (!st.selAnchor) {
        return;
      }
      var cell = cellOf(e.target);
      if (!cell) {
        return;
      }
      st.sel = { r1: st.selAnchor.r, c1: st.selAnchor.c, r2: cell.r, c2: cell.c };
      applySel();
    };
    wrap.onmouseup = function () {
      // 松手只保留选区（高亮已在 mouseover 里画好），复制等 Ctrl+C / 右键
      st.selAnchor = null;
    };
    wrap.onmouseleave = function () {
      st.selAnchor = null;
    };
    wrap.ondblclick = function (e) {
      // 双击整格复制（有人习惯双击而不是划选）；点在名称展开区也照复制
      var cell = cellOf(e.target);
      if (cell) {
        copyText(cellText(sortedRows()[cell.r], visibleCols()[cell.c] || "code"));
      }
    };
    wrap.oncontextmenu = function (e) {
      var cell = cellOf(e.target);
      if (!cell) {
        return;
      }
      e.preventDefault();
      // 右键落在选区外：把选区改成右键那一格（电脑端同款）
      if (
        !st.sel ||
        cell.r < Math.min(st.sel.r1, st.sel.r2) ||
        cell.r > Math.max(st.sel.r1, st.sel.r2) ||
        cell.c < Math.min(st.sel.c1, st.sel.c2) ||
        cell.c > Math.max(st.sel.c1, st.sel.c2)
      ) {
        st.sel = { r1: cell.r, c1: cell.c, r2: cell.r, c2: cell.c };
        applySel();
      }
      var menu = ensureMenu();
      menu.style.display = "block";
      menu.style.left = Math.min(e.clientX, window.innerWidth - 170) + "px";
      menu.style.top = Math.min(e.clientY, window.innerHeight - 90) + "px";
    };
    // 点菜单外面收菜单
    document.addEventListener("mousedown", function (e) {
      if (ctxMenu && ctxMenu.style.display === "block" && !(e.target.closest && e.target.closest(".os-ctx"))) {
        hideMenu();
      }
    });
    // Ctrl+C：有选区且浏览器没在复制正文文本时，把选区复制走（电脑端同款）
    document.addEventListener("keydown", function (e) {
      if (!st.sel || !(e.ctrlKey || e.metaKey) || (e.key || "").toLowerCase() !== "c") {
        return;
      }
      var typing = document.activeElement;
      if (
        typing &&
        (typing.tagName === "INPUT" ||
          typing.tagName === "TEXTAREA" ||
          typing.isContentEditable)
      ) {
        return;
      }
      var text = selectionText();
      if (text) {
        e.preventDefault();
        copyText(text);
      }
    });
  }

  function paintStats() {
    var el = $("ostStats");
    var s = st.stats;
    if (!s) {
      el.hidden = true;
      el.innerHTML = "";
      return;
    }
    el.hidden = false;
    el.innerHTML =
      '<span class="os-stat">订单行 <b>' + (s.lineCount ?? "?") + "</b></span>" +
      '<span class="os-stat">品项 <b>' + st.rows.length + "</b></span>" +
      '<span class="os-stat">总件数 <b>' + (s.totalQty ?? "?") + "</b></span>" +
      (s.unknownCount ? '<span class="os-stat bad">库里没有 <b>' + s.unknownCount + "</b></span>" : "") +
      (s.noCodeCount ? '<span class="os-stat dim">无编号 <b>' + s.noCodeCount + "</b></span>" : "");
  }

  // ===== 导出（base64 回传 → 浏览器存文件）=====
  function exportExcel() {
    if (!st.rows.length) {
      hint("还没有统计结果，先点「开始统计」", true);
      return;
    }
    hint("生成 Excel 中…");
    invoke("orderStatExportB64", { rows: sortedRows() })
      .then(function (j) {
        // ⚠️ 先 scan(j)：orderStatFile（b64 回传）靠它走到 saveB64As，漏了就不下载
        var got = scan(j).some(function (m) { return m && m.type === "orderStatFile"; });
        if (!got && !j.__opFailed) {
          hint("没导出成功，看「设置」页的日志", true);
        }
      })
      .catch(function (err) {
        hint("导出失败：" + (err && err.message ? err.message : "网络出错"), true);
      });
  }

  // ===== 试跑（纯函数不碰库不碰文件，回包即时显示）=====
  function onTry(m) {
    var out = $("ostTryOut");
    var segs = Array.isArray(m.segs) ? m.segs : [];
    out.hidden = false;
    if (!segs.length) {
      out.textContent = "（文本框是空的，先粘几行订单名）";
      return;
    }
    var lines = segs.map(function (s) {
      var parts = (s.parts || [])
        .map(function (p) {
          return p.code ? p.name + " → " + p.code : p.name + " → ⚠提不到";
        })
        .join(" ｜ ");
      return parts || s.line + " → ⚠没拆出商品段";
    });
    out.textContent = lines.join("\n");
  }

  // ===== 接线 =====
  API.registerScreen("screen-orderstat", "tabTools");

  $("ostPick").onclick = function () {
    $("ostFile").click();
  };
  $("ostFile").onchange = onFile;
  $("ostRun").onclick = run;
  $("ostExport").onclick = exportExcel;
  $("ostTryBtn").onclick = function () {
    ruleSave();
    invoke("orderStatTry", { text: $("ostTryText").value, rule: ruleFromUi() }).then(scan);
  };
  $("ostRuleReset").onclick = function () {
    rule = JSON.parse(JSON.stringify(RULE_DEFAULT));
    ruleSave();
    ruleToUi(rule);
    $("ostTryOut").hidden = true;
    hint("解析规则已恢复默认口径");
  };
  // 折叠块第一次展开时把本机规则摆上去（不 open 不摆，免得闪）
  var ruleBox = $("ostRuleBox");
  ruleBox.addEventListener("toggle", function () {
    if (ruleBox.open) {
      ruleToUi(ruleGet());
    }
  });
  bindTable();
})();
