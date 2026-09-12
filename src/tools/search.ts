// paridade: reference/harness/tools/search.py
// Busca no repositório — recuperação just-in-time. Backend-agnóstico via ops.run():
// listagem e grep rodam como comando no backend certo (local/SSH/container).
import type { Sandbox } from "./fs.ts";
import type { Tool } from "./registry.ts";

const MAX_HITS = 60;
const LIST_TIMEOUT = 30;
const EXCLUDE_DIRS = [".git", "__pycache__", ".venv", "node_modules"];

function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

// equivalente a fnmatch.translate do Python, para o casamento local do glob.
function fnmatchToRegex(glob: string): RegExp {
  const g = glob.replace(/\*\*\//g, "").replace(/\*\*/g, "*");
  let re = "";
  for (const ch of g) {
    if (ch === "*") re += ".*";
    else if (ch === "?") re += ".";
    else re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^(?:${re})$`);
}

async function listAllFiles(sandbox: Sandbox): Promise<string[]> {
  const exclude = EXCLUDE_DIRS.map((d) => `-not -path './${d}/*'`).join(" ");
  const roots = sandbox.searchRoots().map(shQuote).join(" ");
  const cmd = `find ${roots} -type f ${exclude} 2>/dev/null | sed 's|^\\./||'`;
  const r = await sandbox.ops.run(cmd, LIST_TIMEOUT);
  return r.stdout.split("\n").filter(Boolean);
}

export function searchTools(sandbox: Sandbox): Tool[] {
  const grep = async (args: Record<string, unknown>): Promise<string> => {
    const pattern = String(args.pattern ?? "");
    const glob = typeof args.glob === "string" ? args.glob : "*";
    const exclude = EXCLUDE_DIRS.map((d) => `--exclude-dir=${d}`).join(" ");
    const roots = sandbox.searchRoots().map(shQuote).join(" ");
    const cmd =
      `grep -rnE ${exclude} --include=${shQuote(glob)} ` +
      `-e ${shQuote(pattern)} ${roots} 2>/dev/null | head -n ${MAX_HITS}`;
    const r = await sandbox.ops.run(cmd, LIST_TIMEOUT);
    if (r.exitCode !== 0 && r.exitCode !== 1) {
      return `ERRO: ${r.stderr.trim() || "grep falhou"}`;
    }
    const out = r.stdout.trim();
    return (out ? out.replace("./", "") : "") || "(nenhuma ocorrência)";
  };

  const findFiles = async (args: Record<string, unknown>): Promise<string> => {
    const glob = String(args.glob ?? "");
    let rx: RegExp;
    try {
      rx = fnmatchToRegex(glob);
    } catch (e) {
      return `ERRO: glob inválido: ${String(e)}`;
    }
    const all = await listAllFiles(sandbox);
    const out = all
      .filter((f) => rx.test(f))
      .sort()
      .slice(0, 200);
    return out.join("\n") || "(nenhum arquivo)";
  };

  return [
    {
      name: "grep",
      description: "Busca por regex POSIX estendida (grep -E) no conteúdo dos arquivos do projeto.",
      parameters: {
        type: "object",
        properties: { pattern: { type: "string" }, glob: { type: "string" } },
        required: ["pattern"],
      },
      fn: grep,
    },
    {
      name: "find_files",
      description: "Lista arquivos do projeto que casam com um glob (ex.: '**/*.ts').",
      parameters: {
        type: "object",
        properties: { glob: { type: "string" } },
        required: ["glob"],
      },
      fn: findFiles,
    },
  ];
}
