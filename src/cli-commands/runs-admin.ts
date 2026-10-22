// decisão: ADR-0039 (hx pause/continue/runs rm e hx observatorio)
// decisão: ADR-0041 (TUI do observatório embutida no binário; hx observatorio serve)
// `hx pause <runId>` · `hx continue <runId>` · `hx runs rm <runId> [--force]` ·
// `hx runs rename <runId> "<nome>"` · `hx observatorio`.
// `hx projects rm <raiz> [--runs] [--force]` · `hx projects show <raiz>` (src/observability/project-admin.ts).
// Pausar/continuar/apagar moram em src/observability/run-admin.ts (o MCP usa o mesmo módulo); aqui
// só o argv, a pasta do run (`--root` ou o registro central) e o código de saída.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type BuildId, buildString, checkoutBuild } from "../../observatorio/src/build-id.ts";
import type { Config as ObservatorioConfig } from "../../observatorio/src/config.ts";
import { globalConfigDir } from "../config/index.ts";
import { forgetProject, showProject } from "../observability/project-admin.ts";
import {
  type AdminDeps,
  type AdminResult,
  continueRun,
  deleteRun,
  isRunId,
  locateRunDir,
  pauseRun,
  renameRun,
} from "../observability/run-admin.ts";
import { getBuildInfo } from "../version.ts";

export interface RunsAdminIo {
  out: (line: string) => void;
  err: (line: string) => void;
}

const defaultIo: RunsAdminIo = {
  out: (l) => console.log(l),
  err: (l) => console.error(l),
};

function report(r: AdminResult, io: RunsAdminIo): number {
  (r.ok ? io.out : io.err)(r.ok ? r.message : `hx: ${r.message}`);
  return r.ok ? 0 : 1;
}

/** Primeiro argumento que não é flag. */
function firstPositional(args: string[]): string | undefined {
  return args.find((a) => !a.startsWith("--"));
}

const RUNS_USAGE =
  'uso: hx runs rm <runId> [--force] [--root <projeto>] · hx runs rename <runId> "<nome>" [--root <projeto>]';

/**
 * `hx pause|continue|runs` — devolve o código de saída. `root` é a raiz do projeto (ou worktree)
 * onde o run mora; sem a pasta ali, o run é procurado no registro central (`$HX_HOME`).
 */
export async function runsAdminCommand(
  cmd: "pause" | "continue" | "runs",
  args: string[],
  root: string,
  deps: AdminDeps,
  io: RunsAdminIo = defaultIo,
): Promise<number> {
  if (cmd === "runs") {
    const [sub, ...rest] = args;
    const positionals = rest.filter((a) => !a.startsWith("--"));
    const id = positionals[0];
    const name = sub === "rename" ? positionals[1] : undefined;
    if ((sub !== "rm" && sub !== "rename") || !id || (sub === "rename" && !name?.trim())) {
      io.err(RUNS_USAGE);
      return 2;
    }
    if (!isRunId(id)) {
      io.err(`hx: runId inválido: ${id}`);
      return 2;
    }
    const dir = locateRunDir(id, root, deps.home);
    if (sub === "rename") return report(renameRun(dir, name ?? "", deps), io);
    return report(await deleteRun(dir, { force: rest.includes("--force") }, deps), io);
  }
  const id = firstPositional(args);
  if (!id) {
    io.err(`uso: hx ${cmd} <runId> [--root <projeto>]`);
    return 2;
  }
  if (!isRunId(id)) {
    io.err(`hx: runId inválido: ${id}`);
    return 2;
  }
  const dir = locateRunDir(id, root, deps.home);
  return report(cmd === "pause" ? pauseRun(dir, deps) : continueRun(dir, deps), io);
}

const PROJECTS_USAGE = "uso: hx projects rm <raiz> [--runs] [--force] · hx projects show <raiz>";

