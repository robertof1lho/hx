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

  // Público e puro: a construção do argv é a peça testável sem spawn.
  execArgv(remoteCmd: string, withStdin: boolean): string[] {
    return ["docker", "exec", ...(withStdin ? ["-i"] : []), this.container, "sh", "-c", remoteCmd];
  }

  private execSync(remoteCmd: string, input?: string): RunResult {
    const [bin, ...args] = this.execArgv(remoteCmd, input !== undefined);
    try {
      const p = Bun.spawnSync([bin!, ...args], {
        stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
        stdout: "pipe",
        stderr: "pipe",
      });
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
    const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".";
    const r = this.execSync(`mkdir -p ${shQuote(parent)} && cat > ${shQuote(path)}`, content);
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
    const [bin, ...args] = this.execArgv(`cd ${shQuote(this.root)} && ${command}`, false);
    const proc = Bun.spawn([bin!, ...args], { stdout: "pipe", stderr: "pipe" });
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
