// Ferramentas de ARQUIVO do worker no processo do hx (SPEC-0011 F31, SPEC-0013 Q44).
//
// O ai-jail 1.21 não dá imposição de kernel por caminho para o que roda FORA do jail, e o
// loop do modelo já roda fora dele. Então read_file/list_dir/grep/find_files executam aqui,
// contra um `Operations` local, com a política aplicada em código no `Sandbox` (escopo por
// glob, contenção por realpath, negação de segredos). As ESCRITAS (write_file/edit_file) passam
// pela política e, em seguida, são executadas DENTRO do jail por caminho, onde só os
// `write_paths` são graváveis: um erro da política em código não chega ao disco. Só o shell
// (`run_command`) roda inteiro no jail.
import { readFileSync, statSync } from "node:fs";
import { posix } from "node:path";
import { JailOperations } from "../operations/jail.ts";
import type { LocalOperations, Operations, RunResult } from "../operations/local.ts";
import type { Sandbox } from "../tools/fs.ts";
import type { Tool } from "../tools/registry.ts";
import { findCapNotice, fnmatchToRegex, grepCapNotice } from "../tools/search.ts";

/**
 * Leitura no processo do hx; escrita no `writer` (o jail do worker). Depois de uma escrita em
 * jail confere no disco que o conteúdo chegou: um caminho fora dos `write_paths` montados cairia
 * num diretório sintético (tmpfs) do jail e "funcionaria" sem persistir — aqui vira erro.
 */
export class WorkerFileOps implements Operations {
  readonly root: string;

  constructor(
    private readonly local: LocalOperations,
    private readonly writer: Operations = local,
  ) {
    this.root = local.root;
  }

  readText(path: string): string {
    return this.local.readText(path);
  }

  exists(path: string): boolean {
    return this.local.exists(path);
  }

  isDir(path: string): boolean {
    return this.local.isDir(path);
  }

  listEntries(path: string): [string, boolean][] {
    return this.local.listEntries(path);
  }

  realpath(path: string): string {
    return this.local.realpath(path);
  }

  writeText(path: string, content: string): void {
    this.writer.writeText(path, content);
    if (!(this.writer instanceof JailOperations)) return;
    let landed: Buffer | undefined;
    try {
      landed = readFileSync(path);
    } catch {
      landed = undefined;
    }
    if (landed === undefined || !landed.equals(Buffer.from(content, "utf8"))) {
      throw new Error(
        `write did not reach the disk: ${path} is outside the write_paths the jail mounts (use a path inside your write scope)`,
      );
    }
  }

  run(cmd: string, timeoutS: number, signal?: AbortSignal): Promise<RunResult> {
    return this.writer.run(cmd, timeoutS, signal);
  }
}

// ---------- grep / find_files em processo ----------

const MAX_HITS = 60;
const MAX_LINE_CHARS = 500;
const MAX_RESULT_CHARS = 20_000;
const MAX_FILES = 20_000;
const MAX_FILE_BYTES = 1_000_000;
const MAX_FOUND = 200;
const SKIP_DIRS = new Set([".git", "__pycache__", ".venv", "node_modules"]);

const POSIX_CLASSES: Record<string, string> = {
  "[:alpha:]": "a-zA-Z",
  "[:digit:]": "0-9",
  "[:alnum:]": "a-zA-Z0-9",
  "[:upper:]": "A-Z",
  "[:lower:]": "a-z",
  "[:space:]": "\\s",
  "[:punct:]": "!-\\/:-@\\[-`{-~",
  "[:blank:]": " \\t",
};

/** ERE do `grep -E` → RegExp: só as classes POSIX precisam de tradução. */
function ere(pattern: string): RegExp {
  let source = pattern;
  for (const [cls, js] of Object.entries(POSIX_CLASSES)) source = source.split(cls).join(js);
  return new RegExp(source);
}

interface Walked {
  rel: string;
  abs: string;
}

/**
 * Arquivos legíveis sob as raízes de busca do worker, em ordem estável. Tudo passa por
 * `sandbox.resolve`: fora do escopo, segredo ou symlink para fora do escopo são omitidos em
 * silêncio. Não desce em `.git`, `node_modules`…, nem em `.ai` ao descer de `.`.
 */
