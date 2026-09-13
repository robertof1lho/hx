// paridade: reference/harness/tools/fs.py
// Ferramentas de arquivo, com backend abstraído via Operations (local/SSH/container).
// Sandbox faz a contenção de caminho com string pura (posix), sem tocar o disco.
import { posix } from "node:path";
import { LocalOperations, type Operations } from "../operations/local.ts";
import type { Tool } from "./registry.ts";

const MAX_READ_CHARS = 40_000;
const SKIP_NAMES = new Set([".git", "__pycache__", ".venv", "node_modules"]);

// equivalente a str.splitlines() do Python: "" → [], sem string vazia no fim.
function splitLines(text: string): string[] {
  if (text === "") return [];
  const parts = text.split(/\r\n|\r|\n/);
  if (parts.length > 1 && parts[parts.length - 1] === "") parts.pop();
  return parts;
}

function isOperations(v: unknown): v is Operations {
  return (
    typeof v === "object" &&
    v !== null &&
    typeof (v as Operations).readText === "function" &&
    typeof (v as Operations).run === "function"
  );
}

export class Sandbox {
  readonly ops: Operations;
  readonly root: string;
  private readonly readPaths: string[] | undefined;
  private readonly writePaths: string[] | undefined;

  constructor(
    rootOrOps: string | Operations,
    scope: { readPaths?: string[]; writePaths?: string[] } = {},
  ) {
    this.ops = isOperations(rootOrOps) ? rootOrOps : new LocalOperations(String(rootOrOps));
    this.root = this.ops.root;
    this.readPaths = scope.readPaths;
    this.writePaths = scope.writePaths;
  }

  private allows(rel: string, paths: string[] | undefined): boolean {
    if (!paths) return true;
    const normalized = rel.replace(/\\/g, "/").replace(/^\.\//, "");
    return paths.some((path) => {
      const allowed = path.replace(/\\/g, "/").replace(/^\.\//, "");
      if (normalized === allowed) return true;
      if (!allowed.endsWith("/**")) return false;
      const prefix = allowed.slice(0, -2).replace(/\/$/, "");
      return normalized === prefix || normalized.startsWith(`${prefix}/`);
    });
  }

  searchRoots(): string[] {
    if (!this.readPaths) return ["."];
    return [
      ...new Set(
        this.readPaths.map((path) => (path.endsWith("/**") ? path.slice(0, -3) || "." : path)),
      ),
    ];
  }

  resolve(rel: string, access: "read" | "write" = "read"): string {
    // a contenção é feita com string posix pura; no Windows a raiz vem com "\",
    // e um segmento "..\x" não é o token posix "..", então escaparia a checagem.
    // Normaliza as duas pontas para "/" antes de comparar. DIVERGÊNCIA DELIBERADA
    // do reference/ Python (que não normaliza "\"): no alvo Windows/Git-Bash é
    // necessário; o custo é que um nome de arquivo POSIX legítimo com "\" vira
    // separador. Não "restaurar paridade" aqui.
    const rootNorm = posix.normalize(this.root.replace(/\\/g, "/"));
    const candidate = posix.normalize(posix.join(rootNorm, rel.replace(/\\/g, "/")));
    if (candidate !== rootNorm && !candidate.startsWith(`${rootNorm}/`)) {
      throw new Error(`caminho fora do sandbox: ${rel}`);
    }
    const relative = this.relative(candidate);
    if (!this.allows(relative, access === "read" ? this.readPaths : this.writePaths)) {
      throw new Error(`caminho não concedido para ${access}: ${rel}`);
    }
    return candidate;
  }

  relative(absolute: string): string {
    return posix.relative(this.root.replace(/\\/g, "/"), absolute.replace(/\\/g, "/"));
  }
}

export function fsTools(sandbox: Sandbox): Tool[] {
  const ops = sandbox.ops;

  const readFile = (args: Record<string, unknown>): string => {
    const path = String(args.path ?? "");
    const start = typeof args.start === "number" ? args.start : 1;
    const limit = typeof args.limit === "number" ? args.limit : 400;
    const p = sandbox.resolve(path);
    if (!ops.exists(p) || ops.isDir(p)) return `ERRO: arquivo não encontrado: ${path}`;
    const lines = splitLines(ops.readText(p));
    const from = Math.max(0, start - 1);
    const chunk = lines.slice(from, from + limit);
    const body = chunk.map((l, idx) => `${start + idx}\t${l}`).join("\n");
    const head = `# ${path} (linhas ${start}-${start + chunk.length - 1} de ${lines.length})\n`;
    return (head + body).slice(0, MAX_READ_CHARS + head.length);
  };

  const writeFile = (args: Record<string, unknown>): string => {
    const path = String(args.path ?? "");
    const content = String(args.content ?? "");
    ops.writeText(sandbox.resolve(path, "write"), content);
    const lineCount = content.split("\n").length;
    return `ok: ${path} gravado (${content.length} chars, ${lineCount} linhas)`;
  };

  const editFile = (args: Record<string, unknown>): string => {
    const path = String(args.path ?? "");
    const oldText = String(args.old ?? "");
    const newText = String(args.new ?? "");
    const p = sandbox.resolve(path, "write");
    if (!ops.exists(p)) return `ERRO: arquivo não encontrado: ${path}`;
    const src = ops.readText(p);
    const n = oldText === "" ? 0 : src.split(oldText).length - 1;
    if (n === 0) return "ERRO: 'old' não encontrado. Leia o arquivo antes de editar.";
    if (n > 1) return `ERRO: 'old' aparece ${n} vezes; inclua mais contexto para torná-lo único.`;
    // splice por índice: substituição literal (String.replace interpreta `$&`, `$1`…).
    const at = src.indexOf(oldText);
    ops.writeText(p, src.slice(0, at) + newText + src.slice(at + oldText.length));
    return `ok: ${path} editado`;
  };

  const listDir = (args: Record<string, unknown>): string => {
    const path = String(args.path ?? ".");
    const p = sandbox.resolve(path);
    if (!ops.isDir(p)) return `ERRO: não é diretório: ${path}`;
    const entries = ops
      .listEntries(p)
      .filter(([name]) => !SKIP_NAMES.has(name))
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const out = entries.map(
      ([name, isDir]) => `${isDir ? "d" : "-"} ${sandbox.relative(posix.join(p, name))}`,
    );
    return out.join("\n") || "(vazio)";
  };

  return [
    {
      name: "read_file",
      description: "Lê um trecho de um arquivo do projeto, com números de linha.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          start: { type: "integer" },
          limit: { type: "integer" },
        },
        required: ["path"],
      },
      fn: readFile,
    },
    {
      name: "write_file",
      description:
        "Cria ou sobrescreve um arquivo inteiro. Prefira edit_file em arquivos existentes.",
      parameters: {
        type: "object",
        properties: { path: { type: "string" }, content: { type: "string" } },
        required: ["path", "content"],
      },
      fn: writeFile,
      mutates: true,
    },
    {
      name: "edit_file",
      description: "Substitui um trecho único e exato de um arquivo existente.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          old: { type: "string" },
          new: { type: "string" },
        },
        required: ["path", "old", "new"],
      },
      fn: editFile,
      mutates: true,
    },
    {
      name: "list_dir",
      description: "Lista o conteúdo de um diretório do projeto.",
      parameters: { type: "object", properties: { path: { type: "string" } } },
      fn: listDir,
    },
  ];
}
