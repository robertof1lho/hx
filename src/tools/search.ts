// paridade: reference/harness/tools/search.py
// Busca no repositório — recuperação just-in-time. Backend-agnóstico via ops.run():
// listagem e grep rodam como comando no backend certo (local/SSH/container).
import type { Sandbox } from "./fs.ts";
import type { Tool } from "./registry.ts";

const MAX_HITS = 60;
// Uma única linha de log/JSON pode ter dezenas de KB (ex.: .ai/runs/*/events.jsonl
// grava o `input` completo de cada llm_call). MAX_LINE_CHARS corta cada hit
// individualmente; MAX_RESULT_CHARS capa o total, mesmo com poucas linhas.
// Ver incidente: grep sem exclude de .ai/runs devolveu 1.67MB e estourou o
// próximo llm_call (halted_llm_error, run 20260916T000755-e0ecc2).
const MAX_LINE_CHARS = 500;
const MAX_RESULT_CHARS = 20_000;
const LIST_TIMEOUT = 30;
const EXCLUDE_DIRS = [".git", "__pycache__", ".venv", "node_modules", ".ai"];
export const MAX_FOUND = 200;

// Lista cortada no teto sem aviso parece completa ao agente; o aviso diz que cortou e como estreitar.
export function grepCapNotice(max: number = MAX_HITS): string {
  return `…(stopped at ${max} hits; more matches exist and were not shown. Narrow the search with a more specific pattern or a \`glob\` such as \`*.ts\`.)`;
}

export function findCapNotice(total: number, max: number = MAX_FOUND): string {
  return `…(showing ${max} of ${total} files; narrow the glob to a directory or extension, e.g. \`src/tools/**/*.ts\`.)`;
}

function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

// equivalente a fnmatch.translate do Python, para o casamento local do glob.
export function fnmatchToRegex(glob: string): RegExp {
  const g = glob.replace(/\*\*\//g, "").replace(/\*\*/g, "*");
  let re = "";
  for (const ch of g) {
    if (ch === "*") re += ".*";
    else if (ch === "?") re += ".";
    else re += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^(?:${re})$`);
}

// ADR-0027 / SPEC-0014 W5: as ferramentas devolvem caminho com "/" — no Windows, um shell que
// escreva "\" (find/grep fora do Git Bash) não muda a forma da saída. Só o caminho, nunca o texto.
export function slashHitPath(line: string): string {
  const m = /^([^:\n]*):(\d+):/.exec(line);
  if (!m) return line;
  const path = m[1] ?? "";
  return `${path.replace(/\\/g, "/")}${line.slice(path.length)}`;
}

async function listAllFiles(sandbox: Sandbox): Promise<string[]> {
  const exclude = EXCLUDE_DIRS.map((d) => `-not -path './${d}/*'`).join(" ");
  const roots = sandbox.searchRoots().map(shQuote).join(" ");
  const cmd = `find ${roots} -type f ${exclude} 2>/dev/null | sed 's|^\\./||'`;
  const r = await sandbox.ops.run(cmd, LIST_TIMEOUT);
  return r.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((f) => f.replace(/\\/g, "/").replace(/^\.\//, ""));
}

export function searchTools(sandbox: Sandbox): Tool[] {
  const grep = async (args: Record<string, unknown>): Promise<string> => {
    const pattern = String(args.pattern ?? "");
    const glob = typeof args.glob === "string" ? args.glob : "*";
    const exclude = EXCLUDE_DIRS.map((d) => `--exclude-dir=${d}`).join(" ");
    const roots = sandbox.searchRoots().map(shQuote).join(" ");
    const cmd =
      `grep -rnE ${exclude} --include=${shQuote(glob)} ` +
      `-e ${shQuote(pattern)} ${roots} 2>/dev/null | head -n ${MAX_HITS + 1}`;
    const r = await sandbox.ops.run(cmd, LIST_TIMEOUT);
    if (r.exitCode !== 0 && r.exitCode !== 1) {
      return `ERROR: ${r.stderr.trim() || "grep failed"}`;
    }
    const out = r.stdout.trim();
    if (!out) return "(no matches)";
    // Corta cada linha individualmente (uma linha de log/JSON pode ter
    // dezenas de KB) e depois capa o total, mesmo que reste poucas linhas.
    // `head` pede um hit a mais que o teto: o excedente só prova que a lista foi cortada.
    const all = out.replace("./", "").split(/\r?\n/);
    const capped = all.length > MAX_HITS;
    const lines = all
      .slice(0, MAX_HITS)
      .map(slashHitPath)
      .map((l) => (l.length > MAX_LINE_CHARS ? `${l.slice(0, MAX_LINE_CHARS)}…` : l));
    let result = lines.join("\n");
    if (result.length > MAX_RESULT_CHARS) {
      result = `${result.slice(0, MAX_RESULT_CHARS)}\n…(result truncated, ${result.length} chars in total)`;
    }
    return capped ? `${result}\n${grepCapNotice()}` : result;
  };

  const findFiles = async (args: Record<string, unknown>): Promise<string> => {
    const glob = String(args.glob ?? "");
    let rx: RegExp;
    try {
      rx = fnmatchToRegex(glob);
    } catch (e) {
      return `ERROR: invalid glob: ${String(e)}`;
    }
    const all = await listAllFiles(sandbox);
    const matched = all.filter((f) => rx.test(f)).sort();
    if (matched.length === 0) return "(no files)";
    const out = matched.slice(0, MAX_FOUND).join("\n");
    return matched.length > MAX_FOUND ? `${out}\n${findCapNotice(matched.length)}` : out;
  };

  return [
    {
      name: "grep",
      description:
        "Search project file contents with a POSIX extended regex (grep -E); returns " +
        "`path:line:text` hits. At most 60 hits (a final line says when the list was cut), each " +
        "line cut at 500 chars; skips .git, " +
        "node_modules, .venv, __pycache__ and .ai. Use it to locate code before read_file; " +
        "to find files by name, use find_files.",
      parameters: {
        type: "object",
        properties: {
          pattern: {
            type: "string",
            description: "POSIX ERE (no `\\d`, `\\w` or lookarounds; use `[0-9]`, `[[:alnum:]_]`).",
          },
          glob: {
            type: "string",
            description: "File-name filter, e.g. `*.ts` (matches the base name). Default `*`.",
          },
        },
        required: ["pattern"],
      },
      fn: grep,
    },
    {
      name: "find_files",
      description:
        "List project files whose relative path matches a glob, sorted, at most 200 (a final " +
        "line says when the list was cut). Skips " +
        ".git, node_modules, .venv, __pycache__ and .ai. To search file contents, use grep.",
      parameters: {
        type: "object",
        properties: {
          glob: {
            type: "string",
            description: "Glob over the relative path, e.g. `src/**/*.ts` or `*.md`.",
          },
        },
        required: ["glob"],
      },
      fn: findFiles,
    },
  ];
}
