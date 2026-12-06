/**
 * ===== 工具箱 · 图片水印（2026-11-30 老板要的）=====
 *
 * 一句话：选一张或多张图 → 逐张打水印（参数存网页版自己那份 prefs，默认跟 VSCode
 * 水印工具同一套）→ 结果图逐张显示，长按 → 系统存相册。保持原图尺寸；2026-12-03 起
 * 还可以点结果顶栏的「打包」，把当前结果一次打包交给电脑。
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
    results: [], // 已完成：{ name, url, size, key }（key 用于打包，跟着结果一起删）
    pageIndex: 0, // 当前翻到结果里的第几张（0 起）
    busy: false,
    doneCount: 0, // 本轮已处理张数（成功+失败）
    genTotal: 0, // 本轮总张数——进度分母固定用它（原来用 pending+results 会涨到 13/26）
    seq: 0, // 全局递增序号：并发生成时回包乱序，靠它把结果排回选图顺序
  };

  /** 图片直链拼 token（服务端配了 token 时，img 请求也要带） */
  function withToken(url) {
    if (!url) {
      return url;
    }
    return url + (API.token ? "&token=" + encodeURIComponent(API.token) : "");
  }
  /** 从 inline 直链里取出 dlStore key（打包时交给后端按 key 取已生成的图） */
  function dlKeyOf(url) {
    var m = String(url || "").match(/[?&]key=([^&]+)/);
    return m ? decodeURIComponent(m[1]) : "";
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
  /**
   * 每次点「选择图片」都**现场造一个新的 <input type=file>**，选完就扔（2026-12-04）。
   *
   * 根因（老板报「选完 4 张，再想加几张就勾不动」）：复用同一个 input 时，手机相册
   * 选择器会记住上一次勾过的那几张 —— 第二次打开它们仍是选中态，再点新图观感就像
   * 「勾不上」；点完成还可能把旧的 4 张又传一遍。新建的元素没有这段历史，选择器每次
   * 都从空开始。追加靠的是 state.pending.concat，跟 input 记不记得无关。
   */
  var pickHost = null;
  function pickFresh() {
    if (!pickHost) {
      pickHost = document.createElement("div");
      pickHost.style.display = "none";
      document.body.appendChild(pickHost);
    }
    // 上一轮若被取消（没有 change），把那个废 input 清掉，别越堆越多
    pickHost.innerHTML = "";
    var inp = document.createElement("input");
    inp.type = "file";
    inp.accept = "image/*";
    inp.multiple = true;
    inp.onchange = function () {
      onPick(inp);
    };
    pickHost.appendChild(inp);
    inp.click();
  }

  /** 选图按钮文案：一张没选时说「选择图片」，选过了就说「继续添加图片」（不然老板不知道还能加） */
  function syncPickLabel() {
    var b = $("wmPick");
    if (b) {
      b.textContent = state.pending.length ? "继续添加图片" : "选择图片（可多选）";
    }
  }

  var IMG_RE = /\.(jpe?g|png|gif|bmp|webp)$/i;
  function isImg(f) {
    return (
      /^image\//.test(String((f && f.type) || "")) ||
      IMG_RE.test(String((f && f.name) || ""))
    );
  }

  /** 按钮选图：现场 input → files → onFiles（input 用完清 value，同批再选也能触发） */
  function onPick(inp) {
    var files = Array.prototype.slice.call((inp && inp.files) || []);
    if (inp) {
      inp.value = ""; // 同一批再选一次也要触发 change
    }
    onFiles(files);
  }

  /** 选图 / 拖拽导入两条入口共用：一批 File → 并发读 → 追加到待处理 */
  function onFiles(files) {
    if (!files || !files.length) {
      return;
    }
    var imgs = files.filter(isImg);
    if (!imgs.length) {
      API.toast("选的不是图片", true);
      return;
    }
    API.toast("读取中…（" + imgs.length + " 张）");
    // 并发 3 路读（2026-12-04 提速）：原来一张读完才读下一张，20 张大图要等 4~6 秒；
    // 三路并行差不多砍到 1/3。got 按原始下标放，顺序仍是选图顺序。
    var READ_CONC = 3;
    var got = new Array(imgs.length);
    var cursor = 0;
    var finished = 0;

    function commit() {
      var list = got.filter(Boolean); // 读失败的位置是空的，剔掉
      // ⚠️ 选图只是「追加待处理」，绝不动已生成的结果——老板 2026-11-30：「只有点清空才清空」。
      //    原来这里 state.results=[] 把之前生成的全清了，所以他再选一次图就以为数据丢了。
      state.pending = state.pending.concat(list);
      renderSel();
      renderResult(false);
      $("wmGen").hidden = state.pending.length === 0;
      syncPickLabel();
      $("wmHint").textContent =
        "待处理 " + state.pending.length + " 张 · 已生成 " + state.results.length +
        " 张（图下可填编号；可继续添加/删除，点「清空」才全清）。";
      // 明确回一句「加了几张、现在共几张」——否则滚到缩略图那边看不出是不是真的追加了
      API.toast("已加 " + list.length + " 张，待处理共 " + state.pending.length + " 张");
    }

    function pumpRead() {
      var i = cursor++;
      if (i >= imgs.length) {
        return;
      }
      var f = imgs[i];
      var fr = new FileReader();
      var settle = function () {
        finished++;
        if (finished === imgs.length) {
          commit();
        } else {
          pumpRead();
        }
      };
      fr.onload = function () {
        var full = String(fr.result || "");
        got[i] = {
          name: f.name || "图片.jpg",
          b64: full.replace(/^data:[^;]*;base64,/, ""),
          dataUrl: full,
        };
        settle();
      };
      fr.onerror = settle; // 一张读不出来跳过，不拖垮整批
      fr.readAsDataURL(f);
    }
    for (var k = 0; k < Math.min(READ_CONC, imgs.length); k++) {
      pumpRead();
    }
  }

  function renderSel() {
    var box = $("wmSel");
    syncPickLabel();
    if (!state.pending.length) {
      box.hidden = true;
      box.innerHTML = "";
      return;
    }
    box.hidden = false;
    // 每张图下挂一个编号框（2026-12-04 手机版加编号）：填了就印中央底部角标，留空不标
    box.innerHTML =
      '<div class="wm-sel-h">待处理 ' + state.pending.length + " 张 · 图下可填编号（不填就不标）</div>" +
      state.pending
        .map(function (it, i) {
          return (
            '<div class="wm-sel-item">' +
            '<div class="wm-sel-photo">' +
            '<img src="' +
            esc(it.dataUrl) +
            '" alt="" />' +
            '<button type="button" class="wm-sel-x" data-rm="' +
            i +
            '" aria-label="去掉这张">×</button>' +
            "</div>" +
            '<input class="wm-sel-code" type="text" data-code="' +
            i +
            '" placeholder="编号" autocomplete="off" />' +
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
    // 编号输入：只更新内存、绝不重画列表（重画会把正在输入的框冲掉——项目血教训）
    box.querySelectorAll("[data-code]").forEach(function (inp) {
      var i = Number(inp.getAttribute("data-code")) || 0;
      if (state.pending[i] && state.pending[i].code) {
        inp.value = state.pending[i].code;
      }
      inp.oninput = function () {
        if (state.pending[i]) {
          state.pending[i].code = inp.value.trim();
        }
      };
    });
  }

  // ---------- 生成（并发 3 张，进度实时）----------
  /**
   * 2026-12-04 提速：原来是「一张一张排队」—— 后端单张只要 ~240ms，剩下全在等上一张的
   * base64 传完（一张 5MB 上下）。改成同时打 3 张，总时长差不多降到 1/2~1/3。
   * ⚠️ 并发回包顺序是乱的，所以每张带一个**全局递增** seq，results 按 seq 排序显示，
   *    翻页顺序永远等于你选图的顺序（不是后端谁先回来的顺序）。
   */
  var CONC = 3;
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

    var idx = 0;
    var running = 0;
    var finished = 0;

    function done() {
      running--;
      finished++;
      if (finished < total) {
        pump();
        return;
      }
      state.busy = false;
      $("wmGen").disabled = false;
      // pending 里是生成期间新选的图——留着，别清（只有「清空」钮才清）
      $("wmGen").hidden = state.pending.length === 0;
      renderSel();
      $("wmHint").textContent =
        "已生成 " + state.results.length + " 张" +
        (state.pending.length ? " · 另有 " + state.pending.length + " 张待处理" : "") +
        " · 左右翻看，长按存相册；要一次性下全部就点「打包ZIP」";
      API.toast("水印完成 " + total + " 张 · 长按存相册，或点「打包ZIP」下载");
    }

    function pump() {
      while (running < CONC && idx < total) {
        var it = queue[idx];
        it.seq = state.seq++;
        idx++;
        running++;
        // ⚠️ 成功和失败都要推进——原来只在 reject 里推，成功路径队列就停住
        //    （老板「选多张只出一张」的真凶，2026-11-30）
        API.invoke("watermarkUpload", { b64: it.b64, name: it.name, code: it.code || "", seq: it.seq })
          .then(done, function () {
            // invoke 本身挂了（断线）：这张当失败，继续下一张
            state.doneCount++;
            $("wmHint").textContent =
              "生成中… " + state.doneCount + " / " + state.genTotal + "（有失败，看日志）";
            done();
          });
      }
    }

    $("wmHint").textContent = "生成中… 0 / " + total;
    pump();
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
      state.results.push({
        name: m.name,
        url: m.url,
        size: m.size,
        key: dlKeyOf(m.url),
        seq: Number(m.seq) || 0,
      });
      // 并发 3 张时回包会乱序 —— 按 seq 排回选图顺序，翻页才跟手（2026-12-04）
      state.results.sort(function (a, b) {
        return (a.seq || 0) - (b.seq || 0);
      });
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
  // 打包回包：invoke 回包和 SSE 都会经 handlePost 喂到这里（跟 wmUploadDone 同一条链路）
  API.on("wmZipDone", function (m) {
    setZipBusy(false);
    if (!m || m.error) {
      API.toast((m && m.error) || "打包失败，稍后再试", true);
      return;
    }
    if (!m.url) {
      API.toast("打包失败，稍后再试", true);
      return;
    }
    var u = m.url + (API.token ? "&token=" + encodeURIComponent(API.token) : "");
    var a = document.createElement("a");
    a.href = u;
    a.download = m.name || "水印图片.zip";
    document.body.appendChild(a);
    a.click();
    a.remove();
    API.toast(
      "已开始下载 " + (m.name || "水印图片.zip") +
        (m.shrink
          ? "（多张已压到 " + m.shrink.maxSide + "px 再打包：" + m.shrink.beforeMb + "MB → " +
            m.shrink.afterMb + "MB；相册里的原图没变）"
          : "") +
        (m.missing ? "（" + m.missing + " 张已过期跳过）" : ""),
    );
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
      $("wmZip").hidden = true;
      return;
    }
    box.hidden = false;
    $("wmZip").hidden = false;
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
    $("wmHint").textContent = "已清空。选图后可给每张填编号（不填就不标），逐张打水印、保持原图尺寸。";
    API.toast("已清空");
  }

  // ---------- 打包 ZIP（2026-12-03，老板最终选 A 档：结果顶栏跟删除/清空同排）----------
  // 只合已生成的结果，不重跑水印；key 跟着结果一起存，删一张就少一张、全清就没得打。
  var zipBusy = false;
  function setZipBusy(b) {
    zipBusy = b;
    $("wmZip").disabled = b;
    $("wmZip").textContent = b ? "打包中…" : "打包ZIP";
  }
  function zipResults() {
    if (zipBusy || !state.results.length) {
      return;
    }
    var keys = [];
    for (var i = 0; i < state.results.length; i++) {
      if (state.results[i].key) {
        keys.push(state.results[i].key);
      }
    }
    if (!keys.length) {
      API.toast("结果图已过期，请重新生成后再打包", true);
      return;
    }
    setZipBusy(true);
    API.invoke("wmZipResults", { keys: keys }).catch(function () {
      setZipBusy(false);
      API.toast("打包失败，稍后再试", true);
    });
  }

  // ---------- 拖拽导入（电脑浏览器；手机没拖拽，照旧点按钮）----------
  // 整屏任意位置都能拖图/文件夹进来，跟样品做货单、买家秀同款。
  // ⚠️ entries 必须在 drop 同步里抽（事件一返回 dataTransfer 就被浏览器清空），异步只遍历抽好的。
  function readWmEntry(entry, out, done) {
    if (entry.isFile) {
      entry.file(function (f) {
        if (isImg(f)) {
          out.push(f);
        }
        done();
      }, done);
    } else if (entry.isDirectory && entry.createReader) {
      var rd = entry.createReader();
      var next = function () {
        rd.readEntries(function (batch) {
          if (!batch.length) {
            done();
            return;
          }
          var left = batch.length;
          for (var i = 0; i < batch.length; i++) {
            readWmEntry(batch[i], out, function () {
              if (--left === 0) {
                next();
              }
            });
          }
        }, done);
      };
      next();
    } else {
      done();
    }
  }
  function showWmDrop(on) {
    var d = $("wmDrop");
    if (d) {
      d.hidden = !on;
    }
  }
  function onWmDrop(e) {
    e.preventDefault();
    var dt = e.dataTransfer;
    var entries = [];
    var files = [];
    if (dt && dt.items && dt.items.length) {
      for (var i = 0; i < dt.items.length; i++) {
        var it = dt.items[i];
        if (it.kind !== "file") {
          continue;
        }
        var en = it.webkitGetAsEntry && it.webkitGetAsEntry();
        if (en) {
          entries.push(en);
        } else {
          var f = it.getAsFile();
          if (f) {
            files.push(f);
          }
        }
      }
    }
    if (!entries.length && dt && dt.files && dt.files.length) {
      files = Array.prototype.slice.call(dt.files);
    }
    var out = files.filter(isImg);
    var left = entries.length;
    var finish = function () {
      if (out.length) {
        onFiles(out); // 跟按钮选图同一条路：追加到待处理，不清空已生成
      } else {
        API.toast("拖进来的不是图片", true);
      }
    };
    if (!left) {
      finish();
      return;
    }
    for (var j = 0; j < entries.length; j++) {
      readWmEntry(entries[j], out, function () {
        if (--left === 0) {
          finish();
        }
      });
    }
  }
  (function bindDrop() {
    var scr = $("screen-wmtool");
    if (!scr) {
      return;
    }
    var depth = 0; // 嵌套子元素会让 dragleave 乱发，深度计数兜住
    scr.addEventListener("dragenter", function (e) {
      e.preventDefault();
      depth++;
      showWmDrop(true);
    });
    scr.addEventListener("dragover", function (e) {
      e.preventDefault(); // 没这条 drop 不触发
    });
    scr.addEventListener("dragleave", function () {
      depth--;
      if (depth <= 0) {
        depth = 0;
        showWmDrop(false);
      }
    });
    scr.addEventListener("dragend", function () {
      depth = 0;
      showWmDrop(false);
    });
    scr.addEventListener("drop", function (e) {
      depth = 0;
      showWmDrop(false);
      onWmDrop(e);
    });
    // 拖偏了松手别把图当链接直接打开；别的屏不吃水印这套（drop 只挂水印屏上）
    document.addEventListener("dragover", function (e) {
      e.preventDefault();
    });
    document.addEventListener("drop", function (e) {
      e.preventDefault();
    });
  })();

  // ---------- 绑定 ----------
  $("wmAngle").oninput = updateRanges;
  $("wmOpacity").oninput = updateRanges;
  $("wmSave").onclick = function () {
    API.invoke("wmSaveParams", { params: formParams() }).catch(function () {
      API.toast("保存失败，稍后再试", true);
    });
  };
  $("wmPick").onclick = pickFresh;
  $("wmGen").onclick = generate;
  $("wmPrev").onclick = function () {
    flipResult(-1);
  };
  $("wmNext").onclick = function () {
    flipResult(1);
  };
  $("wmDelCur").onclick = delCurrent;
  $("wmClear").onclick = clearAll;
  $("wmZip").onclick = zipResults;

  // ---------- 起手 ----------
  API.registerScreen("screen-wmtool", "tabTools");
  API.invoke("wmParamsGet"); // 拉网页版保存的参数（没存过 = 默认那套）
})();
