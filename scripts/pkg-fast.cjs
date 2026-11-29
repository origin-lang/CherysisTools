/**
 * 快速打包：设 CHERY_FAST=1 走跟 `pnpm run package` 完全同一条 vsce 链
 * （vsce-pnpm package → prepublish 闸门只 compile → check-package），
 * 差别只在跳过四项检查（见 prepublish-gate.cjs）。
 * 用法：`pnpm run package:fast`
 */
const { spawnSync } = require("child_process");

const r = spawnSync("pnpm", ["run", "package"], {
  stdio: "inherit",
  shell: true,
  env: Object.assign({}, process.env, { CHERY_FAST: "1" }),
});
process.exit(r.status || 0);
