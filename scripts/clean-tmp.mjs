// Remove lixo de testes antigo do /tmp (> 60 min): ai-jail-deny-dir.*, ai-jail-empty.*, bwrap-*, hx-*.
import { chmodSync, lstatSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.HX_CLEAN_TMP_DIR ?? "/tmp";
const maxAgeMs = Number(process.env.HX_CLEAN_TMP_MIN ?? 60) * 60_000;
const re = /^(ai-jail-deny-dir\.|ai-jail-empty\.|bwrap-|hx-)/;
// ai-jail-deny-dir.* tem modo 000: devolve permissão antes de remover.
function unlock(d) {
  try {
    chmodSync(d, 0o700);
    for (const e of readdirSync(d)) {
      const q = join(d, e);
      if (lstatSync(q).isDirectory()) unlock(q);
    }
  } catch {}
}
let n = 0;
for (const name of readdirSync(dir)) {
  if (!re.test(name)) continue;
  const p = join(dir, name);
  try {
    if (Date.now() - statSync(p).mtimeMs < maxAgeMs) continue;
    try {
      rmSync(p, { recursive: true, force: true });
    } catch {
      unlock(p);
      rmSync(p, { recursive: true, force: true });
    }
    n++;
  } catch {}
}
console.log(`clean:tmp removeu ${n} entradas de ${dir}`);
