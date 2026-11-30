/**
 * ===== 工具箱 · 图片水印（2026-11-30 老板要的）=====
 *
 * 一句话：选一张或多张图 → 逐张打水印（参数存网页版自己那份 prefs，默认跟 VSCode
 * 水印工具同一套）→ 结果图逐张显示，长按 → 系统存相册。保持原图尺寸，不做打包。
 *
 * 为什么参数存网页版自己这份：VSCode 端参数在它的 Memento 里，网页版读不到（两份独立）；
 * 手机上给常用几项、存网页版本机（wmTool.params），以后网页版所有水印出口都跟它走。
 *
 * ⚠️ 回包走 API.on 订阅：invoke 的回包 posts 会先喂给 msgHooks（app.js handlePost），
 *    SSE 推送也走同一条 —— 所以 wmParams / wmUploadDone 两边都收得到，不用自己 scan。
 * ⚠️ 结果图是「一次性 inline 直链」（dlStore peek，TTL 15min、可重载）：
 *    <img src="/api/dl?key=...&inline=1">，长按存相册。token 拼在 query 上（服务端门禁）。
 */
(function () {
  "use strict";

  var API = window.Cherysis;
  if (!API) {
    return;
  }
  var $ = API.$;
  var esc = API.esc;

  var state = {
    pending: [], // 待处理：{ name, b64, dataUrl }
    results: [], // 已完成：{ name, url, size }
    pageIndex: 0, // 当前翻到结果里的第几张（0 起）
    busy: false,
    doneCount: 0, // 本轮已处理张数（成功+失败）
    genTotal: 0, // 本轮总张数——进度分母固定用它（原来用 pending+results 会涨到 13/26）
  };

  /** 图片直链拼 token（服务端配了 token 时，img 请求也要带） */
  function withToken(url) {
    if (!url) {
      return url;
    }
    return url + (API.token ? "&token=" + encodeURIComponent(API.token) : "");
  }
  function sizeText(n) {
    n = Number(n) || 0;
    if (!n) {
      return "";
    }
    return n >= 1048576 ? (n / 1048576).toFixed(1) + "MB" : Math.round(n / 1024) + "KB";
  }

  // ---------- 参数设置 ----------
  function fillForm(p) {
    if (!p) {
      return;
    }
    $("wmText").value = p.text || "";
    $("wmMode").value = p.mode || "tile";
    $("wmIcon").value = p.icon || "diamond";
    $("wmAngle").value = Number(p.angle) || 0;
    $("wmOpacity").value = Number(p.opacity) || 45;
    $("wmColor").value = /^#[0-9a-fA-F]{6}$/.test(p.color || "") ? p.color : "#282828";
    updateRanges();
  }
  function updateRanges() {
    $("wmAngleV").textContent = $("wmAngle").value + "°";
    $("wmOpacityV").textContent = $("wmOpacity").value + "%";
  }
  function formParams() {
    return {
      text: $("wmText").value,
      mode: $("wmMode").value,
      icon: $("wmIcon").value,
      angle: Number($("wmAngle").value) || 0,
      opacity: Number($("wmOpacity").value) || 45,
      color: $("wmColor").value,
    };
  }

  // ---------- 选图 ----------
  function onPick() {
    var inp = $("wmFile");
    var files = Array.prototype.slice.call(inp.files || []);
    inp.value = ""; // 同一批再选一次也要触发 change
    if (!files.length) {
      return;
    }
    var imgs = files.filter(function (f) {
      return /^image\//.test(f.type || "") || /\.(jpg|jpeg|png|gif|bmp|webp)$/i.test(f.name);
    });
    if (!imgs.length) {
      API.toast("选的不是图片", true);
      return;
    }
    API.toast("读取中…（" + imgs.length + " 张）");
    var queue = imgs.slice();
    var got = [];
    var next = function () {
      if (!queue.length) {
        // ⚠️ 选图只是「追加待处理」，绝不动已生成的结果——老板 2026-11-30：「只有点清空才清空」。
        //    原来这里 state.results=[] 把之前生成的全清了，所以他再选一次图就以为数据丢了。
        state.pending = state.pending.concat(got);
        renderSel();
        renderResult(false);
        $("wmGen").hidden = state.pending.length === 0;
        $("wmHint").textContent =
          "待处理 " + state.pending.length + " 张 · 已生成 " + state.results.length +
          " 张（可继续添加/删除，点「清空」才全清）。";
        return;
      }
      var f = queue.shift();
      var fr = new FileReader();
      fr.onload = function () {
        var full = String(fr.result || "");
        got.push({
          name: f.name || "图片.jpg",
          b64: full.replace(/^data:[^;]*;base64,/, ""),
          dataUrl: full,
        });
        next();
      };
      fr.onerror = function () {
        next(); // 一张读不出来跳过，不拖垮整批
      };
      fr.readAsDataURL(f);
    };
    next();
  }

  function renderSel() {
    var box = $("wmSel");
    if (!state.pending.length) {
      box.hidden = true;
      box.innerHTML = "";
      return;
    }
    box.hidden = false;
    box.innerHTML =
      '<div class="wm-sel-h">待处理 ' + state.pending.length + " 张</div>" +
      state.pending
        .map(function (it, i) {
          return (
            '<div class="wm-sel-item">' +
            '<img src="' +
            esc(it.dataUrl) +
            '" alt="" />' +
            '<button type="button" class="wm-sel-x" data-rm="' +
            i +
            '" aria-label="去掉这张">×</button>' +
            "</div>"
          );
        })
        .join("");
    // 逐张去掉（重画了就重挂）
    box.querySelectorAll("[data-rm]").forEach(function (b) {
      b.onclick = function () {
        var i = Number(b.getAttribute("data-rm")) || 0;
        state.pending.splice(i, 1);
        renderSel();
        $("wmGen").hidden = state.pending.length === 0;
      };
    });
  }

  // ---------- 生成（逐张 invoke，进度实时）----------
  function generate() {
    if (state.busy || !state.pending.length) {
      return;
    }
    state.busy = true;
    state.doneCount = 0;
    // ⚠️ 把本轮要处理的从 pending **取走**（不是 slice 留着）——生成期间若又选了新图，
    //    那些新图进的是新的 state.pending，完成时不会把它们一起抹掉（老板 2026-11-30）。
    var queue = state.pending;
    state.pending = [];
    var total = queue.length;
    state.genTotal = total; // 进度分母固定＝本轮总数，不让 results 增长把它撑到 13/26
    renderSel();
    $("wmGen").disabled = true;
    var next = function () {
      if (!queue.length) {
        state.busy = false;
        $("wmGen").disabled = false;
        // pending 里是生成期间新选的图——留着，别清（只有「清空」钮才清）
        $("wmGen").hidden = state.pending.length === 0;
        renderSel();
        $("wmHint").textContent =
          "已生成 " + state.results.length + " 张" +
          (state.pending.length ? " · 另有 " + state.pending.length + " 张待处理" : "") +
          " · 左右翻看，长按存相册";
        API.toast("水印完成 " + total + " 张 · 左右翻看，长按存相册");
        return;
      }
      var it = queue.shift();
      // ⚠️ 成功和失败都要推进下一张——原来只在 .catch 里调 next()，成功路径队列就停在第一张
      //    （老板「选多张只出一张」的真凶，2026-11-30）。用 then 的两个回调覆盖两条路。
      API.invoke("watermarkUpload", { b64: it.b64, name: it.name }).then(
        function () {
          next(); // 成功：wmUploadDone 已由回包收进 results，这里只推进队列
        },
        function () {
          // invoke 本身挂了（断线）：这张当失败，继续下一张
          state.doneCount++;
          $("wmHint").textContent = "生成中… " + state.doneCount + " / " + state.genTotal + "（有失败，看日志）";
          next();
        },
      );
    };
    $("wmHint").textContent = "生成中… 0 / " + total;
    next();
  }

  // ---------- 回包 ----------
  // 参数回包：填表单（进工具页时请求一次）
  API.on("wmParams", function (m) {
    if (m && m.params) {
      fillForm(m.params);
    }
  });
  API.on("wmParamsSaved", function (m) {
    API.toast("水印设置已保存");
    if (m && m.params) {
      fillForm(m.params);
    }
  });
  // 每张水印图的结果（内联直链）：收一张显示一张
  API.on("wmUploadDone", function (m) {
    if (!m) {
      return;
    }
    if (m.error) {
      API.toast((m.name || "一张图") + "：" + m.error, true);
    } else if (m.url) {
      state.results.push({ name: m.name, url: m.url, size: m.size });
      renderResult(state.busy); // 生成中跟到最新一张；翻页浏览时不跟（保持用户看的页）
    }
    // 进度只在生成中刷（保存等别的回包不碰这句）。
    // ⚠️ 分母用固定的 genTotal（本轮总数），不是 pending+results——那样会随着结果越出越多
    //    一路涨成 13/26（老板 2026-11-30 觉得怪）。13 张就始终 1/13…13/13。
    if (state.busy) {
      state.doneCount++;
      $("wmHint").textContent = "生成中… " + state.doneCount + " / " + state.genTotal;
    }
  });

  /**
   * 结果翻页：一次只显示一张大图，‹ › 翻页、页码 N/M。只更新固定 DOM（不重建 img），
   * 这样长按/翻页体验稳，且生成中每来一张自动跟到最新那张（followLatest）。
   */
  function renderResult(followLatest) {
    var box = $("wmResult");
    var n = state.results.length;
    if (!n) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    if (state.pageIndex >= n) {
      state.pageIndex = n - 1;
    }
    if (state.pageIndex < 0) {
      state.pageIndex = 0;
    }
    if (followLatest) {
      state.pageIndex = n - 1; // 生成中：跟到刚出的那张
    }
    var it = state.results[state.pageIndex];
    var big = $("wmBig");
    if (big.getAttribute("src") !== withToken(it.url)) {
      big.src = withToken(it.url); // 换图才改 src（同一张不重载，省得闪）
    }
    big.alt = it.name;
    $("wmPage").textContent = state.pageIndex + 1 + " / " + n;
    $("wmBigName").textContent = it.name + (it.size ? " · " + sizeText(it.size) : "");
    $("wmPrev").disabled = state.pageIndex <= 0;
    $("wmNext").disabled = state.pageIndex >= n - 1;
  }
  function flipResult(delta) {
    if (!state.results.length) {
      return;
    }
    state.pageIndex += delta;
    renderResult(false);
  }
  /** 删掉当前翻到的这一张结果（选择性删除；删完自动退到相邻一张） */
  function delCurrent() {
    if (!state.results.length) {
      return;
    }
    state.results.splice(state.pageIndex, 1);
    if (!state.results.length) {
      state.pageIndex = 0;
      $("wmBig").removeAttribute("src");
    } else if (state.pageIndex >= state.results.length) {
      state.pageIndex = state.results.length - 1;
    }
    renderResult(false);
    $("wmHint").textContent = "已删一张 · 剩 " + state.results.length + " 张（长按结果图存相册）";
  }
  /** 一键全清：待处理 + 结果 + 页码全清，回到干净状态；水印设置保留 */
  function clearAll() {
    state.pending = [];
    state.results = [];
    state.pageIndex = 0;
    state.doneCount = 0;
    state.genTotal = 0;
    $("wmBig").removeAttribute("src");
    renderSel();
    renderResult(false);
    $("wmGen").hidden = true;
    $("wmHint").textContent = "已清空。选一张或一次选多张，逐张打水印、保持原图尺寸。";
    API.toast("已清空");
  }

  // ---------- 绑定 ----------
  $("wmAngle").oninput = updateRanges;
  $("wmOpacity").oninput = updateRanges;
  $("wmSave").onclick = function () {
    API.invoke("wmSaveParams", { params: formParams() }).catch(function () {
      API.toast("保存失败，稍后再试", true);
    });
  };
  $("wmPick").onclick = function () {
    $("wmFile").click();
  };
  $("wmFile").onchange = onPick;
  $("wmGen").onclick = generate;
  $("wmPrev").onclick = function () {
    flipResult(-1);
  };
  $("wmNext").onclick = function () {
    flipResult(1);
  };
  $("wmDelCur").onclick = delCurrent;
  $("wmClear").onclick = clearAll;

  // ---------- 起手 ----------
  API.registerScreen("screen-wmtool", "tabTools");
  API.invoke("wmParamsGet"); // 拉网页版保存的参数（没存过 = 默认那套）
})();
