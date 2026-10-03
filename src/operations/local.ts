// paridade: reference/harness/operations/{__init__,local}.py (parte usada pela Fase 1)
// O backend local — filesystem e subprocess. grep/find/shell delegam a `run()`,
// o que os torna backend-agnósticos.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

// Least-common-denominator: só as operações que as ferramentas de fato precisam.
export interface Operations {
  root: string;
  readText(path: string): string;
  writeText(path: string, content: string): void;
  exists(path: string): boolean;
  isDir(path: string): boolean;
  listEntries(path: string): [string, boolean][];
  run(cmd: string, timeoutS: number): Promise<RunResult>;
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

export async function runShell(cmd: string, cwd: string, timeoutS: number): Promise<RunResult> {
  const shell = Bun.which("bash") ?? Bun.which("sh");
  const argv = shell ? [shell, "-c", cmd] : ["cmd", "/c", cmd];
  const proc = Bun.spawn(argv, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: process.env,
    detached: true,
  });
  let timedOut = false;
  const t = setTimeout(() => {
    timedOut = true;
    killGroup(proc);
  }, timeoutS * 1000);
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  clearTimeout(t);
  return {
    exitCode,
    stdout,
    stderr: timedOut ? `timeout de ${timeoutS}s excedido` : stderr,
    timedOut,
  };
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

  run(cmd: string, timeoutS: number): Promise<RunResult> {
    return runShell(cmd, this.root, timeoutS);
  }
}
