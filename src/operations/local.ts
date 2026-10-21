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
import { dirname, resolve, win32 } from "node:path";
import { spawnAsOomVictim } from "../kernel/resources.ts";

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
// ADR-0027 / SPEC-0014 W4: no Windows não há grupo POSIX; `taskkill /T` derruba a árvore.
export function killGroup(
  proc: {
    pid: number;
    kill(signal?: number | NodeJS.Signals): void;
  },
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform === "win32") {
    try {
      Bun.spawnSync(["taskkill", "/T", "/F", "/PID", String(proc.pid)], {
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: true,
      });
    } catch {
      // taskkill ausente: cai no kill do próprio processo
    }
    proc.kill("SIGKILL");
    return;
  }
  try {
    process.kill(-proc.pid, "SIGKILL");
  } catch {
    proc.kill("SIGKILL"); // grupo já encerrado
  }
}

/** Shell que roda `run_command` e os portões no backend local (ADR-0027 / SPEC-0014 W4). */
export interface ShellChoice {
  kind: "bash" | "sh" | "cmd";
  /** Executável resolvido (caminho absoluto quando achado no PATH). */
  path: string;
  argv(cmd: string): string[];
  /** `cmd.exe /s /c "<cmd>"` precisa da linha sem o escape de aspas do MSVCRT. */
  windowsVerbatimArguments: boolean;
}

export interface ShellProbe {
  platform?: NodeJS.Platform;
  which?: (bin: string) => string | null;
  exists?: (path: string) => boolean;
}

// `C:\Windows\System32\bash.exe` e o alias da Store são o lançador do WSL, não o Git Bash:
// rodariam o comando em outra máquina (a distro Linux), com outro filesystem.
function isWslLauncher(path: string): boolean {
  const p = path.replace(/\//g, "\\").toLowerCase();
  return p.includes("\\windows\\system32\\") || p.includes("\\windowsapps\\");
}

// O instalador do Git for Windows põe só `<Git>\cmd` no PATH por padrão; o `bash.exe` fica em
// `<Git>\bin`. A partir do `git.exe` achado, tenta os dois layouts (`cmd\` e `mingw64\bin\`).
function gitBashFromGit(gitExe: string, exists: (p: string) => boolean): string | null {
  const dir = win32.dirname(gitExe);
  for (const up of [[".."], ["..", ".."]]) {
    const bash = win32.resolve(dir, ...up, "bin", "bash.exe");
    if (exists(bash)) return bash;
  }
  return null;
}

/**
 * ADR-0027 / SPEC-0014 W4: escolhe o shell. Fora do Windows, `bash` → `sh` do PATH (ou
 * `/bin/sh`). No Windows, o `bash` do Git for Windows (PATH, sem o lançador do WSL, ou ao lado
 * do `git.exe`) e, sem ele, `cmd.exe /d /s /c`. `probe` existe para teste.
 */
export function selectShell(probe: ShellProbe = {}): ShellChoice {
  const platform = probe.platform ?? process.platform;
  const which = probe.which ?? ((bin: string) => Bun.which(bin));
  const exists = probe.exists ?? existsSync;
  const posixShell = (kind: "bash" | "sh", path: string): ShellChoice => ({
    kind,
    path,
    argv: (cmd) => [path, "-c", cmd],
    windowsVerbatimArguments: false,
  });
  if (platform !== "win32") {
    const bash = which("bash");
    if (bash) return posixShell("bash", bash);
    return posixShell("sh", which("sh") ?? "/bin/sh");
  }
  const bash = which("bash");
  if (bash && !isWslLauncher(bash)) return posixShell("bash", bash);
  const gitExe = which("git");
  const gitBash = gitExe ? gitBashFromGit(gitExe, exists) : null;
  if (gitBash) return posixShell("bash", gitBash);
  const sh = which("sh");
  if (sh && !isWslLauncher(sh)) return posixShell("sh", sh);
  const cmdExe = which("cmd.exe") ?? "cmd.exe";
  return {
    kind: "cmd",
    path: cmdExe,
    argv: (cmd) => [cmdExe, "/d", "/s", "/c", `"${cmd}"`],
    windowsVerbatimArguments: true,
  };
}

/**
 * Frase para o `<run_context>` (inglês, texto para o modelo): qual shell roda os comandos. Sem o
 * caminho absoluto, para o prompt não mudar de uma máquina para outra.
 */
export function describeShell(
  shell: ShellChoice = selectShell(),
  platform: NodeJS.Platform = process.platform,
): string {
  if (shell.kind === "cmd") {
    return "cmd.exe /d /s /c on Windows — not a POSIX shell: bash syntax and POSIX tools such as grep, find and head are unavailable (installing Git for Windows provides bash)";
  }
  const where = platform === "win32" ? " on Windows" : "";
  return `${shell.kind} -c${where} — POSIX syntax; use / as the path separator`;
}

/** Caminho do `bash` para scripts bash (ex.: `check.sh` do oráculo); `"bash"` se não houver. */
export function bashPath(probe: ShellProbe = {}): string {
  const shell = selectShell(probe);
  return shell.kind === "bash" ? shell.path : "bash";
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
  const shell = selectShell();
  // A ferramenta nasce vítima preferida do OOM, não o hx (Q48, `spawnAsOomVictim`).
  const proc = spawnAsOomVictim(() =>
    Bun.spawn(shell.argv(cmd), {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
      // No Windows não há grupo POSIX (o kill é `taskkill /T`) e `detached` tiraria o console do
      // filho; no POSIX o grupo próprio é o que o timeout mata (Q05).
      detached: process.platform !== "win32",
      windowsHide: true,
      windowsVerbatimArguments: shell.windowsVerbatimArguments,
    }),
  );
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
