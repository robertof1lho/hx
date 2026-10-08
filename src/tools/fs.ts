// paridade: reference/harness/tools/fs.py
// Ferramentas de arquivo, com backend abstraído via Operations (local/SSH/container).
// Sandbox faz a contenção de caminho com string posix e, quando o backend tem
// `realpath`, também pelo caminho real (symlink).
import { posix } from "node:path";
import { LocalOperations, type Operations } from "../operations/local.ts";
import { secretReason } from "../operations/secrets.ts";
import { type Tool, type ToolContext, secondsLeft } from "./registry.ts";

const MAX_READ_CHARS = 40_000;
const SKIP_NAMES = new Set([".git", "__pycache__", ".venv", "node_modules"]);

// equivalente a str.splitlines() do Python: "" → [], sem string vazia no fim.
function splitLines(text: string): string[] {
  if (text === "") return [];
  const parts = text.split(/\r\n|\r|\n/);
  if (parts.length > 1 && parts[parts.length - 1] === "") parts.pop();
  return parts;
}

// ADR-0027 / SPEC-0014 W5: a contenção trabalha com "/" (o Windows aceita os dois separadores).
function slash(p: string): string {
  return p.replace(/\\/g, "/");
}

// `C:/…`, `C:…` (relativo à unidade) ou `//servidor/…` (UNC): caminho que não é relativo à raiz.
function isWinAbsolute(p: string): boolean {
  return /^[A-Za-z]:/.test(p) || p.startsWith("//");
}

/** `path` está em `root` (os dois com "/")? `ci`: sem diferenciar maiúsculas (Windows). */
function within(path: string, root: string, ci: boolean): boolean {
  const a = ci ? path.toLowerCase() : path;
  const r = ci ? root.toLowerCase() : root;
  if (r === "/" || a === r) return true;
  return a.startsWith(r.endsWith("/") ? r : `${r}/`);
}

