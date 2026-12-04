// 图片水印小工具前端逻辑
// 由 main.html 通过 <script> 注入，注册到 window.toolClients["watermarkTool"]
// 协议（与 index.ts 对应）：
//   发：wmInit / wmSaveParams / wmSaveCodes / wmSaveMode / wmPickFolder / wmPickFiles /
//       wmPreview{source,params,seq,index} / wmRun{source,params,outFmt,outDir,codes,zip} / wmOpenOutDir
//   收：wmPrefs / wmPickedFolder / wmPickedFiles / wmImageList{items} / wmPreviewDone{seq,b64,name,total} /
//       wmPreviewError / wmDone{ok,fail,zip?,zipPath?} / wmRunCancelled / wmOutDirPicked
(function () {
  const vscode = window.__vscode || (window.acquireVsCodeApi ? window.acquireVsCodeApi() : null);

  function $(id) {
    return document.getElementById(id);
  }

  const state = {
    folder: "", // 选文件夹模式
    files: [], // 选图片（可多选）模式；后到的选择会覆盖前一种
    seq: 0, // 预览请求序号：参数连动时旧回包一律丢弃
    previewTimer: null,
    saveTimer: null,
    outDir: "", // 最近一次生成的输出子夹（「打开输出目录」用）
    idx: 0, // 当前预览第几张（多张时可左右翻）
    total: 0,
    // 「水印+编号」模式（2026-12-04）
    mode: "plain", // plain=仅水印 / codes=水印+编号
    images: [], // [{name,url}] 图片清单（后端 wmImageList 发来）
    codes: {}, // {文件名: 编号} 按文件名存，翻页/关面板不丢
    gridPage: 0, // 九宫格当前页
    gridSize: 12, // 每页 12 张（4 列小格，老板 2026-12-04：九宫格太大改小）
    saveCodesTimer: null,
  };

  function post(msg) {
    if (!vscode) {
      return;
    }
    vscode.postMessage(Object.assign({ toolName: "watermarkTool" }, msg));
  }

  function readParams() {
    const mode = document.querySelector('input[name="wm_mode"]:checked');
    return {
      text: ($("wm_text") && $("wm_text").value) || "",
      fontPx: Number(($("wm_fontPx") && $("wm_fontPx").value) || 18),
      starR: Number(($("wm_starR") && $("wm_starR").value) || 10),
      unit: Number(($("wm_unit") && $("wm_unit").value) || 120),
      spacing: Number(($("wm_spacing") && $("wm_spacing").value) || 240),
      angle: Number(($("wm_angle") && $("wm_angle").value) || 30),
      opacity: Number(($("wm_opacity") && $("wm_opacity").value) || 45),
      color: ($("wm_color") && $("wm_color").value) || "#282828",
      icon: ($("wm_icon") && $("wm_icon").value) || "diamond",
      mode: (mode && mode.value) || "tile",
    };
  }

  function applyParams(p) {
    if (!p || typeof p !== "object") {
      return;
    }
    const set = (id, v) => {
      const el = $(id);
      if (el && v !== undefined && v !== null && v !== "") {
        el.value = v;
      }
    };
    set("wm_text", p.text);
    set("wm_fontPx", p.fontPx);
    set("wm_starR", p.starR);
    set("wm_unit", p.unit);
    set("wm_spacing", p.spacing);
    set("wm_angle", p.angle);
    set("wm_opacity", p.opacity);
    set("wm_color", p.color);
    if (p.icon && $("wm_icon")) {
      $("wm_icon").value = String(p.icon);
    }
    if (p.mode) {
      const r = document.querySelector('input[name="wm_mode"][value="' + p.mode + '"]');
      if (r) {
        r.checked = true;
      }
    }
    document.querySelectorAll("[data-val-for]").forEach((span) => {
      const el = $(span.dataset.valFor);
      if (el) {
        span.textContent = String(el.value);
      }
    });
  }

  function currentSource() {
    if (state.files && state.files.length) {
      return { files: state.files };
    }
    if (state.folder) {
      return { folder: state.folder };
    }
    return null;
  }

  function setStatus(text) {
    const el = $("wmPreviewStatus");
    if (el) {
      el.textContent = text || "";
    }
  }

  // ===== 水印参数折叠条（设置好基本不再动）=====

  /** 展开或收起参数区；按钮文字跟状态走 */
  function applyParamsOpen(open) {
    const body = $("wmParamsBody");
    const t = $("wmParamsToggle");
    if (body) body.hidden = !open;
    if (t) {
      t.textContent = open ? "水印参数（设置好基本不用再动）▴" : "水印参数（点开调整）▾";
      t.setAttribute("aria-expanded", String(open));
    }
  }

  // ===== 「水印+编号」模式：九宫格填编号 =====

  /** 切模式：plain=仅水印（显示大预览），codes=水印+编号（隐藏预览，显示九宫格）。
   *  预览只在仅水印模式显示（老板 2026-12-04：点了水印+编号就不要展示预览区）；
   *  生成按钮两种模式共用一个（VS Code 端都只落盘、不打包）。 */
  function setMode(mode) {
    state.mode = mode === "codes" ? "codes" : "plain";
    const plain = $("wmModePlain");
    const codes = $("wmModeCodes");
    if (plain) plain.classList.toggle("on", state.mode === "plain");
    if (codes) codes.classList.toggle("on", state.mode === "codes");
    const panePlain = $("wmPanePlain");
    const paneCodes = $("wmPaneCodes");
    if (panePlain) panePlain.hidden = state.mode !== "plain";
    if (paneCodes) paneCodes.hidden = state.mode !== "codes";
    if (state.mode === "codes") {
      renderGrid();
    }
    post({ type: "wmSaveMode", mode: state.mode });
  }

  /** 渲染九宫格当前页：每张缩略图 + 文件名 + 编号输入框 + 实时角标 */
  function renderGrid() {
    const grid = $("wmGrid");
    if (!grid) return;
    grid.textContent = "";
    const total = state.images.length;
    const pages = Math.max(1, Math.ceil(total / state.gridSize));
    if (state.gridPage >= pages) state.gridPage = pages - 1;
    const start = state.gridPage * state.gridSize;
    const slice = state.images.slice(start, start + state.gridSize);

    slice.forEach((item) => {
      const code = String(state.codes[item.name] || "");
      const cell = document.createElement("div");
      cell.className = "wm-cell";

      const thumb = document.createElement("div");
      thumb.className = "wm-cell-thumb";
      if (item.thumb) {
        const img = document.createElement("img");
        img.src = item.thumb;
        img.alt = item.name;
        thumb.appendChild(img);
      } else {
        thumb.textContent = item.name;
      }
      const badge = document.createElement("span");
      badge.className = "wm-cell-badge";
      badge.textContent = code;
      badge.hidden = !code;
      thumb.appendChild(badge);

      const input = document.createElement("input");
      input.type = "text";
      input.value = code;
      input.placeholder = "编号";
      input.setAttribute("data-code-name", item.name);
      input.addEventListener("input", () => {
        const v = input.value.trim();
        if (v) {
          state.codes[item.name] = v;
          badge.textContent = v;
          badge.hidden = false;
        } else {
          delete state.codes[item.name];
          badge.hidden = true;
        }
        updateGridCount();
        scheduleSaveCodes();
      });

      cell.appendChild(thumb);
      cell.appendChild(input);
      grid.appendChild(cell);
    });

    const pageEl = $("wmGridPage");
    if (pageEl) pageEl.textContent = `第 ${state.gridPage + 1} / ${pages} 页`;
    const prev = $("wmGridPrev");
    const next = $("wmGridNext");
    if (prev) prev.disabled = state.gridPage <= 0;
    if (next) next.disabled = state.gridPage >= pages - 1;
    updateGridCount();
  }

  /** 刷新「已填 N 张」计数（按整个清单算，不是当前页） */
  function updateGridCount() {
    const n = state.images.filter((it) => state.codes[it.name]).length;
    const el = $("wmGridFilled");
    if (el) el.textContent = String(n);
  }

  function scheduleSaveCodes() {
    if (state.saveCodesTimer) clearTimeout(state.saveCodesTimer);
    state.saveCodesTimer = setTimeout(() => {
      post({ type: "wmSaveCodes", codes: state.codes });
    }, 400);
  }

  function refreshNav() {
    const multi = state.total > 1;
    const prev = $("wmPrevBtn");
    const next = $("wmNextBtn");
    if (prev) {
      prev.hidden = !multi;
      prev.disabled = state.idx <= 0;
    }
    if (next) {
      next.hidden = !multi;
      next.disabled = state.idx >= state.total - 1;
    }
  }

  /** 切到第 i 张预览（多张时左右翻） */
  function goPreview(i) {
    if (!state.total) {
      return;
    }
    const next = Math.max(0, Math.min(state.total - 1, i));
    if (next === state.idx) {
      return;
    }
    state.idx = next;
    requestPreview();
  }

  function requestPreview() {
    const src = currentSource();
    const img = $("wmPreviewImg");
    if (!src) {
      if (img) img.removeAttribute("src");
      state.total = 0;
      state.idx = 0;
      refreshNav();
      setStatus("选好图片后自动出预览；参数一动就重渲");
      return;
    }
    state.seq += 1;
    if (img) img.classList.add("busy");
    setStatus("预览生成中…");
    post({ type: "wmPreview", source: src, params: readParams(), seq: state.seq, index: state.idx });
  }

  function schedulePreview() {
    if (state.previewTimer) {
      clearTimeout(state.previewTimer);
    }
    state.previewTimer = setTimeout(requestPreview, 250);
  }

  function scheduleSave() {
    if (state.saveTimer) {
      clearTimeout(state.saveTimer);
    }
    state.saveTimer = setTimeout(() => {
      post({
        type: "wmSaveParams",
        params: readParams(),
        outDir: ($("wm_outDir") && $("wm_outDir").value.trim()) || "",
      });
    }, 600);
  }

  function onParamsChanged() {
    document.querySelectorAll("[data-val-for]").forEach((span) => {
      const el = $(span.dataset.valFor);
      if (el) {
        span.textContent = String(el.value);
      }
    });
    schedulePreview();
    scheduleSave();
  }

  function init() {
    state.folder = "";
    state.files = [];
    state.seq = 0;
    state.previewTimer = null;
    state.saveTimer = null;
    state.outDir = "";
    state.idx = 0;
    state.total = 0;
    state.images = [];
    state.gridPage = 0;
    state.saveCodesTimer = null;
    if ($("wmOpenOutBtn")) $("wmOpenOutBtn").disabled = true;

    // 恢复上次的参数（后端存本机 prefs）
    post({ type: "wmInit" });

    // 两种模式切换
    if ($("wmModePlain")) $("wmModePlain").onclick = () => setMode("plain");
    if ($("wmModeCodes")) $("wmModeCodes").onclick = () => setMode("codes");
    // 水印参数折叠：状态存本机（设置好基本不再动）
    if ($("wmParamsToggle")) {
      $("wmParamsToggle").onclick = () => {
        const willOpen = !!($("wmParamsBody") && $("wmParamsBody").hidden);
        applyParamsOpen(willOpen);
        post({ type: "wmSaveMode", mode: state.mode, paramsOpen: willOpen });
      };
    }
    if ($("wmGridPrev")) $("wmGridPrev").onclick = () => {
      if (state.gridPage > 0) {
        state.gridPage -= 1;
        renderGrid();
      }
    };
    if ($("wmGridNext")) $("wmGridNext").onclick = () => {
      const pages = Math.max(1, Math.ceil(state.images.length / state.gridSize));
      if (state.gridPage < pages - 1) {
        state.gridPage += 1;
        renderGrid();
      }
    };

    if ($("wmPickFolderBtn")) {
      $("wmPickFolderBtn").onclick = () => post({ type: "wmPickFolder" });
    }
    if ($("wmPickFilesBtn")) {
      $("wmPickFilesBtn").onclick = () => post({ type: "wmPickFiles" });
    }
    if ($("wmPickOutBtn")) {
      $("wmPickOutBtn").onclick = () => post({ type: "wmPickOutFolder" });
    }
    if ($("wmPrevBtn")) {
      $("wmPrevBtn").onclick = () => goPreview(state.idx - 1);
    }
    if ($("wmNextBtn")) {
      $("wmNextBtn").onclick = () => goPreview(state.idx + 1);
    }
    // 键盘 ← → 也能翻页（别抢输入框里的方向键；工具不在前台也不抢）
    if (!window.__wmKeyBound) {
      window.__wmKeyBound = true;
      document.addEventListener("keydown", (e) => {
        const img = $("wmPreviewImg");
        if (!img || img.offsetParent === null) {
          return; // 工具已切走（DOM 收在 holder 里）就不要接管方向键
        }
        const tag = (e.target && e.target.tagName) || "";
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
          return;
        }
        if (e.key === "ArrowLeft") {
          goPreview(state.idx - 1);
        } else if (e.key === "ArrowRight") {
          goPreview(state.idx + 1);
        }
      });
    }
    refreshNav();
    if ($("wmResetOutBtn")) {
      $("wmResetOutBtn").onclick = () => {
        if ($("wm_outDir")) $("wm_outDir").value = "";
        scheduleSave();
      };
    }
    if ($("wmRunBtn")) {
      $("wmRunBtn").onclick = () => {
        if (!currentSource()) {
          setStatus("⚠️请先选择图片文件夹或图片");
          return;
        }
        if ($("wmRunBtn")) $("wmRunBtn").disabled = true;
        setStatus("确认输出位置后开始…");
        post({
          type: "wmRun",
          source: currentSource(),
          params: readParams(),
          outFmt: ($("wm_outFmt") && $("wm_outFmt").value) || "follow",
          outDir: ($("wm_outDir") && $("wm_outDir").value.trim()) || "",
          // 只有「水印+编号」模式才带编号；仅水印模式必须传空，否则会误叠角标
          codes: state.mode === "codes" ? state.codes : {},
        });
      };
    }
    if ($("wmOpenOutBtn")) {
      $("wmOpenOutBtn").onclick = () => {
        if (!state.outDir) {
          setStatus("⚠️先生成一次，才有输出目录可打开");
          return;
        }
        post({ type: "wmOpenOutDir", outDir: state.outDir });
      };
    }

    // 参数控件：滑杆/文字/颜色/单选，一动就重渲预览 + 存参数
    const ids = ["wm_text", "wm_fontPx", "wm_starR", "wm_unit", "wm_spacing", "wm_angle", "wm_opacity", "wm_color"];
    ids.forEach((id) => {
      const el = $(id);
      if (el) {
        el.addEventListener("input", onParamsChanged);
      }
    });
    document.querySelectorAll('input[name="wm_mode"]').forEach((r) => {
      r.addEventListener("change", onParamsChanged);
    });
    if ($("wm_icon")) {
      $("wm_icon").addEventListener("change", onParamsChanged);
    }
    if ($("wm_outFmt")) {
      $("wm_outFmt").addEventListener("change", scheduleSave);
    }
  }

  function onMessage(msg) {
    switch (msg.type) {
      case "wmPrefs": {
        applyParams(msg.params);
        if (msg.outDir && $("wm_outDir")) {
          $("wm_outDir").value = String(msg.outDir);
        }
        if (msg.codes && typeof msg.codes === "object") {
          state.codes = msg.codes;
        }
        applyParamsOpen(msg.paramsOpen !== false);
        setMode(msg.mode === "codes" ? "codes" : "plain");
        break;
      }
      case "wmImageList": {
        state.images = (msg.items || []).map((it) => ({ name: String(it.name || ""), thumb: String(it.thumb || "") }));
        state.gridPage = 0;
        if (state.mode === "codes") renderGrid();
        else updateGridCount();
        break;
      }
      case "wmPickedOutFolder": {
        if ($("wm_outDir")) $("wm_outDir").value = String(msg.folder || "");
        scheduleSave();
        break;
      }
      case "wmOutDirPicked": {
        // 执行时临时「更换目录」选的路径也回填面板记住
        if ($("wm_outDir")) $("wm_outDir").value = String(msg.folder || "");
        break;
      }
      case "wmPickedFolder": {
        state.folder = String(msg.folder || "");
        state.files = [];
        state.idx = 0;
        state.total = 0;
        state.gridPage = 0;
        if ($("wm_src")) $("wm_src").value = state.folder;
        requestPreview();
        break;
      }
      case "wmPickedFiles": {
        state.files = (msg.files || []).map(String);
        state.folder = "";
        state.idx = 0;
        state.total = 0;
        state.gridPage = 0;
        if ($("wm_src")) $("wm_src").value = state.files.join(" ; ");
        requestPreview();
        break;
      }
      case "wmPreviewDone": {
        if (Number(msg.seq) !== state.seq) {
          return; // 旧回包，丢
        }
        const img = $("wmPreviewImg");
        if (img) {
          img.src = String(msg.b64 || "");
          img.classList.remove("busy");
        }
        state.total = Number(msg.total) || 0;
        state.idx = Number(msg.index) || 0;
        refreshNav();
        setStatus(
          "预览：" + String(msg.name || "") +
            (state.total > 1 ? "（" + (state.idx + 1) + " / " + state.total + "，← → 或点两侧翻页）" : ""),
        );
        break;
      }
      case "wmPreviewError": {
        if ($("wmPreviewImg")) $("wmPreviewImg").classList.remove("busy");
        setStatus(String(msg.text || "预览失败"));
        break;
      }
      case "wmDone": {
        if ($("wmRunBtn")) $("wmRunBtn").disabled = false;
        state.outDir = String(msg.outDir || "");
        if ($("wmOpenOutBtn")) $("wmOpenOutBtn").disabled = !state.outDir;
        setStatus("✅完成 " + Number(msg.ok || 0) + " 张" + (Number(msg.fail) ? "，失败 " + msg.fail + " 张" : "") + " → 点「📂打开输出目录」直达");
        break;
      }
      case "wmRunCancelled": {
        if ($("wmRunBtn")) $("wmRunBtn").disabled = false;
        setStatus("已取消，未生成");
        break;
      }
    }
  }

  window.toolClients = window.toolClients || {};
  window.toolClients["watermarkTool"] = {
    init,
    onMessage,
  };
})();
