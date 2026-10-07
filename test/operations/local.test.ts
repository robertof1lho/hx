import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalOperations, runShell } from "../../src/operations/local.ts";
import { esperarSemProcesso, sleepUnico } from "../proc-util.ts";

// ADR-0027 / SPEC-0014 W6: process groups and pgrep are POSIX-only (the kill-the-group checks use them).
const hasShell = process.platform !== "win32" && !!(Bun.which("bash") ?? Bun.which("sh"));

test.skipIf(!hasShell)(
  "Q05.1/Q05.2: timeout mata o grupo — retorna em < 2 s e não deixa sleep órfão",
  async () => {
    // argv único: outra execução da suíte em paralelo não colide com o pgrep
    const dorme = sleepUnico(31);
    const t0 = performance.now();
    const r = await runShell(`${dorme} | cat`, process.cwd(), 1);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(r.timedOut).toBe(true);
    // a morte do grupo é assíncrona: espera por condição (teto 5 s), não por sleep fixo
    expect(await esperarSemProcesso(dorme)).toBe(true);
  },
  15_000,
);

// S1a: LocalOperations.realpath — a resolução que antes vivia em Sandbox.
// ADR-0027 / SPEC-0014 W6: symlinks need admin or developer mode on Windows.
test.skipIf(process.platform === "win32")(
  "S1a.12: LocalOperations.realpath resolve symlink, ancestral existente e symlink pendente",
  () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "hx-lrp-")));
    const root = join(base, "raiz");
    const fora = join(base, "fora");
    mkdirSync(join(root, "sub"), { recursive: true });
    mkdirSync(fora);
    symlinkSync(fora, join(root, "link"));
    symlinkSync(join(fora, "nao-existe"), join(root, "pendente"));
    symlinkSync("pendente", join(root, "cadeia")); // symlink → symlink pendente
    const ops = new LocalOperations(root);
    expect(ops.realpath(join(root, "sub"))).toBe(join(root, "sub"));
    expect(ops.realpath(join(root, "sub", "a", "b.txt"))).toBe(join(root, "sub"));
    expect(ops.realpath(join(root, "link", "a", "b.txt"))).toBe(fora);
    expect(ops.realpath(join(root, "pendente"))).toBe(fora);
    expect(ops.realpath(join(root, "cadeia"))).toBe(fora);
  },
);

// ADR-0027 / SPEC-0014 W6: symlinks need admin or developer mode on Windows.
test.skipIf(process.platform === "win32")(
  "S1a.13: LocalOperations.realpath falha (não loopa) com ciclo de symlinks",
  () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "hx-lrp-ciclo-")));
    symlinkSync(join(root, "b"), join(root, "a"));
    symlinkSync(join(root, "a"), join(root, "b"));
    expect(() => new LocalOperations(root).realpath(join(root, "a"))).toThrow();
  },
);
