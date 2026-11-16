/**
 * 「网页版服务」面板的前端。
 *
 * 状态不靠后端推，靠**前端每 5 秒问一次**：起/停/自启都可能从别处发生（双击 cmd、
 * 计划任务、另一个 VS Code 窗口），只有轮询能保证这一屏永远是真的，
 * 问一次的成本是一次本机 TCP 连接（连不上 = 没跑，亚毫秒级）。
 */
(function () {
  const TOOL = "webServer";
  const $ = (id) => document.getElementById(id);

  function post(msg) {
    vscode.postMessage(Object.assign({ toolName: TOOL }, msg));
  }

  var state = { running: false, autostart: false, url: "", tunnelUrl: "", catalogUrl: "" };

  /**
   * 把毫秒数说成人话（"在线 1 小时 20 分"）。
   * 只到"分"就够 —— 这一行是让人判断"是不是刚断过"，不需要精确到秒。
   */
  function durText(ms) {
    var m = Math.floor(Math.max(0, ms) / 60000);
    if (m < 1) {return "刚刚连上";}
    if (m < 60) {return m + " 分钟";}
    var h = Math.floor(m / 60);
    if (h < 24) {return h + " 小时 " + (m % 60 ? (m % 60) + " 分" : "");}
    return Math.floor(h / 24) + " 天 " + (h % 24) + " 小时";
  }

  /**
   * 隧道状态 + 两条链接（2026-11-14 重写）。
   *
   * ⚠️ 旧版把 `starting` 一律写成「正在连接…（一般 5~10 秒）」，
   *    可后端在断开重连时给的 `error` 是「隧道断了，30 秒后重连（第 3 次）」——
   *    这句被吞掉之后，面板永远在说"再等 5 秒"，而地址其实早换了、客户手里的链接已经废了。
   *    现在原样显示后端的话。
   *
   * 地址只认服务刚给的那一个（不许自己拼、不许存文件下次用）：quick tunnel 的域名是
   * Cloudflare 现分配的，存下来的下次一定是死的。客户链接 = 同一个域名 + `/c`。
   */
  function renderTunnel(t) {
    var stRow = $("wsTunRow");
    var inner = $("wsTunnelRow");
    var cat = $("wsCatalogRow");
    state.tunnelUrl = "";
    state.catalogUrl = "";
    if (!t) {
      stRow.style.display = "none";
      inner.style.display = "none";
      cat.style.display = "none";
      return;
    }
    var dot = $("wsTunDot");
    var txt = $("wsTunText");
    stRow.style.display = "";
    var up = t.state === "up" && !!t.url;
    if (up) {
      dot.className = "ws-dot up";
      txt.textContent = "在线" + (t.since ? "，" + durText(Date.now() - t.since) : "");
    } else if (t.state === "starting") {
      dot.className = "ws-dot warn";
      txt.textContent = t.error || "正在连接…（一般 5~10 秒）";
    } else if (t.state === "error") {
      dot.className = "ws-dot off";
      txt.textContent = "没开起来：" + (t.error || "原因不明");
    } else {
      dot.className = "ws-dot off";
      txt.textContent = t.error || "已关闭";
    }

    if (!up) {
      inner.style.display = "none";
      cat.style.display = "none";
      return;
    }
    state.tunnelUrl = t.url;
    // 客户页地址由服务端给（随机后缀），这里只负责拼 —— 写死 "/c" 的话，
    // 服务端一换挂载点，面板就会显示一条 404 的链接
    state.catalogUrl = t.catalogPath ? t.url + t.catalogPath : "";
    inner.style.display = "";
    cat.style.display = state.catalogUrl ? "" : "none";
    $("wsTunnelUrl").textContent = t.url;
    $("wsCatalogUrl").textContent = state.catalogUrl;
  }

  /** 多久以前 → 「刚刚 / 12 分钟前 / 3 小时前 / 2 天前」 */
  function ago(ms) {
    const m = Math.floor(Math.max(0, ms) / 60000);
    if (m < 1) {
      return "刚刚";
    }
    if (m < 60) {
      return m + " 分钟前";
    }
    const h = Math.floor(m / 60);
    if (h < 24) {
      return h + " 小时前";
    }
    return Math.floor(h / 24) + " 天前";
  }

  /**
   * 客户页的访问情况（2026-11-14）：「今天 3 次 · 3 分钟前 · iPhone · 113.87.x.x」。
   * 服务没跑 / 拿不到（外网请求会被服务端置空）就整行收起来，别摆一个空壳。
   */
  function renderVisits(v) {
    const row = $("wsVisitRow");
    const txt = $("wsVisitText");
    if (!row || !txt) {
      return;
    }
    if (!v) {
      row.style.display = "none";
      return;
    }
    row.style.display = "";
    if (!v.last) {
      txt.textContent = "还没人来过";
      return;
    }
    const parts = ["今天 " + (v.today || 0) + " 次", ago(Date.now() - v.last.t), v.last.dev];
    if (v.last.ip) {
      parts.push(v.last.ip);
    }
    txt.textContent = parts.join(" · ");
  }

  function renderStatus(s) {
    state.running = !!s.running;
    state.autostart = !!s.autostart;
    state.url = s.url || "";
    const card = $("wsCard");
    card.classList.toggle("on", state.running);
    card.classList.toggle("off", !state.running);
    $("wsState").textContent = state.running ? "服务已启动" : "服务未启动";
    const btn = $("wsMainBtn");
    btn.textContent = state.running ? "⏹ 停止网页版服务" : "▶ 启动网页版服务";
    btn.title = state.running ? "停掉监听这个端口的服务进程" : "在 VS Code 里开一个终端跑服务";
    $("wsUrlRow").style.display = state.running ? "" : "none";
    $("wsUrl").textContent = state.url;
    renderTunnel(s.tunnel);
    renderVisits(s.visits);
    $("wsAutoState").textContent = state.autostart ? "已设置（登录时自动起）" : "未设置";
    $("wsAutoBtn").textContent = state.autostart ? "取消开机自启" : "设为开机自启";
    $("wsCfgPath").textContent = s.configPath ? "配置文件：" + s.configPath : "";
    renderCacheHint(s.fields && s.fields.cacheDir, s.cacheDefault);
    renderCmdList(s.cmdNames);
    if (s.configError) {
      $("wsCfgPath").textContent = "⚠️ 配置文件不是合法 JSON：" + s.configError;
    }
    // 没配置文件时给个"按 VS Code 设置生成"的出口（点「生成」会写盘，别让它悄悄发生）
    const noCfgRow = $("wsNoCfgRow");
    noCfgRow.style.display = s.configOk ? "none" : "";
    $("wsNoCfgText").textContent = s.configError
      ? "配置文件不是合法 JSON"
      : "网页版的配置文件还不存在";
    $("wsGenBtn").style.display = s.canGen ? "" : "none";
    renderSync(s.sync);
    fillForm(s.fields);
  }

  // 本机缓存这一栏空着才是推荐写法（留空 = 服务端按跑服务那台机器的 %LOCALAPPDATA% 兜底），
  // 但空输入框本身看不出这点 —— 所以把"实际会用哪个目录"摆出来。
  // 反过来填了就提醒一句：写死成某台机器某个用户名，这份配置拷到第二台上会指向不存在的目录。
  function renderCacheHint(value, def) {
    const empty = !String(value || "").trim();
    const hint = $("wsCacheHint");
    const filled = $("wsCacheFilled");
    if (hint) {
      hint.style.display = empty ? "" : "none";
      hint.textContent = def
        ? "留空 = 自动用这台机器的默认目录 " + def + "（推荐：换台机器、换用户名都不用改配置）。"
        : "留空 = 自动用这台机器当前用户的默认目录（推荐）。";
    }
    if (filled) {
      filled.style.display = empty ? "none" : "";
      filled.textContent = "填了这个之后，缩略图缓存和九宫格输出都放这儿；" +
        "换台机器跑这份配置时会指向不存在的目录，留空或重新「选文件夹」更稳。";
    }
  }

  // 起/停/自启/取消自启 四个 cmd 列出来：装了扩展的人大半只用过面板，
  // 而"不开 VS Code 也能操作服务"全靠它们（主机上常是这个场景）。
  function renderCmdList(names) {
    const box = $("wsCmdList");
    if (!box || !Array.isArray(names) || names.length === 0) {return;}
    const desc = {
      "启动网页版.cmd": "起服务（先做体检：库读不到就拒跑）",
      "停止服务.cmd": "关服务（会先说清是谁占着端口再杀）",
      "设置开机自启.cmd": "下次登录时自动起（计划任务）",
      "取消开机自启.cmd": "取消上面那个",
    };
    box.textContent = "";
    names.forEach(function (n) {
      const line = document.createElement("div");
      line.textContent = "· " + n + " —— " + (desc[n] || "");
      box.appendChild(line);
    });
    const tip = document.createElement("div");
    tip.style.marginTop = "4px";
    tip.textContent = "双击哪个就对哪层目录生效（cmd 里是 cd /d \"%~dp0\"），所以「停止服务.cmd」和面板用的是同一份配置。";
    box.appendChild(tip);
  }

  var SYNC_TEXT = { same: "一致", diff: "不一样", empty: "有一边没填", na: "网页版专用" };

  // 两边各存各的，摆成一行行对照 —— 不摆出来就只能靠"手机图片全挂"这种间接症状去猜
  function renderSync(rows) {
    const box = $("wsSyncList");
    if (!box) {return;}
    box.textContent = "";
    if (!Array.isArray(rows) || rows.length === 0) {return;}
    var diffCount = 0;
    rows.forEach(function (r) {
      var item = document.createElement("div");
      item.className = "ws-sync-item " + r.status;

      var head = document.createElement("div");
      head.className = "ws-sync-head";
      var name = document.createElement("span");
      name.textContent = r.label;
      var badge = document.createElement("span");
      badge.className = "ws-badge";
      badge.textContent = SYNC_TEXT[r.status] || r.status;
      head.appendChild(name);
      head.appendChild(badge);
      item.appendChild(head);

      [["VS Code", r.vscode], ["网页版", r.server]].forEach(function (pair) {
        const v = String(pair[1] || "");
        if (!v && r.vscode === null) {return;} // 没有可比项的那一项不画空格子
        var line = document.createElement("div");
        line.className = "ws-sync-v";
        var k = document.createElement("span");
        k.className = "ws-sync-k";
        k.textContent = pair[0];
        var val = document.createElement("span");
        val.textContent = v || "（没填）";
        line.appendChild(k);
        line.appendChild(val);
        item.appendChild(line);
      });
      box.appendChild(item);
      if (r.status === "diff") {diffCount += 1;}
    });
    const sum = $("wsSyncSummary");
    if (sum) {
      sum.textContent =
        diffCount > 0
          ? "有 " + diffCount + " 处两边指向的不是同一个目录：网页版这边改完「保存配置」，" +
            "面板那侧去 VS Code 设置里也改一下（或者直接点上面的「一键同步」，让网页版照 VS Code 抄）。"
          : "两边当前指向的是同一份目录。改任意一边都不会同步到另一边，以后换目录记得两边都改。";
    }
    renderSyncBtn(rows);
  }

  /**
   * 「一键同步」那颗按钮什么时候该露出来。
   *
   * ⚠️⚠️ 2026-10-26 改：**按钮常显**，不再"只在两边不一致时才出现"。
   *   原先的写法是"已经一致就藏起来"，理由听着合理（点了也没变化），
   *   但老板当场找不到按钮 —— 「哪里提供了按钮 我怎么没看见」。
   *   他这台机子两边恰好一致（所以整行被藏了），而"藏起来的功能等于没有"。
   *   现在：有可比项 + VS Code 那边至少填了一项 → 一直露着；
   *       不一致时再加一句「会盖掉」的提醒并把文案换成「以 VS Code 为准」。
   *   也就是**状态只影响措辞和提醒，不影响存在**。
   *
   * ⚠️ 位置也在上面（紧挨「按 VS Code 设置生成」），不放页面底部那节 ——
   *    第一次找的时候翻了半天没找到。底部那节只放对照表和说明。
   */
  function renderSyncBtn(rows) {
    const row = $("wsSyncRowTop");
    const btn = $("wsSyncBtnTop");
    const warn = $("wsSyncWarnTop");
    if (!row || !btn) {return;}
    // 本机缓存那一项 vscode === null，永远不参与（它没有"VS Code 侧的值"可比）
    const comparable = (rows || []).filter(function (r) {return r.vscode !== null;});
    const hasVs = comparable.some(function (r) {return String(r.vscode || "").trim();});
    // 没有可比项 / VS Code 那边一项都没填 → 真的没东西可抄，藏（不是"藏起来让人找"）
    const show = comparable.length > 0 && hasVs;
    row.style.display = show ? "" : "none";
    if (!show) {return;}
    // 已经填着路径、且两边不同的那些项，点了就会被盖掉 —— 提醒必须摆在按钮旁边
    const overwrite = comparable.some(function (r) {
      return r.status === "diff" && !!String(r.vscode || "").trim() && !!String(r.server || "").trim();
    });
    const same = comparable.every(function (r) {
      return r.status === "same" || !String(r.vscode || "").trim();
    });
    if (warn) {
      warn.style.display = overwrite ? "" : "none";
      warn.textContent = "会盖掉网页版现在的路径";
    }
    btn.textContent = overwrite
      ? "以 VS Code 为准，覆盖网页版"
      : same
        ? "和 VS Code 已经一致（点一下再确认一次）"
        : "把 VS Code 的两个路径写进网页版";
  }

  // 表单只填一次（轮询回来的每次都一样，反复写会打断用户正在输入的光标）
  var formFilled = false;
  function fillForm(fields) {
    if (!fields || formFilled) {return;}
    const map = {
      storageDir: "ws_storage",
      imageDir: "ws_image",
      cacheDir: "ws_cache",
      port: "ws_port",
      password: "ws_pw",
    };
    for (const k in map) {
      const el = $(map[k]);
      if (el && fields[k] !== undefined && fields[k] !== null) {
        el.value = fields[k];
      }
    }
    formFilled = true;
  }

  /**
   * 外网密码的「修改 / 确定」两步。
   *
   * ⚠️ 为什么密码不跟着「保存配置」一起提交：
   *   「保存配置」那颗按钮管的是四个路径，手滑点一下不该顺手改密码；
   *   密码改错 = 所有人都进不来，所以必须是**独立的、明确的两步动作**。
   *
   * ⚠️ 编辑态把 type 改成 text：让人看清自己在打什么（4 位数字打错一位就进不去了）。
   *   退出编辑一律还原成 password + readonly。
   */
  var pwEditing = false;
  /**
   * 「眼睛」（2026-11-14 老板：「密码那边加个眼睛，要不然我不知道密码写了啥」）。
   * 只读状态下临时把打码解开 —— 光靠"点修改才看得到"的话，看一眼就进了编辑态，
   * 手一滑就把密码改了。这颗按钮**只切 type**，不碰内容和 readOnly。
   */
  var pwShow = false;
  function setPwShow(on) {
    const inp = $("ws_pw");
    const eye = $("wsPwEye");
    if (!inp || !eye) {return;}
    pwShow = !!on;
    inp.type = pwShow || pwEditing ? "text" : "password";
    eye.textContent = pwShow ? "🙈" : "👁";
    eye.title = pwShow ? "重新打码" : "看一眼现在的密码（只是看，改不了）";
  }

  function setPwEditing(on) {
    const inp = $("ws_pw");
    const btn = $("wsPwEditBtn");
    if (!inp || !btn) {return;}
    pwEditing = !!on;
    inp.readOnly = !on;
    // 编辑态一律明文；退出编辑回到「眼睛」上次的状态（开着就还开着）
    inp.type = on || pwShow ? "text" : "password";
    btn.textContent = on ? "确定" : "修改";
    inp.classList.toggle("ws-pw-editing", on);
    if (on) {
      inp.focus();
      inp.select();
    }
  }

  function askStatus() {
    post({ type: "status" });
  }

  window.toolClients = window.toolClients || {};
  window.toolClients[TOOL] = {
    init() {
      $("wsMainBtn").onclick = function () {
        post({ type: state.running ? "stop" : "start" });
      };
      $("wsCopyBtn").onclick = function () {
        if (state.url) {post({ type: "copyUrl" });}
      };
      $("wsOpenBtn").onclick = function () {
        if (state.url) {post({ type: "openUrl" });}
      };
      // 点地址本身也能直接跳浏览器（要复制地址才点「复制」）
      $("wsUrl").onclick = function () {
        if (state.url) {post({ type: "openUrl" });}
      };
      // 外网地址：把当前这一串原样发给后端（它只认 trycloudflare 的形状），不在前端拼
      $("wsTunnelCopyBtn").onclick = function () {
        if (state.tunnelUrl) {post({ type: "copyTunnel", value: state.tunnelUrl });}
      };
      $("wsTunnelOpenBtn").onclick = function () {
        if (state.tunnelUrl) {post({ type: "openTunnel", value: state.tunnelUrl });}
      };
      $("wsTunnelUrl").onclick = function () {
        if (state.tunnelUrl) {post({ type: "openTunnel", value: state.tunnelUrl });}
      };
      // 客户目录链接（同一个域名 + /c）：客户点开只能看，改不了任何东西
      $("wsCatalogCopyBtn").onclick = function () {
        if (state.catalogUrl) {post({ type: "copyTunnel", value: state.catalogUrl });}
      };
      $("wsCatalogOpenBtn").onclick = function () {
        if (state.catalogUrl) {post({ type: "openTunnel", value: state.catalogUrl });}
      };
      $("wsCatalogUrl").onclick = function () {
        if (state.catalogUrl) {post({ type: "openTunnel", value: state.catalogUrl });}
      };
      $("wsStopCmdBtn").onclick = function () {
        post({ type: "stopCmd" });
      };
      $("wsAutoBtn").onclick = function () {
        post({ type: "autostart", value: !state.autostart });
      };
      $("wsSaveBtn").onclick = function () {
        post({
          type: "saveConfig",
          fields: {
            storageDir: $("ws_storage").value,
            imageDir: $("ws_image").value,
            cacheDir: $("ws_cache").value,
            port: $("ws_port").value,
          },
        });
      };
      $("wsOpenCfgBtn").onclick = function () {
        post({ type: "openConfig" });
      };
      $("wsGenBtn").onclick = function () {
        post({ type: "genConfig" });
      };
      // 一键同步：**只在明确点下这一下时才写盘**（不做任何自动跟随）。
      // 会盖掉网页版现有的路径，所以先把代价写在旁边，不再弹 confirm（同一个意思问两遍）
      $("wsSyncBtnTop").onclick = function () {
        post({ type: "syncFromVscode" });
      };
      // 外网密码：第一次点 = 进入编辑；第二次点（此时文案是「确定」）= 写盘
      $("wsPwEditBtn").onclick = function () {
        if (!pwEditing) {
          setPwEditing(true);
          return;
        }
        const v = String($("ws_pw").value || "").trim();
        setPwEditing(false);
        // 空值也照发：服务端会拒绝写空并说明原因（"密码不能为空"）。
        // 不在前端拦，是因为解释文案只有一处维护最不容易对不上。
        post({ type: "saveConfig", fields: { password: v } });
      };
      // 眼睛：只切「打码 / 明文」，不写盘、不进编辑态
      $("wsPwEye").onclick = function () {
        setPwShow(!pwShow);
      };
      // 编辑态按 Esc = 放弃（还原成刚才那个值，不写盘）
      $("ws_pw").addEventListener("keydown", function (e) {
        if (!pwEditing) {return;}
        if (e.key === "Enter") {
          e.preventDefault();
          $("wsPwEditBtn").click();
        } else if (e.key === "Escape") {
          e.preventDefault();
          formFilled = false;
          setPwEditing(false);
          askStatus(); // 重新拉一次，框里回到配置里那个真值
        }
      });
      document.querySelectorAll("[data-ws-pick]").forEach(function (btn) {
        btn.onclick = function () {
          post({ type: "pickFolder", target: btn.dataset.wsPick });
        };
      });
      askStatus();
      setInterval(askStatus, 5000);
    },
    onMessage(msg) {
      if (msg.type === "wsStatus") {
        renderStatus(msg);
      } else if (msg.type === "wsResync") {
        // 一键同步写完盘之后：表单只填一次（fillForm 有 formFilled 闸），不放开这个闸
        // 输入框就一直显示旧路径，看着像"没写进去"。这里只放开闸再要一次状态
        formFilled = false;
        askStatus();
      } else if (msg.type === "wsFill") {
        const map = {
          storageDir: "ws_storage",
          imageDir: "ws_image",
          cacheDir: "ws_cache",
          port: "ws_port",
        };
        const el = $(map[msg.target]);
        if (el) {el.value = msg.path;}
      } else if (msg.type === "wsPicked") {
        // 选完目录顺手刷一次状态（保存按钮的可用性/地址行没问题，但至少让页面有反应）
        askStatus();
      }
    },
  };
})();
