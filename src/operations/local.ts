// paridade: reference/harness/operations/{__init__,local}.py (parte usada pela Fase 1)
// O backend local — filesystem e subprocess. grep/find/shell delegam a `run()`,
// o que os torna backend-agnósticos.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";

export interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** SPEC-0013 Q20: o sinal do chamador abortou o comando (grupo morto). */
  aborted?: boolean;
}

// Least-common-denominator: só as operações que as ferramentas de fato precisam.
export interface Operations {
  root: string;
  readText(path: string): string;
  writeText(path: string, content: string): void;
  exists(path: string): boolean;
  isDir(path: string): boolean;
  listEntries(path: string): [string, boolean][];
  /**
   * S1a (SPEC-0013 Q27): caminho real (sem symlink) de `path`, resolvido DENTRO do
   * backend. Se `path` não existe, o do ancestral existente mais próximo; um
   * symlink pendente conta pelo destino. Lança se não conseguir resolver — quem
   * usa para conter caminho deve tratar como negação. Síncrono como `exists`/
   * `readText`. Opcional: backend sem ele (jail) fica só com a checagem textual.
   */
  realpath?(path: string): string;
  run(cmd: string, timeoutS: number, signal?: AbortSignal): Promise<RunResult>;
}

// Comandos de search.ts e dos portões são POSIX (find, grep -E, test, pipes).
// No Windows, se um shell POSIX está no PATH (Git Bash traz `bash`), roda por ele.
// SPEC-0013 Q05: o processo sobe como líder de grupo (`detached`) e o timeout
// mata o GRUPO inteiro — `proc.kill()` só no shell deixava `sleep 30 | cat` vivo.
export function killGroup(proc: {
  pid: number;
  kill(signal?: number | NodeJS.Signals): void;
}): void {
  try {
    process.kill(-proc.pid, "SIGKILL");
  } catch {
    proc.kill("SIGKILL"); // Windows / grupo já encerrado
  }
}

/** Resultado de um comando abortado antes de/ durante a execução (Q20). */
export function abortedResult(stdout = "", stderr = ""): RunResult {
  return {
    exitCode: -1,
    stdout,
    stderr: stderr || "abortado pelo chamador",
    timedOut: false,
    aborted: true,
  };
}

/**
 * Espera um processo já criado com teto de tempo e sinal (SPEC-0013 Q05/Q20):
 * estourar o timeout ou abortar o sinal chama `kill` (o grupo, no local).
 */
export async function awaitProc(
  proc: {
    stdout: ReadableStream<Uint8Array>;
    stderr: ReadableStream<Uint8Array>;
    exited: Promise<number>;
  },
  timeoutS: number,
  kill: () => void,
  signal?: AbortSignal,
): Promise<RunResult> {
  let timedOut = false;
  let aborted = false;
  const t = setTimeout(() => {
    timedOut = true;
    kill();
  }, timeoutS * 1000);
  const onAbort = () => {
    aborted = true;
    kill();
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (aborted) return abortedResult(stdout, stderr);
    return {
      exitCode,
      stdout,
      stderr: timedOut ? `timeout de ${timeoutS}s excedido` : stderr,
      timedOut,
    };
  } finally {
    clearTimeout(t);
    signal?.removeEventListener("abort", onAbort);
  }
}

export async function runShell(
  cmd: string,
  cwd: string,
  timeoutS: number,
  signal?: AbortSignal,
): Promise<RunResult> {
  if (signal?.aborted) return abortedResult();
  const shell = Bun.which("bash") ?? Bun.which("sh");
  const argv = shell ? [shell, "-c", cmd] : ["cmd", "/c", cmd];
  const proc = Bun.spawn(argv, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: process.env,
    detached: true,
  });
  return awaitProc(proc, timeoutS, () => killGroup(proc), signal);
}

export class LocalOperations {
  readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  readText(path: string): string {
    return readFileSync(path, "utf8");
  }

  writeText(path: string, content: string): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, "utf8");
  }

  exists(path: string): boolean {
    return existsSync(path);
  }

  isDir(path: string): boolean {
    try {
      return statSync(path).isDirectory();
    } catch {
      return false;
    }
  }

  listEntries(path: string): [string, boolean][] {
    return readdirSync(path, { withFileTypes: true }).map((e) => [e.name, e.isDirectory()]);
  }

  realpath(path: string): string {
    return localRealpath(path, 0);
  }

  run(cmd: string, timeoutS: number, signal?: AbortSignal): Promise<RunResult> {
    return runShell(cmd, this.root, timeoutS, signal);
  }
}

const MAX_SYMLINK_HOPS = 40;

function lexists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

// Sobe até o ancestral que existe (lstat: symlink pendente existe) e resolve ele.
// Symlink pendente: realpathSync falha com ENOENT; segue o destino do link.
function localRealpath(path: string, hops: number): string {
  if (hops > MAX_SYMLINK_HOPS) throw new Error(`symlinks demais ao resolver ${path}`);
  let probe = resolve(path);
  while (!lexists(probe)) {
    const up = dirname(probe);
    if (up === probe) break;
    probe = up;
  }
  try {
    return realpathSync(probe);
  } catch (e) {
    if (!lstatSync(probe, { throwIfNoEntry: false })?.isSymbolicLink()) throw e;
    return localRealpath(resolve(dirname(probe), readlinkSync(probe)), hops + 1);
  }
}
