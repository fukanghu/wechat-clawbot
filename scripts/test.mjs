import esbuild from "esbuild";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";

mkdirSync("tests/.build", { recursive: true });

await esbuild.build({
  entryPoints: ["src/core.ts"],
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node20",
  outfile: "tests/.build/core.mjs",
  logLevel: "info",
});

const result = spawnSync(process.execPath, ["--test", "tests/core.test.mjs"], {
  stdio: "inherit",
});

process.exit(result.status ?? 1);
