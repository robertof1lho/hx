// Criação de páginas, ingestão de fontes brutas e esqueleto inicial (ADR-0019).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative } from "node:path";
import { loadDocs } from "./docs.ts";
import { INDEX_PATH, renderIndex } from "./index-gen.ts";
import { LOG_HEADER, LOG_PATH, appendLog } from "./log.ts";
import { TEMPLATES, type TemplateName, WIKI_SCHEMA } from "./templates.ts";

export type NewKind = "adr" | "spec" | "research" | "concept";

const KIND_DIR: Record<NewKind, string> = {
  adr: "docs/adr",
  spec: "docs/spec",
  research: "docs/research",
  concept: "docs/concepts",
};
const KIND_PREFIX: Record<Exclude<NewKind, "concept">, string> = {
  adr: "ADR",
  spec: "SPEC",
  research: "RESEARCH",
};

export function isNewKind(s: string): s is NewKind {
  return s in KIND_DIR;
}

export function slugify(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function isoDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function nextNumber(root: string, kind: NewKind): string {
  if (kind === "concept") throw new Error("conceitos não são numerados");
  const dir = join(root, KIND_DIR[kind]);
  const re = new RegExp(`^${KIND_PREFIX[kind]}-(\\d{4})(?=-|\\.md$)`);
  let max = 0;
  if (existsSync(dir)) {
    for (const f of readdirSync(dir)) {
      const n = re.exec(f)?.[1];
      if (n) max = Math.max(max, Number(n));
    }
  }
  return String(max + 1).padStart(4, "0");
}

/** Template da página: `docs/templates/<NOME>.md` do projeto, senão o embutido. */
export function loadTemplate(root: string, name: TemplateName): string {
  const custom = join(root, "docs/templates", `${name}.md`);
  return existsSync(custom) ? readFileSync(custom, "utf-8") : TEMPLATES[name];
}

function writeIfAbsent(
  root: string,
  rel: string,
  content: string,
  out: { created: string[]; skipped: string[] },
): void {
  const abs = join(root, rel);
  if (existsSync(abs)) {
    out.skipped.push(rel);
    return;
  }
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  out.created.push(rel);
}

function refreshIndex(root: string): void {
  writeFileSync(join(root, INDEX_PATH), renderIndex(loadDocs(root)));
}

/** Cria uma página numerada a partir do template, atualiza o índice e registra no log. */
export function createDoc(root: string, kind: NewKind, title: string, now = new Date()): string {
  const cleanTitle = title.replace(/\s+/g, " ").trim();
  const slug = slugify(cleanTitle);
  if (slug === "") throw new Error("título vazio ou sem caracteres aproveitáveis");
  const number = kind === "concept" ? "" : nextNumber(root, kind);
  const file = kind === "concept" ? `${slug}.md` : `${KIND_PREFIX[kind]}-${number}-${slug}.md`;
  const rel = `${KIND_DIR[kind]}/${file}`;
  const abs = join(root, rel);
  if (existsSync(abs)) throw new Error(`${rel} já existe`);
  const text = loadTemplate(root, kind.toUpperCase() as TemplateName)
    .replaceAll("{{NUMBER}}", number)
    .replaceAll("{{TITLE}}", cleanTitle)
    .replaceAll("{{DATE}}", isoDay(now));
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text);
  appendLog(root, kind === "spec" ? "spec" : "edit", `created ${rel}`, now);
  refreshIndex(root);
  return rel;
}

export interface IngestOptions {
  /** Origem declarada da fonte (URL). Sem ela, registra `local:<arquivo>`. */
  url?: string;
  /** Nome do arquivo em `docs/raw/` (sem extensão). Padrão: nome do arquivo de origem. */
  name?: string;
}

/** Copia um arquivo de texto para `docs/raw/` com origem, data e sha256 do corpo. */
export function ingestRaw(
  root: string,
  source: string,
  opts: IngestOptions = {},
  now = new Date(),
): string {
  const body = readTextSource(source);
  const name = slugify(opts.name ?? basename(source, extname(source)));
  return writeRawSource(
    root,
    {
      name,
      origin: opts.url ?? `local:${basename(source)}`,
      body,
      logFrom: opts.url ?? relative(root, source),
    },
    now,
  ).rel;
}

/** Lê uma fonte de texto (recusa binário) e devolve o corpo sem espaços nas pontas. */
export function readTextSource(source: string): string {
  const bytes = readFileSync(source);
  if (bytes.includes(0)) throw new Error(`${basename(source)} não é um arquivo de texto`);
  return bytes.toString("utf-8").trim();
}

export interface RawSource {
  /** Nome em `docs/raw/` (slug, sem extensão). */
  name: string;
  /** Vai para `source_url`. */
  origin: string;
  body: string;
  /** Origem citada no log (`<rel> <- <logFrom>`). */
  logFrom: string;
  /** Campos extras do frontmatter, depois dos obrigatórios. */
  extra?: Record<string, string>;
  /** Mesmo sha256 já gravado: devolve o existente em vez de falhar (Q46). */
  idempotent?: boolean;
}

/**
 * Grava uma fonte bruta imutável. O sha256 cobre o corpo aparado, como o lint o confere.
 * Arquivo já existente: erro, salvo `idempotent` com o mesmo sha256 (nada é reescrito).
 */
export function writeRawSource(
  root: string,
  src: RawSource,
  now = new Date(),
): { rel: string; created: boolean } {
  if (src.name === "") throw new Error("nome da fonte vazio; use --name");
  const rel = `docs/raw/${src.name}.md`;
  const abs = join(root, rel);
  const body = src.body.trim();
  const sha = createHash("sha256").update(body).digest("hex");
  if (existsSync(abs)) {
    const recorded = /^sha256: *([0-9a-f]{64}) *$/m.exec(readFileSync(abs, "utf-8"))?.[1];
    if (src.idempotent && recorded === sha) return { rel, created: false };
    throw new Error(`${rel} já existe; fontes brutas são imutáveis (use --name para outra)`);
  }
  const extra = Object.entries(src.extra ?? {})
    .map(([k, v]) => `${k}: ${v}\n`)
    .join("");
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(
    abs,
    `---\nsource_url: ${src.origin}\ningested: ${isoDay(now)}\nsha256: ${sha}\n${extra}---\n\n${body}\n`,
  );
  appendLog(root, "ingest", `${rel} <- ${src.logFrom}`, now);
  refreshIndex(root);
  return { rel, created: true };
}

/** Cria o esqueleto da wiki. Nunca sobrescreve o que já existe. */
export function initWiki(root: string): { created: string[]; skipped: string[] } {
  const out = { created: [] as string[], skipped: [] as string[] };
  writeIfAbsent(root, "docs/WIKI.md", WIKI_SCHEMA, out);
  for (const name of Object.keys(TEMPLATES) as TemplateName[]) {
    writeIfAbsent(root, `docs/templates/${name}.md`, TEMPLATES[name], out);
  }
  writeIfAbsent(root, "docs/raw/.gitkeep", "", out);
  writeIfAbsent(root, "docs/concepts/.gitkeep", "", out);
  writeIfAbsent(root, LOG_PATH, LOG_HEADER, out);
  // O índice por último: reflete as páginas que já existiam.
  writeIfAbsent(root, INDEX_PATH, renderIndex(loadDocs(root)), out);
  return out;
}
