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
import { afterAll, beforeEach } from "bun:test";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setLogPayloads } from "../src/kernel/redact.ts";

const realTmp = process.env.HX_TEST_REAL_TMPDIR ?? tmpdir();
const base = mkdtempSync(join(realTmp, "hx-bun-test-"));
process.env.HX_TEST_TMP_BASE = base;
process.env.TMPDIR = base;
// Piso de perfis/skills do checkout (src/config/builtin-floor.ts `builtinFloor`): desligado nos testes —
// cada teste monta os perfis que usa; sem isto os do hx entrariam em todo projeto temporário.
process.env.HX_VANILLA_DIR ??= "";
// Registro central de runs e demais estado em $HX_HOME: nunca no ~/.hx real de quem roda a suíte.
// Sempre sobrescrito: um HX_HOME herdado (shell do operador, portão de um run do hx) apontaria a
// suíte para o estado real (registro de runs, pricing.json, config global).
process.env.HX_HOME = join(base, "hx-home");
// SPEC-0013 Q48: a suíte sobe vários `hx run`/`hx check` em paralelo (e roda enquanto o operador
// tem um run aberto); a trava de um run por máquina fica para os testes que a exercitam.
process.env.HX_ALLOW_PARALLEL ??= "1";
// ADR-0048: o `hx run` renova o pricing.json sozinho; na suíte, nunca rede (os testes da
// renovação injetam um fetch falso).
process.env.HX_NO_PRICES_REFRESH = "1";
// ADR-0046 (emenda 2026-10-22): sem systemd o hx sobe o proxy e o shim sozinho; na suíte, nunca
// processo de verdade (os testes do autostart injetam o próprio env).
process.env.HX_NO_AUTOSTART = "1";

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

function removeBase(): void {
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

// `--rerun-each` roda o afterAll global ao fim de CADA passada, mas o preload uma vez só, e o
// topo dos módulos de teste (mkdtemp em tmpdir()) roda antes de qualquer beforeAll da passada
// seguinte. Nesse modo o afterAll só esvazia o base; sobra um diretório vazio, que o
// `clean:tmp` varre. O Bun não expõe a flag em process.argv: lê a linha de comando do
// processo. Sem `/proc` (o macOS, quando ainda era suportado; hoje
// só Ubuntu, ADR-0023) a leitura falhava, `rerun` virava false e a 2ª passada quebrava com
// ENOENT. O `ps` fica como reserva para um ambiente sem `/proc`. `HX_TEST_NO_PROC=1` força esse caminho para testá-lo no Linux.
function hasRerunFlag(args: string[]): boolean {
  return args.some((a) => a.startsWith("--rerun-each"));
}
function rerunEach(): boolean {
  if (!process.env.HX_TEST_NO_PROC) {
    try {
      return hasRerunFlag(readFileSync("/proc/self/cmdline", "utf8").split("\0"));
    } catch {
      // sem /proc (macOS): cai no ps
    }
  }
  try {
    const ps = Bun.spawnSync(["ps", "-o", "command=", "-p", String(process.pid)]);
    return hasRerunFlag(new TextDecoder().decode(ps.stdout).trim().split(/\s+/));
  } catch {
    return false;
  }
}
const rerun = rerunEach();

// O payload de LLM é estado de módulo (`src/kernel/redact.ts`) e todo Orchestrator o liga por
// padrão (config): sem este reset, um teste herdaria o que o anterior ligou e o resultado
// dependeria da ordem (a CI e o `--randomize` pegaram isso). Cada teste parte do padrão do módulo.
beforeEach(() => {
  setLogPayloads(false);
});

afterAll(() => {
  removeBase();
  if (rerun) mkdirSync(base, { recursive: true });
});
process.on("exit", removeBase);
const signals = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const;
for (const [sig, code] of Object.entries(signals)) {
  process.on(sig, () => {
    removeBase();
    process.exit(code);
  });
}
