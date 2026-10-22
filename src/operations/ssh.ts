// paridade: reference/harness/operations/ssh.py
// Backend remoto via `ssh`/stdin — sem biblioteca nova (nada de paramiko), só
// Bun.spawn/Bun.spawnSync + o cliente ssh do sistema. `root` é um caminho no HOST
// REMOTO, não no disco local. Escrita usa `cat > arquivo` por stdin (evita limite
// de tamanho de argumento e o escaping que um `ssh host "echo '...' > arquivo"` teria).
import { type Operations, type RunResult, abortedResult, awaitProc } from "./local.ts";

// Quoting POSIX de aspas simples: fecha a aspa, escapa a `'`, reabre a aspa.
export function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

// Lista um diretório em sh POSIX puro (ssh/container/jail). Não usa `find
// -printf`: o busybox (alpine) não tem, e o listEntries voltava vazio — achado
// validando o backend container contra um container alpine real. Os três globs
// cobrem entradas normais, ocultas (`.x`) e `..x`, sem incluir `.`/`..`.
export function listEntriesCmd(path: string): string {
  return `cd ${shQuote(path)} && for e in * .[!.]* ..?*; do [ -e "$e" ] || [ -L "$e" ] || continue; if [ -d "$e" ]; then printf 'd %s\\n' "$e"; else printf 'f %s\\n' "$e"; fi; done`;
}

// Saída de listEntriesCmd → [nome, éDiretório].
export function parseEntries(stdout: string): [string, boolean][] {
  const out: [string, boolean][] = [];
  for (const line of stdout.split("\n")) {
    const sp = line.indexOf(" ");
    if (sp < 0) continue;
    const name = line.slice(sp + 1);
    if (name) out.push([name, line.slice(0, sp) === "d"]);
  }
  return out;
}

// Resolve o caminho real (sem symlink) DENTRO do backend — S1a / SPEC-0013 Q27.
// sh POSIX puro (sem `find -printf`, que o busybox não tem): sobe até o ancestral
// que existe e resolve ele com `readlink -f`, caindo em `realpath` e depois em
// `cd && pwd -P`. Symlink pendente (destino inexistente) é seguido À MÃO com
// `readlink` e a subida recomeça no destino: o `readlink -f` do busybox (alpine)
// recusa um destino que não existe, achado validando contra container alpine real.
// Falha (exit != 0) se nada resolver — ex.: ciclo de symlinks — e quem chama trata
// como negação. O resultado é sempre o de um caminho que existe.
export function realpathCmd(path: string): string {
  return [
    `p=${shQuote(path)}; n=0`,
    "while :; do",
    `  while [ ! -e "$p" ] && [ ! -L "$p" ]; do case "$p" in */*) p=\${p%/*}; [ -n "$p" ] || p=/;; *) p=.;; esac; done`,
    `  if [ -L "$p" ] && [ ! -e "$p" ]; then`,
    `    n=$((n+1)); [ "$n" -le 40 ] || exit 1`,
    `    t=$(readlink -- "$p") || exit 1`,
    `    case "$t" in /*) p=$t;; *) case "$p" in */*) d=\${p%/*}; [ -n "$d" ] || d=/;; *) d=.;; esac; p="$d/$t";; esac`,
    "    continue",
    "  fi",
    "  break",
    "done",
    `readlink -f -- "$p" 2>/dev/null || realpath -- "$p" 2>/dev/null || { [ -d "$p" ] && cd "$p" 2>/dev/null && pwd -P; }`,
  ].join("\n");
}

// Saída de realpathCmd → caminho; lança se o comando falhou ou não devolveu nada.
export function parseRealpath(r: RunResult, path: string, where: string): string {
  const out = r.stdout.trim();
  if (r.exitCode !== 0 || r.timedOut || !out) {
    const why = r.timedOut ? "timeout" : r.stderr.trim() || `exit ${r.exitCode}`;
    throw new Error(`realpath de ${path} falhou ${where}: ${why}`);
  }
  return out;
}

// Envolve o comando de run() num cão de guarda REMOTO. Achado validando contra
// sshd real (alpine e debian): o timeout local mata só o cliente `ssh`; sem tty o
// sshd não sinaliza o processo remoto, que seguia vivo (ex.: `sleep 30` órfão).
// Com `setsid` o comando ganha um grupo de processos próprio, e o watchdog mata o
// grupo inteiro em timeoutS+2 (o +2 garante que o timer local dispare antes e o
// resultado saia como timedOut). Sem `setsid` no remoto, cai no comando puro.
export function remoteWatchdogCmd(command: string, timeoutS: number): string {
  const q = shQuote(command);
  const limit = Math.ceil(timeoutS) + 2;
  return `if command -v setsid >/dev/null 2>&1; then setsid sh -c ${q} </dev/null & c=$!; setsid sh -c "sleep ${limit}; kill -KILL -$c" </dev/null >/dev/null 2>&1 & w=$!; wait $c; s=$?; kill -KILL -$w 2>/dev/null; exit $s; else sh -c ${q}; fi`;
}