/**
 * `hx projects rm <raiz> [--runs] [--force]` esquece o projeto no observatório (com `--runs`, apaga
 * antes os runs dele); `hx projects show <raiz>` o mostra de novo. Pede caminho, não nome: nomes de
 * projeto colidem. Código de saída: 0 ok, 1 recusado, 2 uso.
 */
export async function projectsAdminCommand(
  args: string[],
  deps: AdminDeps,
  io: RunsAdminIo = defaultIo,
): Promise<number> {
  const [sub, ...rest] = args;
  const root = firstPositional(rest);
  if ((sub !== "rm" && sub !== "show") || !root) {
    io.err(PROJECTS_USAGE);
    return 2;
  }
  if (sub === "show") return report(showProject(resolve(root), deps), io);
  const r = await forgetProject(
    resolve(root),
    { deleteRuns: rest.includes("--runs"), force: rest.includes("--force") },
    deps,
  );
  return report(r, io);
}

/** Pasta do observatório no checkout do hx (`<raiz>/observatorio`), ou `null` no binário compilado. */
export function observatorioDir(hxRoot: string): string | null {
  const dir = join(hxRoot, "observatorio");
  return existsSync(join(dir, "src", "server.ts")) && existsSync(join(dir, "tui", "go.mod"))
    ? dir
    : null;
}

export const OBSERVATORIO_SEM_FONTE =
  "hx observatorio: este binário foi compilado sem a TUI do observatório e não há o repositório do hx (pasta observatorio/).\n" +
  "Instale um binário de release (traz a TUI embutida) ou rode do repositório: cd <repo-do-hx> && bun src/cli.ts observatorio\n" +
  "(ou, dentro de observatorio/: bun run tui)";

/** TUI (Go) embutida no binário por `scripts/build.mjs` (`src/_observatorio-tui.ts`). */
export interface EmbeddedTui {
  hash: string;
  name: string;
  read: () => Promise<Uint8Array>;
}

async function embeddedTui(): Promise<EmbeddedTui | null> {
  try {
    // @ts-ignore - arquivo gerado em build (scripts/build.mjs); ausente no código-fonte
    const m = await import("../_observatorio-tui.ts");
    const t = m.OBSERVATORIO_TUI as { path: string; hash: string; name: string } | undefined;
    if (!t) return null;
    return { hash: t.hash, name: t.name, read: async () => await Bun.file(t.path).bytes() };
  } catch {
    return null; // código-fonte ou build sem a TUI
  }
}

/**
 * Grava a TUI embutida em `<home>/observatorio/<hash>/` uma vez por versão (o executável precisa
 * de arquivo real). Escreve num temporário e renomeia: dois `hx observatorio` juntos não deixam
 * binário pela metade.
 */
