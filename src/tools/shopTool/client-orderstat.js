// shopTool 前端模块（加载顺序第 4 个）：每日销售 · 订单统计
// 读平台订单导出表（名称列末段提编号 / 数量列加权）→ 框选复制 / 导出 Excel。
// 解析口径全在后端 handlers/orderstat.ts（那边有单测钉着），这里只管交互与渲染。
// 交互定稿（2026-11-18 老板）：
//   · 只摆两个下拉：名称列(X)、数量列(Y)（三个会误导人，编码列砍了——编号名称末段全提得到）；
//   · 默认按数量从高到低；表尾合计；
//   · 名称列显示**订单原文**、省略号截断、悬浮看全文（编号在左、原文对照）；
//   · 框选后**只高亮**，复制走右键菜单（复制选中）或 Ctrl+C，双击单格直接复制；
//     之前"松手就复制"太急（手一滑就污染剪贴板），老板当场质疑过。
// 2026-11-20 二改（老板拍板 B 档）：
//   · 排序**只认表头右侧箭头按钮**——点表头文字不排了（想框选/看表头不误触，
//     "一点表头就跳"的毛病从根上除掉）；排序会打乱行序，旧选区直接清掉；
//   · 列宽：表头右缘隐形手柄按住拖（只改 <col> 宽度不重画整表，选区/滚动都在），
//     双击手柄恢复默认宽；每列宽度落 localStorage 本机记住；
//   · 列显隐：表格上方四个小胶囊（编号/名称/数量/状态），点一下藏/显，
//     至少留一列；框选/复制/导出都按可见列算；状态同样落 localStorage。
    var ostState = {
      path: "",
      columns: [],
      rows: [],
      stats: null,
      sortKey: "count",
      sortDir: -1,
      // 框选区：{r1, c1, r2, c2} —— 行号（渲染顺序下标）与列下标，拖选过程中更新
      sel: null,
      selAnchor: null,
      // 列偏好（宽度 + 显隐），落 localStorage 本机记住（2026-11-20）
      colPref: null,
    };

    var $ost = (id) => document.getElementById(id);

    var OST_COL_KEYS = ["code", "orderName", "count", "status"];
    var OST_COL_DEFS = {
      code: { label: "编号", w: 110 },
      orderName: { label: "订单名称", w: 380 },
      count: { label: "数量", w: 90 },
      status: { label: "状态", w: 110 },
    };
    var OST_PREF_KEY = "ostColPref";

    /** 列偏好：懒加载 + 兜底（读不到/写不进 localStorage 就退回默认，功能不受影响） */
    function ostPref() {
      if (!ostState.colPref) {
        var p = {};
        try {
          p = JSON.parse(localStorage.getItem(OST_PREF_KEY) || "{}") || {};
        } catch (e) {
          p = {};
        }
        p.w = p.w || {};
        p.hidden = p.hidden || {};
        ostState.colPref = p;
      }
      return ostState.colPref;
    }
    function ostSavePref() {
      try {
        localStorage.setItem(OST_PREF_KEY, JSON.stringify(ostState.colPref));
      } catch (e) {
        /* 本次会话内仍然生效，只是下次打开回到默认 */
      }
    }
    function ostColW(key) {
      var w = Number(ostPref().w[key]);
      return w >= 40 && w <= 1600 ? w : OST_COL_DEFS[key].w;
    }
    function ostColHidden(key) {
      return !!ostPref().hidden[key];
    }
    /** 当前可见列（显隐开关管着）：框选/复制/导出都按可见列算 */
    function ostVisibleCols() {
      return OST_COL_KEYS.filter(function (k) {
        return !ostColHidden(k);
      });
    }

    var ostHint = (text, bad) => {
      const el = $ost("ostHint");
      el.textContent = text;
      el.style.color = bad ? "#e0404b" : "";
    };

    // ===== 解析规则（2026-11-21 老板要的「规则上界面、可编辑」）=====
    // 默认口径 = handlers/orderstat.ts 的 OST_RULE_DEFAULT（2026-11-18 聊定的那套）；
    // 改动即时落 localStorage、随「开始统计」发给后端；后端还有一道白名单把关，
    // 这里兜底只保证 UI 状态自洽（非法值退回默认），不重复实现解析。
    var OST_RULE_KEY = "ostRule";
    var OST_RULE_DEFAULT_UI = {
      seg: ";",
      tail: "-",
      pos: "tail",
      codeLen: 4,
      prefix: "",
      paren: true,
    };
    var ostRuleState = null;

    function ostRuleGet() {
      if (!ostRuleState) {
        try {
          ostRuleState = JSON.parse(localStorage.getItem(OST_RULE_KEY) || "") || null;
        } catch (e) {
          ostRuleState = null;
        }
        ostRuleState = ostRuleState || Object.assign({}, OST_RULE_DEFAULT_UI);
      }
      return ostRuleState;
    }
    function ostRuleSave() {
      try {
        localStorage.setItem(OST_RULE_KEY, JSON.stringify(ostRuleGet()));
      } catch (e) {
        /* 本次会话内仍然生效，只是下次打开回到默认 */
      }
    }
    /** UI → 规则对象（非法值打回默认，跟后端白名单同口径） */
    function ostRuleFromUi() {
      const seg = $ost("ostRuleSeg").value;
      const tail = ($ost("ostRuleTail").value || "").trim().slice(0, 3) || "-";
      const pos = $ost("ostRulePos").value;
      const prefix = ($ost("ostRulePrefix").value || "").trim().slice(0, 1);
      const codeLen = $ost("ostRuleLen").value === "6" ? 6 : 4;
      const paren = $ost("ostRuleParen").checked;
      return {
        seg: seg === ";" || seg === "、" || seg === "," ? seg : ";",
        tail,
        pos: pos === "first" || pos === "all" ? pos : "tail",
        codeLen,
        prefix: /^[A-Za-z]$/.test(prefix) ? prefix.toUpperCase() : "",
        paren,
      };
    }
    /** 规则对象 → UI（恢复默认 / 进面板时摆上去） */
    function ostRuleToUi(rule) {
      $ost("ostRuleSeg").value = rule.seg;
      $ost("ostRuleTail").value = rule.tail;
      $ost("ostRulePos").value = rule.pos;
      $ost("ostRulePrefix").value = rule.prefix || "";
      $ost("ostRuleLen").value = String(rule.codeLen || 4);
      $ost("ostRuleParen").checked = rule.paren !== false;
    }
    function ostRuleIsDefault(rule) {
      return JSON.stringify(rule) === JSON.stringify(OST_RULE_DEFAULT_UI);
    }

    // 试跑：把文本框里的几行订单名按当前规则拆给后端，回包渲染「→ 编号 / 提不到」
    function ostOnTry(msg) {
      const out = $ost("ostTryOut");
      const segs = Array.isArray(msg.segs) ? msg.segs : [];
      if (!segs.length) {
        out.style.display = "";
        out.textContent = "（文本框是空的，先粘几行订单名）";
        return;
      }
      const lines = segs.map((s) => {
        const parts = (s.parts || [])
          .map((p) => (p.code ? `${p.name} → ${p.code}` : `${p.name} → ⚠提不到`))
          .join(" ｜ ");
        return parts || `${s.line} → ⚠没拆出商品段`;
      });
      out.style.display = "";
      out.textContent = lines.join("\n");
    }

    function ostFillSelect(sel, columns, picked, allowEmpty, emptyLabel) {
      sel.innerHTML = "";
      if (allowEmpty) {
        const opt = document.createElement("option");
        opt.value = "";
        opt.textContent = emptyLabel || "（无）";
        sel.appendChild(opt);
      }
      for (const c of columns) {
        const opt = document.createElement("option");
        opt.value = c;
        opt.textContent = c;
        sel.appendChild(opt);
      }
      sel.value = picked && columns.includes(picked) ? picked : allowEmpty ? "" : columns[0] || "";
    }

    // 后端 orderStatPick 的回包：填两个下拉（自动猜好的列已选中，都可手动换）
    function ostOnLoaded(msg) {
      ostState.path = String(msg.path || "");
      ostState.columns = Array.isArray(msg.columns) ? msg.columns : [];
      const g = msg.guess || {};
      ostFillSelect($ost("ostNameCol"), ostState.columns, g.nameCol, true, "（未选）");
      ostFillSelect($ost("ostQtyCol"), ostState.columns, g.qtyCol, true, "（无 = 每行记 1 件）");
      $ost("ostRunBtn").disabled = false;
      // 换文件 = 旧表跟旧文件对应，留着只会让人误会 —— 清掉（2026-11-21 老板定的）
      ostState.rows = [];
      ostState.stats = null;
      ostState.sel = null;
      ostState.selAnchor = null;
      $ost("ostExportBtn").disabled = true;
      renderOrderStat();
      $ost("ostHint").textContent = `已读 ${msg.rowCount || 0} 行。名称列(X)与数量列(Y)是自动猜的、都能换；确认后点「开始统计」。`;
    }

    // 后端 orderStatRun 的回包：拿到统计结果，渲染表
    function ostOnResult(msg) {
      ostState.rows = Array.isArray(msg.rows) ? msg.rows : [];
      ostState.stats = msg.stats || null;
      ostState.sel = null;
      ostState.selAnchor = null;
      // 默认按数量从高到低（老板定的口径），箭头可换
      ostState.sortKey = "count";
      ostState.sortDir = -1;
      $ost("ostExportBtn").disabled = ostState.rows.length === 0;
      const st = ostState.stats;
      ostHint(
        `统计完成：${st.lineCount ?? "?"} 行订单 → ${ostState.rows.length} 个品项、共 ${st.totalQty ?? "?"} 件` +
          (st.unknownCount ? `；库里没有 ${st.unknownCount} 条（标红）` : "") +
          (st.noCodeCount ? `；无编号 ${st.noCodeCount} 条（灰字）` : "") +
          "。框选后右键复制（或 Ctrl+C），导出按当前排序。",
      );
      renderOrderStat();
    }

    function ostSortedRows() {
      const key = ostState.sortKey;
      const dir = ostState.sortDir;
      return ostState.rows.slice().sort((a, b) => {
        if (key === "count") {
          return ((Number(a.count) || 0) - (Number(b.count) || 0)) * dir;
        }
        const av = String(a[key] ?? "");
        const bv = String(b[key] ?? "");
        return av.localeCompare(bv, "zh-CN") * dir;
      });
    }

    function ostStatusOf(r) {
      if (!r.code) {
        return { text: "无编号", cls: "ost-nocode" };
      }
      if (!r.known) {
        return { text: "库里没有", cls: "ost-unknown" };
      }
      return r.onSale
        ? { text: "在售", cls: "ost-ok" }
        : { text: "已下架", cls: "ost-off" };
    }

    /** 悬浮提示：订单原文全文（多种写法逐行列出）+ 库内信息一行（对照用） */
    function ostNameTitle(r) {
      const names = r.names && r.names.length > 1 ? r.names : [r.orderName || ""];
      const lines = names.map((s, i) =>
        names.length > 1 ? `写法${i + 1}：${s}` : s,
      );
      if (r.code && r.known) {
        lines.push(`库内：${r.dbName}${r.onSale ? "（在售）" : "（已下架）"}`);
      }
      return lines.join("\n");
    }

    /** 单格内容按列键生成（可见列渲染 + 框选复制共用一套口径） */
    function ostCellHtml(r, key) {
      if (key === "code") {
        return r.code
          ? `<b>${esc(r.code)}</b>`
          : `<span class="ost-nocode">（无编号）</span>`;
      }
      if (key === "orderName") {
        const stt = ostStatusOf(r);
        const multi = (r.names || []).length > 1;
        const multiBadge = multi
          ? `<span class="ost-multi">${r.names.length} 种写法</span>`
          : "";
        return `<span class="ost-name ${stt.cls}" title="${esc(ostNameTitle(r))}">${esc(r.orderName || "")}</span>${multiBadge}`;
      }
      if (key === "count") {
        return String(Number(r.count) || 0);
      }
      const stt = ostStatusOf(r);
      return `<span class="${stt.cls}">${stt.text}</span>`;
    }

    function renderOrderStat() {
      const wrap = $ost("ostTableWrap");
      const tgBar = $ost("ostColToggles");
      const rows = ostSortedRows();
      if (!rows.length) {
        wrap.style.display = "none";
        wrap.innerHTML = "";
        if (tgBar) {
          tgBar.style.display = "none";
        }
        return;
      }
      wrap.style.display = "";
      if (tgBar) {
        tgBar.style.display = "";
      }
      const st = ostState.stats || {};
      const cols = ostVisibleCols();
      // 列宽走 colgroup + 固定布局：拖手柄只改 <col> 宽度，不重画整表（选区/滚动都在）
      const colgroup = `<colgroup>${cols
        .map((k) => `<col data-ost-col="${k}" style="width:${ostColW(k)}px">`)
        .join("")}</colgroup>`;
      const th = (key) => {
        const d = OST_COL_DEFS[key];
        const active = ostState.sortKey === key;
        // B 档：点表头文字**不**排序，只有箭头按钮才排；排着的那列箭头亮色带方向
        const arrow = active ? (ostState.sortDir === 1 ? "▲" : "▼") : "▼";
        return `<th class="ost-th${active ? " sorted" : ""}"><span class="ost-th-label">${d.label}</span><button class="ost-sort${active ? " on" : ""}" data-ost-sort="${key}" title="按${d.label}排序">${arrow}</button><span class="ost-rs" data-ost-rs="${key}" title="拖动调列宽（双击恢复默认宽）"></span></th>`;
      };
      const body = rows
        .map(
          (r, i) =>
            `<tr data-ost-row="${i}">${cols
              .map((k) => `<td class="ost-cell" data-ost-col="${k}">${ostCellHtml(r, k)}</td>`)
              .join("")}</tr>`,
        )
        .join("");
      const foot = (key) => {
        if (key === "code") {
          return "合计";
        }
        if (key === "orderName") {
          return `${rows.length} 个品项${st.unknownCount ? ` · 库里没有 ${st.unknownCount}` : ""}${st.noCodeCount ? ` · 无编号 ${st.noCodeCount} 条 ${st.noCodeQty} 件` : ""}`;
        }
        if (key === "count") {
          return String(st.totalQty ?? rows.reduce((s, r) => s + (Number(r.count) || 0), 0));
        }
        return "";
      };
      wrap.innerHTML = `<table class="data-table">${colgroup}<thead><tr>
          ${cols.map(th).join("")}
        </tr></thead>
        <tbody>${body}</tbody>
        <tfoot><tr>${cols.map((k) => `<td>${foot(k)}</td>`).join("")}</tr></tfoot></table>`;
      ostBindTable(wrap);
    }

    // ===== 框选 =====
    // mousedown 记起点 → mousemove 划过格子扩选区（矩形）→ 松手**只高亮**（老板：
    // 一松手就复制太急，误选直接污染剪贴板）。复制两条路：右键菜单「复制选中」、Ctrl+C。
    // 单格双击直接复制那条保留（有人就喜欢双击）。

    function ostCellOf(el) {
      const td = el && el.closest ? el.closest("td.ost-cell") : null;
      const tr = td && td.closest ? td.closest("tr[data-ost-row]") : null;
      if (!td || !tr) {
        return null;
      }
      // 名称格里有"O 种写法"徽标，复制时只要原文本体（徽标是装饰不是数据）
      const src = td.querySelector(".ost-name") || td;
      return {
        r: Number(tr.dataset.ostRow),
        c: Number(td.cellIndex),
        text: src.textContent.trim(),
      };
    }

    function ostApplySelection() {
      const wrap = $ost("ostTableWrap");
      const s = ostState.sel;
      wrap.querySelectorAll("td.ost-sel").forEach((td) =>
        td.classList.remove("ost-sel"),
      );
      if (!s) {
        return;
      }
      const r1 = Math.min(s.r1, s.r2);
      const r2 = Math.max(s.r1, s.r2);
      const c1 = Math.min(s.c1, s.c2);
      const c2 = Math.max(s.c1, s.c2);
      wrap.querySelectorAll("tr[data-ost-row]").forEach((tr) => {
        const r = Number(tr.dataset.ostRow);
        if (r < r1 || r > r2) {
          return;
        }
        tr.querySelectorAll("td.ost-cell").forEach((td) => {
          const c = Number(td.cellIndex);
          if (c >= c1 && c <= c2) {
            td.classList.add("ost-sel");
          }
        });
      });
    }

    /** 选区拼成 TSV（列间 \t、行间 \n），粘进 Excel 自动分列。列按**可见列**取。 */
    function ostSelectionText() {
      const s = ostState.sel;
      if (!s) {
        return "";
      }
      const rows = ostSortedRows();
      const cols = ostVisibleCols();
      const r1 = Math.min(s.r1, s.r2);
      const r2 = Math.max(s.r1, s.r2);
      const c1 = Math.min(s.c1, s.c2);
      const c2 = Math.max(s.c1, s.c2);
      const lines = [];
      for (let r = r1; r <= r2; r++) {
        const row = rows[r];
        if (!row) {
          continue;
        }
        const cells = [];
        for (let c = c1; c <= c2; c++) {
          const key = cols[c];
          // ⚠️ 行对象是 row（r 是行号）—— 曾经写成 r.names/r.orderName，
          // 数字上取属性全是 undefined → 订单名称/状态两列复制出来是空的（2026-11-21）
          cells.push(
            key === "orderName"
              ? (row.names || []).length > 1
                ? row.names.join(" / ")
                : row.orderName || ""
              : key === "status"
                ? ostStatusOf(row).text
                : key === "code"
                  ? row.code || "（无编号）"
                  : String(row.count ?? ""),
          );
        }
        lines.push(cells.join("\t"));
      }
      return lines.join("\n");
    }

    /**
     * 拖表头右缘调列宽：只改 <col> 的宽度（**不重画**——选区、滚动位置、正在框选的
     * 手势都不受影响），松手落 localStorage 本机记住。双击手柄恢复默认宽。
     */
    function ostStartResize(key, e) {
      const wrap = $ost("ostTableWrap");
      const col = wrap.querySelector(`col[data-ost-col="${key}"]`);
      const startX = e.clientX;
      const startW = ostColW(key);
      const move = (ev) => {
        const w = Math.min(1600, Math.max(40, startW + (ev.clientX - startX)));
        ostState.colPref.w[key] = w;
        if (col) {
          col.style.width = w + "px";
        }
      };
      const up = () => {
        document.removeEventListener("mousemove", move);
        document.removeEventListener("mouseup", up);
        ostSavePref();
      };
      document.addEventListener("mousemove", move);
      document.addEventListener("mouseup", up);
    }

    /** 列显隐开关那排小胶囊（表格上方）：on=在显示、off=藏了（划线+半透明） */
    function ostRenderToggles() {
      const tg = $ost("ostColToggles");
      if (!tg) {
        return;
      }
      tg.innerHTML = OST_COL_KEYS.map((k) => {
        const hidden = ostColHidden(k);
        return `<button class="ost-tg ${hidden ? "off" : "on"}" data-ost-tg="${k}" title="${hidden ? "显示这一列" : "隐藏这一列"}">${OST_COL_DEFS[k].label}</button>`;
      }).join("");
    }

    function ostBindTable(wrap) {
      wrap.onmousedown = (e) => {
        // 列宽拖手柄（贴在表头右缘）：截住，不许它走到框选逻辑里
        const rs = e.target.closest ? e.target.closest("[data-ost-rs]") : null;
        if (rs) {
          if (e.button !== 0) {
            return;
          }
          e.preventDefault();
          ostStartResize(rs.dataset.ostRs, e);
          return;
        }
        const cell = ostCellOf(e.target);
        if (!cell || e.button !== 0) {
          return;
        }
        e.preventDefault();
        ostState.selAnchor = cell;
        ostState.sel = { r1: cell.r, c1: cell.c, r2: cell.r, c2: cell.c };
        ostApplySelection();
      };
      wrap.onmouseover = (e) => {
        if (!ostState.selAnchor) {
          return;
        }
        const cell = ostCellOf(e.target);
        if (!cell) {
          return;
        }
        ostState.sel = {
          r1: ostState.selAnchor.r,
          c1: ostState.selAnchor.c,
          r2: cell.r,
          c2: cell.c,
        };
        ostApplySelection();
      };
      wrap.onmouseup = () => {
        // 松手只保留选区（高亮已在 mousemove 里画好），复制等右键 / Ctrl+C
        ostState.selAnchor = null;
      };
      wrap.onmouseleave = () => {
        // 拖出表格松手：保留当前选区，别把锚点丢了导致下一轮乱跳
        ostState.selAnchor = null;
      };
      wrap.ondblclick = (e) => {
        // 双击手柄 = 这一列恢复默认宽
        const rs = e.target.closest ? e.target.closest("[data-ost-rs]") : null;
        if (rs) {
          delete ostPref().w[rs.dataset.ostRs];
          ostSavePref();
          renderOrderStat();
          return;
        }
        // 双击整格复制（有人习惯双击而不是划选）
        const cell = ostCellOf(e.target);
        if (cell && cell.text) {
          copyText(cell.text, "已复制 ✅");
        }
      };
      wrap.oncontextmenu = (e) => {
        const cell = ostCellOf(e.target);
        if (!cell) {
          return;
        }
        e.preventDefault();
        // 右键落在选区外：把选区改成右键那一格
        if (
          !ostState.sel ||
          cell.r < Math.min(ostState.sel.r1, ostState.sel.r2) ||
          cell.r > Math.max(ostState.sel.r1, ostState.sel.r2) ||
          cell.c < Math.min(ostState.sel.c1, ostState.sel.c2) ||
          cell.c > Math.max(ostState.sel.c1, ostState.sel.c2)
        ) {
          ostState.sel = { r1: cell.r, c1: cell.c, r2: cell.r, c2: cell.c };
          ostApplySelection();
        }
        showImageCtxMenu(e.clientX, e.clientY, [
          {
            label: "复制选中",
            run: () => {
              const text = ostSelectionText();
              if (text) {
                copyText(text, "已复制（TSV，粘进 Excel 自动分列）");
              }
            },
          },
        ]);
      };
    }

    function ostBind() {
      $ost("ostPickBtn").onclick = () => post({ type: "orderStatPick" });
      $ost("ostRunBtn").onclick = () => {
        if (!ostState.path) {
          ostHint("先点「选订单文件」选一份订单导出表", true);
          return;
        }
        if (!$ost("ostNameCol").value) {
          ostHint("名称列(X)必须选，编号是从它末段提的", true);
          return;
        }
        ostRuleSave();
        ostHint("统计中…");
        post({
          type: "orderStatRun",
          path: ostState.path,
          nameCol: $ost("ostNameCol").value,
          qtyCol: $ost("ostQtyCol").value,
          rule: ostRuleFromUi(),
        });
      };
      // 解析规则：改动即时落本机；「开始统计」按当前 UI 的规则跑（不依赖 change 事件顺序）
      const ruleIds = ["ostRuleSeg", "ostRuleTail", "ostRulePos", "ostRulePrefix", "ostRuleLen", "ostRuleParen"];
      for (const id of ruleIds) {
        const el = $ost(id);
        if (el) {
          el.addEventListener("change", ostRuleSave);
        }
      }
      // 折叠块第一次展开时，把本机存的规则摆到 UI 上（进面板不摆，免得每次打开都闪）
      const ruleBox = $ost("ostRuleBox");
      if (ruleBox) {
        ruleBox.addEventListener("toggle", () => {
          if (ruleBox.open) {
            ostRuleToUi(ostRuleGet());
          }
        });
      }
      $ost("ostTryBtn").onclick = () => {
        ostRuleSave();
        post({
          type: "orderStatTry",
          text: $ost("ostTryText").value,
          rule: ostRuleFromUi(),
        });
      };
      $ost("ostRuleReset").onclick = () => {
        ostRuleState = Object.assign({}, OST_RULE_DEFAULT_UI);
        ostRuleSave();
        ostRuleToUi(ostRuleState);
        $ost("ostTryOut").style.display = "none";
        ostHint("解析规则已恢复默认口径");
      };
      $ost("ostExportBtn").onclick = () => {
        if (!ostState.rows.length) {
          ostHint("还没有统计结果，先点「开始统计」", true);
          return;
        }
        post({ type: "orderStatExport", rows: ostSortedRows() });
      };
      const wrap = $ost("ostTableWrap");
      wrap.addEventListener("click", ostHeaderClick);
      // 列显隐开关（2026-11-20）：点一下藏/显，本机记住；至少留一列
      const tg = $ost("ostColToggles");
      if (tg) {
        tg.onclick = (e) => {
          const b = e.target.closest("[data-ost-tg]");
          if (!b) {
            return;
          }
          const k = b.dataset.ostTg;
          const pref = ostPref();
          if (pref.hidden[k]) {
            delete pref.hidden[k];
          } else {
            if (ostVisibleCols().length <= 1) {
              ostHint("至少留一列，不然没表可看", true);
              return;
            }
            pref.hidden[k] = true;
          }
          ostSavePref();
          // 列一变，cellIndex 对的列就换了 —— 旧选区直接清，宁缺毋错
          ostState.sel = null;
          ostState.selAnchor = null;
          ostRenderToggles();
          renderOrderStat();
        };
        ostRenderToggles();
      }
      // Ctrl+C：有选区且浏览器没在复制正文文本时，把选区复制走
      document.addEventListener("keydown", (e) => {
        if (!ostState.sel || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "c") {
          return;
        }
        const typing = document.activeElement;
        if (
          typing &&
          (typing.tagName === "INPUT" ||
            typing.tagName === "TEXTAREA" ||
            typing.isContentEditable)
        ) {
          return;
        }
        const text = ostSelectionText();
        if (text) {
          copyText(text, "已复制（TSV，粘进 Excel 自动分列）");
        }
      });
    }

    function ostHeaderClick(e) {
      const btn = e.target.closest("[data-ost-sort]");
      if (!btn) {
        return;
      }
      const key = btn.dataset.ostSort;
      if (ostState.sortKey === key) {
        ostState.sortDir = -ostState.sortDir;
      } else {
        ostState.sortKey = key;
        ostState.sortDir = key === "count" ? -1 : 1;
      }
      // 排序打乱行序，旧选区对着的是旧排列 —— 直接清掉，宁缺毋错
      ostState.sel = null;
      ostState.selAnchor = null;
      renderOrderStat();
    }