export class SSHOperations implements Operations {
  readonly root: string;
  private readonly host: string;
  private readonly sshOpts: string[];
  private readonly timeoutS: number;

  constructor(root: string, host: string, sshOpts: string[] = [], timeoutS = 30) {
    this.root = root;
    this.host = host;
    this.sshOpts = [...sshOpts];
    this.timeoutS = timeoutS;
  }

  // --- Construção de comando: puro, público, testável sem spawn. ---

  // argv do processo local (`ssh <opts> <host> <remoteCmd>`).
  sshArgv(remoteCmd: string): string[] {
    return ["ssh", ...this.sshOpts, this.host, remoteCmd];
  }

  // O comando REMOTO exato que `run()` envia: entra em `root` e roda o comando.
  runRemoteCmd(command: string): string {
    return `cd ${shQuote(this.root)} && ${command}`;
  }

  // O comando REMOTO exato que `writeText()` envia: cria o diretório-pai e abre
  // `cat > arquivo` para receber o conteúdo por stdin.
  writeRemoteCmd(path: string): string {
    const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".";
    return `mkdir -p ${shQuote(parent)} && cat > ${shQuote(path)}`;
  }

  protected sshSync(remoteCmd: string, input?: string): RunResult {
    const [bin, ...args] = this.sshArgv(remoteCmd);
    try {
      const p = Bun.spawnSync([bin!, ...args], {
        stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
        stdout: "pipe",
        stderr: "pipe",
        timeout: this.timeoutS * 1000,
        killSignal: "SIGKILL",
        // Bun pode resolver o binário contra um PATH cacheado no início do
        // processo. Passar o ambiente explicitamente respeita mutações em
        // runtime a process.env.PATH (como o ssh fake dos testes).
        env: process.env,
        windowsHide: true,
      });
      if (p.exitedDueToTimeout) {
        return {
          exitCode: -1,
          stdout: "",
          stderr: `timeout de ${this.timeoutS}s excedido`,
          timedOut: true,
        };
      }
      return {
        exitCode: p.exitCode,
        stdout: Buffer.from(p.stdout).toString(),
        stderr: Buffer.from(p.stderr).toString(),
        timedOut: false,
      };
    } catch (e) {
      return {
        exitCode: -1,
        stdout: "",
        stderr: `ssh não encontrado no PATH local: ${String(e)}`,
        timedOut: false,
      };
    }
  }

  readText(path: string): string {
    const r = this.sshSync(`cat ${shQuote(path)}`);
    if (r.exitCode !== 0) throw new Error(r.stderr.trim() || `falha ao ler ${path} via ssh`);
    return r.stdout;
  }

  writeText(path: string, content: string): void {
    const r = this.sshSync(this.writeRemoteCmd(path), content);
    if (r.exitCode !== 0) throw new Error(r.stderr.trim() || `falha ao escrever ${path} via ssh`);
  }

  exists(path: string): boolean {
    return this.sshSync(`test -e ${shQuote(path)}`).exitCode === 0;
  }

  isDir(path: string): boolean {
    return this.sshSync(`test -d ${shQuote(path)}`).exitCode === 0;
  }

  listEntries(path: string): [string, boolean][] {
    return parseEntries(this.sshSync(listEntriesCmd(path)).stdout);
  }

  // S1a: o shell de login remoto pode não ser POSIX; o script vai por `sh -c`.
  realpath(path: string): string {
    const r = this.sshSync(`sh -c ${shQuote(realpathCmd(path))}`);
    return parseRealpath(r, path, "via ssh");
  }

  async run(command: string, timeoutS: number, signal?: AbortSignal): Promise<RunResult> {
    if (signal?.aborted) return abortedResult();
    const [bin, ...args] = this.sshArgv(remoteWatchdogCmd(this.runRemoteCmd(command), timeoutS));
    const proc = Bun.spawn([bin!, ...args], {
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
      windowsHide: true,
    });
    return awaitProc(proc, timeoutS, () => proc.kill(), signal);
  }
}
