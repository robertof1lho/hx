// Backend local isolado via `ai-jail`. Diferente do container/SSH, `root` continua
// sendo caminho no host: cada operação abre um processo separado dentro do jail.
import { resolve } from "node:path";
import type { Operations, RunResult } from "./local.ts";
import { shQuote } from "./ssh.ts";

export interface JailCapabilities {
  readPaths: string[];
  writePaths: string[];
  mounts: string[];
  envAllowlist: string[];
}

function mountPath(root: string, path: string): string {
  const prefix = path.split("*")[0]?.replace(/\/$/, "") || ".";
  return resolve(root, prefix);
}

export class JailOperations implements Operations {
  readonly root: string;
  private readonly timeoutS: number;
  private readonly capabilities?: JailCapabilities;

  constructor(root: string, timeoutS = 30, capabilities?: JailCapabilities) {
    this.root = root;
    this.timeoutS = timeoutS;
    this.capabilities = capabilities;
  }

  forWorker(capabilities: JailCapabilities): JailOperations {
    return new JailOperations(this.root, this.timeoutS, capabilities);
  }

  // --- Construção de comando: pura, pública, testável sem ai-jail. ---

  // argv do processo local (`ai-jail -- sh -c <cmd>`).
  jailArgv(command: string): string[] {
    const args = ["ai-jail"];
    if (this.capabilities) {
      args.push("--lockdown", "--no-network", "--no-inherit-env");
      for (const path of this.capabilities.readPaths)
        args.push("--map", mountPath(this.root, path));
      for (const path of this.capabilities.writePaths)
        args.push("--rw-map", mountPath(this.root, path));
      for (const mount of this.capabilities.mounts) args.push("--map", mount);
      for (const name of this.capabilities.envAllowlist) args.push("--env", name);
    }
    return [...args, "--", "sh", "-c", command];
  }

  // cwd do processo `ai-jail`: o jail monta o diretório em que é chamado, então
  // precisa ser o root — senão, com --root ≠ cwd do hx, o projeto fica fora dele.
  spawnCwd(): string {
    return this.root;
  }

  // O comando exato que `run()` roda dentro do jail.
  runJailedCmd(command: string): string {
    return `cd ${shQuote(this.root)} && ${command}`;
  }

  // Ambiente do processo `ai-jail`. Com capacidades de worker, o pai só repassa
  // PATH/HOME (para localizar e configurar o próprio ai-jail) e a allowlist —
  // defesa em profundidade além de `--no-inherit-env` (SPEC-0011 F31).
  spawnEnv(): Record<string, string | undefined> {
    if (!this.capabilities) return process.env;
    const env: Record<string, string | undefined> = {};
    for (const name of ["PATH", "HOME", ...this.capabilities.envAllowlist]) {
      if (process.env[name] !== undefined) env[name] = process.env[name];
    }
    return env;
  }

  // O comando exato que `writeText()` roda dentro do jail.
  writeJailedCmd(path: string): string {
    const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".";
    return `mkdir -p ${shQuote(parent)} && cat > ${shQuote(path)}`;
  }

  protected jailSync(command: string, input?: string): RunResult {
    const argv = this.jailArgv(command);
    try {
      const p = Bun.spawnSync(argv, {
        stdin: input === undefined ? "ignore" : new TextEncoder().encode(input),
        stdout: "pipe",
        stderr: "pipe",
        timeout: this.timeoutS * 1000,
        killSignal: "SIGKILL",
        env: this.spawnEnv(),
        cwd: this.spawnCwd(),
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
        stderr: `ai-jail não encontrado no PATH local: ${String(e)}`,
        timedOut: false,
      };
    }
  }

  readText(path: string): string {
    const r = this.jailSync(`cat ${shQuote(path)}`);
    if (r.exitCode !== 0) throw new Error(r.stderr.trim() || `falha ao ler ${path} via ai-jail`);
    return r.stdout;
  }

  writeText(path: string, content: string): void {
    const r = this.jailSync(this.writeJailedCmd(path), content);
    if (r.exitCode !== 0)
      throw new Error(r.stderr.trim() || `falha ao escrever ${path} via ai-jail`);
  }

  exists(path: string): boolean {
    return this.jailSync(`test -e ${shQuote(path)}`).exitCode === 0;
  }

  isDir(path: string): boolean {
    return this.jailSync(`test -d ${shQuote(path)}`).exitCode === 0;
  }

  listEntries(path: string): [string, boolean][] {
    const r = this.jailSync(`find ${shQuote(path)} -mindepth 1 -maxdepth 1 -printf '%y %f\\n'`);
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
    const proc = Bun.spawn(this.jailArgv(this.runJailedCmd(command)), {
      stdout: "pipe",
      stderr: "pipe",
      env: this.spawnEnv(),
      cwd: this.spawnCwd(),
    });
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