function walkReadable(sandbox: Sandbox): Walked[] {
  const out: Walked[] = [];
  let visited = 0;
  const ops = sandbox.ops;

  const readable = (rel: string): string | undefined => {
    try {
      return sandbox.resolve(rel);
    } catch {
      return undefined;
    }
  };

  const walk = (rel: string, viaDot: boolean): void => {
    if (visited++ > MAX_FILES) return;
    const abs = readable(rel);
    if (abs === undefined) return;
    let entries: [string, boolean][];
    try {
      entries = ops.listEntries(abs);
    } catch {
      return;
    }
    entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    for (const [name, isDir] of entries) {
      const child = rel === "." ? name : posix.join(rel, name);
      if (isDir) {
        if (SKIP_DIRS.has(name) || (viaDot && name === ".ai")) continue;
        walk(child, viaDot);
      } else {
        const file = readable(child);
        if (file !== undefined && !ops.isDir(file)) out.push({ rel: child, abs: file });
      }
    }
  };

  for (const root of sandbox.searchRoots()) {
    const abs = readable(root);
    if (abs === undefined) continue;
    if (ops.isDir(abs)) walk(root, root === ".");
    else out.push({ rel: root, abs });
  }
  return out;
}

function textOf(abs: string): string | undefined {
  try {
    if (statSync(abs).size > MAX_FILE_BYTES) return undefined;
    const bytes = readFileSync(abs);
    return bytes.subarray(0, 8000).includes(0) ? undefined : bytes.toString("utf8");
  } catch {
    return undefined;
  }
}

/** grep e find_files do worker: em processo, restritos ao escopo e sem segredos. */
export function scopedSearchTools(sandbox: Sandbox): Tool[] {
  const grep = (args: Record<string, unknown>): string => {
    const pattern = String(args.pattern ?? "");
    const glob = typeof args.glob === "string" ? args.glob : "*";
    let rx: RegExp;
    try {
      rx = ere(pattern);
    } catch (e) {
      return `ERROR: invalid regex: ${String(e)}`;
    }
    const include = fnmatchToRegex(glob);
    const hits: string[] = [];
    scan: for (const file of walkReadable(sandbox)) {
      if (!include.test(posix.basename(file.rel))) continue;
      const text = textOf(file.abs);
      if (text === undefined) continue;
      const lines = text.split(/\r\n|\r|\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? "";
        if (!rx.test(line)) continue;
        const shown = line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line;
        hits.push(`${file.rel}:${i + 1}:${shown}`);
        // um hit além do teto só prova que a lista foi cortada (o aviso vai no fim)
        if (hits.length > MAX_HITS) break scan;
      }
    }
    if (hits.length === 0) return "(no matches)";
    const capped = hits.length > MAX_HITS;
    let result = hits.slice(0, MAX_HITS).join("\n");
    if (result.length > MAX_RESULT_CHARS) {
      result = `${result.slice(0, MAX_RESULT_CHARS)}\n…(result truncated, ${result.length} chars in total)`;
    }
    return capped ? `${result}\n${grepCapNotice(MAX_HITS)}` : result;
  };

  const findFiles = (args: Record<string, unknown>): string => {
    let rx: RegExp;
    try {
      rx = fnmatchToRegex(String(args.glob ?? ""));
    } catch (e) {
      return `ERROR: invalid glob: ${String(e)}`;
    }
    const found = walkReadable(sandbox)
      .map((f) => f.rel)
      .filter((rel) => rx.test(rel))
      .sort();
    if (found.length === 0) return "(no files)";
    const out = found.slice(0, MAX_FOUND).join("\n");
    return found.length > MAX_FOUND ? `${out}\n${findCapNotice(found.length, MAX_FOUND)}` : out;
  };

  return [
    {
      name: "grep",
      description:
        "Search the contents of the files you may read with a POSIX extended regex (grep -E); " +
        "returns `path:line:text` hits. At most 60 hits (a final line says when the list was " +
        "cut), each line cut at 500 chars; skips " +
        ".git, node_modules, .venv, __pycache__, binary files and .ai. Use it to locate code " +
        "before read_file; to find files by name, use find_files.",
      parameters: {
        type: "object",
        properties: {
          pattern: {
            type: "string",
            description: "POSIX ERE, e.g. `export (function|const) foo`.",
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
        "List the files you may read whose relative path matches a glob, sorted, at most 200 " +
        "(a final line says when the list was cut). " +
        "To search file contents, use grep.",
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
