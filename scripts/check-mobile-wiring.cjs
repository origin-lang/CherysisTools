// 手机版「接线」核对：两件在真机上才暴露、而且都不报错的事。
//
// ① DOM id：app.js 里 `$("xxx")` 用到的每个 id，必须在 index.html 里真的存在。
//    前端三件套是静态直出、不编译也不打包：改 HTML 时把 id 改了名、或者 app.js 里手滑写错
//    一个字母，**不会报任何错** —— 表现是"这个按钮点了没反应"。
// ② SSE 事件名：服务端发的事件名与前端监听的事件名必须完全对上。写错一个字母（"change" vs
//    "changed"）同样是静默失效 —— 界面上那个「有改动」永远不亮，而日志里什么都没有。
//
// 用法：node scripts/check-mobile-wiring.cjs
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const mobileDir = path.join(root, "src", "webview", "mobile");
const serverDir = path.join(root, "src", "server");
const jsFile = path.join(mobileDir, "app.js");
const htmlFile = path.join(mobileDir, "index.html");

/**
 * 手机版的**全部**前端脚本。app.js 是主页面；其余是**独立功能文件**（目前只有 purchase.js = 进货单）
 * —— 各自一块功能，靠 app.js 结尾那个 `window.Cherysis` 接缝通话。
 * ⚠️ 下面几处 `const js = ` 专门只读 app.js（都是主链/外壳的断言），别拿它当"全部脚本"用。
 */
const jsFiles = fs
  .readdirSync(mobileDir)
  .filter((f) => f.endsWith(".js"))
  .sort();

/** JS 动态创建、HTML 里本来就没有的 id */
// 注：套装那块（#dSetSum / #dSetListCard / dSetCount / dSetList / setAddToggle / setAddBtn / setAddCode）
// 现在**骨架全在 index.html 里**，不再由 renderSetList 拼 —— 所以不在豁免名单里，会被正常核对。
// 只有「设置页的档位输入框」是 JS 动态建的。原先还豁免 codeQ / codeQGroup
// （筛选面板里那个编号输入框）—— 2026-10-11 它并进顶部搜索行了，那两个 id 整个不存在，
// 豁免名单里留着会让这条闸门变成摆设。
//
// 补货跟踪（restock.js，2026-10-18）这几个也是**运行时才建**的，而且都成对出现：
//   · rsDraft / rsDWb / rsDItems / rsDDue / rsDNote → 点「＋ 记一条」时现建的底部弹层
//   · rsSearch → 点放大镜才展开的搜索框
//   · rsNewBtn → 底栏通栏按钮，paintBottomBar() 现画的（骨架 #rsBottombar 在 html 里，
//     受闸门保护；按钮本体是每次 render 重画的，2026-10-18 晚四轮加）
// 只豁免这几个；#restockRoot / #purchTabRestock / #purchPaneRestock 那些**骨架在 html 里**，
// 照旧受这条闸门保护（改名忘了同步 → 这里立刻红）。
const DYNAMIC_IDS = new Set([
  "fsInput",
  "rsDraft",
  "rsDWb",
  "rsDItems",
  "rsDDue",
  "rsDNote",
  "rsSearch",
  "rsNewBtn",
  "rsQn",
  // 买家秀快查（showcase.js，2026-12-04）：#scQ / #scGo / #scResult 骨架在 index.html
  // 里受闸门保护；商品卡里的张数 / 导入钮 / 买家秀区 / 空态大按钮是 renderProduct/
  // renderShow() 现画的，放这份豁免。
  "scAdd",
  "scCount",
  "scShow",
  "scEmptyAdd",
  // 扫条码（scan.js，2026-10-18 晚）：整块遮罩由 ensureDom() 现建，html 里没有骨架。
  // ⚠️ 豁免只给 scan.js **自己**建的这些；rsDWbScan / rsSearchScan 是挂在
  //    restock.js 渲染出的内容里的，同样由 JS 现画 —— 一并放这儿。
  "scanMask",
  "scanTitle",
  "scanVideo",
  "scanTip",
  "scanCopy",
  "scanFile",
  "rsDWbScan",
  "rsSearchScan",
  // 退货核对（retcheck.js，2026-10-20）：#retBody / #retRedSheet / #retRedCode / #retRedOk
  // 的骨架在 index.html 里（受闸门保护），**导入框 / 统计 / 色带 / 绿色反馈条**
  // 是 render()/flash() 现画的，全在这份豁免里。
  "retPaste",
  "retPasteBtn",
  "retStart",
  "retClear",
  "retListBtn",
  "retListCard",
  "retEditBtn",
  "retEditSave",
  "retEditCancel",
  "retN",
  "retRed",
  "retBand",
  // ⚠️ rtFlash 的豁免撤了（2026-10-20 二轮）：顶部绿条方案被否（"点绿太少、感觉没反应"），
  //    绿色改全屏层 #retGreenSheet（骨架在 html 里，受闸门保护）。
  // 行内到货输入框（purchaseboard.js，2026-11-29 两步弹层撤掉后改成行内展开）：
  // 点「＋到货」时才由 renderRestock() 现建，index.html 里没有骨架。
  "pbTkInlineNum",
  // 行内「结案·实拿几件」输入框（purchaseboard.js，2026-12-01 补货行结案）：同上，动态生成。
  "pbClInlineNum",
]);

/**
 * 服务端能发的事件名（唯一出处：events.ts 的 HubEvent 注释 + index.ts 的 publish 调用 +
 * httpHost.ts 的 sinkPost/sinkLog）。逐个都要能在 src/server 里找到，防止这里凭记忆写。
 * `config` = 配置热重载生效（2026-11-14 加：/api/reload-paths 改完当场 publish，手机设置页据此重画）
 */
const SERVER_EVENTS = ["post", "log", "changed", "reset", "queue", "config"];

/** EventSource 自带的事件（浏览器发的，不是服务端发的）：别当成"拼错了" */
const BROWSER_EVENTS = new Set(["open", "error", "message"]);

const fails = [];
const js = fs.readFileSync(jsFile, "utf8");
const html = fs.readFileSync(htmlFile, "utf8");
const serverSrc = fs
  .readdirSync(serverDir)
  .filter((f) => f.endsWith(".ts"))
  .map((f) => fs.readFileSync(path.join(serverDir, f), "utf8"))
  .join("\n");

// ---------- ① DOM id ----------
// 主页面 + 每个独立功能文件都用同一套 `$("id")` 取元素，所以**全都得核**：
// 功能文件里写错一个字母，一样是"那块点了没反应、控制台一声不响"。
const used = new Set();
for (const f of jsFiles) {
  const src = fs.readFileSync(path.join(mobileDir, f), "utf8");
  for (const m of src.matchAll(/\$\("([A-Za-z0-9_-]+)"\)/g)) {
    used.add(m[1]);
  }
}
const have = new Set();
const idCount = {};
for (const m of html.matchAll(/\sid="([A-Za-z0-9_-]+)"/g)) {
  have.add(m[1]);
  idCount[m[1]] = (idCount[m[1]] || 0) + 1;
}
// ---------- ①b 重复 id ----------
// 也是"不报错"的一类，刚踩过：把 #dSetOf 挪到封面之上时，index.html 里留下了**两份**
// <div id="dCover">。$("dCover") 只会拿到第一个 —— 于是封面渲染在一处、另一个空壳占着版面
// （.cover 有 min-height，看着就是凭空多出一块空白），浏览器一句警告都不给。
for (const id of Object.keys(idCount).sort()) {
  if (idCount[id] > 1) {
    fails.push(
      `index.html 里 id="${id}" 出现了 ${idCount[id]} 次：$("${id}") 只会拿到第一个，其余是空壳（占版面、不报错）`,
    );
  }
}
if (used.size < 20) {
  fails.push(`前端脚本里只认出 ${used.size} 个 $("...")（正常应有 80 多个）：写法变了？这条闸门就失效了`);
}
for (const id of [...used].filter((i) => !have.has(i) && !DYNAMIC_IDS.has(i)).sort()) {
  fails.push(`有前端脚本用了 $("#${id}")，但 index.html 里没有 id="${id}" —— 点了没反应就是这么来的`);
}

