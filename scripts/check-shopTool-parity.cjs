// shopTool 前后端双份规则 parity 核对（候选③）
// 背景：后端 TS（productFields.ts / pricing.ts，tsc 编译）与前端 JS（client-core.js，运行时原样下发）永远不可能共享代码。
// 本脚本各自读源文件，1) 结构对比 13 条字段规格；2) 行为抽查 canonicalCode/applyExpr/calcPrice，任一项漂移即非零退出。
// 用法：node scripts/check-shopTool-parity.cjs
const fs = require("fs");
const path = require("path");
const os = require("os");

const root = path.join(__dirname, "..");
const tsFile = path.join(root, "src", "tools", "shopTool", "productFields.ts");
const jsFile = path.join(root, "src", "tools", "shopTool", "client-core.js");

const fails = [];
const norm = (s) => s.replace(/[\r\n\s]+/g, " ").replace(/\s+([,;}])/g, "$1").trim();
const specSig = (spec) =>
  JSON.stringify(
    Object.fromEntries(
      Object.entries(spec)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b)),
    ),
  );

function extractArray(file, re, label) {
  const src = fs.readFileSync(file, "utf8");
  const m = src.match(re);
  if (!m) {
    fails.push(`${label}: 找不到数组字面量`);
    return null;
  }
  return new Function(`return ${m[1]}`)();
}

function extractFnBody(file, name, label) {
  const src = fs.readFileSync(file, "utf8");
  const startRe = new RegExp(`function ${name}\\([^)]*\\)[^\\{]*\\{`);
  const start = src.match(startRe);
  if (!start || start.index === undefined) {
    fails.push(`${label}: 找不到 ${name} 函数`);
    return null;
  }
  const open = start.index + start[0].length - 1;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    if (depth === 0) {
      return src.slice(open + 1, i).trim();
    }
  }
  fails.push(`${label}: ${name} 函数括号未闭合`);
  return null;
}

// 抽 `var name = (a, b) => { ... }` 箭头函数的函数体（前端 sanitizeProductField 是这种写法）
function extractArrowBody(file, varName, label) {
  const src = fs.readFileSync(file, "utf8");
  const startRe = new RegExp(`var ${varName}\\s*=\\s*\\([^)]*\\)\\s*=>\\s*\\{`);
  const start = src.match(startRe);
  if (!start || start.index === undefined) {
    fails.push(`${label}: 找不到 ${varName} 箭头函数`);
    return null;
  }
  const open = start.index + start[0].length - 1;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    if (depth === 0) {
      return src.slice(open + 1, i);
    }
  }
  fails.push(`${label}: ${varName} 箭头函数括号未闭合`);
  return null;
}

// 抽 `const name = (a, b): T => { ... }` 的函数体。TS 源码里的辅助函数常写成这种
// 形式（extractFnBody 只认 `function name(...)` 声明，抽不到），签名里的类型标注
// 在 `=>` 之前，函数体内部是纯 JS，能直接 new Function 跑。
function extractConstArrowBody(file, name, label) {
  const src = fs.readFileSync(file, "utf8");
  const startRe = new RegExp(`const ${name}\\s*=\\s*\\([^)]*\\)[^=]*=>\\s*\\{`);
  const start = src.match(startRe);
  if (!start || start.index === undefined) {
    fails.push(`${label}: 找不到 ${name} 箭头函数`);
    return null;
  }
  const open = start.index + start[0].length - 1;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    if (depth === 0) {
      return src.slice(open + 1, i);
    }
  }
  fails.push(`${label}: ${name} 箭头函数括号未闭合`);
  return null;
}

