// paridade: reference/harness/operations/container.py
// Backend em container via `docker exec` — mesmo princípio do SSH, sem biblioteca
// nova. `root` é um caminho DENTRO do container. Peça de baixo nível para o gatilho
// de sandbox previsto na SPEC-0001 §7; só precisa existir, não precisa ser o padrão.
import type { Operations, RunResult } from "./local.ts";
import { shQuote } from "./ssh.ts";

export class ContainerOperations implements Operations {
  readonly root: string;
  private readonly container: string;
  private readonly timeoutS: number;

  constructor(root: string, container: string, timeoutS = 30) {
    this.root = root;
    this.container = container;
    this.timeoutS = timeoutS;
  }

  // --- Construção de comando: puro, público, testável sem spawn. ---

  // argv do processo local (`docker exec [-i] <container> sh -c <remoteCmd>`).
  execArgv(remoteCmd: string, withStdin: boolean): string[] {
    return ["docker", "exec", ...(withStdin ? ["-i"] : []), this.container, "sh", "-c", remoteCmd];
  }

  // O comando exato que `run()` roda dentro do container.
  runRemoteCmd(command: string): string {
    return `cd ${shQuote(this.root)} && ${command}`;
  }

  // O comando exato que `writeText()` roda dentro do container.
  writeRemoteCmd(path: string): string {
    const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".";
    return `mkdir -p ${shQuote(parent)} && cat > ${shQuote(path)}`;
  }

  protected execSync(remoteCmd: string, input?: string): RunResult {
    const [bin, ...args] = this.execArgv(remoteCmd, input !== undefined);
    try {
      const p = Bun.spawnSync([bin!, ...args], {
        stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
        stdout: "pipe",
        stderr: "pipe",
        timeout: this.timeoutS * 1000,
        killSignal: "SIGKILL",
        env: process.env,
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
        stderr: `docker não encontrado no PATH local: ${String(e)}`,
        timedOut: false,
      };
    }
  }

  readText(path: string): string {
    const r = this.execSync(`cat ${shQuote(path)}`);
    if (r.exitCode !== 0) throw new Error(r.stderr.trim() || `falha ao ler ${path} no container`);
    return r.stdout;
  }

  writeText(path: string, content: string): void {
    const r = this.execSync(this.writeRemoteCmd(path), content);
    if (r.exitCode !== 0)
      throw new Error(r.stderr.trim() || `falha ao escrever ${path} no container`);
  }

  exists(path: string): boolean {
    return this.execSync(`test -e ${shQuote(path)}`).exitCode === 0;
  }

  isDir(path: string): boolean {
    return this.execSync(`test -d ${shQuote(path)}`).exitCode === 0;
  }

  listEntries(path: string): [string, boolean][] {
    const r = this.execSync(`find ${shQuote(path)} -mindepth 1 -maxdepth 1 -printf '%y %f\\n'`);
    const out: [string, boolean][] = [];
    for (const line of r.stdout.split("\n")) {
      const sp = line.indexOf(" ");
      if (sp < 0) continue;
      const kind = line.slice(0, sp);
      const name = line.slice(sp + 1);
      if (name) out.push([name, kind === "d"]);
    }
    return out;
  }

  async run(command: string, timeoutS: number): Promise<RunResult> {
    const [bin, ...args] = this.execArgv(this.runRemoteCmd(command), false);
    const proc = Bun.spawn([bin!, ...args], { stdout: "pipe", stderr: "pipe", env: process.env });
    let timedOut = false;
    const t = setTimeout(() => {
      timedOut = true;
      proc.kill();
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
}
