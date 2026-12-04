/**
 * ===== 工具箱 · 买家秀快查（2026-12-04 老板要的）=====
 *
 * 一句话：直播中想看/想传买家秀，不用再「商品页 → 搜商品 → 点详情 → 点角标」四步——
 * 这里搜一下编号或名称，直接看这款的全部买家秀、直接传。
 *
 * 屏的内容（搜索行常驻屏底，其余全在这画进 #scResult）：
 *   搜索 → 命中 1 款 = 商品只读卡（封面+编号+名称，点不进编辑）；
 *          命中多款 = 列出来点选一个；0 款 = 没找到。
 *   商品卡下面 = 这款的买家秀：**大图往下滚**（老板选的 B 档：单手滑就看上身效果，
 *   不用先点开），点某张大图仍进灯箱（跟详情页同一套：翻图/缩放/删除）。
 *   「＋ 导入」常驻区块头，没图时是整块虚线大按钮——相册多选/拍照，原图直传
 *   （跟详情页 sendImages 同一条路，不压缩）。
 *   搜索行贴底常驻（老板定的：连续搜不用回顶），输入后右端有清空叉。
 *
 * 商品信息**只读**是老板定的：这屏只管买家秀，不碰商品的增删改。
 * 电脑端可以**直接拖图/拖文件夹进来**（2026-12-04 老板选的 A：只加拖拽，不加选文件夹钮）：
 * 文件夹走 webkitGetAsEntry 递归翻，非图片自动跳过；上传前 confirm 一遍张数。
 * 手机没这条概念，「＋ 导入」按钮原样保留。
 * 上传/删除/清单全是现成接口：/api/images?show=1（清单）、receiveImageData（上传）、
 * deleteImageFile（删除）、openShowViewer（灯箱）。删了图 app.js 会回调
 * onShowChanged → 这里重拉清单，详情页那边的张数也由 app.js 自己刷。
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
    code: "", // 当前选中的商品编号
    name: "", // 商品名（只读卡展示）
    names: [], // 买家秀文件名清单（灯箱快照 / 大图渲染）
    busy: false, // 上传中（防重复点）
    scope: "code", // 搜哪一列：编号 / 名称（老板不要「全部」档）
  };

  API.registerScreen("screen-showcase", "tabTools");

  function tokenQ() {
    return API.token ? "&token=" + encodeURIComponent(API.token) : "";
  }

  // ---------- 结果容器 ----------
  function result() {
    return $("scResult");
  }
  /** 重画后重挂 onclick（动态内容一律 querySelector + data-*，不进 wiring 校验） */
  function bind(el, sel, fn) {
    var list = el.querySelectorAll(sel);
    for (var i = 0; i < list.length; i++) {
      list[i].onclick = fn;
    }
  }

  // ---------- 搜索 ----------
  var SCOPE_PLACE = {
    code: "如 A103，也可 A1~A33 区间",
    name: "名称关键词，空格隔开多个",
  };
  function search() {
    var q = $("scQ").value.trim();
    if (!q) {
      renderMessage("输编号或名称再搜");
      return;
    }
    if (state.scope === "code") {
      var why = API.codeQueryError(q);
      if (why) {
        renderMessage(why);
        return;
      }
    }
    var hits = API.searchProducts(q, state.scope);
    if (!hits.length) {
      renderMessage('没找到「' + esc(q) + "」—— 检查下编号，或换名称关键词");
      return;
    }
    if (hits.length === 1) {
      pick(hits[0]);
      return;
    }
    // 多个命中：列出来点选（编号+名称一行一个）
    var box = result();
    box.hidden = false;
    box.innerHTML =
      '<div class="sc-hint">命中 ' + hits.length + " 款，点一个：</div>" +
      hits
        .map(function (p) {
          // 2026-12-04 老板：多命中只有编号+名称认不出是哪款 → 照点单排款那样
          // 摆 56px 封面缩略图（缺图就是一块底色占位，编号名称照常显示）
          return (
            '<button type="button" class="sc-hit" data-code="' +
            esc(p.code) +
            '">' +
            '<img class="sc-hit-img" src="' +
            esc(API.imgUrl(p.code, "", "mid")) +
            '" alt="" loading="lazy" onerror="this.classList.add(\'sc-hit-noimg\')" />' +
            '<span class="sc-hit-info">' +
            "<b>" +
            esc(p.code) +
            "</b><span>" +
            esc(p.name || "") +
            "</span></span></button>"
          );
        })
        .join("");
    bind(box, ".sc-hit", function () {
      var code = this.getAttribute("data-code") || "";
      // 回查走「全部」档：编号本身就是子串，不需要再过一遍区间语法
      var p = API.searchProducts(code, "all");
      for (var i = 0; i < p.length; i++) {
        if (p[i].code === code) {
          pick(p[i]);
          return;
        }
      }
    });
  }

  function renderMessage(html) {
    var box = result();
    box.hidden = false;
    box.innerHTML = '<div class="sc-hint">' + html + "</div>";
  }

  // ---------- 选中一个商品 ----------
  function pick(p) {
    state.code = String(p.code || "");
    state.name = String(p.name || "");
    state.names = [];
    renderProduct(); // 先摆商品卡 + 买家秀空骨架，清单到了再填
    loadList();
  }

  function renderProduct() {
    var box = result();
    box.hidden = false;
    box.innerHTML =
      '<div class="sc-product">' +
      '<img class="sc-cover" src="' +
      API.imgUrl(state.code, "", "mid") +
      '" alt="" onerror="this.style.visibility=\'hidden\'" />' +
      '<div class="sc-pinfo"><div class="sc-pcode">' +
      esc(state.code) +
      '</div><div class="sc-pname">' +
      esc(state.name || "") +
      '</div><div class="sc-readonly">只读 · 不碰商品信息</div></div>' +
      "</div>" +
      '<div class="sc-showbar"><b id="scCount">买家秀</b>' +
      '<button type="button" id="scAdd" class="sc-add">＋ 导入</button></div>' +
      '<div id="scShow" class="sc-show"><div class="sc-hint">读取中…</div></div>';
    $("scAdd").onclick = pickFresh;
    // 换了商品从头看：滚动容器回顶（连续搜看下一款不被上一款的滚动位置带跑）
    var main = box.closest("main");
    if (main) {
      main.scrollTop = 0;
    }
    // 封面 onError 后占位：给 .sc-nocover 一个底色就行，不用换内容
  }

  // ---------- 买家秀清单 ----------
  function loadList() {
    if (!state.code) {
      return;
    }
    fetch("/api/images?code=" + encodeURIComponent(state.code) + "&show=1" + tokenQ())
      .then(function (r) {
        return r.json();
      })
      .then(function (j) {
        state.names = (j && j.names) || [];
        renderShow();
      })
      .catch(function () {
        // 读不到就当没有：空态可以传
        state.names = [];
        renderShow();
      });
  }

  function renderShow() {
    var host = $("scShow");
    if (!host) {
      return;
    }
    var count = $("scCount");
    if (count) {
      count.textContent = "买家秀" + (state.names.length ? " ×" + state.names.length : "");
    }
    if (!state.names.length) {
      // 空态：整块虚线大按钮（2026-12-04 老板：没有就自己传）
      host.innerHTML =
        '<button type="button" class="sc-empty" id="scEmptyAdd">＋ 导入买家秀</button>' +
        '<div class="sc-empty-hint">还没有，点上面从相册选（可多选/拍照）</div>';
      $("scEmptyAdd").onclick = pickFresh;
      return;
    }
    // 大图往下滚（老板选的 B 档）：每张都够大，滑着看上身效果；
    // 点某张进灯箱（跟详情页同一套：翻图/缩放/删除），右上角 ✕ 单张删除带确认。
    host.innerHTML = state.names
      .map(function (n, i) {
        return (
          '<div class="sc-shot">' +
          '<img src="' +
          API.imgUrl(state.code, n, "mid", true) +
          '" alt="" data-idx="' +
          i +
          '" />' +
          '<button type="button" class="sc-del" data-del="' +
          esc(n) +
          '" aria-label="删除这张">×</button>' +
          "</div>"
        );
      })
      .join("");
    bind(host, ".sc-shot img", function () {
      var idx = Number(this.getAttribute("data-idx")) || 0;
      API.openShowViewer(state.code, state.names[idx], state.names);
    });
    bind(host, ".sc-del", function () {
      del(this.getAttribute("data-del") || "");
    });
  }

  // ---------- 删除（单张，带确认；跟详情页灯箱同一条后端路） ----------
  function del(name) {
    if (!name || state.busy) {
      return;
    }
    if (!window.confirm("删除「" + name + "」这张买家秀？删了就找不回来了。")) {
      return;
    }
    state.busy = true;
    API.invoke("deleteImageFile", { code: state.code, name: name, target: "show" })
      .then(function (j) {
        state.busy = false;
        if (j && j.__opFailed) {
          return; // 后端已发过红字提示，别再盖一层
        }
        API.toast("已删除 " + name);
        loadList(); // 自己重拉清单（详情页张数由 app.js 的 afterImageDeleted 自己刷）
      })
      .catch(function () {
        state.busy = false;
        API.toast("删除失败（可能被别的机器占用）", true);
      });
  }

  // ---------- 导入（原图直传，跟详情页 sendImages 同一条路） ----------
  // ⚠️ 每次点都现场造一个 file input 用完即弃：复用同一个框，手机相册选择器会记住
  //    上次勾的那几张 → 像「勾不动」（水印那边 2026-12-04 踩过的同一个坑）。
  var pickHost = null;
  function pickFresh() {
    if (!state.code || state.busy) {
      return;
    }
    if (!pickHost) {
      pickHost = document.createElement("div");
      pickHost.style.display = "none";
      document.body.appendChild(pickHost);
    }
    pickHost.innerHTML = ""; // 上一轮被取消的废 input 丢掉
    var inp = document.createElement("input");
    inp.type = "file";
    inp.accept = "image/*";
    inp.multiple = true;
    inp.onchange = function () {
      upload(inp.files);
    };
    pickHost.appendChild(inp);
    inp.click();
  }

  function upload(files) {
    var list = Array.prototype.slice.call(files || []);
    if (!list.length || state.busy) {
      return;
    }
    state.busy = true;
    API.toast("上传 " + list.length + " 张…");
    var items = [];
    var done = 0;
    var go = function () {
      if (done < list.length) {
        return;
      }
      if (!items.length) {
        state.busy = false;
        API.toast("没读到图片数据", true);
        return;
      }
      // 跟详情页 sendImages 同一条：receiveImageData target=show 落 <编号>/买家秀/ 子夹
      API.invoke("receiveImageData", { code: state.code, items: items, target: "show" })
        .then(function () {
          state.busy = false;
          API.toast("已上传 " + items.length + " 张");
          loadList();
        })
        .catch(function () {
          state.busy = false;
          API.toast("上传失败，稍后再试", true);
        });
    };
    for (var i = 0; i < list.length; i++) {
      (function (f) {
        var fr = new FileReader();
        fr.onload = function () {
          var full = String(fr.result || "");
          if (full) {
            items.push({ name: f.name || "photo.jpg", data: full });
          }
          done++;
          go();
        };
        fr.onerror = function () {
          done++; // 一张读不出来跳过，不拖垮整批
          go();
        };
        fr.readAsDataURL(f);
      })(list[i]);
    }
  }

  // ---------- 拖拽导入（电脑端）----------
  // 图和文件夹都收：拖普通图直接用 dataTransfer.files；拖文件夹走 webkitGetAsEntry
  // 递归翻（Chrome/Edge 支持）。⚠️ entries 必须在 drop 事件**同步**里抽出来——事件
  // 一返回 dataTransfer 就被浏览器清空，异步遍历只能对着提前抽好的 entry 进行。
  var IMG_RE = /\.(jpe?g|png|webp|gif|bmp)$/i;
  function isImg(f) {
    return IMG_RE.test(String(f.name || "")) || String(f.type || "").indexOf("image/") === 0;
  }
  function showDrop(on) {
    $("scDrop").hidden = !on;
  }
  // 递归读一个 entry：文件 → 过滤后收；目录 → readEntries 一批批翻到空为止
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
  function handleDrop(e) {
    dragDepth = 0;
    showDrop(false);
    if (!state.code) {
      API.toast("先搜到一款商品再拖进来", true);
      return;
    }
    if (state.busy) {
      API.toast("上一批还在传，等它完成", true);
      return;
    }
    var dt = e && e.dataTransfer;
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
    var out = [];
    for (var k = 0; k < files.length; k++) {
      if (isImg(files[k])) {
        out.push(files[k]);
      }
    }
    var left = entries.length;
    var finish = function () {
      if (!out.length) {
        API.toast("拖进来的东西里没有图片", true);
        return;
      }
      if (!window.confirm("将上传 " + out.length + " 张买家秀（原图直传不压缩），确认？")) {
        return;
      }
      upload(out);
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
  // 挂事件：dragenter/leave 用深度计数（嵌套子元素会让 leave 乱发）；
  // 再在 document 上拦一层默认行为，拖偏了松手浏览器不会直接把图打开。
  var scr = $("screen-showcase");
  var dragDepth = 0;
  scr.addEventListener("dragenter", function (e) {
    e.preventDefault();
    dragDepth++;
    showDrop(true);
  });
  scr.addEventListener("dragover", function (e) {
    e.preventDefault(); // 没这条 drop 事件不触发
  });
  scr.addEventListener("dragleave", function () {
    dragDepth--;
    if (dragDepth <= 0) {
      dragDepth = 0;
      showDrop(false);
    }
  });
  scr.addEventListener("dragend", function () {
    dragDepth = 0;
    showDrop(false);
  });
  scr.addEventListener("drop", handleDrop);
  document.addEventListener("dragover", function (e) {
    e.preventDefault();
  });
  document.addEventListener("drop", function (e) {
    e.preventDefault();
  });

  // ---------- 绑定 ----------
  $("scGo").onclick = search;
  $("scQ").onkeydown = function (e) {
    if (e && e.key === "Enter") {
      search();
    }
  };
  // 清空叉（跟进货/补货同款）：有内容才露；点了把输入清掉，当前商品卡保留
  function syncClear() {
    $("scClear").hidden = !$("scQ").value.length;
  }
  $("scQ").addEventListener("input", syncClear);
  $("scClear").onclick = function () {
    $("scQ").value = "";
    syncClear();
    $("scQ").focus();
  };
  syncClear(); // 进屏先对一次（比如返回时输入框还留着字）
  // 搜哪一列：切档改占位；框里已经有字就当场重搜（鼠标党不用再点一次搜索）
  $("scScope").onchange = function () {
    state.scope = $("scScope").value || "code";
    $("scQ").placeholder = SCOPE_PLACE[state.scope] || SCOPE_PLACE.code;
    if ($("scQ").value.trim()) {
      search();
    }
  };

  // ---------- 原生粘贴（Ctrl+V）：不要权限的那条路 ----------
  // 右键菜单走 navigator.clipboard.read()，要浏览器授权；很多环境（局域网 http、
  // 内嵌面板、非 Chrome 系）根本不给。系统 paste 事件则把剪贴板内容直接递过来，
  // 不申请权限 —— 右键不行时 Ctrl+V 一定行。输入框里的粘贴不拦（那是文字用）。
  function pasteFiles(files) {
    var list = [];
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      if (f && String(f.type || "").indexOf("image/") === 0) {
        list.push(f);
      }
    }
    if (!list.length) {
      return;
    }
    if (!state.code) {
      API.toast("先搜到一款商品再粘贴", true);
      return;
    }
    if (state.busy) {
      API.toast("上一批还在传，等它完成", true);
      return;
    }
    upload(list);
  }
  document.addEventListener("paste", function (e) {
    var t = e.target;
    if (
      t &&
      (t.tagName === "INPUT" ||
        t.tagName === "TEXTAREA" ||
        (t.closest && t.closest(".sc-search")))
    ) {
      return;
    }
    var dt = e && e.clipboardData;
    if (!dt) {
      return;
    }
    var files = [];
    if (dt.files && dt.files.length) {
      files = Array.prototype.slice.call(dt.files);
    } else if (dt.items) {
      for (var i = 0; i < dt.items.length; i++) {
        var it = dt.items[i];
        if (it.kind === "file") {
          var f = it.getAsFile && it.getAsFile();
          if (f) {
            files.push(f);
          }
        }
      }
    }
    if (!files.length) {
      return; // 没有图片就别拦，让浏览器按普通粘贴处理
    }
    e.preventDefault();
    pasteFiles(files);
  });

  // ---------- 右键菜单 · 粘贴图片（老板选的 E：只加右键，不加 Ctrl+V）----------
  // 只拦屏内容上的右键，搜索框里照旧保留系统的文字复制/粘贴菜单。
  function closeCtxMenu() {
    $("scCtxMenu").hidden = true;
  }
  scr.addEventListener("contextmenu", function (e) {
    if (e.target && e.target.closest && e.target.closest(".sc-search")) {
      return;
    }
    e.preventDefault();
    var menu = $("scCtxMenu");
    menu.hidden = false;
    menu.style.left = Math.min(e.clientX, window.innerWidth - 150) + "px";
    menu.style.top = Math.min(e.clientY, window.innerHeight - 50) + "px";
  });
  document.addEventListener("mousedown", function (e) {
    var m = $("scCtxMenu");
    if (!m.hidden && !(e.target && e.target.closest && e.target.closest("#scCtxMenu"))) {
      closeCtxMenu();
    }
  });
  document.addEventListener("keydown", function (e) {
    if (e && e.key === "Escape") {
      closeCtxMenu();
    }
  });
  $("scPaste").onclick = function () {
    closeCtxMenu();
    if (!state.code) {
      API.toast("先搜到一款商品再粘贴", true);
      return;
    }
    if (state.busy) {
      API.toast("上一批还在传，等它完成", true);
      return;
    }
    if (!navigator.clipboard || !navigator.clipboard.read) {
      API.toast("这个浏览器不给读剪贴板，按 Ctrl+V 粘贴（或换 Edge/Chrome + https）", true);
      return;
    }
    // 读剪贴板要用户手势 —— 这一拍就在 onclick 里发起，不塞进 setTimeout
    navigator.clipboard.read().then(function (items) {
      var wanted = null;
      for (var i = 0; i < items.length; i++) {
        var types = items[i].types || [];
        for (var k = 0; k < types.length; k++) {
          if (String(types[k]).indexOf("image/") === 0) {
            wanted = { item: items[i], type: types[k] };
            break;
          }
        }
        if (wanted) {
          break;
        }
      }
      if (!wanted) {
        API.toast("剪贴板里没有图片", true);
        return;
      }
      wanted.item.getType(wanted.type).then(function (blob) {
        // 跟选图/拖拽同一条上传链：包成 File → upload() → FileReader → receiveImageData
        var f = new File([blob], "paste_" + Date.now() + ".png", {
          type: blob.type || "image/png",
        });
        upload([f]);
      }).catch(function () {
        API.toast("读剪贴板图片失败", true);
      });
    }).catch(function (err) {
      var why = err && err.name ? "（" + err.name + "）" : "";
      API.toast("读剪贴板失败" + why + "，改用 Ctrl+V 粘贴", true);
    });
  };

  // 灯箱里删了图（app.js afterImageDeleted）→ 这边的清单重拉
  API.onShowChanged(function (code) {
    if (code === state.code && $("scShow")) {
      loadList();
    }
  });
})();
