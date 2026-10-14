// Modelo de documentos da wiki (ADR-0019). Lê `docs/` sem dependência de YAML e aceita
// dois formatos: o cabeçalho em bullets (`- **Status:** …`) das ADRs/SPECs/pesquisas
// existentes e o frontmatter `chave: valor` das páginas novas (conceitos e fontes brutas).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseFrontmatter } from "../skills/frontmatter.ts";

export const WIKI_DIR = "docs";

/** Porta de entrada da wiki (Q63): raiz da navegação, nunca órfã. */
export const ENTRY_PAGE = "docs/concepts/visao-geral-e-por-onde-comecar.md";

export type DocKind =
  | "adr"
  | "spec"
  | "research"
  | "concept"
  | "feature"
  | "raw"
  | "plan"
  | "debt"
  | "other";

/** SPEC-0016 L3: páginas de feature, uma por spec implementada (`SPEC-NNNN-<slug>.md`). */
export const FEATURES_DIR = "docs/features";

export interface WikiDoc {
  /** Caminho relativo à raiz do projeto, com "/" como separador. */
  path: string;
  kind: DocKind;
  /** `ADR-0017`, `SPEC-0013`, `RESEARCH-0003`; null para conceitos, fontes e demais. */
  id: string | null;
  title: string | null;
  /** Texto livre do status, como escrito. */
  status: string | null;
  /** Primeira palavra do status, sem acento, na forma inglesa canônica (`superseded`). */
  statusKey: string | null;
  /** Primeira data ISO do status de data/atualização (`yyyy-mm-dd`). */
  date: string | null;
  /** Frontmatter (vazio nos docs legados). */
  meta: Record<string, string>;
  /** Cabeçalho em bullets, com a chave em minúscula e sem acento. */
  fields: Record<string, string>;
  /** Corpo sem frontmatter. */
  body: string;
  lineCount: number;
}

const ISO_DATE = /\d{4}-\d{2}-\d{2}/;
const ID_FROM_FILE = /^(ADR|SPEC|RESEARCH)-(\d{4})(?=-|\.md$)/;
const BULLET = /^- \*\*([^:*]+):\*\*\s*(.*)$/;

// Arquivos da raiz da wiki que são infraestrutura, não conhecimento.
const RESERVED = new Set(["docs/index.md", "docs/log.md", "docs/WIKI.md"]);

function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

// O vocabulário da wiki é inglês (decisão do dono, 2026-10-14); páginas em português seguem
// válidas. A chave de status é sempre a forma inglesa canônica, venha o texto em que língua vier.
const STATUS_CANON: Record<string, string> = {
  proposta: "proposed",
  proposto: "proposed",
  aceito: "accepted",
  aceita: "accepted",
  rascunho: "draft",
  vigente: "current",
  implementada: "implemented",
  implementado: "implemented",
  concluida: "done",
  concluido: "done",
  parcial: "partial",
  contestado: "contested",
  contestada: "contested",
  substituido: "superseded",
  substituida: "superseded",
  superado: "superseded",
  superada: "superseded",
  obsoleto: "obsolete",
  obsoleta: "obsolete",
  rejeitado: "rejected",
  rejeitada: "rejected",
  aberto: "open",
  aberta: "open",
  fechado: "closed",
  fechada: "closed",
  emendado: "amended",
  emendada: "amended",
};

/** Primeira palavra do status, sem acento, na forma inglesa canônica (`substituído` →
 *  `superseded`); palavra fora do vocabulário volta como está. */
export function statusKey(status: string | null): string | null {
  if (!status) return null;
  const word = fold(status).match(/^[a-z]+/)?.[0];
  if (!word) return null;
  return STATUS_CANON[word] ?? word;
}

// ADR/SPEC/pesquisa são só os arquivos com ID no nome; README e ROADMAP nessas pastas são "other".
function kindOf(path: string, hasId: boolean): DocKind {
  if (path.startsWith(`${FEATURES_DIR}/`)) return "feature";
  if (hasId && path.startsWith("docs/adr/")) return "adr";
  if (hasId && path.startsWith("docs/spec/")) return "spec";
  if (hasId && path.startsWith("docs/research/")) return "research";
  if (path.startsWith("docs/concepts/")) return "concept";
  if (path.startsWith("docs/raw/")) return "raw";
  if (path.startsWith("docs/superpowers/")) return "plan";
  if (path.startsWith("docs/debts/")) return "debt";
  return "other";
}

function walk(dir: string, rel: string, out: string[]): void {
  for (const entry of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const childRel = `${rel}/${entry.name}`;
    if (entry.isDirectory()) {
      if (childRel === "docs/templates") continue;
      walk(dir, childRel, out);
    } else if (entry.name.endsWith(".md") && !RESERVED.has(childRel)) {
      out.push(childRel);
    }
  }
}

/** Cabeçalho em bullets: só as linhas antes da primeira seção `## `. */
function parseBulletHeader(body: string): Record<string, string> {
  const fields: Record<string, string> = {};
  let current: string | null = null;
  for (const line of body.split("\n")) {
    if (line.startsWith("## ")) break;
    const m = BULLET.exec(line);
    if (m?.[1] !== undefined) {
      current = fold(m[1]);
      fields[current] = (m[2] ?? "").trim();
    } else if (current !== null && /^\s+\S/.test(line)) {
      fields[current] = `${fields[current] ?? ""} ${line.trim()}`.trim();
    } else if (line.trim() !== "" && !line.startsWith("#")) {
      current = null;
    }
  }
  return fields;
}

export function parseDoc(root: string, path: string): WikiDoc {
  const text = readFileSync(join(root, path), "utf-8");
  const { meta, body } = parseFrontmatter(text);
  const fields = parseBulletHeader(body);
  const file = path.split("/").pop() ?? path;
  const idMatch = ID_FROM_FILE.exec(file);
  const kind = kindOf(path, idMatch !== null);
  // A página de feature leva o ID da spec no nome, mas não é dona dele (sem id-duplicado).
  const ownsId = idMatch !== null && kind !== "feature";
  const status = meta.status ?? fields.status ?? null;
  const dateText =
    meta.updated ?? meta.created ?? fields.date ?? fields.data ?? meta.ingested ?? null;
  return {
    path,
    kind,
    id: ownsId && idMatch ? `${idMatch[1]}-${idMatch[2]}` : null,
    title: /^# (.+)$/m.exec(body)?.[1]?.trim() ?? meta.title ?? null,
    status,
    statusKey: statusKey(status),
    date: dateText ? (ISO_DATE.exec(dateText)?.[0] ?? null) : null,
    meta,
    fields,
    body,
    lineCount: text.split("\n").length,
  };
}

/** Todos os documentos de conhecimento em `docs/`, ordenados por caminho. */
export function loadDocs(root: string): WikiDoc[] {
  const paths: string[] = [];
  try {
    walk(root, WIKI_DIR, paths);
  } catch {
    return [];
  }
  return paths.sort().map((p) => parseDoc(root, p));
}
