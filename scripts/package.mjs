import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";

const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
const out = `release/wechat-clawbot-${manifest.version}.zip`;

mkdirSync("release", { recursive: true });
rmSync(out, { force: true });

execFileSync(
  "zip",
  ["-j", out, "main.js", "manifest.json", "styles.css"],
  { stdio: "inherit" },
);

console.log(`\n打包完成：${out}`);
console.log("解压后把 manifest.json / main.js / styles.css 放进：");
console.log("  <你的Vault>/.obsidian/plugins/wechat-clawbot/");
