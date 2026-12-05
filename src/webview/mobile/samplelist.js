/**
 * ===== 工具箱 · 样品清单（2026-12-05 老板要的）=====
 *
 * 一句话：供应商给的样品，一行一件，四列 名称/图片/提供日期/备注。电脑浏览器为主。
 *
 * 存哪儿：落 sample_item 表 + 图片落 <imageDir>/_样品清单/ 独立子夹 —— 下次打开还在。
 * 图片显示走 /api/image?sample=1&name=<文件名>（后端 sendImage 的样品分支），不碰商品夹。
 *
 * 交互（老板拍板）：
 *   · 排序 = 每行左边 ⋮⋮ 手柄拖拽（只抓手柄，行内输入框照常能编辑）
 *   · 导入三条路：点「＋选图片」/ 选文件夹 / 把图或文件夹拖进虚线区 —— 全往尾部加行
 *   · 名称**留空**老板自己填（2026-12-05 改：不要自动填文件名）、日期默认今天；删行带确认
 *   · 导出 Excel：图片列嵌图（后端 exceljs），内存 base64 回包浏览器下载
 *
 * ⚠️ app.js 的全局 handlePost 不认识模块消息（sampleState/sampleUploaded/sampleExportFile），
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
    rows: [], // [{id,name,image,provided,note,sort}]
    seq: 0, // 上传请求序号（回包按 seq 归位，保选图顺序）
    busy: false, // 正在上传/导出（防重复点）
    noteIdx: -1, // 手机大输入框正在编辑哪一行
    saveSeq: 0, // 这次保存的回声号：广播回来时==它就是自己发的，别重画（跨端同步用）
    rowDrag: false, // 正在拖行排序（这时全局 drop 不能当成「导图片」）
  };

  API.registerScreen("screen-samplelist", "tabTools");

  function tokenQ() {
    return API.token ? "&token=" + encodeURIComponent(API.token) : "";
  }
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
  function exportFileName() {
    return "甜甜的样品清单_" + today() + ".xlsx";
  }
  function imgUrl(name, size) {
    return (
      "/api/image?code=sample&name=" +
      encodeURIComponent(name) +
      "&sample=1&size=" +
      (size || "mid") +
      tokenQ()
    );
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

  // ---------- 读清单 ----------
  function load() {
    invoke("sampleList").then(function (j) {
      var m = pickPost(j, "sampleState");
      if (m) {
        state.rows = m.rows || [];
      }
      render();
    });
  }

  // ---------- 跨端同步（2026-12-05 老板：手机删一行电脑要跟着没） ----------
  // 后端 sampleSave/sampleClear 会把最新清单广播出去（sampleState + echo=saveSeq）。
  // echo==state.saveSeq 是**自己这次保存**的回声（响应里也带一份），忽略；
  // 别的端发来的才收下重画。echo=0 是本页 load() 的私货，这里也不管。
  API.on("sampleState", function (m) {
    var echo = Number(m && m.echo) || 0;
    if (!echo || echo === state.saveSeq) {
      return;
    }
    state.rows = (m && m.rows) || [];
    render();
  });

  /**
   * 忙时把工具条四颗钮全禁用（老板 2026-12-05：导出中误触会重复导）。
   * 导出钮文案临时变「导出中…」，上传时变「上传中…」，回来恢复；disabled 由 CSS 压暗。
   */
  function setBusy(on, label) {
    state.busy = on;
    ["slPick", "slAdd", "slExport", "slClear"].forEach(function (id) {
      var b = $(id);
      if (b) {
        b.disabled = on;
      }
    });
    var ex = $("slExport");
    if (ex) {
      ex.textContent = on ? label || "导出中…" : "导出";
    }
  }

  /** 整表保存（新增/删行/改名改日期/拖完排序，全走这一条） */
  function save() {
    var rows = state.rows.map(function (r, i) {
      return {
        name: String(r.name || ""),
        image: String(r.image || ""),
        provided: String(r.provided || ""),
        note: String(r.note || ""),
        sort: i,
      };
    });
    state.saveSeq = Date.now(); // 回声号：sampleSave 的广播带回去，自己不重画
    invoke("sampleSave", { rows: rows, saveSeq: state.saveSeq });
  }

  // ---------- 渲染表格 ----------
  function render() {
    var host = $("slTable");
    if (!host) {
      return;
    }
    if (!state.rows.length) {
      host.innerHTML =
        '<div class="sl-empty">还没有样品。点上面「＋ 选图片」，或把图片/文件夹拖进虚线框。</div>';
      return;
    }
    var html =
      '<div class="sl-thead"><span>序号</span><span></span><span>名称</span><span>图片</span><span>提供日期</span><span>备注</span><span></span></div>';
    var compact = !!(window.matchMedia && window.matchMedia("(max-width:819px)").matches);
    for (var i = 0; i < state.rows.length; i++) {
      var r = state.rows[i];
      html +=
        '<div class="sl-row" data-idx="' +
        i +
        '" draggable="true">' +
        '<span class="sl-num">' + (i + 1) + "</span>" + // 序号按当前顺序自动排，拖完 render 重画就跟着变
        '<span class="sl-grip" title="按住拖动排序">⋮⋮</span>' +
        '<input class="sl-name" data-f="name" data-i="' +
        i +
        '" value="' +
        esc(r.name) +
        '" placeholder="样品名称" />' +
        '<span class="sl-photo">' +
        (r.image
          ? '<img src="' + esc(imgUrl(r.image)) + '" alt="" loading="lazy" />'
          : '<span class="sl-noimg">无图</span>') +
        "</span>" +
        '<input class="sl-date" data-f="provided" data-i="' +
        i +
        '" type="date" value="' +
        esc(r.provided) +
        '" />' +
        (compact
          ? '<button class="sl-note-preview" type="button" data-i="' +
            i +
            '">' +
            (r.note ? esc(r.note) : '<span class="sl-note-empty">点这里写备注</span>') +
            "</button>"
          : '<textarea class="sl-note" data-f="note" data-i="' +
            i +
            '" placeholder="备注（可多行）">' +
            esc(r.note) +
            "</textarea>") +
        '<button class="sl-del" type="button" data-i="' +
        i +
        '" aria-label="删这行">×</button>' +
        "</div>";
    }
    host.innerHTML = html;
    bindRowEvents(host);
  }

  /** 备注框随内容长高（老板 2026-12-05：多行别靠内部滚动，写几行露几行） */
  function autoGrow(ta) {
    ta.style.height = "auto";
    ta.style.height = Math.max(36, ta.scrollHeight) + "px";
  }

  // ---------- 手机备注大输入框 ----------
  function openNoteSheet(idx) {
    if (state.busy || !state.rows[idx]) {
      return;
    }
    var r = state.rows[idx];
    state.noteIdx = idx;
    $("slNoteTitle").textContent = r.name ? "备注 · " + r.name : "备注 · 第 " + (idx + 1) + " 行";
    $("slNoteInput").value = r.note || "";
    $("slNoteSheet").classList.add("show");
    $("slNoteInput").focus(); // 同步聚焦，iOS 键盘才肯直接出来
  }
  function closeNoteSheet() {
    $("slNoteSheet").classList.remove("show");
    $("slNoteInput").blur();
    state.noteIdx = -1;
  }
  function saveNoteSheet() {
    var idx = state.noteIdx;
    if (idx < 0 || !state.rows[idx]) {
      closeNoteSheet();
      return;
    }
    state.rows[idx].note = $("slNoteInput").value;
    save();
    closeNoteSheet();
    render();
    API.toast("备注已保存");
  }
  $("slNoteDone").onclick = saveNoteSheet;
  $("slNoteCancel").onclick = closeNoteSheet;
  $("slNoteSheet").onclick = function (e) {
    if (e.target === $("slNoteSheet")) {
      closeNoteSheet();
    }
  };
  // iOS 键盘弹出不会自动顶起 fixed 面板，跟 fieldSheet 同款垫高。
  if (window.visualViewport) {
    var vv = window.visualViewport;
    var liftNoteSheet = function () {
      var kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      $("slNoteSheet").style.setProperty("--kb", kb + "px");
    };
    vv.addEventListener("resize", liftNoteSheet);
    vv.addEventListener("scroll", liftNoteSheet);
  }

  /** 重画后重挂（动态内容一律 querySelector + data-*，不进 wiring 校验） */
  function bindRowEvents(host) {
    // 字段编辑：change 即存（失焦/选完日期触发；不用 input 热存免得每敲一个字写一次库）
    var fields = host.querySelectorAll("input[data-f]");
    for (var i = 0; i < fields.length; i++) {
      (function (inp) {
        inp.onchange = function () {
          var idx = Number(inp.getAttribute("data-i")) || 0;
          var f = inp.getAttribute("data-f");
          if (state.rows[idx] && f) {
            state.rows[idx][f] = inp.value;
            save();
          }
        };
      })(fields[i]);
    }
    // 手机：表格只放备注预览，点开大输入框；电脑：保持行内 textarea。
    if (window.matchMedia && window.matchMedia("(max-width:819px)").matches) {
      var previews = host.querySelectorAll(".sl-note-preview");
      for (var p = 0; p < previews.length; p++) {
        (function (btn) {
          btn.onclick = function () {
            openNoteSheet(Number(btn.getAttribute("data-i")) || 0);
          };
        })(previews[p]);
      }
    } else {
      // 备注 textarea：输入时长高（不存库，仍由 change 统一存）
      var notes = host.querySelectorAll("textarea[data-f]");
      for (var t = 0; t < notes.length; t++) {
        (function (ta) {
          autoGrow(ta); // 重画后先按已有内容撑一次（进屏/换页回来）
          ta.oninput = function () {
            autoGrow(ta);
          };
          ta.onchange = function () {
            var idx = Number(ta.getAttribute("data-i")) || 0;
            if (state.rows[idx]) {
              state.rows[idx].note = ta.value;
              save();
            }
          };
        })(notes[t]);
      }
    }
    // 删行
    var dels = host.querySelectorAll(".sl-del");
    for (var d = 0; d < dels.length; d++) {
      (function (btn) {
        btn.onclick = function () {
          delRow(Number(btn.getAttribute("data-i")) || 0);
        };
      })(dels[d]);
    }
    // 手柄拖拽排序：只有从 ⋮⋮ 按下才允许拖（行内输入框照常可选中/编辑）
    var rows = host.querySelectorAll(".sl-row");
    var dragIdx = -1;
    for (var k = 0; k < rows.length; k++) {
      (function (row) {
        row.setAttribute("draggable", "false");
        var grip = row.querySelector(".sl-grip");
        if (grip) {
          grip.onmousedown = function () {
            row.setAttribute("draggable", "true");
          };
          grip.onmouseup = function () {
            row.setAttribute("draggable", "false");
          };
        }
        row.ondragstart = function (e) {
          if (row.getAttribute("draggable") !== "true") {
            e.preventDefault();
            return;
          }
          dragIdx = Number(row.getAttribute("data-idx")) || 0;
          state.rowDrag = true; // 全局 drop 看到这个就不当成导图片
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = "move";
          }
          row.classList.add("sl-dragging");
        };
        row.ondragover = function (e) {
          if (dragIdx < 0) {
            return; // 不是拖行（比如拖的是图片）就别拦，让它冒泡给全局导入
          }
          e.preventDefault(); // 允许放下
          row.classList.add("sl-drop-target");
        };
        row.ondragleave = function () {
          row.classList.remove("sl-drop-target");
        };
        row.ondrop = function (e) {
          if (dragIdx < 0) {
            return; // 普通拖图落到行上：不拦、不 preventDefault，让 document.drop 去导图
          }
          e.preventDefault();
          e.stopPropagation(); // 别冒泡到 document 的「拖图导入」，不然拖排序会当成加图
          row.classList.remove("sl-drop-target");
          stopAutoScroll();
          state.rowDrag = false;
          var to = Number(row.getAttribute("data-idx")) || 0;
          if (dragIdx < 0 || dragIdx === to) {
            return;
          }
          var moved = state.rows.splice(dragIdx, 1)[0];
          state.rows.splice(to, 0, moved);
          dragIdx = -1;
          render();
          save();
        };
        row.ondragend = function () {
          dragIdx = -1;
          state.rowDrag = false;
          stopAutoScroll();
          row.classList.remove("sl-dragging");
          row.setAttribute("draggable", "false");
        };
      })(rows[k]);
    }
  }

  function delRow(idx) {
    if (state.busy) {
      return;
    }
    var r = state.rows[idx];
    if (!r) {
      return;
    }
    if (!window.confirm("删掉「" + (r.name || "第 " + (idx + 1) + " 行") + "」这一行？")) {
      return;
    }
    if (r.image) {
      invoke("sampleDeleteImage", { name: r.image });
    }
    state.rows.splice(idx, 1);
    render();
    save();
  }

  // ---------- 图片读取 + 落盘 + 追加行 ----------
  function fileBase64(file) {
    return new Promise(function (resolve) {
      var fr = new FileReader();
      fr.onload = function () {
        resolve(String(fr.result || ""));
      };
      fr.onerror = function () {
        resolve("");
      };
      fr.readAsDataURL(file);
    });
  }

  /** 一张图：读→传→回文件名（按 seq 归位）；失败返回 null */
  function uploadOne(file, seq) {
    return fileBase64(file).then(function (data) {
      if (!data) {
        return null;
      }
      return invoke("sampleUploadImage", { data: data, seq: seq }).then(function (j) {
        var m = null;
        var ps = (j && j.posts) || [];
        for (var i = 0; i < ps.length; i++) {
          if (ps[i] && ps[i].type === "sampleUploaded" && Number(ps[i].seq) === seq) {
            m = ps[i];
            break;
          }
        }
        return m && m.ok ? m.name : null;
      });
    });
  }

  /** 一批文件并发上传，保序追加到表格尾部 */
  function appendFiles(files) {
    if (state.busy) {
      return;
    }
    var list = Array.prototype.slice.call(files || []).filter(function (f) {
      return (
        f &&
        ((f.type && f.type.indexOf("image/") === 0) ||
          /\.(jpe?g|png|gif|webp|bmp)$/i.test(f.name || ""))
      );
    });
    if (!list.length) {
      API.toast("没找到图片", true);
      return;
    }
    setBusy(true, "上传中…");
    API.toast("上传 " + list.length + " 张…");
    var seqs = [];
    var jobs = list.map(function (f) {
      var seq = state.seq++;
      seqs.push(seq);
      return uploadOne(f, seq);
    });
    Promise.all(jobs)
      .then(function (names) {
        setBusy(false);
        var ok = names.filter(Boolean);
        for (var i = 0; i < ok.length; i++) {
          state.rows.push({
            name: "", // 名称留空，老板自己填（2026-12-05）
            image: ok[i],
            provided: today(),
            note: "",
            sort: state.rows.length,
          });
        }
        render();
        save();
        API.toast("已加 " + ok.length + " 行" + (ok.length < list.length ? "（" + (list.length - ok.length) + " 张失败）" : ""));
      })
      .catch(function () {
        setBusy(false);
        API.toast("上传失败，稍后再试", true);
      });
  }

  function addEmptyRow() {
    if (state.busy) {
      return;
    }
    state.rows.push({
      name: "",
      image: "",
      provided: today(),
      note: "",
      sort: state.rows.length,
    });
    render();
    save();
  }

  // ---------- 选图（每次现场造 input，手机相册才不会"勾不动"）----------
  function pickFresh() {
    if (state.busy) {
      return;
    }
    var inp = $("slFile");
    inp.value = ""; // 清掉上次勾选
    inp.click();
  }
  $("slFile").onchange = function () {
    appendFiles(this.files);
    this.value = "";
  };

  // ---------- 拖拽区（图 / 文件夹）----------
  // 文件夹走 webkitGetAsEntry 递归（Chrome/Edge）；entries 必须在 drop 同步里抽。
  // 2026-12-05 老板：不只虚线框，**样品清单页任意位置**都能拖图进来（见 document.drop）。
  var IMG_RE = /\.(jpe?g|png|gif|webp|bmp)$/i;
  function isImg(f) {
    return (
      IMG_RE.test(String(f.name || "")) || String(f.type || "").indexOf("image/") === 0
    );
  }
  function readEntry(entry, out, done) {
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
            readEntry(batch[i], out, function () {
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
  function onDrop(e) {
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
        appendFiles(out);
      }
    };
    if (!left) {
      finish();
      return;
    }
    for (var j = 0; j < entries.length; j++) {
      readEntry(entries[j], out, function () {
        if (--left === 0) {
          finish();
        }
      });
    }
  }
  var drop = $("slDrop");
  drop.addEventListener("dragover", function (e) {
    e.preventDefault();
    drop.classList.add("sl-drop-on");
  });
  drop.addEventListener("dragleave", function () {
    drop.classList.remove("sl-drop-on");
  });
  drop.addEventListener("drop", function (e) {
    e.stopPropagation(); // 已在虚线框处理了，别再冒泡给 document 造成加两遍
    drop.classList.remove("sl-drop-on");
    onDrop(e);
  });

  // ---------- 拖行排序时的自动滚动 ----------
  // HTML5 drag 只有 dragover 偶尔来一拍，靠它挪几像素太顿；改成一个 16ms 定时器持续滚。
  // 靠近 .content 上下边缘 64px 就往那个方向滚，离开边缘停 —— 之前「只能滚到当前区域最上」就是没这个。
  var scrollTimer = null;
  var scrollDir = 0;
  function stopAutoScroll() {
    if (scrollTimer) {
      clearInterval(scrollTimer);
      scrollTimer = null;
    }
    scrollDir = 0;
  }
  document.addEventListener("dragover", function (e) {
    e.preventDefault(); // 允许放下 / 拖偏松手别把图打开
    if (!state.rowDrag || !document.querySelector) {
      stopAutoScroll();
      return;
    }
    var main = document.querySelector("#screen-samplelist .content");
    if (!main || !main.getBoundingClientRect) {
      stopAutoScroll();
      return;
    }
    var rect = main.getBoundingClientRect();
    if (e.clientY < rect.top + 64) {
      scrollDir = -1;
    } else if (e.clientY > rect.bottom - 64) {
      scrollDir = 1;
    } else {
      scrollDir = 0;
    }
    if (scrollDir && !scrollTimer) {
      scrollTimer = setInterval(function () {
        main.scrollTop += scrollDir * 9;
      }, 16);
    }
    if (!scrollDir) {
      stopAutoScroll();
    }
  });
  document.addEventListener("drop", function (e) {
    e.preventDefault();
    stopAutoScroll();
    if (state.rowDrag) {
      state.rowDrag = false;
      return; // 拖行放下不导图片
    }
    // 页面任意位置拖图/文件夹 = 导入（只在样品清单屏开着时；别的屏不吃这个）
    var sc = $("screen-samplelist");
    if (sc && sc.classList.contains("show")) {
      onDrop(e);
    }
  });

  // ---------- 导出（二选一：Excel / 表格长图） ----------
  function openExportSheet() {
    if (state.busy) {
      return;
    }
    $("slExportSheet").classList.add("show");
  }
  function closeExportSheet() {
    $("slExportSheet").classList.remove("show");
  }
  $("slExport").onclick = openExportSheet;
  $("slExportCancel").onclick = closeExportSheet;
  $("slExportSheet").onclick = function (e) {
    if (e.target === $("slExportSheet")) {
      closeExportSheet();
    }
  };

  /** 原 Excel 导出：后端嵌图、内存 base64 回包下载 */
  function exportExcel() {
    if (state.busy) {
      return;
    }
    setBusy(true, "导出中…");
    API.toast("导出中…");
    invoke("sampleExportB64").then(function (j) {
      setBusy(false);
      var m = pickPost(j, "sampleExportFile");
      if (m && m.b64) {
        API.saveB64As(
          m.b64,
          m.name || exportFileName(),
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        );
        API.toast("已下载 " + (m.name || exportFileName()) + "（" + (m.count || "?") + " 行）");
      } else if (!pickPost(j, "sampleExportFailed")) {
        API.toast("导出失败，稍后再试", true);
      }
    }).catch(function () {
      setBusy(false);
      API.toast("导出失败，网络出错", true);
    });
  }
  $("slExpXlsx").onclick = function () {
    closeExportSheet();
    exportExcel();
  };

  /** 载一张样品原图；15 秒还没回来就当没图（导图别被一张坏图卡死） */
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

  /** 文本按宽度折行（中文逐字、英文整词尽量不拆）；显式 \n 保留 */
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
        // 一个词本身就超过一行宽（多半是长中文串）：按字符切，保证一定能折下去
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
   * 整张表格导出成长图 PNG（2026-12-05 老板要的）。
   * 浏览器 canvas 现画，不经过后端：序号/名称/图片/日期/备注五列，
   * 图片用 size=full 原图等比放进格子里，备注按宽折行、行高跟着撑。
   */
  function exportImage() {
    if (state.busy) {
      return;
    }
    if (!state.rows.length) {
      API.toast("清单是空的，没东西可导", true);
      return;
    }
    var rows = state.rows.slice(); // 导出期间别人改了也不怕，画的是按下导出那一刻的清单
    setBusy(true, "导出中…");
    API.toast("正在生成图片…");
    var jobs = rows.map(function (r) {
      return r.image && r.image.indexOf("/") < 0 ? loadImage(imgUrl(r.image, "full")) : Promise.resolve(null);
    });
    Promise.all(jobs).then(function (imgs) {
      // 列宽（逻辑 px）：序号 / 名称 / 图片 / 日期 / 备注。
      // 图片列放宽到 240（2026-12-05 老板嫌导出图里的图太小）
      var W = 1200;
      var pad = 20;
      var cols = [50, 200, 240, 130, 0];
      cols[4] = W - pad * 2 - cols[0] - cols[1] - cols[2] - cols[3] - 5 * 12;
      var lineH = 18;
      var headerH = 44;
      var rowPad = 12;
      // 先量行高：备注按折行数撑；名称太长也折行；长图那一行单独加高
      var measureCtx = document.createElement("canvas").getContext("2d");
      measureCtx.font = "14px sans-serif";
      var noteLines = rows.map(function (r) {
        return wrapCanvasText(measureCtx, r.note, cols[4] - rowPad * 2);
      });
      var nameLines = rows.map(function (r) {
        return wrapCanvasText(measureCtx, r.name, cols[1] - rowPad * 2);
      });
      // 图片框统一尺寸（老板 2026-12-05：同框、不裁剪）：所有行同一个框，原比例缩放、留白。
      // 框高定了，普通行高也跟着抬到能装下这个框。
      var IMG_FRAME_W = cols[2] - rowPad * 2;
      var IMG_FRAME_H = 200;
      var heights = rows.map(function (r, i) {
        var h = IMG_FRAME_H + rowPad * 2;
        h = Math.max(h, 20 + noteLines[i].length * lineH + rowPad * 2);
        h = Math.max(h, 20 + nameLines[i].length * lineH + rowPad * 2);
        return h;
      });
      // ⭐ 尽量**拼成一张**长图（老板 20:10：导出为啥有 2 张，跟商家进货单同一条改法）：
      //   canvas 有面积上限（iOS Safari ≈16.7M 像素²，超了画出来是白板）——先按 2x 试，
      //   装不下降清晰度（图小一点），降到 1x 还装不下（行数特别多）才切开，序号全局连续。
      var MAX_PX = 15000000; // 留 ~10% 余量
      var totalAll = headerH + heights.reduce(function (a, b) { return a + b; }, 0) + pad;
      var scale = 2;
      var chunks = [rows.length]; // 每张图的行数（一张 = 全部）
      if (W * totalAll * scale * scale > MAX_PX) {
        scale = Math.sqrt(MAX_PX / (W * totalAll));
        if (scale < 1) {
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
          start: i0,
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
        // 列左边界：x0(0)=序号列，x0(4)=备注列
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
        var labels = ["序号", "名称", "图片", "提供日期", "备注"];
        var x = pad;
        for (var h = 0; h < labels.length; h++) {
          var w = h === labels.length - 1 ? cols[4] : cols[h];
          ctx.fillText(labels[h], h === 0 || h === 3 ? x + (w - ctx.measureText(labels[h]).width) / 2 : x, 28);
          x += w + 12;
        }
        // 行（序号用全局行号：第 2 张从 16 开始，不重排）
        var y = headerH;
        for (var i = 0; i < part.rows.length; i++) {
          var r = part.rows[i];
          var rowH = part.heights[i];
          var lineY = y + 20;
          // 序号（居中）
          ctx.fillStyle = "#6b7280";
          var sn = String(part.start + i + 1);
          ctx.fillText(sn, x0(0) + (cols[0] - ctx.measureText(sn).width) / 2, lineY);
          // 名称（左对齐，折行）
          ctx.fillStyle = "#111827";
          for (var n = 0; n < part.nameLines[i].length; n++) {
            ctx.fillText(part.nameLines[i][n], x0(1), lineY + n * lineH);
          }
          // 图片：统一框、原比例 contain，不裁剪；框内居中/留白
          var img = part.imgs[i];
          var boxX = x0(2);
          var boxY = y + rowPad;
          var boxW = IMG_FRAME_W;
          var boxH = IMG_FRAME_H;
          // 框淡描边，看得出每行图片位是一样大的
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
          // 日期（居中）
          ctx.fillStyle = "#374151";
          ctx.fillText(r.provided || "", x0(3) + (cols[3] - ctx.measureText(r.provided || "").width) / 2, lineY);
          // 备注（左对齐，折行）
          ctx.fillStyle = "#111827";
          for (var k = 0; k < part.noteLines[i].length; k++) {
            ctx.fillText(part.noteLines[i][k], x0(4), lineY + k * lineH);
          }
          // 行分隔线
          ctx.fillStyle = "#e5e7eb";
          ctx.fillRect(0, y + rowH - 0.5, W, 0.5);
          y += rowH;
        }
        return canvas;
      }
      var files = parts.map(function (part, idx) {
        var base = "甜甜的样品清单_" + today();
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
          API.toast("已下载 " + files.length + " 张图片（" + rows.length + " 行）");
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
      API.toast("生成图片失败，稍后再试", true);
    });
  }
  $("slExpImg").onclick = function () {
    closeExportSheet();
    exportImage();
  };

  $("slPick").onclick = pickFresh;
  $("slAdd").onclick = addEmptyRow;
  // 一键清空：带确认，后端事务清表 + 删掉 _样品清单/ 里的所有图片文件
  $("slClear").onclick = function () {
    if (state.busy) {
      return;
    }
    if (!state.rows.length) {
      API.toast("清单已经是空的");
      return;
    }
    if (!window.confirm("清空整张样品做货单？" + state.rows.length + " 行和所有图片都会删掉，不可恢复。")) {
      return;
    }
    state.saveSeq = Date.now(); // 清空也带回声号：别的端收到空清单会跟着清
    invoke("sampleClear", { saveSeq: state.saveSeq }).then(function () {
      state.rows = [];
      render();
      API.toast("已清空");
    }).catch(function () {
      API.toast("清空失败，稍后再试", true);
    });
  };

  // 进屏先读一次（切工具页回来数据还在；不缓存，后端是唯一真相）
  load();
})();
