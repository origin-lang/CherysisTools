/**
 * 打包前的检查闸门（2026-11-29 老板：「打包不就是执行命令吗，为啥这么久，如何能快一些」）。
 *
 * 之前慢的原因：vsce 打包会自动执行 vscode:prepublish，而它串着 5 个步骤 ——
 *   compile(tsc) + check:parity + check:webserver + check:server(207 组用例) + check:mobile(295 个 id)
 * 加上 vsce 本身要压 3780 个文件 ≈ 一分多钟。
 *
 * 两条路：
 *   pnpm run package       —— 发布用，完整链一个不省（默认）。
 *   pnpm run package:fast  —— 平时小改动用，CHERY_FAST=1 只 compile，四项检查跳过。
 *                             前提：这批改动已经各自 E2E / 静态断言验证过，打包前该跑的回归别省。
 * check:package（清单 117 条 + 禁入项扫描）两条路都照跑 —— 它不耗时，守的是包完整性。
 */
const { spawnSync } = require("child_process");

function run(script) {
  console.log("> pnpm run " + script);
  const r = spawnSync("pnpm", ["run", script], { stdio: "inherit", shell: true });
  if (r.status !== 0) {
    console.error("❌ " + script + " 没过，打包中止");
    process.exit(r.status || 1);
  }
}

run("compile");
if (process.env.CHERY_FAST === "1") {
  console.log("⚡ package:fast：跳过 parity / webserver / server / mobile 四项检查（改动需已各自验证过）");
} else {
  ["check:parity", "check:webserver", "check:server", "check:mobile"].forEach(run);
}
