/**
 * 导出商品 / 导入商品（2026-11-25）
 *
 * 两块**独立**的功能屏（老板：导入导出做 2 个，不要坐一起）：
 *  · screen-export ← 工具页「📤 导出商品清单」
 *  · screen-import ← 工具页「📥 导入商品」
 * 骨架都在 index.html 里（这个文件只填数据、切 class）；以前在这儿拼 innerHTML，
 * 一是 check-mobile-wiring 会把这些 id 判成"HTML 里没有"，二是跟项目里"结构写 HTML"的口径不一致。
 *
 * 口径一律复用电脑端：
 *  · 导出 = exportProducts(inline:1)：电脑端先弹目录再落盘；网页版没有目录对话框，
 *    后端把 xlsx 生成在内存里以 base64 回传，这里存成文件（跟批量导出水印 zip 同一个出口）。
 *  · 导入 = previewImportProducts → 预览 → commitImportProducts(token)，解析/校验/事务全在后端。
 *
 * 摘掉这两个功能：删 impexp.js / impexp.css + index.html 里两行引入 + 两个 screen 段 +
 * toolkit.js 两张卡 + app.js DRAWER_SCREENS 与 style.css 抽屉选择器两处（必须同步）。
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

  var info = null; // ieInfo 回包：{ fields, saved, importFields, importSaved, importMode }

  // 列/字段分组（2026-11-25 老板：第一行放必备的，第二行放其他；导入的字段也分类）。
  // 不在这里列出的新字段会自动落到末尾的「其他」——后端加字段不用回来改这里。
  var EXP_GROUPS = [
    { label: "常用", keys: ["code", "name", "cost_price", "sale_price", "stockTotal"] },
  ];
  var IMP_GROUPS = [
    { label: "基础信息", keys: ["name", "category", "series", "grade"] },
    { label: "价格与状态", keys: ["cost_price", "sale_price", "status", "purchase_link"] },
  ];

  // 导出勾了哪些列，**记在本机**（localStorage），默认只勾「常用」那几列。
  // 为什么不用服务端的 export_fields：那份每次导出都会整份覆盖，电脑上导出过十几个列，
  // 手机打开就跟着十几个列全勾上 —— 老板 2026-11-25 要的恰恰相反（常用默认勾、其他默认不勾）。
  var EXP_LS = "cherysis_export_pick";
  function loadExpPick() {
    try {
      var o = JSON.parse(localStorage.getItem(EXP_LS) || "null");
      return o && o.cols instanceof Array ? o : null;
    } catch (e) {
      return null;
    }
  }
  function saveExpPick() {
    if (!info) {
      return;
    }
    try {
      var cols = (info.fields || [])
        .filter(function (f) {
          return f.key !== "code" && expSel[f.key];
        })
        .map(function (f) {
          return f.key;
        });
      localStorage.setItem(EXP_LS, JSON.stringify({ cols: cols, img: flags.img ? 1 : 0 }));
    } catch (e) {
      /* 隐私模式下 localStorage 可能写不进去，记不住就记不住，不影响导出 */
    }
  }

  var expSel = {}; // 导出勾的列（code 恒有）
  var scope = "filtered"; // filtered=当前筛选 / all=全部 / sel=已勾选
  var flags = { img: 0, square: 0, wm: 0 };
  var expBusy = false;

  var impSel = {}; // 导入勾的字段
  var impMode = "both";
  var impToken = "";
  var impBusy = false;

  /** 按分组画芯片：先画组里的，剩下没被任何组认领的收到「其他」 */
  function chipsGroupHtml(fields, groups, isOn, attr, fixedKey) {
    var used = {};
    var out = "";
    function block(label, list) {
      if (!list.length) {
        return "";
      }
      return (
        '<div class="ie-colgroup"><span class="ie-glab">' + esc(label) + "</span>" +
        '<div class="ie-chips">' +
        list
          .map(function (f) {
            var on = f.key === fixedKey || isOn(f);
            return (
              '<button type="button" class="ie-chip' + (on ? " on" : "") + (f.key === fixedKey ? " ie-fixed" : "") +
              '" ' + attr + '="' + esc(f.key) + '">' + esc(f.label) + "</button>"
            );
          })
          .join("") +
        "</div></div>"
      );
    }
    groups.forEach(function (g) {
      var list = fields.filter(function (f) {
        if (used[f.key] || g.keys.indexOf(f.key) < 0) {
          return false;
        }
        used[f.key] = 1;
        return true;
      });
      out += block(g.label, list);
    });
    out += block("其他", fields.filter(function (f) {
      return !used[f.key];
    }));
    return out;
  }

  // ===================== 导出 =====================
  /** 「指定编号」那框里的编号：去空、转大写、按出现顺序去重 */
  function parseCodeInput() {
    var t = $("ieCodes");
    var raw = t ? String(t.value || "") : "";
    var seen = {};
    var out = [];
    raw.split(/[\s,，;；、]+/).forEach(function (x) {
      var c = String(x || "").trim().toUpperCase();
      if (c && !seen[c]) {
        seen[c] = 1;
        out.push(c);
      }
    });
    return out;
  }

  /**
   * 输入框右上角那颗「清空 ✕」：有字才露。
   * 2026-11-25 晚老板：「导入那边的输入栏，怎么方便提供一个 ✕ 清空所有文本」——
   * 一整屏粘错了，手机上重新全选手反而容易选歪，点一下清干净最省事。
   */
  function paintWipes() {
    ["ieText", "ieCodes"].forEach(function (id) {
      var t = $(id);
      var b = document.querySelector('[data-wipe="' + id + '"]');
      if (b) {
        b.hidden = !t || !String(t.value || "").length;
      }
    });
  }

  /** 清空一个框。导入那框连预览一起收：预览是照着旧文本算的，留着会让人以为还能提交 */
  function wipeBox(id) {
    var t = $(id);
    if (t) {
      t.value = "";
    }
    if (id === "ieText") {
      impToken = "";
      var box = $("iePrevBox");
      if (box) {
        box.hidden = true;
        box.innerHTML = "";
      }
      var cm = $("ieCommit");
      if (cm) {
        cm.hidden = true;
        cm.disabled = true;
        cm.textContent = "确认导入";
      }
    }
    paintWipes();
    paintGo();
    if (t) {
      t.focus(); // 清完就是要重新粘，光标留在原地省一次点击
    }
  }

  /** 只重画导出按钮的可用状态（输入编号时每敲一下都要跑，别整块重画） */
  function paintGo() {
    var ex = $("ieExport");
    if (!ex) {
      return;
    }
    var codesOk = scope !== "codes" || parseCodeInput().length > 0;
    ex.disabled = expBusy || !info || !codesOk;
    ex.textContent = expBusy ? "生成中…" : "导出";
  }

  function paintExport() {
    if (!info) {
      return;
    }
    // 范围三档的条数现算：筛出来的 / 库里总数 / 宽屏打勾的
    var nFiltered = API.filteredCodes().length;
    var nAll = API.totalCount();
    var nSel = API.selectedCodes().length;
    var hasFilter = API.filterActive();
    // 一条筛选都没有时「当前筛选」就等于全部 —— 直接把选中档落到「全部」，
    // 不然会出现"按钮是灰的但亮着"这种自相矛盾的样子（电脑端也是这个口径）
    if (scope === "filtered" && !hasFilter) {
      scope = "all";
    }
    var sc = $("ieScopeRow");
    if (sc) {
      Array.prototype.forEach.call(sc.querySelectorAll("[data-ie-scope]"), function (b) {
        var k = b.getAttribute("data-ie-scope");
        b.classList.toggle("on", k === scope);
        var cnt = b.querySelector("b");
        if (cnt) {
          // ⚠️「当前筛选」在一条筛选都没有时**连数字都不给**（2026-11-25 晚老板：
          //   "没有为啥还显示总数？有歧义"）——灰按钮上挂个 562 会让人以为筛出来了 562。
          // 「已勾选」照常显示 0：0 是实话，也提醒他先去勾。
          cnt.textContent =
            k === "filtered" ? (hasFilter ? String(nFiltered) : "") : k === "all" ? String(nAll) : k === "sel" ? String(nSel) : "";
        }
        b.disabled = (k === "filtered" && !hasFilter) || (k === "sel" && nSel === 0);
      });
    }
    var ct = $("ieCodes");
    if (ct) {
      ct.hidden = scope !== "codes";
    }
    var fl = $("ieFlags");
    if (fl) {
      Array.prototype.forEach.call(fl.querySelectorAll("[data-ie-flag]"), function (b) {
        var k = b.getAttribute("data-ie-flag");
        b.classList.toggle("on", !!flags[k]);
        // 没带图时后两档压暗（点了会自动把"带图"勾上，所以不做成 disabled）
        if (k !== "img") {
          b.classList.toggle("ie-dim", !flags.img);
        }
      });
    }
    var chips = $("ieChips");
    if (chips) {
      chips.innerHTML = chipsGroupHtml(
        info.fields,
        EXP_GROUPS,
        function (f) {
          return !!expSel[f.key];
        },
        "data-ie-col",
        "code",
      );
    }
    paintGo();
  }

  /** 勾中的列（编号恒定第一列）—— Excel 与复制共用这一份 */
  function chosenFields() {
    var fs = [];
    info.fields.forEach(function (f) {
      if (f.key === "code" || expSel[f.key]) {
        fs.push(f);
      }
    });
    if (!fs.length) {
      var code = info.fields.filter(function (f) {
        return f.key === "code";
      })[0];
      fs = [code || { key: "code", label: "编号" }];
    }
    return fs;
  }

  /** 四档范围定出编号（跟 Excel 同一批）；空/越界这里就 toast 并回 null */
  function collectCodes() {
    if (scope === "sel") {
      var sel = API.selectedCodes();
      if (!sel.length) {
        toast("先去商品列表勾选（宽屏才有勾选列）", true);
        return null;
      }
      return sel;
    }
    if (scope === "filtered") {
      var fc = API.filteredCodes();
      if (!fc.length) {
        toast("当前筛选结果是空的", true);
        return null;
      }
      return fc;
    }
    if (scope === "codes") {
      var typed = parseCodeInput();
      if (!typed.length) {
        toast("先填编号", true);
        return null;
      }
      var hit = [];
      var miss = 0;
      typed.forEach(function (c) {
        if (API.findProductByCode(c)) {
          hit.push(c);
        } else {
          miss++;
        }
      });
      if (!hit.length) {
        var shortOne = typed.some(function (c) {
          return c.length <= 4;
        });
        toast(shortOne ? "要写完整编号，比如 A003（001 这种认不出）" : "这些编号库里都没有", true);
        return null;
      }
      if (miss) {
        toast("有 " + miss + " 个编号没找到，已跳过");
      }
      return hit;
    }
    return API.allProducts().map(function (p) {
      return p.code;
    });
  }

  /** 单元格纯文本：口径跟后端 Excel 的 valOf 对齐；Tab/换行压成空格免得贴进 Excel 串列 */
  function cellText(p, key) {
    var v;
    if (key === "grade") {
      var g = Number(p.grade);
      if (p.price_manual === 1 || g === 0) {
        v = "自定义";
      } else {
        var r = (API.gradeOptions() || []).filter(function (x) {
          return Number(x.grade) === g;
        })[0];
        v = r && r.label ? r.label : "等级" + p.grade;
      }
    } else if (key === "status") {
      v = p.status === 1 ? "已下架" : "在售";
    } else if (key === "netTotal") {
      v = Number(p.soldTotal || 0) - Number(p.refundTotal || 0);
    } else if (key === "stockTotal") {
      v = Number(p.stockTotal || 0);
    } else if (key === "soldTotal") {
      v = Number(p.soldTotal || 0);
    } else if (key === "cost_price" || key === "sale_price") {
      v = Number(p[key] || 0);
    } else {
      v = p[key] === undefined || p[key] === null ? "" : p[key];
    }
    return String(v).replace(/[\t\r\n]+/g, " ");
  }

  /** 复制（各功能文件自持一份：https 走 clipboard，局域网 http 只有 execCommand 这条路） */
  function copyText(text, n) {
    var done = function () {
      toast("已复制 " + n + " 行（含表头）✅");
    };
    var fallback = function () {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.left = "-9999px";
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
      if (ok) {
        done();
      } else {
        toast("复制失败，请手动选区复制", true);
      }
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else {
      fallback();
    }
  }

  /** 复制到剪贴板：第一行表头，Tab 分隔；图片列（_image）不参与 */
  function doCopy() {
    if (!info) {
      return;
    }
    var codes = collectCodes();
    if (!codes) {
      return;
    }
    var fs = chosenFields();
    var byCode = {};
    API.allProducts().forEach(function (p) {
      byCode[String(p.code || "").toUpperCase()] = p;
    });
    var lines = [
      fs
        .map(function (f) {
          return f.label;
        })
        .join("\t"),
    ];
    codes.forEach(function (c) {
      var p = byCode[String(c || "").toUpperCase()];
      if (p) {
        lines.push(
          fs
            .map(function (f) {
              return cellText(p, f.key);
            })
            .join("\t"),
        );
      }
    });
    saveExpPick();
    copyText(lines.join("\n"), lines.length - 1);
  }

  function doExport() {
    if (expBusy || !info) {
      return;
    }
    var fields = chosenFields().map(function (f) {
      return f.key;
    });
    if (flags.img) {
      fields.push("_image"); // 后端就是按这个判"带图"的（桌面端同款）
    }
    var codes = collectCodes();
    if (!codes) {
      return;
    }
    var msg = {
      inline: 1,
      fields: fields,
      square: flags.square ? 1 : 0,
      watermark: flags.wm ? 1 : 0,
      codes: codes,
    };
    saveExpPick();
    expBusy = true;
    paintExport();
    toast(flags.img ? "正在生成（带图要等几秒）…" : "正在生成…");
    invoke("exportProducts", msg)
      .then(function (j) {
        expBusy = false;
        paintExport();
        var m = null;
        (j.posts || []).forEach(function (p) {
          if (p && p.type === "exportFile") {
            m = p;
          }
        });
        if (!m || !m.b64) {
          // 后端已经发过红 toast（超 40MB / 图片目录没配之类）就别再盖一层
          if (!j.__opFailed) {
            toast("没导出成功，稍后再试", true);
          }
          return;
        }
        API.saveB64As(
          m.b64,
          m.name || "商品清单.xlsx",
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        );
        toast("已下载 " + (m.name || "商品清单.xlsx") + "（" + (m.count || "?") + " 条）");
      })
      .catch(function (err) {
        expBusy = false;
        paintExport();
        toast("导出失败：" + (err && err.message ? err.message : "网络出错"), true);
      });
  }

  function openExportSheet() {
    var s = $("ieExportSheet");
    if (s) {
      s.classList.add("show");
    }
  }
  function closeExportSheet() {
    var s = $("ieExportSheet");
    if (s) {
      s.classList.remove("show");
    }
  }

  // ===================== 导入 =====================
  function paintImport() {
    if (!info) {
      return;
    }
    var ic = $("ieImpChips");
    if (ic) {
      ic.innerHTML = chipsGroupHtml(
        info.importFields,
        IMP_GROUPS,
        function (f) {
          return !!impSel[f.key];
        },
        "data-ie-icol",
        "",
      );
    }
    // 只留一行「顺序：编号 → 名称 → 进价」：字段分了组，光看芯片看不出第几列是谁，
    // 而粘贴是按列对齐的，这行没了就容易把进价贴进名称（2026-11-25 就是这么栽的）
    var ord = $("ieImpOrder");
    if (ord) {
      var names = ["编号"].concat(
        info.importFields
          .filter(function (f) {
            return impSel[f.key];
          })
          .map(function (f) {
            return f.label;
          }),
      );
      ord.textContent = names.length > 1 ? "顺序： " + names.join(" → ") : "";
    }
    var mr = $("ieModeRow");
    if (mr) {
      Array.prototype.forEach.call(mr.querySelectorAll("[data-ie-mode]"), function (b) {
        b.classList.toggle("on", b.getAttribute("data-ie-mode") === impMode);
      });
    }
  }

  function renderPreview(m) {
    var box = $("iePrevBox");
    var cm = $("ieCommit");
    if (!box) {
      return;
    }
    var rows = m.rows || [];
    var head =
      '<div class="ie-pv-sum">' +
      '<span class="ie-pv-new">新增 ' + esc(String(m.created || 0)) + "</span>" +
      '<span class="ie-pv-upd">修改 ' + esc(String(m.updated || 0)) + "</span>" +
      '<span class="ie-pv-skip">跳过 ' + esc(String(m.skipped || 0)) + "</span>" +
      (m.bad && m.bad.length ? '<span class="ie-pv-bad">解析不了 ' + esc(String(m.bad.length)) + " 行</span>" : "") +
      (m.duplicates ? '<span class="ie-pv-skip">重复编号 ' + esc(String(m.duplicates)) + "</span>" : "") +
      (m.setBlocked && m.setBlocked.length ? '<span class="ie-pv-skip">套装 ' + esc(String(m.setBlocked.length)) + " 行不收</span>" : "") +
      (m.shortLines && m.shortLines.length ? '<span class="ie-pv-bad">列数不够 ' + esc(String(m.shortLines.length)) + " 行</span>" : "") +
      "</div>";
    var list = rows
      .map(function (r) {
        return (
          '<div class="ie-pv-row ' + (r.kind === "new" ? "new" : "upd") + '">' +
          '<span class="ie-pv-code">' + esc(String(r.code || "")) + "</span>" +
          '<span class="ie-pv-name">' + esc(String(r.name || "")) + "</span>" +
          '<span class="ie-pv-detail">' + esc(String(r.detail || "")) + "</span>" +
          "</div>"
        );
      })
      .join("");
    // 列数不够 = 这行 Tab 数比勾选的列少，后面的列整块缺了。
    // 不拦（有人就想只填前几列），但必须摆出来 —— 不然"进价被写进名称"自己永远发现不了。
    var warns = m.shortLines || [];
    var warnHtml = warns.length
      ? '<div class="ie-pv-warn">' +
        warns
          .slice(0, 8)
          .map(function (t) {
            return "<div>" + esc(String(t || "")) + "</div>";
          })
          .join("") +
        (warns.length > 8 ? '<div class="ie-pv-more">…还有 ' + (warns.length - 8) + " 行</div>" : "") +
        "</div>"
      : "";
    box.innerHTML =
      head +
      warnHtml +
      (list ? '<div class="ie-pv-list">' + list + "</div>" : '<p class="ie-pv-note">没有要写回的行</p>') +
      (m.truncated ? '<p class="ie-pv-note">只列了前 ' + rows.length + " 行（共 " + esc(String(m.total || 0)) + " 行）</p>" : "");
    box.hidden = false;
    if (cm) {
      var can = (m.created || 0) + (m.updated || 0) > 0;
      cm.hidden = !can;
      cm.disabled = !can;
    }
  }

  function doPreview() {
    if (impBusy || !info) {
      return;
    }
    var ta = $("ieText");
    var text = ta ? String(ta.value || "") : "";
    if (!text.trim()) {
      toast("先粘贴内容", true);
      return;
    }
    var fields = [];
    info.importFields.forEach(function (f) {
      if (impSel[f.key]) {
        fields.push(f.key);
      }
    });
    if (!fields.length) {
      toast("至少勾一个要导入的字段（只有编号也行）", true);
      return;
    }
    impBusy = true;
    var pv = $("iePrev");
    if (pv) {
      pv.disabled = true;
      pv.textContent = "解析中…";
    }
    invoke("previewImportProducts", { text: text, mode: impMode, fields: fields })
      .then(function (j) {
        impBusy = false;
        if (pv) {
          pv.disabled = false;
          pv.textContent = "解析预览";
        }
        var m = null;
        (j.posts || []).forEach(function (p) {
          if (p && p.type === "importPreview") {
            m = p;
          }
        });
        if (!m) {
          toast("解析没成功", true);
          return;
        }
        impToken = String(m.token || "");
        renderPreview(m);
      })
      .catch(function (err) {
        impBusy = false;
        if (pv) {
          pv.disabled = false;
          pv.textContent = "解析预览";
        }
        toast("解析失败：" + (err && err.message ? err.message : "网络出错"), true);
      });
  }

  function doCommit() {
    if (impBusy || !impToken) {
      return;
    }
    impBusy = true;
    var cm = $("ieCommit");
    if (cm) {
      cm.disabled = true;
      cm.textContent = "导入中…";
    }
    invoke("commitImportProducts", { token: impToken })
      .then(function (j) {
        impBusy = false;
        impToken = "";
        var m = null;
        (j.posts || []).forEach(function (p) {
          if (p && p.type === "productsImported") {
            m = p;
          }
        });
        if (cm) {
          cm.textContent = "确认导入";
          cm.hidden = true;
          cm.disabled = false;
        }
        var box = $("iePrevBox");
        if (box) {
          box.hidden = true;
          box.innerHTML = "";
        }
        var ta = $("ieText");
        if (m) {
          if (ta) {
            ta.value = ""; // 导完清掉，免得手滑再点一次
          }
          toast("导入完成：新增 " + (m.created || 0) + " 条，修改 " + (m.updated || 0) + " 条");
        } else if (!j.__opFailed) {
          toast("没导进去，稍后再试", true);
        }
      })
      .catch(function (err) {
        impBusy = false;
        if (cm) {
          cm.textContent = "确认导入";
          cm.disabled = false;
        }
        toast("导入失败：" + (err && err.message ? err.message : "网络出错"), true);
      });
  }

  // ===================== 公共 =====================
  function loadInfo() {
    invoke("ieInfo")
      .then(function (j) {
        var m = null;
        (j.posts || []).forEach(function (p) {
          if (p && p.type === "ieInfo") {
            m = p;
          }
        });
        if (!m) {
          return;
        }
        info = m;
        // 默认勾哪些列（2026-11-25 老板：「默认勾选常用的，其他的默认不勾选」）
        // 先看本机上次勾的（在这屏里点过才记）；没有就只勾「常用」——
        // 服务端那份 export_fields 不用，理由见 EXP_LS 上面的注释。
        expSel = {};
        var pick = loadExpPick();
        if (pick) {
          pick.cols.forEach(function (k) {
            if (k !== "code") {
              expSel[String(k)] = 1;
            }
          });
          flags.img = pick.img ? 1 : 0;
        } else {
          var dftKeys = EXP_GROUPS[0].keys;
          (m.fields || []).forEach(function (f) {
            if (dftKeys.indexOf(f.key) >= 0) {
              expSel[f.key] = 1;
            }
          });
          // 万一「常用」里的键后端一个都没有（改了字段名），别交一张空表出去
          if (!Object.keys(expSel).length) {
            (m.fields || []).slice(0, 5).forEach(function (f) {
              expSel[f.key] = 1;
            });
          }
        }
        impSel = {};
        (m.importSaved || []).forEach(function (k) {
          impSel[String(k)] = 1;
        });
        if (!Object.keys(impSel).length) {
          (m.importFields || []).forEach(function (f) {
            impSel[f.key] = 1;
          });
        }
        if (m.importMode === "add" || m.importMode === "update") {
          impMode = m.importMode;
        }
        scope = API.filterActive() ? "filtered" : "all";
        paintExport();
        paintImport();
        paintWipes();
      })
      .catch(function () {
        toast("读不到导出配置（服务没连上？）", true);
      });
  }

  function onExportClick(e) {
    var b = e.target.closest("[data-ie-scope]");
    if (b) {
      scope = b.getAttribute("data-ie-scope");
      paintExport();
      if (scope === "codes") {
        var ct0 = $("ieCodes");
        if (ct0) {
          setTimeout(function () {
            ct0.focus(); // 选了「指定编号」就是要输，直接把键盘叫起来
          }, 30);
        }
      }
      return;
    }
    b = e.target.closest("[data-ie-flag]");
    if (b) {
      var k = b.getAttribute("data-ie-flag");
      if (k === "img") {
        flags.img = flags.img ? 0 : 1;
        if (!flags.img) {
          flags.square = 0;
          flags.wm = 0;
        }
      } else {
        if (!flags.img) {
          flags.img = 1; // 点裁剪/水印就自动把"带图"勾上：不勾它这两项没意义
        }
        flags[k] = flags[k] ? 0 : 1;
      }
      saveExpPick();
      paintExport();
      return;
    }
    b = e.target.closest("[data-ie-col]");
    if (b) {
      var key = b.getAttribute("data-ie-col");
      if (key !== "code") {
        expSel[key] = expSel[key] ? 0 : 1;
        saveExpPick();
        paintExport();
      }
      return;
    }
    if (e.target.closest("#ieExport")) {
      openExportSheet();
    }
  }

  function onImportClick(e) {
    var b = e.target.closest("[data-ie-icol]");
    if (b) {
      var k = b.getAttribute("data-ie-icol");
      impSel[k] = impSel[k] ? 0 : 1;
      paintImport();
      return;
    }
    b = e.target.closest("[data-ie-mode]");
    if (b) {
      impMode = b.getAttribute("data-ie-mode");
      paintImport();
      return;
    }
    if (e.target.closest("#iePrev")) {
      doPreview();
      return;
    }
    if (e.target.closest("#ieCommit")) {
      doCommit();
    }
  }

  API.registerScreen("screen-export", "tabTools");
  API.registerScreen("screen-import", "tabTools");

  // 从工具卡点进来时刷一次（电脑上改过导出列，这边按一下就同步）
  document.addEventListener("click", function (e) {
    if (e.target.closest('[data-tool="export"]') || e.target.closest('[data-tool="import"]')) {
      loadInfo();
    }
  });

  var es = $("ieExportSheet");
  if (es) {
    es.addEventListener("click", function (e) {
      if (e.target === es) {
        closeExportSheet();
      }
      if (e.target.closest("#ieDoXlsx")) {
        closeExportSheet();
        doExport();
      }
      if (e.target.closest("#ieDoCopy")) {
        closeExportSheet();
        doCopy();
      }
      if (e.target.closest("#ieExportCancel")) {
        closeExportSheet();
      }
    });
  }
  var se = $("screen-export");
  var si = $("screen-import");
  if (se) {
    se.addEventListener("click", onExportClick);
  }
  // 编号是手打的：每敲一下只更新「导出」按钮能不能点，不整块重画（否则芯片会闪）
  var codeBox = $("ieCodes");
  if (codeBox) {
    codeBox.addEventListener("input", function () {
      paintGo();
      paintWipes();
    });
  }
  // 粘贴框：只管 ✕ 的显隐（预览还是要点「解析预览」才算）
  var pasteBox = $("ieText");
  if (pasteBox) {
    pasteBox.addEventListener("input", paintWipes);
  }
  // 「清空 ✕」：两个屏共用一次分发（按钮上是 data-wipe="框的 id"）
  document.addEventListener("click", function (e) {
    var b = e.target.closest("[data-wipe]");
    if (b) {
      wipeBox(b.getAttribute("data-wipe"));
    }
  });
  if (si) {
    si.addEventListener("click", onImportClick);
  }
  loadInfo();
})();