function main() {
  const tsSpecs = extractArray(
    tsFile,
    /export const PRODUCT_FIELDS: ProductFieldSpec\[\] = (\[[\s\S]*?\]);/,
    "productFields.ts PRODUCT_FIELDS",
  );
  const jsSpecs = extractArray(
    jsFile,
    /var FIELD_SPECS = (\[[\s\S]*?\]);/,
    "client-core.js FIELD_SPECS",
  );
  if (tsSpecs && jsSpecs) {
    const tsSig = tsSpecs.map(specSig);
    const jsSig = jsSpecs.map(specSig);
    if (tsSig.length !== jsSig.length) {
      fails.push(`字段条数不一致: 后端 ${tsSig.length} vs 前端 ${jsSig.length}`);
    } else {
      for (let i = 0; i < tsSig.length; i++) {
        if (tsSig[i] !== jsSig[i]) {
          fails.push(`第 ${i + 1} 条字段规格漂移:`);
          fails.push(`  后端 ${tsSpecs[i].key}: ${tsSig[i]}`);
          fails.push(`  前端 ${jsSpecs[i].key}: ${jsSig[i]}`);
        }
      }
    }
  }

  // 前端：client-core.js 是运行时原样下发的纯 JS，直接 new Function 重建真实行为
  const mkFrontendPricing = (file) => {
    const bodies = {
      canonicalCode: extractFnBody(file, "canonicalCode", "client-core.js"),
      applyExpr: extractFnBody(file, "applyExpr", "client-core.js"),
      calcPrice: extractFnBody(file, "calcPrice", "client-core.js"),
    };
    if (Object.values(bodies).some((b) => b === null)) {
      return null;
    }
    return {
      canonicalCode: new Function(`return function canonicalCode(raw, def) {\n${bodies.canonicalCode}\n}`)(),
      applyExpr: new Function(`return function applyExpr(cost, expr) {\n${bodies.applyExpr}\n}`)(),
      calcPrice: new Function("round2", "applyExpr", `return function calcPrice(cost, rule) {\n${bodies.calcPrice}\n}`)((v) => Math.round(v * 100) / 100, new Function(`return function applyExpr(cost, expr) {\n${bodies.applyExpr}\n}`)()),
    };
  };
  // 后端：pricing.ts 由 tsc 编译，行为以编译产物为准（与线上一致）
  const tsPricingOut = path.join(root, "out", "tools", "shopTool", "pricing.js");
  let backend = null;
  try {
    backend = require(tsPricingOut);
  } catch {
    fails.push(`pricing.ts 未编译：先运行 pnpm run compile 再执行本脚本（缺 ${path.relative(root, tsPricingOut)}）`);
  }

  const frontend = mkFrontendPricing(jsFile);
  if (backend && frontend) {
    const codeSamples = ["L7", "l76", "1044", "L1044", " l 9 ", "L9999", "L10000", "L0", "abc", "L12x", "Ｌ5"];
    for (const raw of codeSamples) {
      const a = backend.canonicalCode(raw);
      const b = frontend.canonicalCode(raw);
      if (a !== b) {
        fails.push(`canonicalCode("${raw}") 漂移: 后端 ${a} vs 前端 ${b}`);
      }
    }
    const costSamples = [8.5, 10, 99.99, 0, 12.345];
    const ruleSamples = [
      undefined,
      { expr: "cost*2", tail_mode: "round", tail_value: "" },
      { expr: "cost+0.6", tail_mode: "p99", tail_value: "" },
      { expr: "cost+0.6", tail_mode: "p88", tail_value: "" },
      { expr: "cost*1.2", tail_mode: "custom", tail_value: "9" },
      { expr: "cost*1.1", tail_mode: "custom", tail_value: "88" },
      { expr: "999", tail_mode: "custom", tail_value: "0" },
      { expr: "cost/abc", tail_mode: "raw", tail_value: "" },
    ];
    for (const cost of costSamples) {
      for (const rule of ruleSamples) {
        const a = backend.calcPrice(cost, rule);
        const b = frontend.calcPrice(cost, rule);
        if (a !== b) {
          fails.push(`calcPrice(${cost}, ${JSON.stringify(rule)}) 漂移: 后端 ${a} vs 前端 ${b}`);
        }
      }
    }
    const exprSamples = ["cost*2", "cost+1", "(cost+1)*2", "cost/abc", ""];
    for (const e of exprSamples) {
      const a = backend.applyExpr(7, e);
      const b = frontend.applyExpr(7, e);
      if (a !== b) {
        fails.push(`applyExpr(7, "${e}") 漂移: 后端 ${a} vs 前端 ${b}`);
      }
    }
  }

  // —— 导入可写字段清单：前端 client-product.js IMPORT_WRITABLE_KEYS ⇄ 后端 IMPORTABLE_FIELD_ORDER ——
  let backendFields = null;
  try {
    backendFields = require(path.join(root, "out", "tools", "shopTool", "productFields.js"));
  } catch {
    fails.push("productFields.ts 未编译：先运行 pnpm run compile 再执行本脚本");
  }
  const clientProductFile = path.join(root, "src", "tools", "shopTool", "client-product.js");
  if (backendFields) {
    const opSrc = fs.readFileSync(clientProductFile, "utf8");
    const m = opSrc.match(/const IMPORT_WRITABLE_KEYS = (\[[\s\S]*?\]);/);
    if (!m) {
      fails.push("client-product.js: 找不到 IMPORT_WRITABLE_KEYS");
    } else {
      const clientKeys = new Function(`return ${m[1]}`)();
      const backendKeys = backendFields.IMPORTABLE_FIELD_ORDER.map((f) => f.key);
      if (clientKeys.join(",") !== backendKeys.join(",")) {
        fails.push(
          `导入可写字段漂移：前端 [${clientKeys.join(", ")}] vs 后端 [${backendKeys.join(", ")}]`,
        );
      }
    }
  }

  // —— 校验行为：前端 sanitizeProductField ⇄ 后端 normText / normMoney / normGrade / normInt ——
  if (backendFields && jsSpecs) {
    const body = extractArrowBody(jsFile, "sanitizeProductField", "client-core.js");
    if (body !== null) {
      const front = new Function(
        "FIELD_SPECS",
        "parseMoneyInput",
        `return (field, raw) => {${body}}`,
      )(jsSpecs, (raw) =>
        Number(String(raw ?? "").trim().replace(/^[¥￥]\s*/, "")),
      );
      const serverOf = (field) => {
        const spec = backendFields.PRODUCT_FIELDS.find((f) => f.key === field);
        if (spec && spec.kind === "grade") {
          return (raw) => backendFields.normGrade(raw);
        }
        if (spec && spec.kind === "money") {
          return (raw) => backendFields.normMoney(field, raw);
        }
        if (spec && spec.kind === "int") {
          return (raw) => backendFields.normInt(field, raw);
        }
        return (raw) => backendFields.normText(field, raw);
      };
      // 每个字段给一组边界样例（空串/空格/超长/负数/小数/带币符/非法文本）
      const valSamples = {
        name: ["", "  铜合金手链  ", "有 空 格", "x".repeat(101), null, 123],
        category: ["", "手链", "有 空 格", "y".repeat(51)],
        series: ["", "C类", "s".repeat(51)],
        purchase_link: ["", "https://x", "a b", "z".repeat(501)],
        remark: ["", "备注", "r".repeat(201)],
        grade: [0, 1, 99, 100, -1, 1.5, "2", ""],
        cost_price: ["", "-1", "¥12.345", "￥9.9", "abc", "0", 12.5],
        sale_price: ["", "-1", "100", "x", 9.9],
        stockTotal: [0, -1, 1.5, "3", "", null],
      };
      for (const [field, samples] of Object.entries(valSamples)) {
        const serverFn = serverOf(field);
        for (const raw of samples) {
          const a = serverFn(raw);
          const b = front(field, raw);
          // 通过时比归一化结果；拒绝时比提示文案（后端拒绝会回带原值 value，前端不带，属无关形状差异）
          const av = a.ok
            ? JSON.stringify({ ok: true, value: a.value, truncated: !!a.truncated })
            : JSON.stringify({ ok: false, msg: a.msg });
          const bv = b.ok
            ? JSON.stringify({ ok: true, value: b.value, truncated: !!b.truncated })
            : JSON.stringify({ ok: false, msg: b.msg });
          if (av !== bv) {
            fails.push(`字段校验漂移 ${field}(${JSON.stringify(raw)}): 后端 ${av} vs 前端 ${bv}`);
          }
        }
      }
      // 缺省等级必须是 0（自定义），两边都得是 0
      for (const raw of [undefined, null, ""]) {
        const back = backendFields.normGrade(raw);
        const front2 = front("grade", raw);
        if (back.ok !== front2.ok || back.value !== front2.value) {
          fails.push(
            `等级缺省值漂移(${JSON.stringify(raw) ?? "undefined"}): 后端 ${JSON.stringify(back.value)} vs 前端 ${JSON.stringify(front2.value)}`,
          );
        }
      }
    }
  }

  // —— 导入等级单元格解析：parseGradeCell 直接从 product.ts 抽真实函数体跑 ——
  {
    const body = extractConstArrowBody(
      path.join(root, "src", "tools", "shopTool", "handlers", "product.ts"),
      "parseGradeCell",
      "handlers/product.ts",
    );
    if (body !== null) {
      const parse = new Function("return function parseGradeCell(raw, rules) {\n" + body + "\n}")();
      const rules = [
        { grade: 1, label: "一级" },
        { grade: 2, label: "二级" },
        { grade: 7, label: "特级" },
        { grade: 8, label: "" },
      ];
      // 导出写的是等级名，导入必须原样认回来；空/认不出 → null（调用方回退 0）
      const cases = [
        ["自定义", 0],
        ["手动", 0],
        ["0", 0],
        ["一级", 1],
        ["二级", 2],
        ["特级", 7],
        ["等级3", 3],
        ["等级 12", 12],
        ["1", 1],
        ["02", 2],
        [" 7 ", 7],
        ["99", 99],
        ["", null],
        ["   ", null],
        ["一级 ", 1],
        ["100", null],
        ["abc", null],
        ["等级", null],
        ["等级0", null],
      ];
      for (const [raw, want] of cases) {
        const got = parse(raw, rules);
        if (got !== want) {
          fails.push(`等级单元格解析 ${JSON.stringify(raw)}: 期望 ${want} 实得 ${got}`);
        }
      }
      // 认不出的等级名不能瞎猜成某个等级，否则会静默改错别人的等级
      if (parse("不存在", rules) !== null) {
        fails.push("等级单元格解析：未知等级名应返回 null");
      }
    }
  }

  // —— 编号范围筛选语法：电脑版 client-product.js 与手机版 webview/mobile/app.js 各存一份 ——
  // 两份物理分离（手机版是独立静态文件，引不到 client-product.js），改了一边忘了另一边，
  // 就会出现「同一个 L1~L33 在手机上和电脑上筛出不一样的结果」。所以这里直接跑两边同一个
  // 函数、比对输出，而不是只比源码文本（文本比不出「两边都漏改」这类问题）。
  {
    const deskFile = path.join(root, "src", "tools", "shopTool", "client-product.js");
    const mobFile = path.join(root, "src", "webview", "mobile", "app.js");
    // 取「常量 + normalizeCodeQuery + parseCodeTok + parseCodeQuery」这一整段：
    // 两个文件里顺序一致，缺一段就说明有人动过结构，直接报错比静默跑偏好
    const sliceRules = (file, label) => {
      const src = fs.readFileSync(file, "utf8");
      const i = src.search(/(?:const|var|let) CODE_TERM_RE/);
      const j = src.search(/function matchCodeRange/);
      if (i < 0 || j < 0 || j <= i) {
        fails.push(`${label}: 编号筛选语法段落定位失败`);
        return null;
      }
      if (!/function normalizeCodeQuery/.test(src.slice(i, j))) {
        fails.push(
          `${label}: 编号筛选段落里找不到 normalizeCodeQuery（全角归一化）—— ` +
            `手机中文输入法打出的全角「～」会被判成写错、一个都不命中`,
        );
        return null;
      }
      try {
        return new Function(
          src.slice(i, j) + "; return { parseCodeQuery, matchCodeQuery: null, normalizeCodeQuery };",
        )();
      } catch (e) {
        fails.push(`${label}: 编号筛选语法段落执行失败（${e && e.message}）`);
        return null;
      }
    };
    const deskQ = sliceRules(deskFile, "client-product.js");
    const mobQ = sliceRules(mobFile, "webview/mobile/app.js");
    if (deskQ && mobQ) {
      const raws = [
        "L1~L33", "1~33", "L1", "a1~a33", "A1~L9,L1~L9", "L9~L1", "A1~L9", "L1~33",
        "007", "A", "", "  L1 ~ L33  ", "L10000~L1",
        // —— 空格分隔（2026-12-03 老板拍板：空格为主、逗号兼容）——
        "A1~A33 L1~L9", "A001 A002 A003", "L1 ~ L9  L20~L30", "A1 A2 A3,A9",
        // —— 全角：手机中文输入法打出来的就是这些（这几条是本轮踩坑补上的）——
        "A1～A33", "1～33", "A1～A33，B1～B22", "A1、A2", "A1　～　A33", "347～348",
      ];
      for (const r of raws) {
        const a = JSON.stringify(deskQ.parseCodeQuery(r));
        const b = JSON.stringify(mobQ.parseCodeQuery(r));
        if (a !== b) {
          fails.push(`编号筛选 parseCodeQuery(${JSON.stringify(r)}) 电脑版/手机版不一致：${a} ⇄ ${b}`);
        }
      }

      // 全角必须真的等价于半角（只比两端一致还不够：两边一起漏改也会"一致"）
      const sameParsed = (r) => {
        const half = JSON.stringify(deskQ.parseCodeQuery(r.replace(/[\uFF5E\u301C]/g, "~").replace(/\uFF0C/g, ",")));
        const full = JSON.stringify(deskQ.parseCodeQuery(r));
        return half === full;
      };
      for (const r of ["A1～A33", "1～33", "A1～A33，B1～B22", "A1　～　A33", "347～348"]) {
        if (!sameParsed(r)) {
          fails.push(
            `编号筛选：全角写法 ${JSON.stringify(r)} 与对应半角解析结果不同 —— ` +
              `手机上用它就筛不出来（中文输入法的波浪号就是全角 U+FF5E）`,
          );
        }
      }
      // 全角波浪号必须解析成有效区间（bad=false），不能判成"写错"
      const badFull = ["A1～A33", "347～348"].filter((r) => deskQ.parseCodeQuery(r).bad);
      if (badFull.length) {
        fails.push(`编号筛选：全角区间被判成写错（bad=true）：${badFull.join(" / ")}`);
      }
      // 反向：短横/「到」不许被当区间符（编号里短横是常见字符，认成区间会把子串搜索悄悄改掉）
      for (const r of ["A1-3", "A1到A3"]) {
        const p = deskQ.parseCodeQuery(r);
        if (!p.bad && p.terms.some((t) => t.kind === "range")) {
          fails.push(`编号筛选：${JSON.stringify(r)} 被当成了区间 —— 编号里的短横/「到」应保持子串搜索`);
        }
      }

      // 空格为主分隔（2026-12-03）：只比两端一致不够，还得钉行为本身
      const countRanges = (r) =>
        deskQ.parseCodeQuery(r).terms.filter((t) => t.kind === "range").length;
      // ① 空格多段必须真拆成多个区间（旧正则 [,，、;；] 根本不认空格，整个串会被当成一段废掉）
      for (const [r, want] of [["A1~A33 L1~L9", 2], ["L1 ~ L9  L20~L30", 2], ["A1~A33 L1~L9 B1~B5", 3]]) {
        const got = countRanges(r);
        if (got !== want) {
          fails.push(
            `编号筛选：空格多段 ${JSON.stringify(r)} 应拆成 ${want} 个区间，实得 ${got} —— ` +
              `空格分隔没生效（老写法 CODE_LIST_RE 不认空格）`,
          );
        }
      }
      // ② 空格版与逗号版解析结果必须一致（同一批编号两种写法不该筛出不同结果）
      for (const r of ["A1~A33 L1~L9", "A001 A002 A003"]) {
        const sp = JSON.stringify(deskQ.parseCodeQuery(r));
        const cm = JSON.stringify(deskQ.parseCodeQuery(r.replace(/ /g, ",")));
        if (sp !== cm) {
          fails.push(`编号筛选：${JSON.stringify(r)} 空格版与逗号版解析不一致（${sp} ⇄ ${cm}）`);
        }
      }
      // ③ ~ 两侧空格不许把区间拆碎：不吸空格的话「L1 ~ L33」按空格分段 = L1 / ~ / L33 三段全废
      {
        const p = deskQ.parseCodeQuery("L1 ~ L33");
        if (p.bad || countRanges("L1 ~ L33") !== 1) {
          fails.push(
            `编号筛选：「L1 ~ L33」应缝回一个区间，实得 bad=${p.bad}、` +
              `range=${countRanges("L1 ~ L33")} —— ~ 两侧空格没被归一化吸掉`,
          );
        }
      }
    }
  }

  if (fails.length === 0) {
    console.log(`✅ parity OK：PRODUCT_FIELDS(FIELD_SPECS) 13 条逐一相等，canonicalCode/applyExpr/calcPrice 行为抽查通过`);
    console.log(`   导入可写字段与 sanitize/norm* 校验行为同步，无漂移`);
    console.log(`   编号筛选语法（L1~L33 那套）：client-product.js ⇄ webview/mobile/app.js 行为一致`);
    console.log(`   来源：${path.relative(root, tsFile)} ⇄ ${path.relative(root, jsFile)}`);
    return;
  }
  console.log(`❌ parity FAIL（${fails.length} 处）`);
  for (const f of fails) {
    console.log("  " + f);
  }
  process.exit(1);
}

main();