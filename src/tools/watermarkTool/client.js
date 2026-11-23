// 图片水印小工具前端逻辑
// 由 main.html 通过 <script> 注入，注册到 window.toolClients["watermarkTool"]
// 协议（与 index.ts 对应）：
//   发：wmInit / wmSaveParams / wmPickFolder / wmPickFiles / wmPreview{source,params,seq} / wmRun{source,params,outFmt}
//   收：wmPrefs / wmPickedFolder / wmPickedFiles / wmPreviewDone{seq,b64,name,total} / wmPreviewError / wmDone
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
    if ($("wmOpenOutBtn")) $("wmOpenOutBtn").disabled = true;

    // 恢复上次的参数（后端存本机 prefs）
    post({ type: "wmInit" });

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
        if ($("wm_src")) $("wm_src").value = state.folder;
        requestPreview();
        break;
      }
      case "wmPickedFiles": {
        state.files = (msg.files || []).map(String);
        state.folder = "";
        state.idx = 0;
        state.total = 0;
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
