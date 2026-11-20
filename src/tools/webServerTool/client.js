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
    if (h < 24) {return h + " 小时" + (m % 60 ? " " + (m % 60) + " 分" : "");}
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
  /**
   * 上一次**真拿到**的隧道状态。
   *
   * 为什么要留一份（2026-11-17 老板：「外网明明有状态 但就是不在面板里显示网址」）：
   * 面板每 5 秒问一次 /api/ping，服务端是单线程，正在重建缩略图/出长图时这一问可能几秒才回，
   * 于是**偶发一次**拿不到。要是每次都拿"这一轮的结果"重画，地址就会一闪一闪、甚至长时间消失 ——
   * 而服务其实好得很（终端里地址一直在）。地址一旦露过面，就不该因为一次没问到而消失。
   */
  var lastTunnel = null;

  function renderTunnel(t) {
    var stRow = $("wsTunRow");
    var inner = $("wsTunnelRow");
    var cat = $("wsCatalogRow");
    state.tunnelUrl = "";
    state.catalogUrl = "";
    if (!t) {
      if (lastTunnel && lastTunnel.state === "up" && lastTunnel.url) {
        // 这一轮没问到，但上一轮有地址：继续显示，只标一句"这是上一次的"
        paintTunnel(lastTunnel, true);
        return;
      }
      // ⚠️ 一次都没拿到过时**也不能把卡藏掉**（老板：「没显示啊 只有局域网的」）：
      // 服务在跑却没拿到地址时，把原因写在灯旁边，人才知道该去看服务那个终端。
      // 整张卡的显隐归 renderStatus 按 running 管（服务没跑才收起来）。
      stRow.style.display = "";
      var d0 = $("wsTunDot");
      var t0 = $("wsTunText");
      if (d0) {d0.className = "ws-dot warn";}
      if (t0) {
        t0.textContent = "没问到状态（服务可能正忙；去它那个终端看外网地址，或点右边重启外网隧道）";
      }
      inner.style.display = "none";
      cat.style.display = "none";
      return;
    }
    if (t.state === "up" && t.url) {
      lastTunnel = { state: t.state, url: t.url, since: t.since, catalogPath: t.catalogPath };
    } else {
      lastTunnel = null; // 明确拿到"不在线"就以它为准，别拿旧地址糊弄人
    }
    paintTunnel(t, false);
  }

  /** stale = 这条是上一次取到的（本轮没问到），状态后面加一句说明 */
  function paintTunnel(t, stale) {
    var stRow = $("wsTunRow");
    var inner = $("wsTunnelRow");
    var cat = $("wsCatalogRow");
    var dot = $("wsTunDot");
    var txt = $("wsTunText");
    stRow.style.display = "";
    // state=off（配置里 tunnel: false）时没有"旧隧道"可重启，按钮收起来 ——
    // 留着就是一颗点了必然报错的按钮。
    var rb = $("wsTunRestartBtn");
    if (rb) {
      rb.style.display = t.state === "off" ? "none" : "";
    }
    var up = t.state === "up" && !!t.url;
    if (up) {
      dot.className = "ws-dot up";
      txt.textContent =
        "在线" + (t.since ? "，" + durText(Date.now() - t.since) : "") + (stale ? "（本次没问到，这是上一次的地址）" : "");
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
    // 2026-11-17 老板定「方案二」：停止态换成**半透明红底 + 红字**（跟一键同步的绿/粉同体系）。
    // 启停是同一个按钮切状态，颜色不分开就只能靠读字，太容易凭肌肉记忆误点。
    btn.classList.toggle("stop", state.running);
    btn.title = state.running ? "停掉监听这个端口的服务进程" : "在 VS Code 里开一个终端跑服务";
    $("wsUrlRow").style.display = state.running ? "" : "none";
    $("wsUrl").textContent = state.url;
    // 「外网」那张卡只在服务没跑时收起来；服务在跑就一定要露出来 ——
    // 哪怕暂没问到隧道状态也要露（见 renderTunnel 里的 !t 分支），
    // 整块消失比"没拿到"更容易让人以为坏了。
    const net = $("netBlock");
    if (net) {
      net.style.display = state.running ? "" : "none";
    }
    // 提示跟着状态走（2026-11-17）：原来是一句写死的"点「启动」…"，
    // 服务跑起来之后按钮已经变成「停止」，这句话就成了废话还自相矛盾
    const hint = $("wsHint");
    if (hint) {
      hint.textContent = state.running
        ? "服务在另一个终端里跑（Ctrl+C 或关掉它即停）；手机要连同一个 Wi-Fi。"
        : "点「启动」会开一个终端跑服务（Ctrl+C 即停）；手机要连同一个 Wi-Fi。";
      // 配置里写的端口和实际在跑的端口不是一个（这个项目有两份互不相读的配置：
      // 扩展目录那份 666、仓库根那份 667）。不说清楚的话，人会以为"我明明起了服务"，
      // 却看着面板说"服务未启动"、外网地址整段不见 —— 2026-11-17 就是这么卡住的。
      if (s.portNote) {
        hint.textContent =
          "配置里写的是 " +
          s.portNote.configured +
          " 端口，实际在跑的是 " +
          s.portNote.actual +
          "（用另一份配置起的）。要把两边统一：改下面配置里的端口再「保存配置」，然后重启服务。";
      }
    }
    renderTunnel(s.tunnel);
    renderVisits(s.visits);
    // 值只留两个字的短版（2026-11-17）：原来"已设置（登录时自动起）"在窄侧栏里
    // 会把行撑成两截、按钮跟着歪；细节挪进按钮的悬停提示。
    $("wsAutoState").textContent = state.autostart ? "已设置" : "未设置";
    $("wsAutoBtn").textContent = state.autostart ? "取消开机自启" : "设为开机自启";
    $("wsAutoBtn").title = state.autostart
      ? "已注册计划任务（登录时自动起服务），点这里取消"
      : "注册一个计划任务，开机登录后自动起服务";
    $("wsCfgPath").textContent = s.configPath ? "配置文件：" + s.configPath : "";
    const ver = $("wsVer");
    if (ver) {
      ver.textContent = s.ver ? "面板 v" + s.ver : "";
    }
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
    // 2026-11-17：不再"没东西可抄就把整行藏掉" —— 老板两次问「一键同步去哪了」。
    // 藏起来的按钮等于没有：没有可比项时**照样露出来**，只是置灰 + 一句说清为什么。
    const show = comparable.length > 0;
    row.style.display = show ? "" : "none";
    if (!show) {return;}
    // 2026-11-17 老板：按钮不能全灰，得一眼看出状态 ——
    //   一致 = 浅绿、会盖掉 = 浅粉、没东西可抄 = 浅黄。只切底色，不动"常显"和 disabled 逻辑。
    function paint(cls) {
      btn.classList.remove("mint", "pink", "sand");
      btn.classList.add(cls);
    }
    btn.disabled = !hasVs;
    if (!hasVs) {
      paint("sand");
      btn.textContent = "VS Code 那边还没填路径，没东西可抄";
      if (warn) {warn.style.display = "none";}
      return;
    }
    // 已经填着路径、且两边不同的那些项，点了就会被盖掉 —— 提醒必须摆在按钮旁边
    const overwrite = comparable.some(function (r) {
      return r.status === "diff" && !!String(r.vscode || "").trim() && !!String(r.server || "").trim();
    });
    const same = comparable.every(function (r) {
      return r.status === "same" || !String(r.vscode || "").trim();
    });
    if (warn) {
      warn.style.display = overwrite ? "" : "none";
      // 2026-11-17：原来写「会盖掉网页版现在的路径」12 个字，300px 侧栏里
      // 一行放不下（52 标签 + 提醒 + 按钮 ≈ 322px），粉色按钮被挤到第二行，
      // 看着像坏了。收成 6 个字，完整解释仍然在按钮的悬停提示里。
      warn.textContent = "会盖掉现有的";
    }
    // 文案要短（2026-11-17 老板：「那个和 VS Code 已经一致太长了那个按钮」）：
    // 这颗按钮拉满整行，长句子在窄侧栏会折两行，把绿条撑成一块。
    // 状态只影响措辞，不影响存在（藏起来 = 没有，见上面）。
    btn.title = same
      ? "两边已经指向同一份目录；点一下会按 VS Code 那边再抄一次（结果不变）"
      : overwrite
        ? "把 VS Code 的两个路径写进网页版，会盖掉现在填的"
        : "把 VS Code 的两个路径写进网页版";
    btn.textContent = overwrite ? "用 VS Code 的覆盖" : same ? "两边路径已一致" : "抄 VS Code 的路径过来";
    paint(overwrite ? "pink" : same ? "mint" : "sand");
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
      // 2026-11-17：三颗「在浏览器打开」按钮撤了（老板嫌"太多弄在一起"）。
      // 功能没丢 —— 地址本身一直绑着 openUrl/openTunnel（见下面三处 .ws-url），
      // 点链接就是打开；行里只留高频的「复制」。
      $("wsUrl").onclick = function () {
        if (state.url) {post({ type: "openUrl" });}
      };
      // 外网地址：把当前这一串原样发给后端（它只认 trycloudflare 的形状），不在前端拼
      $("wsTunnelCopyBtn").onclick = function () {
        if (state.tunnelUrl) {post({ type: "copyTunnel", value: state.tunnelUrl });}
      };
      $("wsTunnelUrl").onclick = function () {
        if (state.tunnelUrl) {post({ type: "openTunnel", value: state.tunnelUrl });}
      };
      // 客户目录链接（同一个域名 + /c）：客户点开只能看，改不了任何东西
      $("wsCatalogCopyBtn").onclick = function () {
        if (state.catalogUrl) {post({ type: "copyTunnel", value: state.catalogUrl });}
      };
      $("wsCatalogUrl").onclick = function () {
        if (state.catalogUrl) {post({ type: "openTunnel", value: state.catalogUrl });}
      };
      $("wsStopCmdBtn").onclick = function () {
        post({ type: "stopCmd" });
      };
      /**
       * 重启外网隧道（2026-11-17）：客户说链接打不开时点这个。
       *
       * 不弹确认：VS Code 的 webview 里 window.confirm 是空操作（不会弹也不会等），
       * 而且这颗按钮本来就是"救急"——拦一道只会让人多点一次。代价写在按钮 tooltip 和
       * 日志里（地址会变、旧链接作废），够清楚了。
       *
       * ⚠️ 必须自己把按钮恢复：服务是**旧版本**（不认这个接口）时状态一直是"在线"，
       *    没有任何一次 renderTunnel 会把按钮改回来，"重启中…"就会永远停在那儿。
       */
      $("wsTunRestartBtn").onclick = function () {
        const b = $("wsTunRestartBtn");
        b.disabled = true;
        b.textContent = "重启中…";
        post({ type: "tunnelRestart" });
        setTimeout(function () {
          b.disabled = false;
          b.textContent = "重启外网隧道";
        }, 4000);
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