async function materializeTui(home: string, tui: EmbeddedTui): Promise<string> {
  const dir = join(home, "observatorio", tui.hash);
  const path = join(dir, tui.name);
  if (existsSync(path)) return path;
  mkdirSync(dir, { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, await tui.read(), { mode: 0o755 });
  chmodSync(tmp, 0o755);
  renameSync(tmp, path);
  return path;
}

type Spawn = (argv: string[], cwd: string, env?: Record<string, string>) => Promise<number>;

const realSpawn: Spawn = async (argv, cwd, env) => {
  const child = Bun.spawn(argv, {
    cwd,
    ...(env ? { env: { ...process.env, ...env } } : {}),
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    windowsHide: true,
  });
  return await child.exited;
};

/**
 * `hx observatorio`: abre a TUI (Go) do observatório; ela sobe a API se ela não estiver no ar e a
 * encerra ao sair (observatorio/tui/launcher.go). Do checkout, `bun run tui` em observatorio/
 * (compila a TUI e a API é `bun src/server.ts`). No binário, a TUI embutida é extraída para
 * `$HX_HOME/observatorio/<hash>/` e sobe a API pelo próprio hx (`hx observatorio serve`).
 */
export async function observatorioCommand(
  hxRoot: string,
  deps: {
    bun?: string;
    spawn?: Spawn;
    io?: RunsAdminIo;
    /** Build deste hx (`HX_OBSERVATORIO_BUILD` da TUI); padrão: BUILD_INFO no binário, package.json+commit no checkout. */
    build?: BuildId;
    home?: string;
    exe?: string;
    embedded?: () => Promise<EmbeddedTui | null>;
  } = {},
): Promise<number> {
  const io = deps.io ?? defaultIo;
  const spawn = deps.spawn ?? realSpawn;
  const dir = observatorioDir(resolve(hxRoot));
  if (dir) {
    // `bun run tui` recompila a TUI (go build incremental) a cada abertura. A API do checkout
    // (`bun src/server.ts`) se identifica pela versão do package.json mais o commit; uma API de
    // outro build que ficou na porta é trocada pela TUI (observatorio/tui/stale.go).
    const build = buildString(deps.build ?? checkoutBuild(resolve(hxRoot)));
    return spawn([deps.bun ?? process.execPath, "run", "tui"], dir, {
      HX_OBSERVATORIO_BUILD: build,
    });
  }
  const tui = await (deps.embedded ?? embeddedTui)();
  if (!tui) {
    io.err(OBSERVATORIO_SEM_FONTE);
    return 2;
  }
  const home = deps.home ?? globalConfigDir();
  const path = await materializeTui(home, tui);
  // A TUI fala com a porta do mesmo observatorio.toml que o `hx observatorio serve` lê; sem o
  // `--api`, ela usaria sempre a 4317 e uma `port` declarada no arquivo ficaria sem efeito.
  const { loadConfig } = await import("../../observatorio/src/config.ts");
  const port = loadConfig(join(home, "observatorio.toml")).port;
  // A TUI compara este build com o da API que achar na porta e troca uma API de outro build (um
  // `hx observatorio serve` antigo, de antes de reinstalar o hx-exe).
  return spawn([path, "--api", `http://127.0.0.1:${port}`], process.cwd(), {
    HX_OBSERVATORIO_EXE: deps.exe ?? process.execPath,
    HX_OBSERVATORIO_BUILD: buildString(deps.build ?? getBuildInfo()),
  });
}

/**
 * `hx observatorio serve [observatorio.toml]`: a API do observatório neste processo (o que a TUI do
 * binário sobe). Config: o argumento, ou `$HX_HOME/observatorio.toml` (sem ele, o padrão do
 * observatório). `HX_EXE` faz a API pausar/apagar runs por este mesmo executável.
 */
export async function observatorioServe(
  args: string[],
  deps: {
    home?: string;
    exe?: string;
    env?: Record<string, string | undefined>;
    io?: RunsAdminIo;
    build?: BuildId;
    start?: (config: ObservatorioConfig, deps: { build: BuildId }) => { port: number | undefined };
    wait?: () => Promise<void>;
  } = {},
): Promise<number> {
  const io = deps.io ?? defaultIo;
  const env = deps.env ?? process.env;
  env.HX_EXE = deps.exe ?? process.execPath;
  const path = args[0] ?? join(deps.home ?? globalConfigDir(), "observatorio.toml");
  const { loadConfig } = await import("../../observatorio/src/config.ts");
  const config = loadConfig(path);
  for (const w of config.warnings ?? []) io.err(`aviso: ${w}`);
  const start = deps.start ?? (await import("../../observatorio/src/server.ts")).startServer;
  // `/api/version` responde com o build deste binário: a TUI compara com o dela (ADR-0041).
  const server = start(config, {
    build: deps.build ?? { version: getBuildInfo().version, commit: getBuildInfo().commit },
  });
  io.out(`observatório em http://localhost:${server.port}`);
  await (deps.wait ?? (() => new Promise<void>(() => {})))();
  return 0;
}
