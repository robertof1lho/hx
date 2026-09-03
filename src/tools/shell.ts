// paridade: reference/harness/tools/shell.py
// Execução de comandos via Operations. Allowlist por prefixo é lógica de string
// pura — independe de onde o comando roda.
import type { Sandbox } from "./fs.ts";
import type { Tool } from "./registry.ts";

const MAX_OUTPUT = 8_000;

// split que respeita aspas simples/duplas (subconjunto de shlex.split).
function shlexSplit(s: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  // biome-ignore lint/suspicious/noAssignInExpressions: idioma de varredura de regex
  while ((m = re.exec(s)) !== null) out.push(m[1] ?? m[2] ?? m[3] ?? "");
  return out;
}

export function shellTools(
  sandbox: Sandbox,
  allowPrefixes: string[],
  opts: { yolo?: boolean; timeoutS?: number } = {},
): Tool[] {
  const yolo = opts.yolo ?? false;
  const timeoutS = opts.timeoutS ?? 180;

  const allowed = (cmd: string): boolean => {
    if (yolo) return true;
    const head = shlexSplit(cmd).slice(0, 2).join(" ");
    return allowPrefixes.some((p) => head.startsWith(p) || cmd.startsWith(p));
  };

  const runCommand = async (args: Record<string, unknown>): Promise<string> => {
    const command = String(args.command ?? "");
    if (!allowed(command)) {
      return (
        `BLOQUEADO: '${command}' não está na allowlist. ` +
        `Permitidos: ${JSON.stringify(allowPrefixes)}. Peça ao humano para autorizar.`
      );
    }
    const r = await sandbox.ops.run(command, timeoutS);
    if (r.timedOut) return `ERRO: ${r.stderr}`;
    let out = (r.stdout || "") + (r.stderr ? `\n[stderr]\n${r.stderr}` : "");
    if (out.length > MAX_OUTPUT) {
      out = `${out.slice(0, MAX_OUTPUT / 2)}\n…[truncado]…\n${out.slice(-MAX_OUTPUT / 2)}`;
    }
    return `exit=${r.exitCode}\n${out.trim() || "(sem saída)"}`;
  };

  return [
    {
      name: "run_command",
      description: "Executa um comando de shell no diretório do projeto (allowlist).",
      parameters: {
        type: "object",
        properties: { command: { type: "string" } },
        required: ["command"],
      },
      fn: runCommand,
      mutates: true,
      dangerous: true,
    },
  ];
}
