#!/usr/bin/env node
/**
 * `npm test` do wrapper: confere que `bin/hx.js` acha o binário e que ele responde a `version`.
 */

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const hxJs = join(dirname(fileURLToPath(import.meta.url)), "hx.js");
const res = spawnSync(process.execPath, [hxJs, "version"], { encoding: "utf-8" });
if (res.status === 0 && res.stdout.includes("hx version")) {
  console.log(`ok: ${res.stdout.trim().split("\n")[0]}`);
  process.exit(0);
}
console.error(`falhou (saída ${res.status}):\n${res.stdout}${res.stderr}`);
console.error("Confira se o postinstall baixou o binário em bin/ (ou defina HX_BINARY).");
process.exit(1);