/** Relativo de `path` a `root` (com "/"); no `ci`, o prefixo casa sem diferenciar maiúsculas. */
function relativeTo(root: string, path: string, ci: boolean): string {
  if (ci && within(path, root, true)) return path.slice(root.length).replace(/^\//, "");
  return posix.relative(root, path);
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
  private readonly denySecrets: boolean;
  /** ADR-0027 / SPEC-0014 W5: no Windows, caminho compara sem diferenciar maiúsculas. */
  private readonly win: boolean;

  /**
   * `denySecrets` (SPEC-0011 F31, só workers): nega `.env`, chaves, `.git`, `.ssh`, logs de run
   * etc. mesmo dentro de `readPaths`/`writePaths` — ver `operations/secrets.ts`.
   */
  constructor(
    rootOrOps: string | Operations,
    scope: {
      readPaths?: string[];
      writePaths?: string[];
      denySecrets?: boolean;
      /** Plataforma das regras de caminho; padrão `process.platform` (parâmetro para teste). */
      platform?: NodeJS.Platform;
    } = {},
  ) {
    this.ops = isOperations(rootOrOps) ? rootOrOps : new LocalOperations(String(rootOrOps));
    this.root = this.ops.root;
    this.readPaths = scope.readPaths;
    this.writePaths = scope.writePaths;
    this.denySecrets = scope.denySecrets === true;
    // Só com raiz Windows (`C:\…`, UNC): no Windows com backend ssh/container a raiz é POSIX
    // remota e a caixa conta lá.
    this.win =
      (scope.platform ?? process.platform) === "win32" &&
      (/^[A-Za-z]:/.test(this.root) || /^[\\/]{2}/.test(this.root));
  }

  // No Windows `.ENV` e `.env` são o mesmo arquivo: a política compara em minúsculas.
  private fold(p: string): string {
    return this.win ? p.toLowerCase() : p;
  }

  private allows(rel: string, paths: string[] | undefined): boolean {
    if (!paths) return true;
    const normalized = this.fold(slash(rel).replace(/^\.\//, ""));
    return paths.some((path) => {
      const allowed = this.fold(slash(path).replace(/^\.\//, ""));
      if (normalized === allowed || allowed === "**") return true;
      if (!allowed.endsWith("/**")) return false;
      const prefix = allowed.slice(0, -2).replace(/\/$/, "");
      return normalized === prefix || normalized.startsWith(`${prefix}/`);
    });
  }

  searchRoots(): string[] {
    if (!this.readPaths) return ["."];
    return [
      ...new Set(
        this.readPaths.map((path) =>
          path === "**" ? "." : path.endsWith("/**") ? path.slice(0, -3) || "." : path,
        ),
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
    // ADR-0027 / SPEC-0014 W5: no Windows, caminho com letra de unidade ou UNC é absoluto e só
    // passa se cair dentro da raiz (comparação sem caixa); fica com a grafia da raiz.
    const rootNorm = posix.normalize(slash(this.root));
    const relNorm = slash(rel);
    let candidate =
      this.win && isWinAbsolute(relNorm)
        ? posix.normalize(relNorm)
        : posix.normalize(posix.join(rootNorm, relNorm));
    if (!within(candidate, rootNorm, this.win)) {
      throw new Error(`path outside the sandbox: ${rel}`);
    }
    if (this.win) {
      candidate = rootNorm + candidate.slice(rootNorm.length);
      // `:` dentro da raiz é outra unidade colada (`src/D:/x`) ou fluxo alternativo (`a.txt:s`).
      if (candidate.slice(rootNorm.length).includes(":")) {
        throw new Error(`invalid path on Windows (':' is not allowed): ${rel}`);
      }
    }
    const real = this.checkRealPath(candidate, rootNorm, rel);
    const relative = this.relative(candidate);
    const paths = access === "read" ? this.readPaths : this.writePaths;
    this.checkPolicy(relative, rel, access, paths);
    // O texto do caminho pode estar no escopo e o destino real (symlink) não: o escopo e a
    // política de segredos valem também para o caminho real, relativo à raiz real.
    if (real !== undefined && (paths !== undefined || this.denySecrets)) {
      const realRel = relativeTo(real.root, real.path, this.win);
      if (realRel !== relative) this.checkPolicy(realRel, rel, access, paths, real.path);
    }
    return candidate;
  }

  // Segredo primeiro (vale em qualquer escopo), depois o escopo declarado.
  private checkPolicy(
    relative: string,
    rel: string,
    access: "read" | "write",
    paths: string[] | undefined,
    via?: string,
  ): void {
    const suffix = via === undefined ? "" : ` (symlink to ${via})`;
    if (this.denySecrets) {
      const why = secretReason(this.fold(relative));
      if (why) throw new Error(`secret path denied (${why}): ${rel}${suffix}`);
    }
    if (!this.allows(relative, paths)) {
      throw new Error(`path not granted for ${access}: ${rel}${suffix}`);
    }
  }

  // SPEC-0013 Q27 / S1a: a checagem de string não vê symlink. O realpath é
  // resolvido pelo próprio backend (`Operations.realpath`: fs local, ou `readlink
  // -f` dentro do ssh/container) — o ancestral existente do caminho tem de
  // continuar dentro da raiz real. Backend sem `realpath` (jail) segue só com a
  // checagem de string. Falha ao resolver nega o acesso. Há janela TOCTOU entre
  // esta checagem e o uso: ela barra o symlink pré-existente, não um criado em
  // paralelo (isso é papel do jail).
  private realRoot: string | undefined;

  private checkRealPath(
    candidate: string,
    rootNorm: string,
    rel: string,
  ): { root: string; path: string } | undefined {
    const ops = this.ops;
    if (typeof ops.realpath !== "function") return undefined;
    try {
      // realpath do Windows volta com "\\": normaliza antes de comparar (W5).
      const realRoot = this.realRoot ?? slash(ops.realpath(rootNorm));
      // só memoriza com a raiz existente: senão o "real" seria o de um ancestral.
      if (this.realRoot === undefined && ops.exists(rootNorm)) this.realRoot = realRoot;
      const real = slash(ops.realpath(candidate));
      if (!within(real, realRoot, this.win))
        throw new Error(`path outside the sandbox: ${rel} (symlink to ${real})`);
      return { root: realRoot, path: this.realTarget(candidate, real) };
    } catch (e) {
      if (e instanceof Error && e.message.startsWith("path outside the sandbox")) throw e;
      throw new Error(
        `path cannot be verified (realpath): ${rel}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  // `realpath` de um caminho que ainda não existe devolve o do ancestral existente: o alvo
  // real do arquivo a criar é esse ancestral mais o resto do caminho (um symlink pendente
  // o realpath já seguiu).
  private realTarget(candidate: string, real: string): string {
    if (this.ops.exists(candidate)) return real;
    let probe = candidate;
    const rest: string[] = [];
    while (!this.ops.exists(probe)) {
      const up = posix.dirname(probe);
      if (up === probe) return real;
      rest.unshift(posix.basename(probe));
      probe = up;
    }
    return rest.length ? posix.join(slash(this.ops.realpath?.(probe) ?? probe), ...rest) : real;
  }

  /** Entrada de diretório que a listagem pode mostrar (com `denySecrets`, segredo não aparece). */
  visible(absolute: string): boolean {
    return !this.denySecrets || secretReason(this.fold(this.relative(absolute))) === null;
  }

  /** Caminho relativo à raiz, sempre com "/" (saída das ferramentas, ADR-0027). */
  relative(absolute: string): string {
    return relativeTo(posix.normalize(slash(this.root)), slash(absolute), this.win);
  }
}

/** SPEC-0015 E1 (D8): teto de cada comando `on_edit` e da saída anexada por comando. */
const ON_EDIT_TIMEOUT_S = 30;
const ON_EDIT_MAX_CHARS = 2_000;

export interface FsToolsOptions {
  /**
   * SPEC-0015 E1 (D8): `[validation] on_edit` — comandos rápidos (typecheck, lint) que rodam
   * pelo backend do sandbox depois de cada `write_file`/`edit_file` bem-sucedido; a saída
   * truncada vai no fim do resultado. Comando falho não derruba a ferramenta.
   */
  onEdit?: string[];
}

function clip(text: string, max: number): string {
  return text.length <= max
    ? text
    : `${text.slice(0, max)}\n… (${text.length - max} chars truncated)`;
}

// SPEC-0015 E1: um bloco por comando, com o código de saída; exceção/timeout viram texto.
async function onEditFeedback(
  ops: Operations,
  commands: string[],
  ctx: ToolContext | undefined,
): Promise<string> {
  const blocks: string[] = [];
  for (const cmd of commands) {
    if (ctx?.signal?.aborted) break;
    const left = secondsLeft(ctx);
    const timeoutS = left === undefined ? ON_EDIT_TIMEOUT_S : Math.min(ON_EDIT_TIMEOUT_S, left);
    if (timeoutS <= 0) {
      blocks.push(`[on_edit] $ ${cmd} → skipped (run deadline reached)`);
      break;
    }
    try {
      const r = await ops.run(cmd, timeoutS, ctx?.signal);
      const status = r.timedOut
        ? `timed out after ${Math.round(timeoutS)}s`
        : r.aborted
          ? "aborted"
          : `exit ${r.exitCode}`;
      const out = clip(`${r.stdout}${r.stderr ? `\n${r.stderr}` : ""}`.trim(), ON_EDIT_MAX_CHARS);
      blocks.push(`[on_edit] $ ${cmd} → ${status}${out ? `\n${out}` : ""}`);
    } catch (e) {
      blocks.push(`[on_edit] $ ${cmd} → failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return blocks.length ? `\n${blocks.join("\n")}` : "";
}

export function fsTools(sandbox: Sandbox, opts: FsToolsOptions = {}): Tool[] {
  const ops = sandbox.ops;
  const onEdit = (opts.onEdit ?? []).filter((c) => c.trim() !== "");
  // Sem `on_edit` o resultado é o de sempre (síncrono); com ele, a saída vem anexada.
  const withFeedback =
    (fn: (args: Record<string, unknown>) => string) =>
    (args: Record<string, unknown>, ctx?: ToolContext): string | Promise<string> => {
      const result = fn(args);
      if (onEdit.length === 0 || !result.startsWith("ok:")) return result;
      return onEditFeedback(ops, onEdit, ctx).then((tail) => result + tail);
    };
  // SPEC-0013 Q26.1: conteúdo visto na última leitura/escrita do agente, por caminho.
  const seen = new Map<string, string>();

  const readFile = (args: Record<string, unknown>): string => {
    const path = String(args.path ?? "");
    const start = typeof args.start === "number" ? args.start : 1;
    const limit = typeof args.limit === "number" ? args.limit : 400;
    const p = sandbox.resolve(path);
    if (!ops.exists(p) || ops.isDir(p)) return `ERROR: file not found: ${path}`;
    const text = ops.readText(p);
    seen.set(p, text);
    const lines = splitLines(text);
    const from = Math.max(0, start - 1);
    const chunk = lines.slice(from, from + limit);
    const body = chunk.map((l, idx) => `${start + idx}\t${l}`).join("\n");
    const head = `# ${slash(path)} (lines ${start}-${start + chunk.length - 1} of ${lines.length})\n`;
    return (head + body).slice(0, MAX_READ_CHARS + head.length);
  };

  const writeFile = (args: Record<string, unknown>): string => {
    const path = String(args.path ?? "");
    const content = String(args.content ?? "");
    const p = sandbox.resolve(path, "write");
    ops.writeText(p, content);
    seen.set(p, content);
    const lineCount = content.split("\n").length;
    return `ok: ${slash(path)} written (${content.length} chars, ${lineCount} lines)`;
  };

  const editFile = (args: Record<string, unknown>): string => {
    const path = String(args.path ?? "");
    const oldText = String(args.old ?? "");
    const newText = String(args.new ?? "");
    const p = sandbox.resolve(path, "write");
    if (!ops.exists(p)) return `ERROR: file not found: ${path}`;
    const src = ops.readText(p);
    const last = seen.get(p);
    if (last !== undefined && last !== src) {
      return `ERROR: ${path} changed since your last read; read the file again before editing.`;
    }
    const n = oldText === "" ? 0 : src.split(oldText).length - 1;
    if (n === 0) return "ERROR: 'old' not found. Read the file before editing.";
    if (n > 1) {
      const where: number[] = [];
      for (let i = src.indexOf(oldText); i !== -1; i = src.indexOf(oldText, i + oldText.length)) {
        where.push(src.slice(0, i).split("\n").length);
      }
      const list = where.map((l) => `line ${l}`).join(", ");
      return `ERROR: 'old' appears ${n} times (${list}); include more context to make it unique.`;
    }
    // splice por índice: substituição literal (String.replace interpreta `$&`, `$1`…).
    const at = src.indexOf(oldText);
    const next = src.slice(0, at) + newText + src.slice(at + oldText.length);
    ops.writeText(p, next);
    seen.set(p, next);
    return `ok: ${slash(path)} edited`;
  };

  const listDir = (args: Record<string, unknown>): string => {
    const path = String(args.path ?? ".");
    const p = sandbox.resolve(path);
    if (!ops.isDir(p)) return `ERROR: not a directory: ${path}`;
    const entries = ops
      .listEntries(p)
      .filter(([name]) => !SKIP_NAMES.has(name) && sandbox.visible(posix.join(p, name)))
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const out = entries.map(
      ([name, isDir]) => `${isDir ? "d" : "-"} ${sandbox.relative(posix.join(p, name))}`,
    );
    return out.join("\n") || "(empty)";
  };

  return [
    {
      name: "read_file",
      description:
        "Read a window of a project file: each line prefixed with its number and a tab, under a " +
        "header with the range and total line count. Default window: 400 lines from `start`; " +
        "output is capped at 40000 chars. To find where something is, use grep first and read " +
        "only the window you need.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "File path relative to the project root." },
          start: { type: "integer", description: "First line to return, 1-based. Default 1." },
          limit: { type: "integer", description: "Maximum number of lines. Default 400." },
        },
        required: ["path"],
      },
      fn: readFile,
    },
    {
      name: "write_file",
      description:
        "Create a file, or overwrite an existing one with the full `content`. For a change to " +
        "an existing file, use edit_file instead.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "File path relative to the project root." },
          content: { type: "string", description: "Complete new file content." },
        },
        required: ["path", "content"],
      },
      fn: withFeedback(writeFile),
      mutates: true,
      writesFiles: true,
    },
    {
      name: "edit_file",
      description:
        "Replace one exact, unique occurrence of `old` with `new` in an existing file. Fails if " +
        "`old` is absent or appears more than once (add surrounding context to make it unique), " +
        "or if the file changed since your last read_file/write_file of it (read it again).",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "File path relative to the project root." },
          old: {
            type: "string",
            description: "Exact text to replace, including whitespace; must occur once.",
          },
          new: { type: "string", description: "Replacement text." },
        },
        required: ["path", "old", "new"],
      },
      fn: withFeedback(editFile),
      mutates: true,
      writesFiles: true,
    },
    {
      name: "list_dir",
      description:
        "List the direct entries of a project directory, one per line: `d <path>` for a " +
        "directory, `- <path>` for a file. Skips .git, node_modules, .venv, __pycache__. For a " +
        "recursive search by name, use find_files.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Directory path relative to the project root. Default `.`.",
          },
        },
      },
      fn: listDir,
    },
  ];
}
