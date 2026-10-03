// Preload do `bun test` (bunfig.toml [test] preload) — higiene do /tmp.
//
// Por que existe: testes criam diretórios temporários (mkdtemp em tmpdir(),
// ai-jail-deny-dir.*, ai-jail-empty.*, bwrap-*, hx-*) e nem sempre os removem;
// o /tmp (tmpfs) já lotou por espaço e por inodes. Aqui, cada execução cria um
// diretório base único e aponta TMPDIR para ele; assim `os.tmpdir()` e todo
// subprocesso (ai-jail, git, bun) herdam o TMPDIR e o lixo cai dentro do base,
// removido ao final (afterAll e também exit/SIGINT/SIGTERM/SIGHUP).
// Caminhos literais "/tmp/..." continuam apontando para o /tmp real.
// Lixo antigo de execuções anteriores: `bun run clean:tmp`.
import { afterAll } from "bun:test";
import { chmodSync, lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const realTmp = process.env.HX_TEST_REAL_TMPDIR ?? tmpdir();
const base = mkdtempSync(join(realTmp, "hx-bun-test-"));
process.env.HX_TEST_TMP_BASE = base;
process.env.TMPDIR = base;

// Bun.spawn/spawnSync herdam o env *original* do processo, não as mudanças em
// process.env; sem env explícito, injeta o process.env atual (com TMPDIR novo).
type AnyFn = (...a: unknown[]) => unknown;
for (const name of ["spawn", "spawnSync"] as const) {
  const orig = Bun[name] as unknown as AnyFn;
  const wrapped: AnyFn = (...a) => {
    const i = Array.isArray(a[0]) ? 1 : 0;
    const opts = (a[i] ?? {}) as Record<string, unknown>;
    if (opts.env === undefined) a[i] = { ...opts, env: process.env };
    return orig.apply(Bun, a);
  };
  (Bun as unknown as Record<string, AnyFn>)[name] = wrapped;
}

// Diretórios criados pelo ai-jail (ai-jail-deny-dir.*) têm modo 000 e fazem o
// rmSync falhar com EACCES: devolve permissão de baixo para cima antes de remover.
function unlock(dir: string): void {
  try {
    chmodSync(dir, 0o700);
    for (const e of readdirSync(dir)) {
      const p = join(dir, e);
      if (lstatSync(p).isDirectory()) unlock(p);
    }
  } catch {
    // melhor esforço
  }
}

let cleaned = false;
function cleanup(): void {
  if (cleaned) return;
  cleaned = true;
  try {
    rmSync(base, { recursive: true, force: true });
  } catch {
    unlock(base);
    try {
      rmSync(base, { recursive: true, force: true });
    } catch {
      // melhor esforço
    }
  }
}

afterAll(cleanup);
process.on("exit", cleanup);
const signals = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;
for (const [sig, code] of Object.entries(signals)) {
  process.on(sig, () => {
    cleanup();
    process.exit(code);
  });
}
