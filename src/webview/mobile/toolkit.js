// 手机版「工具箱」—— **独立功能文件**，2026-10-20。
//
// 是什么：底部 tab 第 5 格「🧰 工具」点开的那个页面。以后的小工具都挂在这儿，
// 每个工具还是自己的 js/css（模块化规矩不变），这里只负责"把工具列出来 + 点进去"。
//
// 怎么加一个新工具（两步，不许往本文件里写业务）：
//   1. 自己的功能文件里调 window.Cherysis.registerScreen("screen-xxx", "tabTools")；
//   2. 在下面 TOOLS 表里加一行 { id, icon, name, desc, screen }。
// 想整体摘掉工具箱：删本文件 + toolkit.css + retcheck 系文件 + index.html 里
// #screen-tools / #screen-retcheck 两屏、#tabTools 那格、对应的 css/script 引入行。
(function () {
  "use strict";

  var API = window.Cherysis;
  if (!API) {
    return;
  }
  var $ = API.$;
  var esc = API.esc;

  /**
   * 工具注册表：这里加一行，#toolList 里就多一张卡。
   * screen 是功能自己 registerScreen 过的屏幕 id —— 点卡片就切过去。
   */
  // 2026-11-25 晚老板：卡片不要描述小字，名字也短一点（"导出商品就行，注释没必要"）
  var TOOLS = [
    { id: "retcheck", icon: "📦", name: "退货核对", screen: "screen-retcheck" },
    // 导入排导出上面（2026-11-25 晚老板）：常干的是把表格灌进来，导出是偶尔。
    { id: "import", icon: "📥", name: "导入商品", screen: "screen-import" },
    { id: "export", icon: "📤", name: "导出商品", screen: "screen-export" },
    // 订单解析（2026-11-27）：VS Code 端「每日销售 · 订单统计」上网页版，宽屏全屏
    { id: "orderstat", icon: "📊", name: "订单解析", screen: "screen-orderstat" },
    // 图片水印（2026-11-30）：选图逐张打水印，长按存相册
    { id: "wmtool", icon: "🖼️", name: "图片水印", screen: "screen-wmtool" },
    // 买家秀快查（2026-12-04）：直播中搜编号/名称直接看+导买家秀，商品只读
    { id: "showcase", icon: "📸", name: "买家秀", screen: "screen-showcase" },
    // 样品做货单（2026-12-05）：供应商样品四列表格，落库+Excel 嵌图导出。
    // 2026-12-05 晚老板改名「样品做货单」（内部 id samplelist 不动，免得全链路跟着迁）
    { id: "samplelist", icon: "🧾", name: "样品做货单", screen: "screen-samplelist" },
    // 商家进货单（2026-12-05 晚）：一次性发给商家的要货单草稿，勾哪几行导出就带哪几行
    { id: "merchantorder", icon: "🛒", name: "商家进货单", screen: "screen-merchantorder" },
  ];

  function render() {
    var host = $("toolList");
    if (!host) {
      return;
    }
    host.innerHTML = TOOLS.map(function (t) {
      return (
        '<button class="tool-card" type="button" data-tool="' +
        esc(t.id) +
        '">' +
        '<span class="tc-ic">' +
        esc(t.icon) +
        "</span>" +
        '<span class="tc-main">' +
        '<span class="tc-name">' +
        esc(t.name) +
        "</span>" +
        "</span>" +
        '<span class="tc-go">›</span>' +
        "</button>"
      );
    }).join("");
    // ⚠️ 每次重画都要重挂（render 重建了 DOM，旧闭包全没了）
    host.querySelectorAll("[data-tool]").forEach(function (b) {
      b.onclick = function () {
        var t = TOOLS.filter(function (x) {
          return x.id === this.dataset.tool;
        }, this)[0];
        if (t) {
          API.show(t.screen);
        }
      };
    });
  }

  // 本屏归底部「工具」那格亮
  API.registerScreen("screen-tools", "tabTools");

  /**
   * 工具子屏顶栏那颗「‹ 工具」（2026-11-25 老板）：
   * 进到导出/导入/退货核对之后，只有底部「工具」格能回去，点错一张卡就得重来一遍。
   * 按钮是静态 HTML 里的 data-back-tools，绑定放在这儿 —— 工具页的主人负责工具页的进出口，
   * 各个功能文件不用各自记一条"回哪儿"。
   */
  document.querySelectorAll("[data-back-tools]").forEach(function (b) {
    b.onclick = function () {
      API.show("screen-tools");
    };
  });

  var tab = $("tabTools");
  if (tab) {
    // 2026-12-04 老板：点了工具里某一个功能（如买家秀）→ 切去商品 → 再点工具 tab，
    // 要回到刚才那个子屏，不是列表页（「其他工具也是一样的」）。
    // lastToolScreen 由 app.js show() 记账（任何 tabTools 屏都记），没记录就回列表页。
    tab.onclick = function () {
      API.show(API.lastToolScreen());
    };
  }

  render();
})();