// ---------- ② SSE 事件名 ----------
for (const name of SERVER_EVENTS) {
  if (!new RegExp(`"${name}"`).test(serverSrc)) {
    fails.push(`服务端源码里找不到事件名 "${name}"：清单该更新了（别凭记忆写在这里）`);
  }
  if (!js.includes(`addEventListener("${name}"`)) {
    fails.push(`app.js 没有监听 SSE 的 "${name}" 事件 —— 服务端发了没人接，等于没做`);
  }
}
// 反向：前端监听了服务端根本不会发的名字（十有八九是拼错）
const listened = new Set();
for (const m of js.matchAll(/es\.addEventListener\("([A-Za-z0-9_-]+)"/g)) {
  listened.add(m[1]);
}
for (const name of [...listened]) {
  if (!SERVER_EVENTS.includes(name) && !BROWSER_EVENTS.has(name)) {
    fails.push(`app.js 监听了 SSE 的 "${name}"，但服务端不会发这个事件（拼错了？）`);
  }
}
// 也不许漏接：服务端会发的几个，前端必须都接着（漏一个就少一块功能）
for (const name of SERVER_EVENTS) {
  if (!listened.has(name)) {
    fails.push(`服务端会发 "${name}"，但 app.js 里搜不到对应的监听`);
  }
}

// ---------- ③ 宽屏抽屉的断点：JS 与 CSS 必须用同一个宽度 ----------
// JS 里 isWide() 决定"进不进抽屉模式"（要不要把列表留着、给 body 加 drawer 类），
// CSS 里 @media 决定"抽屉长什么样"。两边写岔了就是一个**半坏**的界面：
// JS 以为进了抽屉（列表留着），CSS 没生效（详情还是整屏盖上去）→ 列表白留在下面。
const css = fs.readFileSync(path.join(mobileDir, "style.css"), "utf8");
const jsBreak = /function isWide\(\)[\s\S]{0,220}?min-width:\s*(\d+)px/.exec(js);
const cssBreak = /@media \(min-width:\s*(\d+)px\)\s*\{\s*:root\s*\{\s*\/\*[^*]*\*\/\s*--drawer/.exec(css);
if (!jsBreak) {
  fails.push("app.js 的 isWide() 里找不到断点宽度（写法变了？这条闸门就失效了）");
} else if (!cssBreak) {
  fails.push("style.css 里找不到定义 --drawer 的那个 @media 断点（抽屉样式被改名/挪走了？）");
} else if (jsBreak[1] !== cssBreak[1]) {
  fails.push(
    `抽屉断点两边不一致：app.js 用 ${jsBreak[1]}px，style.css 用 ${cssBreak[1]}px —— 会得到一个半坏的界面`,
  );
}
if (jsBreak && cssBreak && jsBreak[1] === cssBreak[1]) {
  // ⚠️ 必须是"选择器 + 花括号"才算数：光 includes 选择器字符串会被**注释里提到的那一句**骗过
  //    （`.screen` 和浮动底条的注释里都写过 body.drawer #tabbar），实测那样子变异自检是假绿。
  const hasRule = (sel) =>
    new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*\\{").test(css);
  for (const need of ["body.drawer #screen-list", "body.drawer #tabbar", "body.drawer #toast"]) {
    if (!hasRule(need)) {
      fails.push(`style.css 里缺少 "${need} { }" 这条规则：抽屉会盖住那一块（分页按钮/tab 栏/提示浮层）`);
    }
  }
  // 筛选抽屉（宽屏时也从右边出）同样必须让位，否则分页按钮/tab 栏会被压住
  for (const need of [
    "body.filterdrawer #screen-list",
    "body.filterdrawer #tabbar",
    "body.filterdrawer #toast",
    "body.filterdrawer #filterPanel",
  ]) {
    if (!hasRule(need)) {
      fails.push(`style.css 里缺少 "${need} { }" 这条规则：宽屏筛选抽屉会盖住那一块或整屏铺开`);
    }
  }
  // 抽屉样式必须覆盖 JS 名单里的**每一屏** —— 两张名单写岔，就是一个「半坏」的界面
  // （JS 以为进了抽屉把列表留着，CSS 没生效 → 面板整屏盖上去、左边留白）。
  // 2026-11-23 起名单不止三屏（直播/进货/工具也进来了），所以直接拿 app.js 的
  // DRAWER_SCREENS 跟 CSS 那条选择器对账，**不再写死屏名** —— 加屏忘了改 CSS 会在这拦下。
  const drawerIds = [];
  const tableM = js.match(/var DRAWER_SCREENS = \{([\s\S]*?)\};/);
  if (tableM) {
    const idRe = /"(screen-[a-z-]+)"\s*:/g;
    let mm;
    while ((mm = idRe.exec(tableM[1]))) {
      drawerIds.push(mm[1]);
    }
  }
  if (!drawerIds.length) {
    fails.push("app.js 里找不到 DRAWER_SCREENS 名单（宽屏抽屉的屏清单）");
  } else {
    const selM = css.match(/#screen-detail,[\s\S]*?\{/);
    const selText = selM ? selM[0] : "";
    const missing = drawerIds.filter((id) => selText.indexOf("#" + id) < 0);
    if (missing.length) {
      fails.push(
        "style.css 的抽屉规则少了这几屏：" + missing.join(" / ") + "（JS 当抽屉、CSS 按整屏画 = 左边一片空白）",
      );
    }
  }
  if (!/keepList = !!DRAWER_SCREENS\[id\] && isWide\(\)/.test(js.replace(/\s+/g, " "))) {
    fails.push("app.js 的 keepList 应该查 DRAWER_SCREENS（不要再写死屏名）");
  }
}

// ---------- ④ 筛选面板：折叠状态与"避让用户输入" ----------
// 真机才暴露、而且不报错的一条（手机版「编号范围填了没反应」的真凶）：
// 「打开筛选」会紧接着 requestImgStats()，等 imageStatsLoaded 回来时如果**整块**重画 filterBody，
// 用户正在打的那半截字连同焦点一起没了 —— 电脑上几乎遇不到，因为桌面版那个面板不是这么重画的。
// 2026-10-11 改版后这条闸门管四件事：
//   ① 编号范围**不许**再在筛选面板里单独有一组（已并进顶部搜索行）—— 同一个条件两个入口，
//      两边还得各记一份 state，而且那组还挂着三行说明文字。又冒出来就是有人把第二套加回来了。
//   ② 编号表达式只能有一个出处：codeExpr() 里"scope 是编号才用 state.q"。
//   ③ 折叠状态必须在 state.openGroups（不在 DOM 上），否则异步回包一重画，展开的那组就折回去了。
//   ④ 编号模式不许边打边筛（区间语法有中间态 A → A1 → A1~，一路 renderList() 会闪）。
const fnBody = (name) => {
  const i = js.indexOf(`function ${name}(`);
  if (i < 0) {
    return null;
  }
  const open = js.indexOf("{", i);
  let depth = 0;
  for (let j = open; j < js.length; j++) {
    if (js[j] === "{") depth++;
    else if (js[j] === "}") {
      depth--;
      if (depth === 0) return js.slice(i, j + 1);
    }
  }
  return null;
};

const renderFilterFn = fnBody("renderFilter");
const refreshGroupsFn = fnBody("refreshFilterGroups");
if (!renderFilterFn || !refreshGroupsFn) {
  fails.push(
    "筛选面板的重画函数改名/挪走了（renderFilter / refreshFilterGroups）："
      + "这条闸门就失效了，请同步更新 check-mobile-wiring.cjs",
  );
} else {
  // ① 编号范围那两个 id 不许再出现
  for (const legacy of ['id="codeQ"', "renderFilterCodeInput"]) {
    if (js.includes(legacy) || html.includes(legacy)) {
      fails.push(
        `${legacy} 又冒出来了：编号范围已并进顶部搜索行（scope 选「编号」那个框就吃 A1~A33 语法），`
          + "筛选面板里不该再有第二套入口 —— 见 docs/手机版-筛选改版 那段说明",
      );
    }
  }
  // ② 编号表达式只有一个出处
  const codeExprFn = fnBody("codeExpr");
  if (!codeExprFn) {
    fails.push("找不到 codeExpr()：编号表达式现在只从搜索行来，这个函数是它的唯一出处");
  } else if (!/state\.scope === "code"/.test(codeExprFn) || !/state\.q/.test(codeExprFn)) {
    fails.push("codeExpr() 里应写成「scope 是编号时才用 state.q」—— 换别的来源就等于又开了第二套编号筛选");
  }
  // ③ 折叠状态在 state 里，不在 DOM 上
  if (!/openGroups/.test(js)) {
    fails.push("找不到 state.openGroups：筛选面板的折叠状态必须存在 state 里，否则异步重画会把展开的组折回去");
  }
  if (/classList[\s\S]{0,80}folded[\s\S]{0,200}(renderFilter|refreshFilterGroups)/.test(js)) {
    fails.push("折叠状态看着是从 DOM 上反读的：应该只认 state.openGroups");
  }
  // ④ 编号模式不许边打边筛
  const qIdx = js.indexOf('$("q").oninput = function ()');
  if (qIdx < 0) {
    fails.push("找不到 $(\"q\").oninput（写法变了？这条闸门就失效了）");
  } else {
    const block = js.slice(qIdx, qIdx + 400);
    if (!/state\.scope === "code"/.test(block) || !/return;/.test(block)) {
      fails.push(
        '编号模式下 $("q").oninput 必须早退（只更新 #qHint，不当场 renderList）：'
          + "区间语法有中间态 A → A1 → A1~，边打边筛列表会一路闪",
      );
    }
  }
  // ⑤ 图片统计那条异步路必须避让
  // 取 imageStatsLoaded 之后的一段窗口即可（不写贪心正则：缩进/分支写法一改就假红）
  const statsIdx = js.indexOf('"imageStatsLoaded"');
  if (statsIdx < 0) {
    fails.push("找不到 imageStatsLoaded 的处理分支（写法变了？这条闸门就失效了）");
  } else {
    const statsBlock = js.slice(statsIdx, statsIdx + 600);
    if (/renderFilter\(\)/.test(statsBlock)) {
      fails.push(
        "imageStatsLoaded 那条异步回包里调了 renderFilter()：手机上回包常落在用户打字中间，"
          + "会把区间框整块重建、字和焦点一起丢。应改调 refreshFilterGroups()",
      );
    } else if (!/refreshFilterGroups\(\)/.test(statsBlock)) {
      fails.push("imageStatsLoaded 里既没调 refreshFilterGroups() 也没调 renderFilter()：图片数字不会更新了");
    }
    if (!/filterBodyHasFocus\(\)/.test(statsBlock)) {
      fails.push(
        "imageStatsLoaded 里应先用 filterBodyHasFocus() 避让：数字区间框（进价/售价/库存）"
          + "同样会被重画，用户正打字时不该被冲掉",
      );
    }
  }
}

// ---------- ④b 套装详情页：页签不许被藏起来，那两块的显隐归 CSS 管 ----------
// 2026-10-11 改定：套装**也走三个页签**（原先那版是 `#screen-detail.set #dTabs{display:none}`，
// 一屏到底）。改的原因很实在 ——「售价」和「比合计（= 售价 − 合计售价）」是同一个决定的两个面，
// 必须挨着看。这条闸门钉住改定后的两条约束：
//   ① style.css 里不许再出现"把套装的页签藏起来"的规则。真藏了，合计区和子商品清单会**同时**
//      铺在一屏上（一块在价格卡里、一块在基本信息卡里），界面直接乱掉。
//   ② #dSetSum / #dSetListCard 的显隐必须由 CSS 按 .set 类控制，**JS 不许直接改它们的 display**：
//      否则普通商品切到「价格库存」页时会露出一块空的浅底合计框。
{
  if (/#screen-detail\.set\s+#dTabs\s*\{[^}]*display:\s*none/.test(css)) {
    fails.push(
      "style.css 里又有「套装把 #dTabs 藏起来」的规则了：套装现在也走三个页签，"
        + "藏掉之后合计区和子商品清单会同时铺在一屏上（2026-10-11 已改定）",
    );
  }
  for (const id of ["dSetSum", "dSetListCard"]) {
    if (!new RegExp(`#screen-detail\\.set\\s+#${id}\\s*\\{[^}]*display:`).test(css)) {
      fails.push(
        `style.css 里缺少 "#screen-detail.set #${id}" 的 display 规则：套装那一块的显隐没了着落`,
      );
    }
    if (new RegExp(`\\$\\("${id}"\\)\\.style\\.display`).test(js)) {
      fails.push(
        `app.js 里直接改了 #${id} 的 style.display：应该交给 CSS（#screen-detail.set ...），`
          + "否则切到普通商品时要靠人记得复位",
      );
    }
  }
  // 合计区必须落在「价格库存」那张卡里（不能又挂到表单最后）——判据：合计区在 dPanePrice 之后、
  // dPaneRemark 之前。位置错了这条改动的意义就没了（售价和比合计又分家了）。
  const sumAt = html.indexOf('id="dSetSum"');
  const priceAt = html.indexOf('id="dPanePrice"');
  const remarkAt = html.indexOf('id="dPaneRemark"');
  if (!(priceAt >= 0 && remarkAt >= 0 && sumAt > priceAt && sumAt < remarkAt)) {
    fails.push(
      "index.html 里 #dSetSum 没落在「价格库存」页里（应在 #dPanePrice 之后、#dPaneRemark 之前）："
        + "合计区必须挨着售价，否则「比合计 = 售价 − 合计售价」这两个数又分家了",
    );
  }
  if (!(sumAt > 0 && html.indexOf('id="fSale"') > priceAt && html.indexOf('id="fSale"') < sumAt)) {
    fails.push("index.html 里 #dSetSum 应在售价输入框（#fSale）**之后**：合计区要在售价正下方");
  }
  // 清单必须落在「基本信息」页里（dPaneBase 之后、dPanePrice 之前）
  const listAt = html.indexOf('id="dSetListCard"');
  if (!(listAt > html.indexOf('id="dPaneBase"') && listAt < priceAt)) {
    fails.push("index.html 里 #dSetListCard 没落在「基本信息」页里（应在 #dPaneBase 之后、#dPanePrice 之前）");
  }
}

// ---------- ⑤ 手机版的「不许有空格」清单必须与电脑版一致 ----------
// 为什么值得一道闸门：粘贴导入是按**空白**分列的（rowParse.ts 的 splitCells 用 [,;，；\s]+），
// 「每日销售」批量粘贴更是拿空格当分隔符。所以名称/品类/系列一旦有空格，导入时那一行会从空格处
// 劈开、后面所有列整体错位。电脑版靠 FIELD_SPECS 的 noSpace 拦，手机版是另一份代码 —— 两边漂了
// 就会出现「电脑上存不进去、手机上存进去了」，等哪天导入才发现数据是坏的。
{
  const coreFile = path.join(root, "src", "tools", "shopTool", "client-core.js");
  const core = fs.readFileSync(coreFile, "utf8");
  const deskNoSpace = new Set(
    [...core.matchAll(/\{\s*key:\s*"(\w+)"[^}]*noSpace:\s*true[^}]*\}/g)].map((m) => m[1]),
  );
  const mobMatch = /var NO_SPACE_TEXT_FIELDS = \{([^}]*)\}/.exec(js);
  if (deskNoSpace.size === 0) {
    fails.push("client-core.js 里没找到任何 noSpace:true 字段（写法变了？这条闸门就失效了）");
  } else if (!mobMatch) {
    fails.push(
      "app.js 里找不到 NO_SPACE_TEXT_FIELDS：手机版就没人拦空格了，导入会静默错位",
    );
  } else {
    const mobNoSpace = new Set(
      [...mobMatch[1].matchAll(/(\w+)\s*:\s*1/g)].map((m) => m[1]),
    );
    for (const k of deskNoSpace) {
      if (!mobNoSpace.has(k)) {
        fails.push(`电脑版不许有空格、「${k}」，但手机版 NO_SPACE_TEXT_FIELDS 里没有它`);
      }
    }
    for (const k of mobNoSpace) {
      if (!deskNoSpace.has(k)) {
        fails.push(`手机版不许有空格、「${k}」，但电脑版 FIELD_SPECS 没标 noSpace（两边不一致）`);
      }
    }
    // 两条提交路径都必须真的用它（只声明不检查 = 白写）
    const uses = (js.match(/NO_SPACE_TEXT_FIELDS\[/g) || []).length;
    if (uses < 2) {
      fails.push(
        `NO_SPACE_TEXT_FIELDS 只被用了 ${uses} 处（应有 ≥2：格子内编辑 commitEdit + 详情页 commitDetailField）`,
      );
    }
    // 三层拦截，缺一层就有漏网的输入框。
    // ⚠️ 这里刻意**不**用结构性正则去数 `^`/$ 之类的写法：那种断言分不清"真删了这一层"
    //    和"写法换了个等价形式"（实测把 `if (!/\s/.test(v)) return;` 改成 `if (true) return;`
    //    语义完全一样，正则却照样命中 → 假绿）。所以这两层用**行为**断言。
    if (!/e\.key === " "[\s\S]{0,160}?preventDefault\(\)/.test(js)) {
      fails.push("wireNoSpaceInput 里没有 keydown 拦空格键：用户直接在输入框里就能打出空格");
    }
    // ② + ③ 行为断言：把 normalizeNoSpaceText 与 wireNoSpaceInput 的 input 回调原样抽出来跑
    const nsFn = fnBody("normalizeNoSpaceText");
    const wireFn = fnBody("wireNoSpaceInput");
    if (!nsFn) {
      fails.push("找不到 normalizeNoSpaceText：提交那一刻的最后一道清洗没了");
    } else {
      try {
        // 造一个够用的宿主环境（这两个函数都只用到 $ / pushLog / toast 和 NO_SPACE_TEXT_FIELDS）
        const label = { name: "名称", category: "品类", series: "系列", purchase_link: "采购链接" };
        const ns = new Function(
          `const NO_SPACE_TEXT_FIELDS = { name: 1, category: 1, series: 1, purchase_link: 1 };
           const FIELD_LABEL = ${JSON.stringify(label)};
           ${nsFn}
           return normalizeNoSpaceText;`,
        )();
        const stripCases = [
          ["铜合金锆石手链", "铜合金锆石手链", false],
          ["铜合金 锆石手链", "铜合金锆石手链", true],
          // 首尾也算"动过值"：值确实变了，就该提示一声（changed=false 会让用户白挨一次静默修改）
          ["  手链  ", "手链", true],
          ["四叶花\t手链", "四叶花手链", true],
          ["四叶花\u3000手链", "四叶花手链", true],
        ];
        for (const [input, expect, expectChanged] of stripCases) {
          const r = ns("name", input);
          if (r.value !== expect || r.changed !== expectChanged || !r.ok) {
            fails.push(
              `normalizeNoSpaceText("name", ${JSON.stringify(input)}) 结果不对：` +
                `得到 value=${JSON.stringify(r.value)} changed=${r.changed}，` +
                `应为 value=${JSON.stringify(expect)} changed=${expectChanged}`,
            );
          }
        }
        // 备注必须原样放行（空格有意义）
        const rk = ns("remark", "客户说要改链条 18cm");
        if (!rk.ok || rk.changed || rk.value !== "客户说要改链条 18cm") {
          fails.push(`normalizeNoSpaceText 把备注也洗了：${JSON.stringify(rk)}（备注要能带空格）`);
        }
      } catch (e) {
        fails.push(`normalizeNoSpaceText 行为断言跑不起来（写法变了？）：${e && e.message}`);
      }
    }
    // ② 去掉空格那一步：**必须挂在 blur 上**。
    //    ⚠️ 这是踩出来的教训，闸门要钉住它：第一版挂在 input 上、一发现空格就写回 el.value，
    //    结果把中文输入法的组合状态打散了（拼音是 composition 中间态，程序写一次值就等于
    //    宣告组合结束，输入法把拼音直接上屏、后面的键重新开始组合）—— 用户看到"打一句话多出好多字"。
    //    所以：blur 里必须真的洗掉空格；input 里**绝对不许**写 el.value。
    if (!wireFn) {
      fails.push("找不到 wireNoSpaceInput：输入框那两层拦截没了");
    } else {
      const grabHandler = (evt) => {
        const at = wireFn.indexOf(`addEventListener("${evt}"`);
        if (at < 0) {
          return null;
        }
        const open = wireFn.indexOf("{", wireFn.indexOf("function", at));
        let depth = 0;
        for (let i = open; i < wireFn.length; i++) {
          if (wireFn[i] === "{") depth++;
          else if (wireFn[i] === "}") {
            depth--;
            if (depth === 0) return wireFn.slice(open + 1, i);
          }
        }
        return null;
      };
      const runHandler = (evt, value) => {
        const body = grabHandler(evt);
        if (body === null) {
          return { missing: true };
        }
        const fake = { value: value, addEventListener() {} };
        const logs = [];
        new Function("el", "label", "pushLog", "toast", "FIELD_LABEL", `${body}`)(
          fake, "名称", (t) => logs.push(t), () => {}, { name: "名称" },
        );
        return { value: fake.value, logs: logs };
      };

      // blur 上必须真的洗
      const blurCases = [
        ["铜合金锆石手链", "铜合金锆石手链", 0],
        ["铜合金 锆石手链", "铜合金锆石手链", 1],
        ["A B C", "ABC", 2],
        ["四叶花\u3000手链", "四叶花手链", 1],
      ];
      for (const [input, expect, expectRemoved] of blurCases) {
        const r = runHandler("blur", input);
        if (r.missing) {
          fails.push("wireNoSpaceInput 里没有 blur 监听：粘贴/输入法塞进来的空格没人洗");
          break;
        }
        if (r.value !== expect) {
          fails.push(
            `wireNoSpaceInput 的 blur 回调没洗掉空格：输入 ${JSON.stringify(input)} → ` +
              `留下 ${JSON.stringify(r.value)}（应为 ${JSON.stringify(expect)}）`,
          );
        } else if (expectRemoved > 0 && r.logs.length === 0) {
          fails.push(
            `wireNoSpaceInput 洗掉空格时没吭声（${JSON.stringify(input)}）：` +
              `默默改用户输入会让他以为输入法坏了，必须提示一句`,
          );
        }
      }

      // input 上绝对不许写 el.value（会把中文输入法打散）
      const inputBody = grabHandler("input");
      if (inputBody !== null && /el\.value\s*=/.test(inputBody)) {
        fails.push(
          "wireNoSpaceInput 在 input 监听里写了 el.value —— 会打断中文输入法的组合状态，" +
            "表现是「打字时多出好多字」。空格要等 blur 再洗。",
        );
      }
      // 而且反过来：blur 之外也别再挂 input 去洗（上面那条只在写了 value 时触发，这里补一句明确的）
      if (inputBody !== null && /replace\(\/\\s\+\/g/.test(inputBody)) {
        fails.push("wireNoSpaceInput 在 input 监听里洗空格：实时改值会打断输入法，请挪到 blur");
      }
      // 输入法组合期不许拦按键（拼音选词就是按空格/数字确认的）
      if (!/e\.isComposing|keyCode === 229/.test(wireFn)) {
        fails.push(
          "wireNoSpaceInput 的 keydown 没有放过输入法组合期（e.isComposing / keyCode 229）：" +
            "拼音选词按空格会被吃掉，等于打不了中文",
        );
      }
    }
    // 备注必须不受限（它是自由文本，句子里的空格有意义）
    if (/NO_SPACE_TEXT_FIELDS = \{[^}]*remark/.test(js)) {
      fails.push("NO_SPACE_TEXT_FIELDS 里不该有 remark：备注是要能带空格的自由文本");
    }
  }
}

// ---------- ⑥ 三层外壳：顶上「找东西」/ 内容区小 tab / 底部 tab 栏 ----------
// 2026-10-12 重排了手机版外壳（见 docs/手机版-界面重构示意.html）。这一层全是
// **不报错但界面坏** 的东西，所以逐条钉住：
//   ① 底部 tab 栏是 fixed 铺满整宽的，四个 .screen 都得给它留高度 —— 高度只有一个出处
//      （:root 的 --tabbar），任一边改了名/写死了数字，表现就是"分页条被 tab 栏压住半行"。
//   ② 日志从"底部细条弹的浮层"并进设置页当第三个页签：showSettingsTab 必须有 log 这一页，
//      而且切进去要补画一次（日志平时攒着不画，不补画看着就是「日志不更新」）。
//   ③ 旧壳的东西不许回来：#status / #btnLog / #logPanel / #btnStale / #btnSetBack / #btnSettings。
//      一旦有人"顺手加回来"，就是两个入口干同一件事、或者点了没反应。
{
  if (!/:root\s*\{[^}]*--tabbar\s*:\s*\d+px/.test(css)) {
    fails.push("style.css 的 :root 里找不到 --tabbar：底部 tab 栏的高度没有唯一出处了");
  }
  if (!/\.screen\s*\{[^}]*padding-bottom:\s*calc\(var\(--tabbar\)/.test(css)) {
    fails.push(
      ".screen 的 padding-bottom 应写成 calc(var(--tabbar) + env(safe-area-inset-bottom))："
        + "否则屏幕内容会被底部 tab 栏压住（分页条少半行就是这么来的）",
    );
  }
  if (!/\.tabbar\s*\{[^}]*height:\s*calc\(var\(--tabbar\)/.test(css)) {
    fails.push(
      ".tabbar 的高度必须写成 calc(var(--tabbar) + env(safe-area-inset-bottom))，与 .screen 那份用同一个变量",
    );
  }
  if (!html.includes('id="tabbar"')) {
    fails.push('index.html 里没有 id="tabbar"：底部 tab 栏（商品 / 设置）不在');
  }
  if (!html.includes('id="staleDot"')) {
    fails.push('index.html 里没有 id="staleDot"：「有改动」那个小红点没地方长');
  }
  if (!/isLogTabVisible/.test(js)) {
    fails.push(
      "app.js 里找不到 isLogTabVisible()：pushLog 会不看场合地重画日志"
        + "（日志页签没打开时纯属白干）",
    );
  }
  // 「清空」按钮要两头都钉住：HTML 里挂着一个按钮、app.js 里没接 onclick = 点了没反应。
  // 这类「死按钮」最不容易被发现 —— 页面看上去完全正常，只是那一下永远没反应。
  // （上面那条 id 存在性检查只管 app.js → index.html 一个方向，管不到这里。）
  if (!html.includes('id="btnClearLog"')) {
    fails.push('index.html 里没有 id="btnClearLog"：「设置 → 日志」那个清空按钮不在');
  }
  if (!/\$\("btnClearLog"\)\s*\.\s*onclick/.test(js)) {
    fails.push("app.js 里没给 #btnClearLog 接 onclick：日志那个「清空」按钮点了没反应");
  }
  const settingsTabFn = fnBody("showSettingsTab");
  if (!settingsTabFn) {
    fails.push("找不到 showSettingsTab()：这条闸门就失效了，请同步更新 check-mobile-wiring.cjs");
  } else {
    if (!/log:\s*\$\("tabLog"\)/.test(settingsTabFn)) {
      fails.push('showSettingsTab 里少了 log: $("tabLog")：设置页第三个页签（日志）没接上');
    }
    if (!/name === "log"[\s\S]{0,80}renderLogs\(\)/.test(settingsTabFn)) {
      fails.push(
        "showSettingsTab 里切到 log 页签时没有 renderLogs()：日志平时攒着不画，"
          + "切进去不补画一次，看着就是「日志不更新」",
      );
    }
  }
  for (const legacy of ["status", "btnLog", "logPanel", "btnStale", "btnSetBack", "btnSettings"]) {
    if (html.includes(`id="${legacy}"`) || js.includes(`$("${legacy}")`) || css.includes(`#${legacy}`)) {
      fails.push(
        `#${legacy} 又出现了：2026-10-12 已经把它并进新外壳（日志→设置页签、有改动→设置格小红点、`
          + "设置→底部 tab 栏）。加回来就是两个入口干同一件事、或者点了没反应",
      );
    }
  }
}

// ---------- ⑦ 翻页条：底栏只剩跳页胶囊，‹ › 是两侧悬浮圆钮（2026-11-25 甲） ----------
// 2026-10-12 六个控件收成三个；2026-11-25 再收一档：上一页/下一页搬去两侧悬浮圆钮（.pgfab）。
// 这里钉住四件"不报错但界面坏"的事：
//   ① 旧的三件不许回来（#pageFirst / #pageLast / #pageInfo）—— 回来就是第四五个控件；
//   ② `.pager` 是 display:flex，浏览器给 [hidden] 的那条 display:none **盖不住它** →
//      少了 `.pager[hidden]{display:none}`，≤1 页时会顶出一条空的分页条（手机上白占 50px）；
//   ③ 中间那颗的选项文字必须是「N/M 页」—— 胶囊收起时显示的就是选中项那行字，
//      写成「第 N 页」就跟这张图不一样了（也看不出"共几页"）；
//   ④ `appearance:none` 不能丢：丢了浏览器按系统样式画那个下拉，胶囊外观整个出不来。
{
  for (const legacy of ["pageFirst", "pageLast", "pageInfo"]) {
    if (html.includes(`id="${legacy}"`) || js.includes(`$("${legacy}")`)) {
      fails.push(
        `#${legacy} 又出现了：翻页条已收成三控件（‹ 上一页 · 1/7 页 · 下一页 ›），`
          + "加回来就是第四五个控件（`«`/`»`/条数都撤了）",
      );
    }
  }
  if (!html.includes('id="pager"')) {
    fails.push('index.html 里没有 id="pager"：renderPager 就没法把整条收起来（≤1 页时）');
  }
  if (!/\.pager\[hidden\]\s*\{[^}]*display:\s*none/.test(css)) {
    fails.push(
      "style.css 里缺 .pager[hidden]{display:none}：.pager 自己是 display:flex，"
        + "浏览器给 [hidden] 的那条盖不住它 —— ≤1 页时会出现一整条空的分页条",
    );
  }
  if (!/\.pager select\.pj\s*\{[^}]*appearance:\s*none/.test(css)) {
    fails.push(
      ".pager select.pj 里没有 appearance:none：浏览器会按系统样式画那个下拉，胶囊外观出不来",
    );
  }
  if (!html.includes('class="pj"')) {
    fails.push('index.html 的跳页下拉少了 class="pj"：中间那颗胶囊的样式没了着落');
  }
  // 2026-11-25 甲：上一页/下一页 = 两侧悬浮圆钮，底栏只有跳页胶囊；文字按钮不许回来。
  if (!html.includes('id="pagePrev" class="pgfab"') || !html.includes('id="pageNext" class="pgfab"')) {
    fails.push(
      "index.html 里 pagePrev/pageNext 没挂 .pgfab：上一页/下一页必须悬浮在 #screen-list 两侧"
        + "（底栏只剩跳页胶囊）",
    );
  }
  if (html.includes("‹ 上一页</button>") || html.includes("下一页 ›</button>")) {
    fails.push("底栏的文字翻页按钮又回来了：上一页/下一页现在是两侧 .pgfab 圆钮");
  }
  if (!/#screen-list\s*\{[^}]*position:\s*relative/.test(css)) {
    fails.push(
      "style.css 里 #screen-list 没有 position:relative：.pgfab 的 absolute 会锚到 body，位置整个跑偏",
    );
  }
  if (!/\.pgfab\s*\{[^}]*min-height:\s*0/.test(css)) {
    fails.push(
      "style.css 里 .pgfab 没有 min-height:0：全局 button{min-height:var(--tap)} 会把它顶成大按钮",
    );
  }
  if (!/\.pgfab\[hidden\]\s*\{[^}]*display:\s*none/.test(css)) {
    fails.push(
      "style.css 里缺 .pgfab[hidden]{display:none}：.pgfab 自己是 display:flex，≤1 页时藏不掉",
    );
  }
  if (!/\.pager\s*\{[^}]*position:\s*absolute/.test(css)) {
    fails.push(
      "style.css 里 .pager 不是悬浮（position:absolute）：底栏一整条（灰底+上边框）又回来了",
    );
  }
  if (!/\.pager\s*\{[^}]*justify-content:\s*center/.test(css)) {
    fails.push(
      "style.css 里 .pager 不是居中（justify-content:center）：底栏只剩一颗跳页胶囊，居左会歪",
    );
  }
  const rpFn = fnBody("renderPager");
  if (!rpFn) {
    fails.push("找不到 renderPager()：这条闸门就失效了，请同步更新 check-mobile-wiring.cjs");
  } else {
    // ⚠️ 断言必须精确到「设成 one」：只写 /\.hidden\s*=/ 的话，改成 `pager.hidden = false`
    //    照样绿（变异自检真抓到过这条漏网）。
    if (!/\$\("pager"\)/.test(rpFn) || !/\.hidden\s*=\s*one\b/.test(rpFn)) {
      fails.push(
        "renderPager 里应写成 `pager.hidden = one;`（one = 页数 ≤1）："
          + "否则 ≤1 页时那条分页条收不起来",
      );
    }
    // ≤1 页时两颗悬浮圆钮也要藏：只藏分页条的话，圆钮还孤零零挂着
    if (!/prev\.hidden\s*=\s*one\b/.test(rpFn) || !/next\.hidden\s*=\s*one\b/.test(rpFn)) {
      fails.push(
        "renderPager 里应写 `prev.hidden = one;` / `next.hidden = one;`："
          + "≤1 页时两颗悬浮圆钮跟分页条一起藏",
      );
    }
    // ⚠️ 这条**必须锚在 `opts +=` 那一行**：文件下面 jump.title 里也有一模一样的
    //    `"/" + pages + " 页`（"共 N 条 · 第 P/Q 页"），只搜全文会被它救活（变异抓过一次漏网）。
    if (!/opts\s*\+=[^\n]*?\/"\s*\+\s*pages\s*\+\s*"\s*页/.test(rpFn)) {
      fails.push(
        "renderPager 里跳页下拉（opts += …）的选项文字不是「N/M 页」："
          + "中间那颗胶囊收起时显示的就是这行字",
      );
    }
  }
}

// ---------- ⑧ 搜索行右侧：状态 / 品类 / 等级统一下拉（2026-10-12） ----------
// 原先品类/等级在搜索行里是"一排圆片"，而**桌面端当时就做成了下拉**
// （client-product.js 的 KW_SELECT_SCOPES = 状态/品类/等级，那边注释写着"商家明确说过不喜欢圆圈圈"）。
// 手机版漏了两列，2026-10-12 补齐。这里钉住四件事：
//   ① 那排圆片的痕迹（#scopeChips / .scopechips / SCOPE_CHIP_COLS / renderScopeChips）
//      不许回来 —— 圆圈只留在筛选面板里（那边要**多选**，下拉给不了）；
//   ② 三列共用**一个** #scopeValue 下拉，不许再拆出 #scopeStatus 那样"一列一个控件"；
//   ③ 圆片换下拉最容易漏的一步：**搜索框要跟着藏起来**（这三列的条件在下拉里，不在搜索框里）。
//      漏了这一步，切到"品类"时搜索框还露着、上一段文字还接着筛（看着像 bug）；
//   ④ 选完要真的写进 state.filters.enum[列]（跟筛选面板同一份），且值要**读得回来** ——
//      否则就是下拉显示一套、实际筛另一套（界面说谎）。
{
  if (html.includes('id="scopeChips"') || js.includes('$("scopeChips")')) {
    fails.push(
      '#scopeChips 又出现了：搜索行的品类/等级已统一成下拉（商家不要圆圈圈），'
        + "圆圈只留在筛选面板里（那边要多选）",
    );
  }
  // ⚠️ 先剥掉 CSS 注释再查：style.css 里那段"圆片撤了"的说明**本身就写着 .scopechips**，
  //    直接 css.includes 会被自己的注释救活（"注释骗过断言"这个坑抽屉断点那段真栽过）。
  const cssNoComment = css.replace(/\/\*[\s\S]*?\*\//g, "");
  if (/\.scopechips\b/.test(cssNoComment)) {
    fails.push(
      "style.css 里还有 .scopechips 规则：搜索行那排圆片已改成下拉（圆圈只留在筛选面板里）",
    );
  }
  for (const gone of ["SCOPE_CHIP_COLS", "renderScopeChips", "renderScopeStatus"]) {
    if (js.includes(gone)) {
      fails.push(`${gone} 又出现了：搜索行那排圆片（以及"状态单开一个下拉"）的残骸，已并进 renderScopeValue`);
    }
  }
  if (!html.includes('id="scopeValue"')) {
    fails.push('index.html 里没有 id="scopeValue"：状态/品类/等级共用的那个下拉没地方长');
  }
  if (html.includes('id="scopeStatus"')) {
    fails.push(
      'index.html 里还有 id="scopeStatus"：状态下拉已并进 #scopeValue（三列共用一个），'
        + "留着就是两套控件管同一个条件",
    );
  }
  const asFn = fnBody("applyScope");
  if (!asFn) {
    fails.push("找不到 applyScope()：这条闸门就失效了，请同步更新 check-mobile-wiring.cjs");
  } else {
    if (!/SCOPE_SELECT_COLS\[scope\]/.test(asFn)) {
      fails.push("applyScope 里没按 SCOPE_SELECT_COLS 判断这一列要不要换成下拉");
    }
    // ⚠️ 必须精确到 `q.hidden = isSelectCol`：只写 /q\.hidden\s*=/ 的话，
    //    改成 `q.hidden = false`（搜索框永远露着）照样绿。
    if (!/q\.hidden\s*=\s*isSelectCol\b/.test(asFn)) {
      fails.push(
        "applyScope 里搜索框的显隐要走 isSelectCol（`q.hidden = isSelectCol`）："
          + "漏了这一步，切到品类/等级时搜索框还露着、上一段文字还接着筛",
      );
    }
    if (!/renderScopeValue\(scope\)/.test(asFn)) {
      fails.push("applyScope 里切到那几列时要调 renderScopeValue(scope) 把选项摆上");
    }
  }
  const rvFn = fnBody("renderScopeValue");
  if (!rvFn) {
    fails.push("找不到 renderScopeValue()：状态/品类/等级那个下拉的选项就没出处了");
  } else {
    if (!/state\.filters\.enum\[scope\]/.test(rvFn)) {
      fails.push(
        "renderScopeValue 里要从 state.filters.enum[scope] 把当前值读回来："
          + "不读就是下拉显示一套、实际筛另一套（界面说谎）",
      );
    }
  }
  if (!/\$\("scopeValue"\)\s*\.\s*onchange/.test(js)) {
    fails.push('app.js 里没给 #scopeValue 接 onchange：那个下拉选了没反应');
  } else if (!/state\.filters\.enum\[state\.scope\]/.test(js)) {
    fails.push(
      "scopeValue 的 onchange 要写进 state.filters.enum[当前列]（跟筛选面板同一份），否则两边不联动",
    );
  }
}

// ---------- ⑨ 详情页那个 ‹ ：永远是「回商品列表」，没有「返回上一步」（2026-10-12） ----------
// 原先从套装点进子商品，那个 ‹ 会回**那个套装**（一个来路栈），按钮文案也跟着改成 ‹ T001。
// 问题是套装和子商品能互相点（A→B→A→B），堆几次之后用户根本不知道这一下会退到哪儿。
// **电脑端一直没有这个「返回上一步」**（docs/套装-使用说明.md 里写着"没有返回上一步按钮，别找"），
// 手机版这次跟它对齐。这里钉三件事：
//   ① 来路栈那套名字不许回来（栈变量、对它的操作、改文案的 updateBackLabel）；
//   ② 返回键文案固定「商品」，不再随来路变；
//   ③ 回套装的路只剩子商品页顶部那条「属于 T001」—— 它必须还在（删了就是真的回不去了）。
{
  // ⚠️ 断言一律写"代码形状"，不写裸的标识符：上面那段说明里就写着 `detailBack`，
  //    用 js.includes("detailBack") 会被自己的注释救活（.scopechips 那次就是这么假绿的）。
  if (/\bvar\s+detailBack\b/.test(js) || /detailBack\s*\.\s*(length|push|pop)\b/.test(js)) {
    fails.push(
      "app.js 里又出现了来路栈 detailBack：详情页的 ‹ 已定成「永远回商品列表」，"
        + "再压栈就等于这一下有两个去向，用户猜不出来",
    );
  }
  if (/\bupdateBackLabel\b/.test(js)) {
    fails.push(
      "app.js 里又出现了 updateBackLabel：返回键文案已固定「商品」，不再随来路变（见上一条）",
    );
  }
  if (!/id="backText"\s*>\s*商品\s*</.test(html)) {
    fails.push('index.html 里 #backText 的文案应固定写「商品」（它不再随来路变了）');
  }
  if (!/\$\("btnBack"\)\s*\.\s*onclick/.test(js)) {
    fails.push('app.js 里没给 #btnBack 接 onclick：详情页那个 ‹ 点了没反应');
  }
  if (!html.includes('id="dSetOf"')) {
    fails.push(
      'index.html 里没有 id="dSetOf"：从子商品回套装**只剩这一条路**了，删掉就真的回不去',
    );
  }
}

// ---------- ⑩ 列表行：图片列（名称之后）+ 状态胶囊（2026-10-12） ----------
// 商家要的两件事：① 列表加「图片」列；② 状态格从"一行普通黑字"改成一眼看出能点的胶囊。
// 这里钉四件最容易坏的事：
//   ① 图片列的 src 走 imgUrl、没图靠 onerror 兜底 —— **不许**改成"先查 imgStats 判断有没有图"：
//      imgStats 只在"要按图片筛"时才请求，拿它当条件会让整个列表先显示成"全都没图"；
//   ② 图片列在**「名称」之后、「进价」之前**（商家 2026-10-12 二次定：先看编号和名字，
//      再看图长什么样；第一版放最左，把"编号—名称"这对主信息拆开了）；
//   ③ 状态格的 data-ed **必须留在 <td> 上**：点一下切换靠 closest("td[data-ed]") 找，
//      挪到内层 span 就整个失效（点了没反应）；
//   ④ CSS 三件套 .tblpic / .tblpic-no / .stpill 都得在，表格 min-width 也要跟着八列加宽，
//      缩略图还要**留一点缝 + 圆角**（商家："太贴合了，之前的弧形也挺好看"）。
{
  // ⚠️ CSS 断言先剥注释：上面这段说明里就写着 .tblpic 这些名字，直接用 includes 会被自己的注释救活
  const cssBare = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rowAt = js.indexOf("function rowHtml(p)");
  const rowRaw = rowAt < 0 ? "" : js.slice(rowAt, js.indexOf("function findProduct(id)"));
  // ⚠️ 先剥行注释再断言：rowHtml 上面那段注释里就写着 .tblpic / .tblpic-no / .stpill 这些名字，
  //    不剥的话「图片列没了」这种断言会被自己的注释救活 —— 这轮的 w-no-nopic 真漏网过一次。
  const row = rowRaw.replace(/\/\/[^\n]*/g, "");
  if (!/class="tblpic"/.test(row) || !/imgUrl\(p\.code, "", "thumb"\)/.test(row)) {
    fails.push('rowHtml 里没有图片列（或没走 imgUrl(p.code, "", "thumb")）：列表那张缩略图取不到');
  }
  if (!/onerror/.test(row) || !/tblpic-no/.test(row)) {
    fails.push("图片列少了 onerror 兜底：没图的商品会显示成破图，而不是「无图」占位");
  }
  if (/imgStats/.test(row)) {
    fails.push(
      "图片列不该拿 imgStats 判断「有没有图」：它只在要按图片筛时才请求，一进列表就是空的" +
        " → 整片显示成「无图」（实际取图靠 src + onerror 就够了）",
    );
  }
  const iPic = row.indexOf('<td class="pic"');
  const iNm = row.indexOf('<td class="nm ed');
  const iCost = row.indexOf('data-ed="cost_price"');
  if (iPic < 0 || iNm < 0 || iCost < 0 || !(iNm < iPic && iPic < iCost)) {
    fails.push(
      "图片列没排在「名称」之后、「进价」之前（商家 2026-10-12 二次定的位置：" +
        "先看编号和名字，再看图）",
    );
  }
  if (!/'" data-ed="status" title="'/.test(row)) {
    fails.push(
      '状态格的 data-ed="status" 不在 <td> 上：点一下切换靠 closest("td[data-ed]") 找它，' +
        "挪到内层 span 就点了没反应",
    );
  }
  if (!/class="stpill/.test(row)) {
    fails.push("状态格没套胶囊（.stpill）：又退回成一行跟旁边数字长得一样的黑字了");
  }
  if (!/<th>名称<\/th><th class="pic">图片<\/th>/.test(js)) {
    fails.push("表头里图片列不在「名称」后面（或整个没了）");
  }
  for (const sel of [".tblpic", ".tblpic-no", ".stpill", ".stpill.off"]) {
    if (!new RegExp(sel.replace(/\./g, "\\.") + "\\s*\\{").test(cssBare)) {
      fails.push(`style.css 里找不到规则 ${sel} —— 少了它图片会撑破格子 / 胶囊退化成方框`);
    }
  }
  if (!/min-width:\s*calc\(630px \* var\(--zoom\)\)/.test(cssBare)) {
    fails.push("表格 min-width 没跟着加宽到 630px：八列 + 75px 宽的图片列，窄了会把别的列挤瘦");
  }
  // ⚠️ 下面是图片列"尺寸账"的守门（2026-10-12 一天内返工五次的全部教训）：
  //    账目（C 档，商家选的）：数据行上下 padding 27×2 + 字高 19.5 = 行高 **73.5**
  //      ≥ td.pic 的 3+3 + 图高 **67** = 73 → 图片格不参与决定行高。
  //    这一组数（27 / 3 / 67 / 75）是一套，改任一个都要重算：
  //    死路①：图留在普通流里 + td 给 11px padding → 32+22 = 54，整表虚胖（"空了好多"）；
  //    死路②：图改 absolute + inset 3/4 + width:100% → 替换元素**过度约束**，right 被丢掉 → 图捅出格子
  //           （"好像超出单元格了"），而且这种写法依赖 td 建包含块 → "电脑没有、手机有点偏"；
  //    死路③：行的 padding 改小（11）→ 行高只剩 41.5 < 73，图片格**反过来**把整表撑高。
  //    所以现在故意**不用绝对定位**，全部用写死的 px（跟着 --zoom），哪个引擎算出来都一样。
  if (/\.tblpic[^{]*\{[^}]*position:\s*absolute/.test(cssBare)) {
    fails.push(
      "列表缩略图又回到绝对定位了：配 td 的 padding 用会算错偏移（图捅出格子），" +
        "而且依赖 td 建包含块 —— 这个写法在手机浏览器上会「有点偏」。改成普通流 + 写死 px",
    );
  }
  if (!/\.tbl td\.pic\s*\{[^}]*padding:\s*calc\(3px \* var\(--zoom\)\)/.test(cssBare)) {
    fails.push(
      "图片格的 padding 不是上下 3px 了：它跟图高 67 一起凑成 73，必须 ≤ 数据行的 73.5，" +
        "超了就把整表行高撑高（商家反馈过「空了好多」）",
    );
  }
  if (!/\.tbl th,\s*\n\.tbl td\s*\{[^}]*padding:\s*calc\(27px \* var\(--zoom\)\)/.test(cssBare)) {
    fails.push(
      "数据行的上下 padding 不是 27px 了：行高 73.5 就是它撑出来的（27×2 + 字高 19.5），" +
        "改小到 11 的话行高只剩 41.5 < 73 —— 图片格会反过来把整表撑高",
    );
  }
  if (!/\.tblpic[^{]*\{[^}]*height:\s*calc\(67px \* var\(--zoom\)\)/.test(cssBare)) {
    fails.push(
      "列表缩略图的高度不是 67px（×zoom）了：3 + 67 + 3 = 73 这笔账要跟数据行的 73.5 一起看，" +
        "改大了会把整表行高撑高",
    );
  }
  if (!/\.tblpic[^{]*\{[^}]*width:\s*calc\(67px \* var\(--zoom\)\)/.test(cssBare)) {
    fails.push(
      "列表缩略图的宽度不是 67px（×zoom）了：缩略图是**正方形**，宽度必须跟高度一致" +
        "（图片列 75 = 67 + 左右各 4）",
    );
  }
  if (!/\.tblpic[^{]*\{[^}]*border-radius/.test(cssBare)) {
    fails.push("列表缩略图没有圆角了：商家明确说「之前的弧形挺好看」");
  }
}

// ---------- ⑪ 进货单：手机版第一个「独立功能文件」（2026-10-15） ----------
// 这块功能**刻意不写进 app.js**：骨架在 index.html 里那两屏、逻辑在 purchase.js、样式在
// purchase.css，两边靠 app.js 结尾那个 `window.Cherysis` 接缝通话（取元素/发消息/切屏/收消息）。
// 目的很实在：以后想整体摘掉它，删这三个文件里的几处就够，不用去 app.js 里翻。
// 这里钉住四类"页面看着完全正常、功能其实没接上"的事：
//   ① 底部那一格与两屏的骨架必须都在（少了 = 点了没反应 / 切过去一片空白）；
//   ② index.html 必须真的把 purchase.js / purchase.css 引进来（引不进 = 整个功能不存在）；
//   ③ #tabPurchase 得有人在 purchase.js 里接 onclick（HTML 挂了按钮没人接 = 死按钮）；
//   ④ 那两屏要 registerScreen 登记进 app.js 的屏幕表（不登记 → 切过去高亮还留在「商品」格，
//      看着像没切成功）；反过来，**app.js 里不许出现进货单的 id** —— 出现了就说明又堆回去了。
const pjsPath = path.join(mobileDir, "purchase.js");
const pjs = fs.existsSync(pjsPath) ? fs.readFileSync(pjsPath, "utf8") : "";
{
  if (!/window\.Cherysis\s*=/.test(js)) {
    fails.push(
      "app.js 里找不到 window.Cherysis 接入缝：独立功能文件（进货单等）拿不到它，会**静默**不跑",
    );
  }
  if (!html.includes('id="tabPurchase"')) {
    fails.push('index.html 里没有 id="tabPurchase"：底部「进货」那一格不在');
  }
  for (const id of ["screen-purchase", "screen-purchase-detail"]) {
    if (!html.includes(`id="${id}"`)) {
      fails.push(`index.html 里没有 id="${id}"：进货单那一屏的骨架不在（切过去会是空白）`);
    }
  }
  if (!html.includes('href="/purchase.css"')) {
    fails.push("index.html 没引入 purchase.css：进货单的样式不会生效（骨架会以无样式铺开）");
  }
  if (!html.includes('src="/purchase.js"')) {
    fails.push("index.html 没引入 purchase.js：进货单**整个不会跑**，而页面看上去完全正常");
  }
  if (!pjs) {
    fails.push(
      "找不到 purchase.js：进货单的逻辑文件不在（改名/挪走了？这条闸门就失效了，请同步更新本脚本）",
    );
  } else {
    if (!/\$\("tabPurchase"\)\s*\.\s*onclick/.test(pjs)) {
      fails.push("purchase.js 里没给 #tabPurchase 接 onclick：底部「进货」那一格点了没反应");
    }
    // 行内编辑走**整块委托**（行是重画的，逐行挂监听会被冲掉）。
    // 两条都要：input 管数量/备注，change 管编号归一与已办勾 —— 少一条那类改动就进不了草稿。
    for (const evt of ["input", "change"]) {
      if (!new RegExp(`addEventListener\\("${evt}"`).test(pjs)) {
        fails.push(
          `purchase.js 里没有 "${evt}" 委托：行里那一类改动不会进本地草稿（存下去还是旧的）`,
        );
      }
    }
    for (const id of ["screen-purchase", "screen-purchase-detail"]) {
      if (!new RegExp(`registerScreen\\("${id}"`).test(pjs)) {
        fails.push(
          `${id} 没在 purchase.js 里 registerScreen：切到它时底部 tab 的高亮会落在错误的格子上`,
        );
      }
    }
    for (const need of ["purchaseState", "purchaseSaved"]) {
      if (!new RegExp(`API\\.on\\("${need}"`).test(pjs)) {
        fails.push(`purchase.js 没订阅 "${need}" 回包：后端发了没人接，那一块永远不更新`);
      }
    }
  }
  // 反向：**app.js 里不许**出现进货单的 id（这个功能是独立文件，堆回主文件就白分了）
  const leaked = [...new Set([...js.matchAll(/\$\("(purchase[A-Za-z0-9_-]*|tabPurchase)"\)/g)].map((m) => m[1]))];
  if (leaked.length) {
    fails.push(
      `app.js 里出现了进货单的 id（${leaked.join(" / ")}）：它是**独立功能文件**，`
        + "逻辑该待在 purchase.js 里（见那边的文件头注释）",
    );
  }
}

// ---------- ⑫ 直播排品：手机版第二个「独立功能文件」（2026-10-17） ----------
// ⚠️ 这一节换过一次：第一版做成了"成品文件墙"（把生成好的九宫格图/HTML 列出来看），
// 老板当场否掉 ——「我以为是类似于现在的九宫格排品那样的呢」。现在是**排品表本身**：
// 每组 3×3 格子、格子里填编号、能改能存回库（live_plan）。
// 口径必须跟电脑端 client-live.js 一致，钉这四类：
//   ① 骨架与引入（少了 = 点了没反应 / 切过去一片空白）；
//   ② 读写走对消息（读 getLiveState，写 saveLivePlan，且**保留 slot_no:0 的空组占位**）；
//   ③ 落位后**不许整块重绘**（手机上重绘一次，正在输入的格子和键盘都会被冲掉）；
//   ④ 三档状态与"先排上后补商品"的口径（库里没有也照存，只标红）。
const ljsPath = path.join(mobileDir, "live.js");
const ljs = fs.existsSync(ljsPath) ? fs.readFileSync(ljsPath, "utf8") : "";
const lcssPath = path.join(mobileDir, "live.css");
const lcss = fs.existsSync(lcssPath) ? fs.readFileSync(lcssPath, "utf8") : "";
// live.js 的按函数切片（外层的 fnBody 只认 app.js 那个 js）
const liveFn = (name) => {
  const i = ljs.indexOf("function " + name + "(");
  if (i < 0) {
    return "";
  }
  const open = ljs.indexOf("{", i);
  let depth = 0;
  for (let j = open; j < ljs.length; j++) {
    if (ljs[j] === "{") {
      depth++;
    } else if (ljs[j] === "}") {
      depth--;
      if (depth === 0) {
        return ljs.slice(i, j + 1);
      }
    }
  }
  return "";
};
{
  if (!html.includes('id="tabLive"')) {
    fails.push('index.html 里没有 id="tabLive"：底部「直播」那一格不在');
  }
  const atProducts = html.indexOf('id="tabProducts"');
  const atLive = html.indexOf('id="tabLive"');
  const atPurchase = html.indexOf('id="tabPurchase"');
  if (!(atProducts > 0 && atLive > atProducts && atPurchase > atLive)) {
    fails.push("底部四格的顺序不对：老板要的是 商品 / 直播 / 进货 / 设置（直播在第 2 位）");
  }
  if (!/id="screen-live"\s+class="screen"/.test(html)) {
    fails.push('index.html 里没有 <section id="screen-live" class="screen">：那一屏的骨架不在（切过去是空白）');
  }
  if (!html.includes('href="/live.css"')) {
    fails.push("index.html 没引入 live.css：排品格子会以无样式铺开（三列变一列、封面撑爆屏）");
  }
  if (!html.includes('src="/live.js"')) {
    fails.push("index.html 没引入 live.js：这一格**整个不会跑**，而页面看上去完全正常");
  }
  // 星标备选那一排（2026-10-17 晚按老板的话删了）：骨架和样式两头都不许回来
  if (/id="liveStars"|class="lv-stars"|lv-star\b/.test(html)) {
    fails.push('index.html 里又出现了星标备选（#liveStars / .lv-stars）：老板说手机上看这个没必要，已删');
  }
  // 出图三件套的骨架：右上角配置 / 底栏两颗 / 编号四态 / 成品层
  if (!/id="liveCfgBtn"/.test(html)) {
    fails.push("顶栏没有「配置」那颗（#liveCfgBtn）：编号怎么标在手机上就没地方改");
  }
  // 2026-11-25 晚老板：「加一组能不能右下角显示一个 + 号那种，悬浮，而不是一行」
  // → 底栏那条 .lv-addbar 整条撤了：加组变 .lv-fab 圆钮；生成长图先收进设置弹层，
  //   2026-12-03 再挪进右上角菜单 #liveMenu（编号标注同时挪到排品表上方折叠区）。
  if (/class="lv-addbar"/.test(html)) {
    fails.push("index.html 又出现 .lv-addbar：底栏那条已撤（加组改悬浮圆钮、生成长图进设置）");
  }
  if (!/id="liveAddGroup"[^>]*class="lv-fab"/.test(html)) {
    fails.push("「＋ 加一组」不是悬浮圆钮（#liveAddGroup.lv-fab）：老板 11-25 晚要的是右下角 + 号");
  }
  if (!/id="liveGenLong"/.test(html)) {
    fails.push("#liveGenLong 不见了：生成长图没地方点");
  } else if (!/id="liveMenu"[\s\S]{0,600}?id="liveGenLong"/.test(html)) {
    fails.push("#liveGenLong 不在右上角菜单里：生成长图是重活、误触代价大，必须收进 ⚙ 菜单（2026-12-03 改右上角）");
  }
  if (!/id="liveGenLongT"/.test(html)) {
    fails.push("生成长图少了 #liveGenLongT：生成中改字不能整颗 textContent（会把下面那行说明冲掉）");
  }
  if (!/id="liveLabelSeg"/.test(html)) {
    fails.push("配置弹层里没有 #liveLabelSeg：编号标注的四个档位没地方摆");
  } else {
    for (const md of ["num", "code", "both", "none"]) {
      if (!new RegExp('data-mode="' + md + '"').test(html)) {
        fails.push('配置弹层少了 data-mode="' + md + '" 那档：四态要跟桌面端一致');
      }
    }
  }
  // ⚠️ 2026-10-18 老板：「已生成这个入口我不需要」「刷新是啥意思，感觉没啥用」
  //    → 「已生成」整层（#liveArts）和 ↻（#liveRefreshBtn）都撤了，只留大图弹层给"生成完直接显示"。
  if (/id="liveArts"/.test(html) || /id="liveArtsBtn"/.test(html)) {
    fails.push("「已生成」入口/面板又回来了（#liveArts / #liveArtsBtn）：老板 2026-10-18 明确说不需要");
  }
  if (/id="liveRefreshBtn"/.test(html)) {
    fails.push("顶栏又出现 ↻ 刷新（#liveRefreshBtn）：老板说没用，进屏本来就会自动读一遍");
  }
  if (!/id="liveArtView"/.test(html) || !/id="liveArtImg"/.test(html)) {
    fails.push("大图弹层（#liveArtView / #liveArtImg）不在：生成完的图没地方弹");
  }
  if (!ljs) {
    fails.push("找不到 live.js：直播排品的逻辑文件不在（改名/挪走了？这条闸门就失效了，请同步更新本脚本）");
  } else {
    // 剥掉 `//` 注释的那份源码：给"不许再出现某个名字"这类断言用。
    // （live.js 的注释里会写着这些名字，按原文查会永远红 —— 这个坑栽过好几次）
    const ljsCode0 = ljs.replace(/^\s*\/\/.*$/gm, "");
    if (!/\$\("tabLive"\)/.test(ljs) || !/\.onclick\s*=/.test(ljs)) {
      fails.push("live.js 里没给 #tabLive 接 onclick：底部「直播」那一格点了没反应");
    }
    if (!/registerScreen\("screen-live",\s*"tabLive"\)/.test(ljs)) {
      fails.push('screen-live 没 registerScreen 到 tabLive：切过去时底部高亮会留在「商品」格');
    }
    // ② 读写两条消息
    if (!/API\.invoke\("getLiveState"\)/.test(ljs)) {
      fails.push('live.js 没调 getLiveState：手机上读不到库里的排品（拿不到 plan 就是一屏空白）');
    }
    if (!/API\.invoke\("saveLivePlan"/.test(ljs) || !/plan:\s*planForSave\(\)/.test(ljs)) {
      fails.push("live.js 没用 saveLivePlan 存整张表：改了只在手机内存里，电脑那边看不到");
    }
    if (!/slot_no\) === 0/.test(ljs)) {
      fails.push(
        "planForSave 里丢了 slot_no:0 的空组占位：新加的组一旦没填货，存下去整组消失（电脑端也这么存的）",
      );
    }
    // 3×3 与跨组连续序号
    // ⚠️ 光在整份文件里 grep 公式不够：别处（原来是星标填格的 fillNext，2026-10-17 已删）
    //    也可能有同样的算式 —— 把 cellHtml 的算式改坏了，整份文件照样命中 → 漏网过一次。
    //    必须切片钉住 cellHtml 自己。
    if (!/SLOTS = 9/.test(ljs)) {
      fails.push("每组不是 9 格（SLOTS = 9）：九宫格排品就是 3×3");
    }
    if (!/\(g - 1\) \* SLOTS \+ s/.test(liveFn("cellHtml"))) {
      fails.push("格号不是「跨组连续」：第 2 组第 1 格必须算 10 号（cellHtml 里要写 (g - 1) * SLOTS + s）");
    }
    if (!/function dupCounts\(\)/.test(ljs) || !/for \(var i = 0; i < state\.plan\.length; i\+\+\)/.test(ljs)) {
      fails.push("重复检测必须扫**整份**排品（跨组也算重复），不能只看本组");
    }
    // ③ 落位不许整块重绘
    if (!/function paintCell\(g, s\)/.test(ljs)) {
      fails.push("没有 paintCell：落位后就只能整块重绘，会把用户正在输入的格子冲掉");
    }
    if (/function commitCell\([\s\S]{0,900}?\brender\(\)/.test(ljs)) {
      fails.push("commitCell 里调了 render()：手机上重绘一次，正在输入的格子会被冲掉、键盘也会跳");
    }
    // ④ 库里没有也照存（先排上，回头补商品）
    if (/if \(code && !productOf\(code\)\)/.test(ljs)) {
      fails.push("编号在库里不存在时不许挡着不存：电脑端的口径是「先排上、标红、回头补商品」");
    }
    if (!/function canonicalCode\(/.test(ljs)) {
      fails.push("缺 canonicalCode：手机上敲 335 必须落成 A335，跟后端/电脑端一条口径");
    }
    // 保存节流 + 自己的回包不覆盖本地
    if (!/SAVE_DELAY/.test(ljs) || !/clearTimeout\(state\.saveTimer\)/.test(ljs)) {
      fails.push("保存没做节流：手机上等于每敲一格发一次整表写库");
    }
    if (!/if \(state\.saving \|\| state\.dirty\) \{\s*\n\s*return;/.test(ljs)) {
      fails.push(
        "liveState 回包没防覆盖：自己保存的回包一到就把本地刚敲的那一格冲回旧值（要 saving/dirty 时直接 return）",
      );
    }
    // 空态指路 + 组操作都在
    // ⚠️ 钉"保存那一处"，别只查字符串：live.js 现在有两处 __opFailed（保存 / 生成），
    //    只查存在的话，把保存那处改没了照样绿（漏网过一次）。
    if (!/if \(j && j\.__opFailed\) \{\s*throw new Error/.test(ljs)) {
      fails.push(
        "保存没看 __opFailed（要 if (j && j.__opFailed) 后紧跟 throw）：只读模式下后端只回一条红 toast（不 reject），界面会一边写「已保存」一边什么都没存",
      );
    }
    if (!/加一组/.test(ljs)) {
      fails.push("空态里没写「加一组」：一片空白会让人以为页面坏了");
    }
    const acts = [
      ["addGroup", "加组"],
      ["clearGroup", "清空本组"],
      ["removeGroup", "删组"],
    ];
    for (const [fn, label] of acts) {
      if (!new RegExp("function " + fn + "\\(").test(ljs)) {
        fails.push("live.js 缺 " + fn + "()：" + label + "做不了，手机上排不完整场");
      }
    }
    // ---- 手机端出图（2026-10-17 晚；老板：为啥不提供生成本组 / 右上角配置 / 全部生成）----
    // 每个出口对应一条后端消息，少一个就是"那个按钮点了没反应"，而界面上看不出来
    for (const m of ["generateLiveGrid", "generateLiveLong"]) {
      if (!ljs.includes('"' + m + '"')) {
        fails.push("live.js 没发 " + m + "：对应的那个生成出口点了会没反应");
      }
    }
    // 2026-10-18 老板收窄：「手机上不需要支持生成全部九宫格（多张的），电脑更快；但可以暴露长图」
    // → HTML 样品那条出口从手机上去掉了。别偷偷加回来（加了就是多一颗没人用的按钮）。
    if (ljs.includes('"generateLiveHtml"')) {
      fails.push("手机端又接了 generateLiveHtml：老板说手机上只留长图（全部九宫格和 HTML 样品都回电脑上出）");
    }
    // 打字不落位：只有失焦/回车才算填完（老板："实时刷新太不稳定了"）
    // ⚠️ 必须用剥过注释的那份：文件里那句注释本身就写着 COMMIT_DELAY（栽过好几次了）
    if (/COMMIT_DELAY/.test(ljsCode0) || /addEventListener\("input"/.test(ljsCode0)) {
      fails.push("live.js 又在打字时自动落位了（COMMIT_DELAY / input 监听）：边打边改会让别格的颜色跟着变，字还可能被改掉");
    }
    // 网页版宿主没有对话框通道（chooseAction 恒 undefined）→ 不带这个标记会被当成"取消"
    if (!/skipConfirm:\s*true/.test(ljs)) {
      fails.push("生成消息没带 skipConfirm:true：网页版会把「确认输出目录」当成取消，手机上点生成像没反应");
    }
    if (!/function genStart\(kind, groups, opts\)/.test(ljs)) {
      fails.push("没有 genStart()：几个入口（每组 / 长图 / 全部九宫格）就会各拼一遍消息，改一处必漏三处");
    }
    // 进度：done / cancelled / error 三条终态里没把忙碌态收掉，按钮会永远停在「生成中」
    const st = liveFn("bindGenStatus");
    if (!st) {
      fails.push("没有 bindGenStatus()：生成时界面一片静默，手机上根本看不出它在跑");
    } else {
      if (!/API\.on\("liveGridStatus"/.test(st)) {
        fails.push("没订阅 liveGridStatus：进度和后端返回的终态都收不到");
      }
      // ⚠️ 不能写成「ph === "done" 之后 260 字内有 setGenBusy(false)」：
      //    done 后面紧挨着 error/cancelled 分支，那里也有一句 setGenBusy(false) → 漏网过一次。
      //    必须钉"就在 done 这一支的开头"。
      if (!/if \(ph === "done"\) \{\s*setGenBusy\(false\);/.test(st)) {
        fails.push("done 分支没在开头调 setGenBusy(false)：出完图按钮还写着「生成中」，再也点不动");
      }
      if (!/cancelled/.test(st)) {
        fails.push("没管 cancelled：取消/选不了目录时按钮同样会卡在「生成中」");
      }
    }
    // 编号标注：四态要一字不差地跟桌面端对齐（num/code/both/none）
    if (!/cherysis_live_label/.test(ljs) || !/localStorage/.test(ljs)) {
      fails.push("编号标注没存本机（localStorage 里的 cherysis_live_label）：每次生成都回到默认值");
    }
    for (const md of ["num", "code", "both", "none"]) {
      if (!new RegExp('"' + md + '"').test(ljs)) {
        fails.push('编号标注少了一档 "' + md + '"：四态要跟桌面端 live_grid_label 一致');
      }
    }
    // 「已生成」层 2026-10-18 撤了 → 三个只读接口前端不再调（原断言已反向，见下面 ④）。
    // token 那条还要：生成走 /api/invoke，别的 fetch（没了）……这条留给 apiUrl 自身。
    if (!/function apiUrl\(p\)/.test(ljs) || !/encodeURIComponent\(API\.token\)/.test(liveFn("apiUrl"))) {
      fails.push(
        "apiUrl() 没把 token 拼进去（切片里要看到 encodeURIComponent(API.token)）：服务端配了口令时一律 403，界面看起来只是空列表",
      );
    }
    // 第一版的"成品墙"形态不许回来：那是把**整屏**做成"生成好的图的列表"（老板否的就是这个）。
    // 但 2026-10-17 晚老板又要了「生成完能在手机上看」→ `/api/live/*` 现在**允许**出现，
    // 前提是只出现在「成品」那层（loadArts / renderArts / openArt），
    // 主渲染 render() 里一个字都不许提，否则打开这一屏又是先看到一堆图。
    // ⚠️ 先剥注释：注释里写着这些路径，按原文查会永远红（这条坑栽过好几次）。
    if (/liveView/.test(ljsCode0)) {
      fails.push("live.js 里还有第一版「成品墙」的 liveView：老板已经否掉那个形态了");
    }
    if (/\/api\/live\//.test(liveFn("render"))) {
      fails.push("render() 里在读成品文件：这一屏的主渲染必须是排品表，成品只在「成品」那层出现");
    }
    // 「星标备选」那一排 2026-10-17 晚按老板的话整块删了（「画册星标选品那个不需要显示」）。
    // 连同"点一下填到下一个空格"的 fillNext() 一起 —— 只删界面、留着那个函数 = 一段没人调的
    // 死代码，而且谁看见 fillNext 就会以为界面上还有入口。两头都钉住，别偷偷加回来。
    // ⚠️ 必须先剥掉注释再查：live.js 顶上的注释里就写着"fillNext() 一起去掉了"，
    //    不剥的话这条永远红（这个坑在别的断言上栽过好几次）。
    const ljsCode = ljs.replace(/^\s*\/\/.*$/gm, "");
    if (/liveStars|renderStars|fillNext|lv-star/.test(ljsCode)) {
      fails.push(
        "live.js 里又出现了星标备选（liveStars / renderStars / fillNext）：老板明确说手机上看这个没必要，2026-10-17 已整块删掉",
      );
    }
    // ---- 2026-10-18 老板四件事：失焦才落位 / 清空所有格子 / 「已生成」能删 / 只留长图 ----
    // ① 落位只认失焦 + 回车。列表里挂的是 focusout（capture）：
    //    没有它，手机上点空白处收键盘不会提交，**最后敲的那一格等于白敲**（老板原话：
    //    「为啥不能我失焦后再刷新，实时刷新太不稳定了」）。
    if (!/addEventListener\(\s*"focusout"/.test(ljs)) {
      fails.push("排品格子没挂 focusout：点空白收键盘时最后一格不会被提交（老板要的是失焦才落位）");
    }
    // ② 老的三出口下拉（#liveGenSheet）已撤：现在只有「每组生成这组」+「底栏生成长图」两颗。
    //    装回来 = 底栏又多一层弹层，而手机上其实只想发一张长图。
    if (/id="liveGenSheet"/.test(html) || /liveGenSheet/.test(ljsCode0)) {
      fails.push("又出现了三出口下拉（#liveGenSheet）：老板定的是「每组生成这组 + 底栏生成长图」两颗");
    }
    // ③ 清空所有格子：必须按 slot_no:0 占位**重建**，绝不能 state.plan = []
    //    （组的存在靠的就是那行占位，清成空数组＝连组一起删，跟他要的「清格子」是两回事）
    const atClear = ljs.indexOf('var cfgClear = $("liveCfgClear");');
    const clearSeg = atClear < 0 ? "" : ljs.slice(atClear, atClear + 1500);
    if (!clearSeg) {
      fails.push("没给配置弹层里的「清空所有格子」（#liveCfgClear）接 onclick：那颗按钮点了没反应");
    } else if (!/group_no: nos\[i\], slot_no: 0, code: ""/.test(clearSeg)) {
      fails.push(
        "清空所有格子没按 slot_no:0 占位重建：整组会被一起删掉（组的存在就靠那一行占位）",
      );
    }
    if (/state\.plan = \[\];/.test(ljsCode0)) {
      fails.push("又出现了 state.plan = []：那是**连组一起删**，不是清空格子");
    }
    // ④ 「已生成」层 2026-10-18 整块撤了（老板：入口不需要）→ 成品那套函数不许回来：
    //    列表/删除走的是 /api/live/list|delete，回来了就等于入口又回来了。
    if (/api\/live\/list|api\/live\/thumb|api\/live\/file/.test(ljsCode0)) {
      fails.push("live.js 又在调 /api/live/list|thumb|file：「已生成」层撤了，这些只剩后端留着，前端不该再调");
    }
    if (/function (loadArts|renderArts|deleteArt|openArt|openArts)\(/.test(ljsCode0)) {
      fails.push("成品列表那套函数（loadArts/renderArts/deleteArt/openArt/openArts）又回来了：入口已按老板的话撤掉");
    }
    // 大图弹层必须是「能被 showInline 打开」的：
    // ⚠️⚠️ 2026-10-18 血教训——弹层原来嵌在 hidden 的 #liveArts 里，fixed 也渲染不出来，
    //      生成完"弹图"弹了个寂寞，老板只能去点「已生成」。所以这里钉两件事：
    //      showInline 里要有 view.hidden = false（忘了打开＝什么都不弹）；
    //      index.html 里 liveArtView 不能嵌在别的容器层里（已随 #liveArts 一起治了）。
    const showFn = liveFn("showInline");
    // ---- 2026-10-18 下午：生成完**直接显示**，手机不再让电脑目录落文件 ----
    // 老板原话：「和进货单那样子，就是生成直接出来显示嘛，为什么写的电脑上的目录里呢？我不想这样」
    // ① 发消息必须带 inline:true（少了它后端就退回"写电脑目录 + 手机去列目录"那套）
    if (!/inline:\s*true/.test(liveFn("genStart"))) {
      fails.push("genStart 没带 inline:true：手机上生成又会写进电脑那个目录，出完还得自己去清");
    }
    // ② 结果直接推到这台手机 → 必须订阅并当场显示
    if (!/API\.on\("liveInlineImage"/.test(ljs)) {
      fails.push('没订阅 liveInlineImage：图推回来了却没人接，表现是"生成好了但什么都没有"');
    }
    if (!showFn) {
      fails.push("没有 showInline()：生成结果没地方显示");
    } else {
      if (!/atob\(/.test(liveFn("blobUrlOf")) || !/createObjectURL/.test(liveFn("blobUrlOf"))) {
        fails.push("blobUrlOf 没把 base64 解成 Blob（atob + createObjectURL）：大图只能当字符串，显示不出来");
      }
      if (!/blobUrlOf\(/.test(showFn)) {
        fails.push("showInline 没走 blobUrlOf()：base64 没解成可显示的地址");
      }
      if (!/liveArtView/.test(showFn) || !/\$\(\s*"liveArtImg"\s*\)/.test(showFn)) {
        fails.push("showInline 没复用大图弹层（#liveArtView / #liveArtImg）：点完什么都不弹");
      }
      // ⭐ 弹层必须真的被打开：嵌在 hidden 父层里那次的教训 —— 字符都在、图就是看不见
      if (!/view\.hidden\s*=\s*false/.test(showFn)) {
        fails.push("showInline 没把弹层打开（view.hidden = false）：图塞进去了但永远看不见");
      }
    }
    // ③ done 分支：inline 时只收忙碌态（列表已经没了，没有"去刷列表"这回事了）
    if (!/if \(m\.inline\) \{/.test(ljs)) {
      fails.push("done 分支没分 inline：手机上出完会走「电脑生成」那套收尾（早没列表可刷了）");
    }
    // 跳过没图的组时要告诉用户跳了几组，不然"生成了 1 张"会让人以为丢了一组
    if (!/m\.skipped/.test(ljs)) {
      fails.push("没把「跳过了几组没图」显示出来：数字对不上时他只会觉得少生成了");
    }
    // ---- 2026-10-18 晚：老板「每修改一个编号 感觉全刷新」----
    // 三个"重画"入口都得看住。原来只有 commitCell 里那条（上面 ③），可真正把正在编辑的
    // 那一格连人带键盘一起换掉的是 applyLiveState 的 render()：自己那次 saveLivePlan
    // 的回包一到就整块 innerHTML 重画一遍。
    const applyFn = liveFn("applyLiveState");
    if (!applyFn) {
      fails.push("没有 applyLiveState()：后端推来的排品没地方落地");
    } else if (!/editingCell\(\)/.test(applyFn) || !/repaintAll\(\)/.test(applyFn)) {
      fails.push(
        "applyLiveState 不再判「有格子在编辑」：后端回一条 liveState 就整块 render()，" +
          "正在敲的那一格连字带键盘一起被换掉（老板：「每修改一个编号 感觉全刷新」）",
      );
    }
    // ⚠️ 这两条必须**按函数体切片**查：`state.savedEcho` / `blurIfKeyboardGone(` 在
    //    doSave 和函数定义里各有一处 —— 只查"整份文件里有没有"，把监听里那段吃掉逻辑
    //    删干净照样绿（漏网过一次，单条复验才抓出来）。
    const bindSeg = liveFn("bind");
    if (!bindSeg || !/state\.savedEcho/.test(bindSeg) || !/savedEcho\s*=\s*false/.test(bindSeg)) {
      fails.push(
        "自己保存的回包没被吃掉（bind 里那条 liveState 监听要判 state.savedEcho）：每改一格紧接着来一条回包触发整块 render()，看着像整页刷新",
      );
    }
    const commitSeg = liveFn("commitCell");
    // ⚠️ 要**数条数**：commitCell 里两处都会调（「值没变」提前返回那条、落位那条）。
    //    只判"有没有"，删掉落位那条照样绿 → 改了编号反而收不了键盘（单条复验时漏网过）。
    const kbCalls = commitSeg ? (commitSeg.match(/blurIfKeyboardGone\(inp\)/g) || []).length : 0;
    if (kbCalls < 2) {
      fails.push(
        "commitCell 里收键盘的调用少于 2 处（现在 " +
          kbCalls +
          " 处）：落位那条也要调 blurIfKeyboardGone(inp)，" +
          "否则改完编号光标留在格子里、键盘赖着不走，整屏被顶上去又掉下来，看着就是「全刷新」",
      );
    }
    if (!/next\.focus\(\)/.test(ljs)) {
      fails.push("回车不再跳下一格：手机上填完一格还得自己去点下一格（跟电脑端不一致）");
    }

    // 反向：app.js 里不许出现这一屏的 id（堆回去就白分了）
    const lLeak = [...new Set([...js.matchAll(/\$\("(live[A-Za-z0-9_-]*|tabLive)"\)/g)].map((m) => m[1]))];
    if (lLeak.length) {
      fails.push(
        `app.js 里出现了直播排品的 id（${lLeak.join(" / ")}）：它是**独立功能文件**，逻辑该待在 live.js 里`,
      );
    }
  }

  // ---------- ⑥b 点单排款（liveorder.js / liveorder.css，2026-11-16）----------
  // 直播屏里的第二个视图：输编号加单（先填先排）；重复/库里没有都提示、不加入；
  // 点卡片置灰（**可反悔**）；✕ 移出；清空要点两次。
  {
    const loPath = path.join(mobileDir, "liveorder.js");
    const locssPath = path.join(mobileDir, "liveorder.css");
    const lo = fs.existsSync(loPath) ? fs.readFileSync(loPath, "utf8") : "";
    const locss = fs.existsSync(locssPath) ? fs.readFileSync(locssPath, "utf8") : "";
    if (!lo) {
      fails.push("找不到 liveorder.js：点单排款的逻辑文件不在（改名/挪走了？这条闸门就失效了，请同步更新本脚本）");
    }
    if (!html.includes('href="/liveorder.css"') || !html.includes('src="/liveorder.js"')) {
      fails.push("index.html 没引入 liveorder.css / liveorder.js：点单排款整块不会跑，而页面看上去完全正常");
    }
    for (const id of [
      "loSeg",
      "loSegPlan",
      "loSegOrder",
      "loView",
      "loInput",
      "loAddBtn",
      "loMeta",
      "loList",
      "loCfg",
      "loCfgClear",
    ]) {
      if (!new RegExp('id="' + id + '"').test(html)) {
        fails.push(`点单排款的骨架缺 #${id}：那一块点了没反应`);
      }
    }
    if (lo) {
      // 编号归一必须有（口径同 pricing.ts；前端先拦一道，后端还会再拦）
      if (!/function canonicalCode\(/.test(lo)) {
        fails.push("liveorder.js 没有 canonicalCode()：输 351 不会变成 A351，加进去的是个无效编号");
      }
      if (!/padStart\(3, "0"\)/.test(lo)) {
        fails.push("liveorder.js 的 canonicalCode() 丢了补零：输 58 会变 A58 而不是 A058");
      }
      // 四条写消息一个都不能少（少一条就有一个动作点了没反应）
      // ⚠️ 加单现在走**批量**那条（空格连输多个编号），addLiveOrder 单条只剩旧页面兜底
      for (const m of ["addLiveOrders", "setLiveOrderDone", "delLiveOrder", "clearLiveOrders"]) {
        if (!new RegExp('"' + m + '"').test(lo)) {
          fails.push("liveorder.js 没发 " + m + "：对应那颗按钮/那一下点击没反应");
        }
      }
      // 空格连输（2026-11-16 下午老板：「以空格为标记，如 351 353  354 允许多个空格」）
      // ⚠️ 必须按空白拆（\s 含全角空格/Tab），只按半角空格拆的话手机输入法吐的全角空格就白拆了
      if (!/split\(\/\\s\+\//.test(lo)) {
        fails.push("输入框没按空白拆分：连输「351 353  354」会被当成一个编号");
      }
      if (!/API\.on\("liveOrderBulkResult"/.test(lo)) {
        fails.push("没订阅 liveOrderBulkResult：连输多个编号时加没加上、哪个失败了全都不知道");
      }
      // 置灰的品又被点 → 后端回 activated，手机要说「重新开始」（别只说"已加"）
      if (!/m\.activated/.test(lo)) {
        fails.push("批量回执里的 activated 没处理：重新点已置灰的品，手机上不会说「重新开始」");
      }
      // ⚠️⚠️ 2026-11-16 第一版把这一行写反了：`orderView.hidden = !plan`（跟着上面三行抄齐了）。
      //    表现极隐蔽 —— 点页签会变绿、但输入框永远 display:none，老板当场报
      //    「有点单排款，但是没输入点单的键入」。排品那边三个是 !plan，点单这个是 plan（反的）。
      if (!/orderView\.hidden\s*=\s*plan\b/.test(lo)) {
        fails.push(
          "setView 里点单视图的显隐写反了：orderView.hidden 必须是 = plan（排品时才藏）；" +
            "写成 !plan 页签会变绿但输入框永远不出现",
        );
      }
      // 结果回包必须接（重复/库里没有的提示全靠它）
      if (!/API\.on\("liveOrderResult"/.test(lo)) {
        fails.push("没订阅 liveOrderResult：重复/库里没有的提示全没了（加了没加上也不知道）");
      }
      // 新单子搭 liveState 广播（全设备同步）
      if (!/API\.on\("liveState"/.test(lo)) {
        fails.push("没订阅 liveState：另一台设备加的单子这边看不到（点单是存库同步的）");
      }
      // ⚠️ 红线：卡片列表**不许整块 innerHTML 重画**（所有封面重新请求 = 整列闪，直播屏栽过）
      if (/list\.innerHTML\s*=|innerHTML\s*=\s*""\s*;[\s\S]{0,80}?cardHtml/.test(lo)) {
        fails.push("liveorder.js 在整块重画卡片列表：所有封面会重新请求、整列闪（要 reconcile 式更新）");
      }
    }
    if (locss) {
      // 切页签时藏不住的三处：都自己写了 display，[hidden] 必须显式补（.grid/.pager 栽过两回）
      if (!/\.lv-groups\[hidden\]\s*\{[^}]*display:\s*none/.test(locss)) {
        fails.push("liveorder.css 缺 .lv-groups[hidden]{display:none}：切到点单时排品组还糊在下面");
      }
      if (!/\.lv-fab\[hidden\]\s*\{[^}]*display:\s*none/.test(locss)) {
        fails.push("liveorder.css 缺 .lv-fab[hidden]{display:none}：切到点单时「加一组」圆钮还浮着");
      }
      // 2026-12-03：编号怎么标只在排品表出现，点单排款必须藏掉（setView + CSS 两头钉）
      if (!/labelBox\.hidden\s*=\s*!plan/.test(lo)) {
        fails.push("setView 没藏 #liveLabelBox：切到点单排款时「编号怎么标」还露在上面");
      }
      if (!/\.lv-labelbox\[hidden\]\s*\{[^}]*display:\s*none/.test(locss)) {
        fails.push("liveorder.css 缺 .lv-labelbox[hidden]{display:none}：点单视图藏不住编号怎么标");
      }
      // 2026-11-17：清空入口从列表尾巴撤到顶栏 ⚙——尾巴按钮必须不在，分发必须在
      if (/loClearBtn/.test(html)) {
        fails.push("index.html 还有 #loClearBtn：清空入口已在顶栏 ⚙（点单视图），列表尾巴的按钮要撤掉");
      }
      if (/\.lo-clear/.test(locss)) {
        fails.push("liveorder.css 还有 .lo-clear 样式：按钮已撤，死样式要清掉");
      }
      if (!/planCfg/.test(lo) || !/state\.view === "order"/.test(lo)) {
        fails.push("liveorder.js 没有把 ⚙ 按视图分发：点单视图点 ⚙ 该开设置子页面 #loCfg，排品表照旧弹设置");
      }
      // 2026-11-17 晚老板：⚙ 在点单视图要弹**子页面**（像排品表那样），清空他自己点
      if (!/function openCfg\(/.test(lo) || !/loCfgClear/.test(lo)) {
        fails.push("liveorder.js 缺设置子页面（openCfg/#loCfgClear）：点单视图的 ⚙ 没有子页面，以后加功能没地方放");
      }
      // 2026-12-03 老板：点单设置也改成右上角下拉菜单（跟排品表 #liveMenu 同款），不再是底部弹层
      if (!/id="loCfg" class="lv-menu"/.test(html)) {
        fails.push("#loCfg 不是 .lv-menu 右上角下拉：老板 12-03 要点单设置也跟排品表一样从 ⚙ 下方弹出");
      }
      if (/id="loCfg" class="lv-sheetbg"/.test(html)) {
        fails.push("#loCfg 又变回底部弹层 .lv-sheetbg：12-03 已改右上角下拉");
      }
      if (!/planMenu\.hidden\s*=\s*true/.test(lo)) {
        fails.push("openCfg 没互斥收起排品表菜单：同一个 ⚙ 切到点单视图会同时冒出两个菜单");
      }
      if (!/closest\("#loCfg"\)/.test(lo)) {
        fails.push("点单设置菜单没有「点外面收起」：改成下拉后没有灰蒙层，点别处不会关");
      }
      if (!/clearLiveOrders/.test(lo) || !/window\.confirm/.test(lo)) {
        fails.push("liveorder.js 的清空没有一次确认弹窗：要跟排品表「清空所有格子」同款（点一下→弹窗确认→才清）");
      }
      // 「好了」按钮撤了（老板：好奇怪）：两颗都要不在，关=点弹层外面
      if (/liveCfgClose|loCfgClose/.test(html)) {
        fails.push("设置弹层还有「好了」按钮（liveCfgClose/loCfgClose）：老板 11-17 晚撤了，点弹层外面灰蒙层就关");
      }
      if (!/\.lo-addbar input\s*\{[\s\S]{0,200}?font-size:\s*16px/.test(locss)) {
        fails.push(".lo-addbar input 字号不是 16px：iOS 上聚焦输入框会**整页放大**");
      }
      // ⚠️ 2026-11-16 下午老板：「不能随着我列表越来越长就顶到上面去了」
      //    输入行必须**固定**（跟排品 .lv-addbar 同一位置），挂进列表就是会被越挤越远。
      if (!/\.lo-addbar\s*\{[\s\S]{0,300}?position:\s*fixed/.test(locss)) {
        fails.push(".lo-addbar 没固定在底部：点单加到十几条时输入框会被顶出屏幕（老板 11-16 明确抱怨过）");
      }
      if (!/\.lo-qty\s*\{/.test(locss)) {
        fails.push("缺 .lo-qty 样式：累计次数（×N）没法显示在卡片边上");
      }
      if (!/function qtyHtml\(/.test(lo)) {
        fails.push("liveorder.js 没有 qtyHtml()：同一编号点第二次的 ×N 不显示，看不出急迫性");
      }
    }
  }
  if (!lcss) {
    fails.push("找不到 live.css：排品表的样式不在（这条闸门也就失效了，请同步更新本脚本）");
  } else {
    // 三条 CSS 各对应一个看得见的故障
    if (!/grid-template-columns:\s*repeat\(3,\s*1fr\)/.test(lcss)) {
      fails.push("排品格子不是 3 列（grid-template-columns: repeat(3, 1fr)）：九宫格排品就是 3×3");
    }
    if (!/\.lv-sheetbg\[hidden\][\s\S]{0,40}display:\s*none/.test(lcss)) {
      fails.push(".lv-sheetbg[hidden]{display:none} 不见了：弹层自己写了 display:flex，会一直糊在屏幕上");
    }
    if (!/\.lv-inp\s*\{[\s\S]{0,200}?font-size:\s*16px/.test(lcss)) {
      fails.push(".lv-inp 字号不是 16px：iOS 上聚焦小于 16px 的输入框会**整页放大**");
    }
    if (!/\.lv-fab[\s\S]{0,320}?bottom:\s*calc\(var\(--tabbar\)/.test(lcss)) {
      fails.push("「＋ 加一组」圆钮没浮在底部 tab 栏上方（bottom 要读 --tabbar）：会被 tab 栏压住半截");
    }
    // 出图那几层（2026-10-17 晚加）：[hidden] 少一个，弹层就会一直盖在屏幕上
    // （.lv-artsbg 2026-10-18 随「已生成」层一起删了 —— 回来了就是有人把入口又堆了回去）
    if (/\.lv-artsbg/.test(lcss)) {
      fails.push(".lv-artsbg 的样式又回来了：「已生成」层已按老板的话整个撤掉");
    }
    if (!/\.lv-artview\[hidden\][\s\S]{0,40}display:\s*none/.test(lcss)) {
      fails.push(".lv-artview[hidden]{display:none} 不见了：大图会永远糊在上面，关不掉");
    }
    if (!/\.lv-arttip\s*\{/.test(lcss)) {
      fails.push(".lv-arttip 不见了：弹层上没写「长按图片」的提示，他不知道怎么存进相册");
    }
    if (!/\.lv-fab\s*\{[\s\S]{0,220}?display:\s*flex/.test(lcss)) {
      fails.push(".lv-fab 不是 flex 居中：圆圈里的 + 号会贴左上角");
    }
    if (!/\.lv-seg\s*\{[\s\S]{0,200}?display:\s*flex/.test(lcss)) {
      fails.push(".lv-seg 不是 flex：编号四态会竖着堆成四行，弹层一下占掉半屏");
    }
    // 「生成这组」老板 2026-10-18 挑的 B 档：纯绿实心 + 白字（原来是白底绿描边）
    const genCss = /\.lv-ghead\s+\.lv-gen\s*\{[\s\S]{0,400}?\}/.exec(lcss);
    if (!genCss) {
      fails.push(".lv-ghead .lv-gen 那条规则不见了：「生成这组」会退回全局按钮样式（44px 高、组头被撑破）");
    } else {
      if (!/background:\s*var\(--brand\)/.test(genCss[0])) {
        fails.push("「生成这组」不是纯绿实心（background 要 var(--brand)）：老板挑的是 B 档");
      }
      if (!/color:\s*#fff/.test(genCss[0])) {
        fails.push("「生成这组」绿底上没写白字（color: #fff）：绿底绿字看不清");
      }
    }
  }
}

// ===== 补货跟踪（restock.js，2026-10-18）=====
// 钉的都是"改起来很容易、坏了却只有用起来才发现"的口径：
//   ① 骨架与接线：页签 / 面板 / 两屏注册 / 脚本引入（少一样 = 点了没反应或切过去空白）
//   ② 编号归一：`058` → `A058`（老板明确要的），且**汉字孤品原样留**
//   ③ 三档时间状态：>今天=等 / =今天=**该确认（橙）** / <今天=该催（红）—— 顺序错了橙色就永远不出现
//   ④ 改期**只发改期**（不许顺手把 status 也发过去，否则"点了到了"那个入口会把状态改回来）
//   ⑤ 删除必须**二次确认**且走**软删除**（老板："你不能够自己直接删"）
//   ⑥ 搜索：单号和编号**都认**，结果**只显示匹配的行**
//   ⑦ 打字时**不许重画搜索框**（换了 DOM = 光标丢、中文输入被打断）
//   ⑧ CSS：[hidden] 要显式 display:none、输入框字号 ≥16px（iOS 会整页放大）
const rjsPath = path.join(mobileDir, "restock.js");
const rjs = fs.existsSync(rjsPath) ? fs.readFileSync(rjsPath, "utf8") : "";
const rcssPath = path.join(mobileDir, "restock.css");
const rcss = fs.existsSync(rcssPath) ? fs.readFileSync(rcssPath, "utf8") : "";
/** restock.js 的按函数切片（同 liveFn：外层 fnBody 只认 app.js） */
const rsFn = (name) => {
  const i = rjs.indexOf("function " + name + "(");
  if (i < 0) {
    return "";
  }
  const open = rjs.indexOf("{", i);
  let depth = 0;
  for (let j = open; j < rjs.length; j++) {
    if (rjs[j] === "{") {
      depth++;
    } else if (rjs[j] === "}") {
      depth--;
      if (depth === 0) {
        return rjs.slice(i, j + 1);
      }
    }
  }
  return "";
};
{
  if (!rjs) {
    fails.push("src/webview/mobile/restock.js 不见了：补货跟踪整块功能没了");
  } else {
    // ① 骨架与接线
    for (const id of ["purchTabOrder", "purchTabRestock", "purchPaneOrder", "purchPaneRestock", "restockRoot"]) {
      if (!html.includes(`id="${id}"`)) {
        fails.push(`index.html 里没有 id="${id}"：补货跟踪的页签/面板骨架不在，切过去一片空白`);
      }
    }
    if (!html.includes('src="/restock.js"')) {
      fails.push('index.html 没有引入 /restock.js：页签点了不会切，整块功能等于没装');
    }
    if (!/registerScreen\(\s*"screen-purchase"/.test(rjs)) {
      fails.push("restock.js 没登记 screen-purchase 属于哪一格 tab：在补货跟踪里底部高亮会掉回「商品」");
    }
    if (!/invoke\(\s*"restockList"/.test(rjs)) {
      fails.push('restock.js 没有调 restockList：进来永远是空列表');
    }
    // ⚠️ restockList 是**纯读**，绝不能进 WRITE_ACTIONS（进了之后只读模式/排队会把它当成写）
    const shopIdx = fs.readFileSync(path.join(root, "src", "tools", "shopTool", "index.ts"), "utf8");
    const waMatch = /const WRITE_ACTIONS = new Set\(\[([\s\S]*?)\]\);/.exec(shopIdx);
    const waBody = waMatch ? waMatch[1] : "";
    if (!/"restockAdd"/.test(waBody) || !/"restockUpdate"/.test(waBody) || !/"restockDelete"/.test(waBody)) {
      fails.push("WRITE_ACTIONS 里缺 restockAdd / restockUpdate / restockDelete：只读模式拦不住，共享盘上会抢锁");
    }
    if (/"restockList"/.test(waBody)) {
      fails.push("restockList 被塞进了 WRITE_ACTIONS：它是纯读，进了写清单会被排队/被只读模式误拦");
    }
    // ⚠️ 上面这几条都是拿正则切 WRITE_ACTIONS 的**整段文本**（含注释）来判的 ——
    //    所以注释里也不能出现这些词（我自己踩过：写了句"跟 getLiveState 一个道理"，
    //    结果 check-server-units 那条"读的别进写清单"当场红）。这里显式钉一下，
    //    免得下一个人又在注释里写一遍。下面按行切、只认**引号里的字符串项**。
    const waItems = waBody
      .split(/\r?\n/)
      .map((l) => l.replace(/\/\/.*$/, "").trim())
      .filter((l) => l.startsWith('"'));
    if (!waItems.includes('"restockAdd",') || !waItems.includes('"restockUpdate",') || !waItems.includes('"restockDelete",')) {
      fails.push("WRITE_ACTIONS 里 restockAdd / restockUpdate / restockDelete 没排成独立的字符串项（别写进注释里）");
    }

    // ② 编号归一：058 → A058，汉字原样
    const canon = rsFn("canonicalCode");
    if (!canon) {
      fails.push("restock.js 没有 canonicalCode()：输入 058 不会变成 A058");
    } else {
      if (!/head === "A" && digits\.length < 3/.test(canon)) {
        fails.push("canonicalCode() 里 A 段补零到 3 位那段不见了：输入 58 会变成 A58 而不是 A058");
      }
      if (!/\^\(\[A-Z\]\*\)\(\\d\+\)\$/.test(canon)) {
        fails.push("canonicalCode() 不再按「字母段+数字段」拆：A058 这种会归一失败，汉字孤品也会被当成编号");
      }
    }

    // ③ 三档时间状态：顺序错了"该确认（橙）"就永远不会出现
    //    ⚠️ 这里钉的是**分支结构**（over>0 → late / over===0 → today / 否则 wait），
    //    别钉变量名（第一版叫 d、现在叫 over，钉名字的断言只会逼着人不敢改名）。
    const ts = rsFn("timeState");
    if (!ts) {
      fails.push("restock.js 没有 timeState()：三档颜色（灰/橙/红）没有唯一算法");
    } else {
      if (!/over\s*>\s*0[\s\S]{0,40}return "late"/.test(ts)) {
        fails.push('timeState() 里没有「逾期 → late（该催/红）」这一档：过了约定日的不会变红');
      }
      if (!/over\s*===\s*0[\s\S]{0,40}return "today"/.test(ts)) {
        fails.push('timeState() 里没有「今天 → today（该确认/橙）」这一档：当天该确认的那批永远看不到');
      }
      if (!/return "wait"/.test(ts)) {
        fails.push("timeState() 里「约定日还没到 → wait」那一档不见了");
      }
    }
    // 橙色（该确认）必须有样式，否则"当天该确认"跟"还等着"长得一样
    if (!/\.rs-p-today\s*\{[\s\S]{0,120}?color:\s*#c1740f/.test(rcss)) {
      fails.push(".rs-p-today 没有橙色：①当天该确认的那批跟还等着分不出来（老板专门要的橙色）");
    }

    // ④ 改期只发改期：不许把 status 一起发（发了会把"已经到了"改回"还在等"）
    const askDue = rsFn("askDue");
    if (!askDue) {
      fails.push("restock.js 没有 askDue()：改期入口不在");
    } else if (/status/.test(askDue)) {
      fails.push("askDue() 里出现了 status：改期会把状态一起写回去（点完「到了」再改期就会退回还在等）");
    }

    // ⑤ 删除必须二次确认 + 软删除
    // ⚠️⚠️ 这里**必须按动作切片**（`act === "del"` 那一支），不能只查 actOn 整个函数体：
    //    actOn 里"关了"那一支也有 window.confirm，同名字符串出现两次 →
    //    "整函数里有没有 confirm" 永远绿（这条第一版就是这么漏的，变异 rs-del-confirm 抓出来的）。
    const actOn = rsFn("actOn");
    if (!actOn) {
      fails.push("restock.js 没有 actOn()：行上的到了/关了/删除四颗按钮没地方去");
    } else {
      // 从 `act === "del"` 到那个 if 块结束（这一支是函数里最后一支，后面紧跟函数收尾的 `}`）
      const delBranch = /act === "del"[\s\S]*$/.exec(actOn);
      if (!delBranch) {
        fails.push('actOn() 里没有 act === "del" 这一支：卡片上的「删除」点了没反应');
      } else {
        if (!/window\.confirm\(/.test(delBranch[0])) {
          fails.push("删除那一支里没有 confirm：删一条不打招呼就没了（老板明确要求二次确认）");
        }
        if (!/restockDelete/.test(delBranch[0])) {
          fails.push("删除那一支里没有调 restockDelete");
        }
      }
    }
    // ⭐ 动作按钮的顺序是老板定的（2026-10-18 晚五轮）：「到了 / 改期 / **编辑（第3）** / **删除（最右）**」。
    //    走过一圈：四轮他先要"等货行去掉删除"，五轮又改成"把关了换成删除、放最右，编辑放第三" ——
    //    以**五轮**为准。「关了」close 按钮已撤，别加回来。
    const cardFn2 = rsFn("cardHtml").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    if (/data-act="close"/.test(cardFn2)) {
      fails.push('cardHtml 里又出现 data-act="close"（关了）：老板已把它换成「删除」，别加回来');
    }
    {
      const iEdit = cardFn2.indexOf('data-act="edit"');
      const iDel = cardFn2.indexOf('data-act="del"');
      if (iEdit < 0 || iDel < 0) {
        fails.push("cardHtml 里缺「编辑」或「删除」按钮");
      } else if (iEdit > iDel) {
        fails.push("「编辑」排在「删除」后面了：老板要求编辑第 3、「删除」固定最右");
      }
    }
    // 「删除」必须**每种状态都有**（五轮改回来）：它不再是等货行的例外。
    // ⚠️ 这条以前是反的（要求包在 status !== "wait" 里），四轮拍的、五轮推翻 —— 别照着旧记忆改回去。
    if (/status !== "wait"[\s\S]{0,220}data-act="del"/.test(cardFn2)) {
      fails.push("「删除」又被包进 status !== \"wait\" 里了：五轮老板要求每种状态都有删除");
    }
    // 后端必须是软删除：DELETE FROM restock_track 这句一出现就是"真删了，捞不回来"
    const dbSrc = fs.readFileSync(path.join(root, "src", "tools", "shopTool", "db.ts"), "utf8");
    if (/DELETE FROM restock_track/.test(dbSrc)) {
      fails.push("db.ts 里出现了 DELETE FROM restock_track：补货跟踪是**软删除**，真删了就捞不回来");
    }
    if (!/UPDATE restock_track SET deleted = 1/.test(dbSrc)) {
      fails.push("db.ts 里的软删除语句（UPDATE restock_track SET deleted = 1）不见了");
    }

    // ⚠️「今天该确认」必须**单独成一组**：顶部四个数里有它一格，列表里要是没有对应的组，
    //    那几条今天就彻底看不见了（第一版就是这样漏的：数字亮着 1，往下翻找不到是哪个单）。
    const resAll = rsFn("resultsHtml");
    if (!resAll || !/groupHtml\(\s*"today"/.test(resAll)) {
      fails.push('resultsHtml() 里没有 groupHtml("today")：「今天该确认」那几条只在顶部数字里出现，列表里翻不到');
    }
    if (!/fold:\s*\{[^}]*today:\s*false/.test(rjs)) {
      fails.push("state.fold 里没有 today: false：该确认那一组会默认折起来（undefined 看着像折了）");
    }
    // 日期方向：timeState 必须用 `dayDiff(约定日, 今天)`（= 今天 - 约定日），反了就会把
    // "还没到"全算成逾期、把"逾期三天"算成还等着 —— 四个数一起错位（第一版就是这个 bug）。
    // ⚠️ 只查"有没有 dayDiff(...todayStr()...)"不够：前面加个负号、或者把两个参数对调，
    //    那个正则照样命中（变异 rs-daydiff-dir 抓出来的）。这里钉**参数次序**：
    //    第一个参数必须是 due，第二个必须是今天。
    if (ts && !/dayDiff\(\s*(String\(\s*r\.due\s*(?:\|\|\s*""\s*)?\)|r\.due)\s*,\s*todayStr\(\)\s*\)/.test(ts)) {
      fails.push("timeState() 的 dayDiff 参数顺序不对（必须是 dayDiff(约定日, 今天)）：三档状态会整体反掉");
    }
    // ⚠️ 还得分两头堵：子串命中不代表**方向**对 —— `-dayDiff(a, b)` 里那个子串照样在（变异 rs-daydiff-dir
    //    就是这么漏过去的）。所以：dayDiff 前面**不许有负号**，且下一档分支必须是 `over > 0 → late`。
    if (ts && /-\s*dayDiff\(/.test(ts)) {
      fails.push("timeState() 里 dayDiff 前面加了负号：方向又反了（今天-约定日 的正数才是逾期）");
    }

    // ⑥ 搜索：单号和编号都认 + 只显示匹配的行
    const hit = rsFn("hitRow");
    if (!hit) {
      fails.push("restock.js 没有 hitRow()：搜索框不打字就筛不出东西");
    } else {
      if (!/r\.waybill/i.test(hit)) {
        fails.push("hitRow() 不看单号：搜单号搜不出来（老板要的就是拖哪个单号都能搜）");
      }
    // ⚠️ hitRow 里 canonicalCode 出现两次（`canonicalCode(q)` 算要搜的、`canonicalCode(seg)` 算行里的）——
    //    只查"函数体里有没有 canonicalCode"永远绿（变异 rs-hit-canon 抓出来的）。这里**数条数**。
    const hitCanon = (hit.match(/canonicalCode\(/g) || []).length;
    if (hitCanon < 2) {
      fails.push("hitRow() 里 canonicalCode 出现不到 2 次：搜 035 找不到 A035（按段归一那一步丢了）");
    }
    }
    const resHtml = rsFn("resultsHtml");
    if (!resHtml || !/filter\(/.test(resHtml)) {
      fails.push("resultsHtml() 搜索时没有 filter：搜到的结果会把不匹配的行也一起列出来");
    }

    // ⑦ 打字时不许重画搜索框本身（换了 DOM = 光标丢、中文输入被打断）
    const onlyRes = rsFn("renderResultsOnly");
    if (!onlyRes) {
      fails.push("restock.js 没有 renderResultsOnly()：搜索时会整屏重画");
    } else if (!/\.rs-results/.test(onlyRes)) {
      fails.push("renderResultsOnly() 没有只换 .rs-results：整屏重画会把搜索框换掉，光标和中文输入都会断");
    }
    // 搜索框的 oninput 必须走 renderResultsOnly（调 render() 就是整屏重画）
    const searchHandler = /search\.oninput = function[\s\S]{0,200}?\};/.exec(rjs);
    if (!searchHandler) {
      fails.push("restock.js 里没找到搜索框的 oninput 处理：边打边筛没了");
    } else if (/render\(\)/.test(searchHandler[0])) {
      fails.push("搜索框的 oninput 里调了 render()：每敲一个字整屏重画，光标会丢、中文输入被打断");
    }

    // ⑧ CSS 三条（每条对应一个看得见的故障）
    if (!/\.p-tab-badge\[hidden\][\s\S]{0,40}display:\s*none/.test(rcss)) {
      fails.push(".p-tab-badge[hidden]{display:none} 不见了：红点自己写了 display:inline-block，没有这一条就永远藏着不消失");
    }
    if (!/\.p-pane\[hidden\][\s\S]{0,40}display:\s*none/.test(rcss)) {
      fails.push(".p-pane[hidden]{display:none} 不见了：两块面板会同时显示（进货单和补货跟踪叠在一起）");
    }
    if (!/\.rs-mask\[hidden\][\s\S]{0,40}display:\s*none/.test(rcss)) {
      fails.push(".rs-mask[hidden]{display:none} 不见了：记一条的弹层会一直糊在屏幕上，关不掉");
    }
    // 输入框字号 ≥16px：iOS 上聚焦小于 16px 会整页放大
    // ⚠️ 窗口 500：规则里加过 max-width/appearance/box-sizing（2026-10-19 日期框戳出屏幕）
    //    之后这条规则超过 300 字符，300 的窗口会整条匹配不上 → 假红。
    const rsInputs = rcss.match(/\.(rs-search|rs-dateinput)\s*\{[\s\S]{0,500}?\}/g) || [];
    const sizeOk = rsInputs.filter((r) => /font-size:\s*1[6-9]px/.test(r) || /font-size:\s*2\dpx/.test(r));
    if (sizeOk.length < 2) {
      fails.push("补货跟踪的输入框（.rs-search / .rs-dateinput）字号不是 ≥16px：iOS 聚焦时会整页放大");
    }
    // 三档颜色的语义别被糊掉：该催必须红、还等着必须灰
    if (!/\.rs-p-late\s*\{[\s\S]{0,120}?color:\s*var\(--danger\)/.test(rcss)) {
      fails.push(".rs-p-late 不是红的（var(--danger)）：逾期该催的那批跟普通行分不出来");
    }

    // ===== ⑨ 界面返工五项（老板 2026-10-18 真机试完提的）=====
    // 起因原话：「两个 Tab 页好像 UI 有问题，选中下面绿色然后上面都是白色」/「搜索按钮点了会没反应，
    // 我也不知道点哪里…还会不小心放大」/「结束它的按钮图标长得好丑」/「不支持修改吧，打错了后面我还要改」/
    // 「已结束那个清空按钮的位置也太丑了，为什么不能在右上角」
    //
    // (a) 页签选中态：乙档绿胶囊 —— `.p-tab.on` 必须实心品牌绿 + 白字。
    //     原先只有一条细下划线（"上面全白"），他根本看不出选中在哪一格。
    if (!/\.p-tab\.on\s*\{[\s\S]{0,200}?background:\s*var\(--brand\)/.test(rcss)) {
      fails.push(".p-tab.on 没有 background: var(--brand)：页签选中态只剩一条细线，老板看不出选的是哪一格");
    }
    if (!/\.p-tab\.on\s*\{[\s\S]{0,200}?color:\s*#fff/.test(rcss)) {
      fails.push(".p-tab.on 没有 color: #fff：实心绿底上写字还是深色（--brand 深色不随主题换，那样看不清）");
    }
    // (b) 搜索**常驻一整行**：不能再有"点放大镜才露"的开关（那颗按钮既难按中、又会跟旁边按钮抢点击区）
    if (/rsSearchBtn/.test(rjs) || /rsSearchBtn/.test(html)) {
      fails.push("又冒出 rsSearchBtn（放大镜开关）了：搜索框必须常驻一整行 —— 那颗按钮难点中、还会跟旁边按钮抢 44px 点击区");
    }
    if (!/id="rsSearch"/.test(rjs) || !/class="rs-searchrow"/.test(rjs)) {
      fails.push("restock.js 里没有常驻的搜索行（.rs-searchrow > input#rsSearch）：搜索入口没了");
    }
    if (/searchOpen/.test(rjs)) {
      fails.push("restock.js 里还有 state.searchOpen：搜索改成常驻了，这个开关状态不该留着（留着就会有人再把它接回去）");
    }
    // ✕ 必须挂进 .rs-searchwrap（CSS 里它是绝对定位压在输入框右边 34×34），挂错地方会掉到框下面
    const paintClear = rsFn("paintCopyClear");
    if (!paintClear || !/querySelector\(\s*"\.rs-searchwrap"\s*\)/.test(paintClear)) {
      fails.push("paintCopyClear() 没把 ✕ 挂进 .rs-searchwrap：那颗 ✕ 会掉到输入框下面、还撑出 38px 高");
    }
    // 同名选择器只许有一份（旧的"点放大镜才露"那版写在后面，会把常驻那版整个盖回去）
    const cntSel = (sel) => (rcss.match(new RegExp("^" + sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*\\{", "gm")) || []).length;
    for (const sel of [".rs-searchrow", ".rs-search", ".rs-clear"]) {
      if (cntSel(sel) > 1) {
        fails.push(`restock.css 里 ${sel} 定义了 ${cntSel(sel)} 次：后一条会把前一条盖掉（旧的"点放大镜才露"那版就是这么把常驻版盖回去的）`);
      }
    }
    // (c)「＋ 记一条」= **底栏通栏绿按钮**，跟进货单底栏「快速记」同款（2026-10-18 晚二轮）。
    //     为什么换掉悬浮圆钮：老板「那个点点添加一行那个按钮我感觉不是很灵敏」——
    //     52×52 的圆钮贴在屏幕右下角，那儿既是系统手势区又是手指最难够到的地方。
    //     通栏按钮 300+ × 44（--tap），点哪儿都中。
    if (!/id="rsNewBtn"[^>]*class="rs-newbtn"/.test(rjs)) {
      fails.push("restock.js 里没有底栏通栏按钮 #rsNewBtn.rs-newbtn：「记一条」的入口不见了");
    }
    // ⚠️ 「记一条」的点击必须挂在**按钮自己**身上（paintBottomBar 里 btn.onclick）：
    //    底栏是 #restockRoot 的**兄弟节点**，bindOnce 的 root.onclick 冒泡收不到 ——
    //    2026-10-18 晚四轮老板真机踩过「点记一条没反应」。切片断言 + 数条数：
    //    这个字符串只许出现在 paintBottomBar 一处（两处会让整份文件断言永远绿）。
    const paintSeg = rsFn("paintBottomBar");
    if (!paintSeg) {
      fails.push("restock.js 里 paintBottomBar() 不见了：底栏按钮没地方画");
    } else {
      if (!/btn\.onclick\s*=/.test(paintSeg) || !/openDraft\(0\)/.test(paintSeg)) {
        fails.push("paintBottomBar 里没有把点击挂在按钮自身（btn.onclick → openDraft(0)）：底栏在滚动容器外，root.onclick 收不到，「记一条」点了没反应");
      }
      const bindSeg = rsFn("bindOnce");
      if (bindSeg && /rsNewBtn/.test(bindSeg.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, ""))) {
        fails.push("bindOnce 里还在判 rsNewBtn：按钮在滚动容器外的底栏里，root.onclick 永远收不到这个点击（死分支 + 会骗过整份文件的断言）");
      }
    }
    if (/rs-fab/.test(rjs) || /\.rs-fab\s*\{/.test(rcss)) {
      fails.push("又出现 .rs-fab（右下角悬浮圆钮）了：老板嫌它不灵敏，已换成底栏通栏按钮");
    }
    if (!/id="rsBottombar"/.test(html)) {
      fails.push("index.html 里没有 #rsBottombar：底栏按钮没地方挂");
    }
    // ⚠️ 底栏必须在 #restockRoot（滚动容器）**外面**：放进去会跟着列表一起滚走
    const paneSeg = /<div id="purchPaneRestock"[\s\S]*?<\/div>\s*<\/section>/.exec(html);
    if (paneSeg) {
      const seg = paneSeg[0];
      const iRoot = seg.indexOf('id="restockRoot"');
      const iBar = seg.indexOf('id="rsBottombar"');
      if (iRoot < 0 || iBar < 0 || iBar < iRoot) {
        fails.push("#rsBottombar 没排在 #restockRoot 之后（或跑到面板外）：底栏会被塞进滚动容器里、跟着列表滚走");
      }
    }
    // ⚠️ 切 CSS 规则**必须先剥注释**（注释里也会写规则片段，不剥就切错）
    const rcssNoCmt = rcss.replace(/\/\*[\s\S]*?\*\//g, "");
    const barCss = /\.rs-bottombar\s*\{[\s\S]{0,400}?\}/.exec(rcssNoCmt);
    if (!barCss) {
      fails.push(".rs-bottombar 样式不见了：底栏会变成一条没有背景的裸带子");
    } else if (!/flex:\s*none/.test(barCss[0])) {
      fails.push(".rs-bottombar 没有 flex:none：底栏会被列表挤扁（它必须固定高度、不吃剩余空间）");
    } else if (!/padding:\s*8px var\(--pad\) 0\s*;/.test(barCss[0])) {
      // 2026-10-18 晚五轮老板拍板：按钮直接贴 tab 栏上沿。安全区不能在这里再让一次 ——
      // .screen 的 padding-bottom 和 .tabbar 的高度已经各让过一次，再来一次就是 iPhone 上
      // 按钮下面 ~34px 白条（老板真机踩过：env()=0 的电脑预览里看不出来）。
      fails.push(".rs-bottombar 的下内边距不是 0：按钮要贴住 tab 栏上沿（在这里留 safe-area 会跟 .screen/.tabbar 重复算，iPhone 上多一条白）");
    }
    // ⚠️ 「甲档」是老板 2026-10-18 晚三轮从甲/乙两档截图里**亲自拍的板**：按钮贴屏幕底。
    //    代价他看过（列表矮时中间空一截）。乙档（按钮跟着列表走）被否 —— root 改成
    //    flex:0 1 auto 就会悄悄变回乙档，所以这里把撑满钉死。
    const rootCss = /\.restock\s*\{[\s\S]{0,400}?\}/.exec(rcssNoCmt);
    if (!rootCss) {
      fails.push(".restock 样式不见了：补货列表没有滚动容器");
    } else if (!/flex:\s*1 1 auto/.test(rootCss[0])) {
      fails.push(".restock 不是 flex:1 1 auto（撑满）：底栏会跟着列表上浮、屏幕底下空出来 —— 甲档（按钮贴屏底）被老板亲自选中，别改回乙档");
    }
    const newBtnCss = /\.rs-newbtn\s*\{[\s\S]{0,400}?\}/.exec(rcssNoCmt);
    if (!newBtnCss) {
      fails.push(".rs-newbtn 样式不见了：「记一条」会变成一个没有形状的方块");
    } else {
      if (!/height:\s*var\(--tap\)/.test(newBtnCss[0])) {
        fails.push(".rs-newbtn 的高度不是 var(--tap)：比进货单那颗「快速记」矮，点着更费劲");
      }
      if (!/background:\s*var\(--brand\)/.test(newBtnCss[0]) || !/color:\s*#fff/.test(newBtnCss[0])) {
        fails.push(".rs-newbtn 不是实心品牌绿 + 白字：跟进货单底栏那颗「快速记」不成一套");
      }
      if (!/flex:\s*1 1 auto/.test(newBtnCss[0])) {
        fails.push(".rs-newbtn 没有通栏（flex:1 1 auto）：按钮会缩成一小块，点击区白缩");
      }
    }
    // 底栏在滚动区外 → 列表底部**不该**再留 78px（留了就是一条空带子）
    if (/\.restock\s*\{[\s\S]{0,300}?padding-bottom:\s*78px/.test(rcssNoCmt)) {
      fails.push(".restock 还留着 padding-bottom: 78px：那是给悬浮圆钮让位的，现在底栏在滚动区外，留着就是一条空带");
    }
    // (d)「清空」挪到「已结束」组头右上角，且**不能嵌在组头 button 里**（按钮里放按钮是非法 HTML，
    //     浏览器会把内层按钮拆出去 —— 那样位置就彻底乱了）
    const gHtml = rsFn("groupHtml");
    if (!gHtml) {
      fails.push("restock.js 没有 groupHtml()：分组头全没了");
    } else {
      if (!/class="rs-ghead"/.test(gHtml)) {
        fails.push("groupHtml() 里没有 .rs-ghead 外层：清空按钮只能塞进组头 button 里（非法 HTML）");
      }
      if (!/<\/button>\s*"\s*\+\s*\(key === "done"\s*\?\s*'<button class="rs-clear-done"/.test(gHtml)) {
        fails.push("清空按钮没有紧跟在已结束组头 button **之后**（跑到组头里面 / 跑到别处去了）");
      }
      if (!/data-clear-done/.test(gHtml)) {
        fails.push("groupHtml() 里没有 data-clear-done：清空按钮点了没反应");
      }
    }
    // 组头 button 切片里绝不能出现 clear-done
    const ghBtn = /<button class="rs-grouphead"[\s\S]*?<\/button>/.exec(gHtml);
    if (ghBtn && /clear-done/.test(ghBtn[0])) {
      fails.push("「清空」按钮被塞进了组头 <button> 里面：按钮嵌按钮是非法 HTML，浏览器会把它拆出去、位置全乱");
    }
    if (!/\.rs-clear-done\s*\{[\s\S]{0,300}?margin-left:\s*auto/.test(rcss)) {
      fails.push(".rs-clear-done 没有 margin-left:auto：清空不会靠右（老板要的是「已结束的右上角」）");
    }
    // (e) 每行都能改（老板："万一我确实打错了呢，后面我再修改"）
    //     ⚠️ 文案已换成「编辑」两个字（老板 2026-10-18 晚："有改这条那条那三个字有点多，
    //        要不点修改吧。或者编辑也行啊，这个词汇不太好"）—— 「改这条」三个字别再回来。
    const card = rsFn("cardHtml");
    if (!card) {
      fails.push("restock.js 没有 cardHtml()：展开卡片没了");
    } else {
      if (!/data-act="edit">编辑<\/button>/.test(card)) {
        fails.push('卡片里没有「编辑」（data-act="edit">编辑</button>）：打错了改不了，只能删了重录');
      }
      if (/改这条/.test(card.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, ""))) {
        fails.push("卡片里又出现「改这条」了：老板嫌三个字太多，按钮文案定的是「编辑」");
      }
      // 必须长在"三种状态"那个 if/else 链**之外** —— 放进某一支里，别的状态就没有编辑入口
      const idxEdit = card.indexOf('data-act="edit"');
      const idxElse = card.lastIndexOf('data-act="reopen">重新打开');
      if (idxEdit < 0 || idxElse < 0 || idxEdit < idxElse) {
        fails.push("「编辑」长在了状态分支里面：只有某一种状态能改，其它状态（尤其已结束）改不了");
      }
    }
    if (!/act === "edit"\)\s*\{\s*openDraft\(id\)/.test(rjs)) {
      fails.push('actOn() 里没有 act === "edit" → openDraft(id)：「编辑」点了没反应');
    }
    if (!/if \(d\.id\) \{\s*\n\s*API\.invoke\("restockUpdate"/.test(rjs)) {
      fails.push("saveDraft() 没有按 d.id 分流：编辑会走成新增，同一条记录变成两条");
    }
    // 编辑弹层的标题也要是「编辑」，不能留着旧文案
    if (/d\.id \? "改这条"/.test(rjs)) {
      fails.push('编辑弹层标题还是"改这条"：跟按钮文案不一致');
    }
  }
}

// ===== ⑩ 2026-10-18 晚第二轮（老板真机又提的四条）=====
// ⚠️ 这一段摆在 restock 那个大 if **外面**：进货单的卡点（pjs / purchase.css）跟补货跟踪的入口无关，
//   放进去的话 restock.js 一旦缺失会连着把进货单的断言一起跳过。
{
  // (a) 进货单顶栏「＋ 新建」删掉（2026-10-18 老板嫌多余；2026-11-17 加回「＋建今天的单」
  //     试了一轮又撤：老板「算了还是不要＋了」）。新建只走日历那天卡里的 [data-newday]。
  //     ⚠️ 两代 id 都钉死不许复活：purchaseNewBtn（初代）/ purchaseTodayBtn（二代的试验品）。
  if (/id="purchaseNewBtn"/.test(html)) {
    fails.push("进货单顶栏又出现 purchaseNewBtn（＋ 新建）：老板嫌多余删掉了，新建走日历那天卡里的「新建这天的单」");
  }
  if (/purchaseNewBtn/.test(pjs.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, ""))) {
    fails.push("purchase.js 里还在引用 purchaseNewBtn：按钮已经删了，这行挂不上、会当场抛错");
  }
  if (/id="purchaseTodayBtn"/.test(html) || /purchaseTodayBtn/.test(pjs.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, ""))) {
    fails.push("进货单顶栏的「＋建今天的单」（purchaseTodayBtn）还在：老板 11-17 试完说「算了还是不要＋了」，撤掉");
  }
  if (!/data-newday=/.test(pjs.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, ""))) {
    fails.push("进货单日历的「新建这天的单」（data-newday）不见了：新建入口彻底没了");
  }
  // (b) 日历圆点要按"还缺不缺货"分色 —— 老板："缺货了要换个颜色嘛，未完成我想在日期上也能显示，
  //     要么标个红色点点，现在所有都是绿色点点了"
  if (!/function dayHasShort\(/.test(pjs)) {
    fails.push("purchase.js 没有 dayHasShort()：日历上的点永远是一个颜色，分不出哪天还欠货");
  } else {
    const dhs = pjs.match(/function dayHasShort\([\s\S]*?\n  \}/);
    const dhsTxt = dhs ? dhs[0] : "";
    // 口径必须跟当日卡 pill 同源（复用 calcSummary 的 statusText），不许另起一套算法
    if (!/calcSummary\(/.test(dhsTxt) || !/statusText/.test(dhsTxt)) {
      fails.push("dayHasShort() 没复用 calcSummary 的 statusText：日历的红绿会和当日卡上的状态打架");
    }
    if (!/已完成/.test(dhsTxt)) {
      fails.push('dayHasShort() 里没有放行"已完成"：办完的日子也会标红点');
    }
  }
  if (!/p-dot-short/.test(pjs)) {
    fails.push("日历格子没有输出 p-dot-short：缺货的日子还是绿点");
  }
  const pcss = fs.readFileSync(path.join(mobileDir, "purchase.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  if (!/\.p-dot\.p-dot-short\s*\{[\s\S]{0,200}?background:\s*var\(--danger\)/.test(pcss)) {
    fails.push(".p-dot.p-dot-short 不是红的：日历上缺货的日子跟办完的看不出区别");
  }

  // (c) 补货跟踪四组标题统一圆点（老板："都是圆圈一个颜色，那为什么还等着已结束用图标呢"）
  const resAll2 = rsFn("resultsHtml").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  for (const emo of ["🔴", "🟠", "⏳", "✅"]) {
    if (resAll2.includes(emo)) {
      fails.push(`resultsHtml() 里还有分组 emoji「${emo}」：四组标题要统一成圆点，只靠颜色分`);
    }
  }
  const gHtml2 = rsFn("groupHtml");
  if (!/class="rs-gdot"/.test(gHtml2)) {
    fails.push("groupHtml() 里没有 .rs-gdot：分组标题的圆点不见了");
  }
  const rc2 = rcss.replace(/\/\*[\s\S]*?\*\//g, "");
  if (!/\.rs-g-late \.rs-gdot\s*\{[\s\S]{0,80}?background:\s*var\(--danger\)/.test(rc2)) {
    fails.push(".rs-g-late .rs-gdot 不是红的：该催那组跟别的组分不出来");
  }
  if (!/\.rs-g-today \.rs-gdot\s*\{[\s\S]{0,80}?background:\s*#e08a1e/.test(rc2)) {
    fails.push(".rs-g-today .rs-gdot 不是橙的：今天该确认那组跟该催撞色");
  }
  if (!/\.rs-g-done \.rs-gdot\s*\{[\s\S]{0,80}?background:\s*var\(--brand\)/.test(rc2)) {
    fails.push(".rs-g-done .rs-gdot 不是品牌绿：老板说「已结束灰色为什么不是绿色呢」，办完了要用绿");
  }
  // 还等着 = 灰**实心**（老板："为什么还等着不用实体灰呢，还有空白的。我不喜欢这样的设计"）
  if (!/\.rs-g-wait \.rs-gdot\s*\{[\s\S]{0,80}?background:\s*#c8ccd1/.test(rc2)) {
    fails.push(".rs-g-wait .rs-gdot 不是灰实心（#c8ccd1）：还等着那组又变成空心/空白圈了");
  }
  // 四种全是实心 —— 空心那种写法（transparent + border）一颗都不许留
  if (/\.rs-gdot\s*\{[\s\S]{0,200}?background:\s*transparent/.test(rc2) ||
      /\.rs-g-\w+ \.rs-gdot\s*\{[\s\S]{0,120}?background:\s*transparent/.test(rc2)) {
    fails.push("分组圆点里又有 background:transparent（空心圈）：老板明确说不喜欢空白圈，四组一律实心");
  }
  // 直径 13px：9px 那版老板说「怎么变小了」
  const gdotCss = /\.rs-gdot\s*\{[\s\S]{0,200}?\}/.exec(rc2);
  if (gdotCss && !/width:\s*13px/.test(gdotCss[0])) {
    fails.push(".rs-gdot 的直径不是 13px：9px 那版老板嫌「变小了」");
  }

  // (d) 两个页签加高到 40px（老板："这两个 tab 也太小了吧，看着很不舒服啊，扁扁的"）。
  //     ⚠️ 高度和圆角必须配套（radius = height/2），否则胶囊会变成"跑道"两头不出圆。
  const tabCss = /\.p-tab\s*\{[\s\S]{0,300}?\}/.exec(rc2);
  if (!tabCss) {
    fails.push(".p-tab 样式不见了：两个页签会变成两个裸文字");
  } else {
    if (!/height:\s*40px/.test(tabCss[0])) {
      fails.push(".p-tab 的高度不是 40px：30px 那版老板嫌扁（「看着很不舒服」）");
    }
    if (!/border-radius:\s*20px/.test(tabCss[0])) {
      fails.push(".p-tab 的圆角不是 20px（= height/2）：胶囊两头会变成方的/跑道形");
    }
    if (!/font-size:\s*15px/.test(tabCss[0])) {
      fails.push(".p-tab 的字号不是 15px：13.5px 在 40px 高的胶囊里显得空");
    }
  }
}

// ===== 扫条码（scan.js + zxing.min.js，2026-10-18 晚）=====
// 老板：「单号那边你需要弄那个扫码了…条纹码识别了」。入口两处：记一条弹层的单号格、搜索行。
{
  const scanPath = path.join(mobileDir, "scan.js");
  const zxPath = path.join(mobileDir, "zxing.min.js");
  const scanCssPath = path.join(mobileDir, "scan.css");
  if (!fs.existsSync(scanPath)) {
    fails.push("src/webview/mobile/scan.js 不见了：扫码整块功能没了");
  }
  if (!fs.existsSync(zxPath)) {
    fails.push("src/webview/mobile/zxing.min.js 不见了：没有解码库，扫码必然解不出东西");
  }
  if (!fs.existsSync(scanCssPath)) {
    fails.push("src/webview/mobile/scan.css 不见了：扫码遮罩会变成一堆裸元素");
  }
  if (!html.includes('src="/zxing.min.js"')) {
    fails.push('index.html 没有引入 /zxing.min.js：scan.js 里取 window.ZXing 会拿到 undefined');
  }
  if (!html.includes('src="/scan.js"')) {
    fails.push('index.html 没有引入 /scan.js：扫码点了没反应');
  }
  if (!html.includes('href="/scan.css"')) {
    fails.push('index.html 没有引入 /scan.css');
  }
  // ⚠️ 扫码按钮的"手指够不着"修复（2026-10-19 老板："搜索行那颗不灵敏、很难点到"）。
  //    修法有两半，缺一半都不生效：
  //      ① .rs-scan 加 ::after 透明外扩点击区（手够得着）；
  //      ② restock.js 判定走 closest("button")（点在图中央也算点中，见下面那条断言）。
  //    另外 touch-action:manipulation 是去掉 300ms 双触延迟 —— 少了它，手点中了也要等一下才响应，
  //    体感同样是"不灵敏"。
  if (fs.existsSync(scanCssPath)) {
    const scss = fs.readFileSync(scanCssPath, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const scanBtn = /\.rs-scan\s*\{[\s\S]{0,400}?\}/.exec(scss);
    if (!scanBtn) {
      fails.push(".rs-scan 的样式不见了：两颗扫码按钮会变成裸文字");
    } else {
      if (!/position:\s*relative/.test(scanBtn[0])) {
        fails.push(".rs-scan 没有 position:relative：::after 点击区会跑到别的定位祖先上去");
      }
      if (!/touch-action:\s*manipulation/.test(scanBtn[0])) {
        fails.push(".rs-scan 没有 touch-action:manipulation：手机上会有 300ms 双触延迟，点了像没反应");
      }
    }
    if (!/\.rs-scan::after\s*\{[\s\S]{0,160}?inset:\s*-4px/.test(scss)) {
      fails.push(".rs-scan::after 的透明外扩点击区不见了（inset:-4px）：扫码那颗又变成 38px 的窄框，手指扣不准");
    }
  }
  // ⚠️ 顺序：zxing 必须在 scan.js 之前（scan.js 一执行完就记 window.CherysisScan，
  //    里面直接引用 window.ZXing，加载顺序反了就是运行时 undefined）
  {
    const iZx = html.indexOf('src="/zxing.min.js"');
    const iScan = html.indexOf('src="/scan.js"');
    if (iZx > 0 && iScan > 0 && iZx > iScan) {
      fails.push("index.html 里 scan.js 排在 zxing.min.js 前面：必须先加载解码库");
    }
  }

  if (fs.existsSync(scanPath)) {
    const sjs = fs.readFileSync(scanPath, "utf8");
    const sjsNoCmt = sjs.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

    // ⭐⭐ 这条是 2026-10-18 **实测挖出来的**：canvas.getImageData() 给的是 RGBA，
    //    直接喂 RGBLuminanceSource 解不出来（同一张 Code128 图：4 通道 ❌ / 单通道 ✅）。
    //    浏览器里只有 RGBA 这一种来源 —— 少了这段灰度转换，扫码 100% 失败。
    if (!/gray\[i\]\s*=/.test(sjsNoCmt) || !/RGBLuminanceSource\(gray/.test(sjsNoCmt)) {
      fails.push("scan.js 没有把 canvas 的 RGBA 先转成单通道灰度再喂 zxing：这一版库里传 4 通道解不出来（实测），扫码会 100% 失败");
    }
    // 摄像头不可用时要给出可读的理由 + 引导到拍照，不能只弹个英文错误
    if (!/isSecureContext/.test(sjsNoCmt)) {
      fails.push("scan.js 没有判断 isSecureContext：局域网 http 下会直接抛 NotAllowedError，用户看到的是英文报错");
    }
    if (!/拍张照识别/.test(sjs)) {
      fails.push("scan.js 里没有「拍张照识别」这条路：局域网 http 下摄像头用不了，扫码就彻底没法用了");
    }
    // 关掉时必须停流（否则摄像头灯一直亮着、电一直耗）
    if (!/getTracks\(\)[\s\S]{0,120}\.stop\(\)/.test(sjsNoCmt)) {
      fails.push("scan.js 的 close() 没有停掉摄像头轨道（getTracks().stop()）：关掉遮罩后摄像头会一直亮着");
    }
  }

  // ===== 工具箱 + 退货核对（2026-10-20，老板定的模块化 + 第一个工具）=====
  {
    // 模块化规矩：新功能必须新文件，不许往 app.js / style.css 里塞
    for (const f of ["toolkit.js", "toolkit.css", "retcheck.js", "retcheck.css"]) {
      if (!fs.existsSync(path.join(mobileDir, f))) {
        fails.push(`src/webview/mobile/${f} 不见了：工具箱/退货核对没有按「一个功能一套文件」落地`);
      }
    }
    for (const line of ['href="/toolkit.css"', 'href="/retcheck.css"', 'src="/toolkit.js"', 'src="/retcheck.js"']) {
      if (!html.includes(line)) {
        fails.push(`index.html 没有引入 ${line}：工具箱整个是死的`);
      }
    }
    // 底部第五格 + 两屏骨架必须在 html 里（骨架受闸门保护，内容才在 js 里现画）
    for (const id of ["tabTools", "screen-tools", "toolList", "screen-retcheck", "retBody", "retRedSheet", "retRedCode", "retRedOk", "retGreenSheet", "retGreenCode"]) {
      if (!html.includes(`id="${id}"`)) {
        fails.push(`index.html 里没有 id="${id}"：工具箱/退货核对的骨架缺了一块`);
      }
    }
    // 两屏都要登记到「工具」那格亮
    const tks = fs.existsSync(path.join(mobileDir, "toolkit.js"))
      ? fs.readFileSync(path.join(mobileDir, "toolkit.js"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "")
      : "";
    const rcs = fs.existsSync(path.join(mobileDir, "retcheck.js"))
      ? fs.readFileSync(path.join(mobileDir, "retcheck.js"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "")
      : "";
    if (!/registerScreen\("screen-tools",\s*"tabTools"\)/.test(tks)) {
      fails.push("toolkit.js 没把 screen-tools 登记到 tabTools：进工具箱底部亮的是别的格");
    }
    if (!/registerScreen\("screen-retcheck",\s*"tabTools"\)/.test(rcs)) {
      fails.push("retcheck.js 没把 screen-retcheck 登记到 tabTools：从工具箱点进去底部亮的是别的格");
    }
    if (!/retcheck/.test(tks)) {
      fails.push("toolkit.js 的 TOOLS 表里没有退货核对：工具箱是空的");
    }
    // scan.js 必须支持连续模式（连续扫是这功能的根；别让人把 scan.js 退化回"解一个就关"）
    if (fs.existsSync(path.join(mobileDir, "scan.js"))) {
      const sj = fs.readFileSync(path.join(mobileDir, "scan.js"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
      if (!/continuous/.test(sj) || !/function pause\(\)/.test(sj) || !/function resume\(\)/.test(sj)) {
        fails.push("scan.js 的连续模式（continuous + pause/resume）不见了：退货核对扫一个就关");
      }
      if (!/(^|[^\w])pause:\s*pause,/.test(sj) || !/(^|[^\w])resume:\s*resume,/.test(sj)) {
        fails.push("CherysisScan 没把 pause/resume 挂出去：红层「知道了」之后扫不回取景");
      }
    }
    // 红层要盖过扫码遮罩（.scan-mask z-index 80）
    if (fs.existsSync(path.join(mobileDir, "retcheck.css"))) {
      const rcc = fs.readFileSync(path.join(mobileDir, "retcheck.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      const red = /\.rt-redsheet\s*\{[\s\S]{0,300}?\}/.exec(rcc);
      if (!red || !/z-index:\s*90/.test(red[0])) {
        fails.push(".rt-redsheet 的 z-index 不是 90：盖不过扫码遮罩(80)，红色尬住会被取景框顶穿");
      }
      if (!/\.rt-redsheet\[hidden\]\s*\{[\s\S]{0,80}?display:\s*none/.test(rcc)) {
        fails.push(".rt-redsheet 缺 [hidden]{display:none}：自带 display 的元素 hidden 不生效，红层永远盖着");
      }
    }
    // 「知道了」按钮必须在用户点之后 resume 扫码（红不放行 = 功能卡死）
    if (!/retRedOk/.test(rcs) || !/SCAN\.resume\(\)/.test(rcs)) {
      fails.push("retcheck.js 里「知道了」没有 SCAN.resume()：红色尬住之后扫码永远停着");
    }
    // 绿色也是全屏层（2026-10-20 二轮，老板否掉顶部绿条："点绿太少、感觉没反应"）：
    // 要 pause → 定时 resume 的闭环，缺 resume 绿罩底下永远停着。
    if (!/retGreenSheet/.test(rcs) || !/greenTimer\s*=\s*setTimeout/.test(rcs) || !/SCAN\.resume\(\)/.test(rcs)) {
      fails.push("retcheck.js 的绿色全屏层缺 pause→定时 resume 闭环：绿罩之后扫码停死");
    }
    // 顶部绿条的旧方案（.rt-flash / rtFlash）不许回来
    const rcc2 = fs.existsSync(path.join(mobileDir, "retcheck.css"))
      ? fs.readFileSync(path.join(mobileDir, "retcheck.css"), "utf8")
      : "";
    if (/rtFlash/.test(rcs) || /rt-flash/.test(rcc2)) {
      fails.push("顶部绿条（rt-flash/rtFlash）又回来了：老板否过（点绿太少），绿=全屏层 retGreenSheet");
    }
    // 编辑清单（2026-10-20 老板："只有入口时候才能输入清单，后面就不能编辑了"）：
    // 按钮必须挂 renderEdit，保存后按新清单 ∩ 已扫重算红色数
    if (!/id="retEditBtn"/.test(rcs) || !/function renderEdit\(/.test(rcs)) {
      fails.push("retcheck.js 缺「编辑清单」（retEditBtn/renderEdit）：导入之后就没法改清单了");
    }
    if (!/eb\.onclick\s*=\s*renderEdit/.test(rcs)) {
      fails.push("retcheck.js 的 #retEditBtn 没挂 renderEdit：点了编辑按钮没反应");
    }
  }

  if (fs.existsSync(path.join(mobileDir, "restock.js"))) {
    const rj = fs.readFileSync(path.join(mobileDir, "restock.js"), "utf8");
    const rjNoCmt = rj.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    // 两个入口都在（老板明确说「两处都要」）
    if (!/id="rsDWbScan"/.test(rjNoCmt)) {
      fails.push("restock.js 的记一条弹层里没有扫码按钮 #rsDWbScan：单号录不进去");
    }
    if (!/id="rsSearchScan"/.test(rjNoCmt)) {
      fails.push("restock.js 的搜索行里没有扫码按钮 #rsSearchScan：不能扫码搜单号");
    }
    // 扫码只许走 openScanner() 这一个入口（别在别处直连 window.CherysisScan）
    if (!/function openScanner\(/.test(rjNoCmt)) {
      fails.push("restock.js 没有 openScanner()：扫码的降级处理（组件没加载/摄像头不可用）会散落在各处");
    }
    // ⚠️⚠️ 2026-10-19 真机踩到：扫码图标换成内联 SVG 之后，点在图中央时 e.target 是
    //    <path> 而不是 <button>，`t.id === "rsSearchScan"` 永远不成立 —— 只有点按钮那圈
    //    1px 边框附近才生效，体感就是"点了没反应"（老板原话："很难点到"）。
    //    判定一律走 closest("button")，这条断言就是防它退回去。
    if (/t\.id === "rsSearchScan"|t\.id === "rsSearchClear"/.test(rjNoCmt)) {
      fails.push(
        'restock.js 的点击判定在拿 t.id 比按钮：按钮里嵌了 SVG，点在图中央永远匹配不上（要 closest("button")）',
      );
    }
    if (!/t\.closest[\s\S]{0,60}?closest\("button"\)/.test(rjNoCmt)) {
      fails.push('restock.js 的 root.onclick 没有走 closest("button")：嵌 SVG 的按钮点图标会没反应');
    }
    // 填单号**不许**重画弹层：重画会把已敲进去的编号/备注冲掉，键盘还会重弹
    {
      const seg = rsFn("renderDraft");
      const scanSeg = seg ? /id="rsDwWbScan"|rsDWbScan[\s\S]{0,600}?onclick/.exec(seg) : null;
      if (seg && /rsDWbScan[\s\S]{0,500}?onCode[\s\S]{0,500}?renderDraft\(\)/.test(seg)) {
        fails.push("记一条弹层里扫码回调调了 renderDraft()：会把已填的编号/备注冲掉、键盘重弹（只许改 d.waybill + 输入框的值）");
      }
    }
  }
}

if (fails.length > 0) {
  console.error(`❌ check-mobile-wiring：${fails.length} 项不通过`);  for (const f of fails) {
    console.error(`   - ${f}`);
  }
  process.exit(1);
}
console.log(
  `✅ check-mobile-wiring：前端脚本（${jsFiles.join(" / ")}）引用的 ${used.size} 个 id 在 index.html 里全部存在、` +
    `且 ${Object.keys(idCount).length} 个 id 无重复` +
    `（豁免 ${DYNAMIC_IDS.size} 个 JS 动态生成的：${[...DYNAMIC_IDS].join(" / ")}）；` +
    `SSE 事件名 ${SERVER_EVENTS.length} 个（${SERVER_EVENTS.join(" / ")}）与服务端一致；` +
    `宽屏抽屉断点前后端一致（${cssBreak ? cssBreak[1] : "?"}px）；` +
    `筛选面板：编号范围不再有第二套入口（已并进搜索行）、折叠状态在 state.openGroups、异步回包走 refreshFilterGroups 避让`,
);
