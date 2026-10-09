// decisão: ADR-0039 (hx pause/continue/runs rm e hx observatorio)
// `hx pause <runId>` · `hx continue <runId>` · `hx runs rm <runId> [--force]` · `hx observatorio`.
// Pausar/continuar/apagar moram em src/observability/run-admin.ts (o MCP usa o mesmo módulo); aqui
// só o argv, a pasta do run (`--root` ou o registro central) e o código de saída.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  type AdminDeps,
  type AdminResult,
  continueRun,
  deleteRun,
  isRunId,
  locateRunDir,
  pauseRun,
} from "../observability/run-admin.ts";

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
    const id = firstPositional(rest);
    if (sub !== "rm" || !id) {
      io.err("uso: hx runs rm <runId> [--force] [--root <projeto>]");
      return 2;
    }
    if (!isRunId(id)) {
      io.err(`hx: runId inválido: ${id}`);
      return 2;
    }
    const dir = locateRunDir(id, root, deps.home);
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

/** Pasta do observatório no checkout do hx (`<raiz>/observatorio`), ou `null` no binário compilado. */
export function observatorioDir(hxRoot: string): string | null {
  const dir = join(hxRoot, "observatorio");
  return existsSync(join(dir, "src", "server.ts")) && existsSync(join(dir, "tui", "go.mod"))
    ? dir
    : null;
}

export const OBSERVATORIO_SEM_FONTE =
  "hx observatorio: o observatório só roda a partir do repositório do hx (pasta observatorio/), que não vem no binário instalado.\n" +
  "Clone o repositório do hx e rode lá: cd <repo-do-hx> && bun src/cli.ts observatorio\n" +
  "(ou, dentro de observatorio/: bun run tui)";

/**
 * `hx observatorio`: compila e abre a TUI (Go) do observatório; ela sobe a API (`bun src/server.ts`)
 * se ela não estiver no ar e a encerra ao sair (observatorio/tui/launcher.go). O mesmo que
 * `bun run tui` dentro de observatorio/.
 */
export async function observatorioCommand(
  hxRoot: string,
  deps: {
    bun?: string;
    spawn?: (argv: string[], cwd: string) => Promise<number>;
    io?: RunsAdminIo;
  } = {},
): Promise<number> {
  const io = deps.io ?? defaultIo;
  const dir = observatorioDir(resolve(hxRoot));
  if (!dir) {
    io.err(OBSERVATORIO_SEM_FONTE);
    return 2;
  }
  const spawn =
    deps.spawn ??
    (async (argv: string[], cwd: string) => {
      const child = Bun.spawn(argv, {
        cwd,
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      });
      return await child.exited;
    });
  return spawn([deps.bun ?? process.execPath, "run", "tui"], dir);
}
