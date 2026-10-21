// Briefing da wiki no contexto de cada run (ADR-0020). Divulgação progressiva, como o
// contrato de design (ADR-0017): catálogo barato sempre; corpo só das páginas que a tarefa
// nomeia por ID. Determinístico: nenhuma chamada de LLM decide o que entra.
// SPEC-0013 Q41: o catálogo (`<wiki>`) só depende da wiki, nunca da tarefa; dicas e páginas
// pré-carregadas (`<wiki_preload>`) variam com a tarefa e saem em bloco próprio, para que o
// orquestrador ponha cada um no seu lugar da ordem estável → volátil do contexto.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { type WikiDoc, loadDocs } from "./docs.ts";
import { INDEX_PATH } from "./index-gen.ts";
import { HISTORICAL, OPEN_STATUS as OPEN } from "./lint.ts";

export const DEFAULT_MAX_PRELOAD_BYTES = 24 * 1024;
export const DEFAULT_MAX_CATALOG = 60;
const MAX_PAGE_BYTES = 12 * 1024;
const MAX_HINTS = 3;
const STOP = new Set([
  "sobre",
  "ajustar",
  "criar",
  "fazer",
  "implementar",
  "implemente",
  "adicionar",
  "corrigir",
  "mudar",
  "novo",
  "nova",
  "para",
  "como",
  "esta",
  "este",
  "deve",
  "pode",
  "todo",
  "toda",
  "projeto",
  "tarefa",
]);

export interface BriefingOptions {
  task: string;
  /** Spec alvo explícita (`--spec`): entra inteira mesmo que a tarefa não a cite. */
  spec?: string;
  maxPreloadBytes?: number;
  maxCatalog?: number;
}

export interface Briefing {
  /** `<wiki>`: instruções e catálogo. Estável por run: não depende da tarefa. */
  catalog: string;
  /** `<wiki_preload>`: dicas por título e páginas nomeadas por ID. Ausente se a tarefa não
   *  puxa nada. */
  preload?: string;
  /** Caminhos das páginas que o harness leu para o agente. */
  preloaded: string[];
}

const ID_RE = /\b(?:ADR|SPEC|RESEARCH)-\d{4}\b/g;

function words(text: string): Set<string> {
  return new Set(
    text
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 5 && !STOP.has(w)),
  );
}

function shortTitle(d: WikiDoc): string {
  return (d.title ?? d.meta.title ?? d.path).replace(
    /^(?:ADR|SPEC|RESEARCH)-\d{4}\s*[:—–-]\s*/,
    "",
  );
}

function clip(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, "utf-8");
  if (buf.length <= maxBytes) return { text, truncated: false };
  // corta em fronteira de caractere: decodificar bytes soltos geraria U+FFFD no meio.
  let end = maxBytes;
  while (end > 0 && ((buf[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return { text: buf.subarray(0, end).toString("utf-8"), truncated: true };
}

export function buildBriefing(root: string, opts: BriefingOptions): Briefing | null {
  if (!existsSync(join(root, INDEX_PATH))) return null;
  const docs = loadDocs(root);
  if (docs.length === 0) return null;

  const knowledge = docs.filter((d) => d.kind !== "raw" && d.kind !== "plan" && d.kind !== "debt");
  const live = knowledge.filter((d) => !HISTORICAL.has(d.statusKey ?? "") && d.kind !== "other");
  const omitted = knowledge.filter((d) => HISTORICAL.has(d.statusKey ?? "")).length;
  const catalogable = live.slice(0, opts.maxCatalog ?? DEFAULT_MAX_CATALOG);
  const cut = live.length - catalogable.length;

  // --- páginas nomeadas por ID (na tarefa ou na flag --spec), lidas pelo harness ---
  const wanted = new Set([...(opts.task.match(ID_RE) ?? []), ...(opts.spec ? [opts.spec] : [])]);
  let budget = opts.maxPreloadBytes ?? DEFAULT_MAX_PRELOAD_BYTES;
  const preloaded: WikiDoc[] = [];
  const pages: string[] = [];
  for (const d of docs) {
    if (!d.id || !wanted.has(d.id) || budget <= 0) continue;
    const { text, truncated } = clip(d.body.trim(), Math.min(MAX_PAGE_BYTES, budget));
    budget -= Buffer.byteLength(text);
    preloaded.push(d);
    pages.push(
      `<page path="${d.path}" status="${d.status ?? "?"}">\n${text}${
        truncated
          ? `\n[truncated at ${Buffer.byteLength(text)} bytes: read the file for the rest]`
          : ""
      }\n</page>`,
    );
  }

  // --- dicas por palavra do título, só caminho (nada de corpo) ---
  const taskWords = words(opts.task);
  const loaded = new Set(preloaded.map((d) => d.path));
  const hints = live
    .filter((d) => !loaded.has(d.path))
    .map((d) => {
      const own = words(`${shortTitle(d)} ${d.meta.summary ?? ""}`);
      let score = 0;
      for (const w of own) if (taskWords.has(w)) score += 1;
      return { d, score };
    })
    .filter((h) => h.score >= 2)
    .sort((a, b) => b.score - a.score || a.d.path.localeCompare(b.d.path))
    .slice(0, MAX_HINTS);

  const open = live.filter((d) => OPEN.has(d.statusKey ?? "") && d.id);
  const lines = [
    "<wiki>",
    "The project's knowledge base lives in docs/ (schema: docs/WIKI.md); write its pages in English",
    "(older pages may still be in Brazilian Portuguese). The `wiki-regressao` gate checks the wiki: a",
    "cited path that does not exist, a broken link or a target SPEC still 'proposed' fails validation.",
    '- Search the catalog before creating a page. New pages: `hx wiki new <adr|spec|research|concept> "<title>"`.',
    "- Changed code that a page cites? Update that page. Leave docs/index.md, docs/log.md and docs/raw/",
    "  alone (the index and log are regenerated for you).",
    "- Supersede, do not delete: `- **Supersedes:** ID` in the new page and `superseded by ID` in the old one.",
  ];
  if (open.length > 0) lines.push(`Open proposals: ${open.map((d) => d.id).join(", ")}`);
  lines.push("Catalog:");
  for (const d of catalogable) {
    // Página sem ID: o título é o rótulo, sem repetir.
    const head = d.id ? `${d.id} [${d.statusKey ?? "?"}] ` : `[${d.statusKey ?? "?"}] `;
    lines.push(`- ${head}${shortTitle(d)} → ${d.path}`);
  }
  if (cut > 0) lines.push(`(+${cut} more page(s) in docs/index.md)`);
  if (omitted > 0) lines.push(`(${omitted} superseded/obsolete page(s) left out of the catalog)`);
  lines.push("</wiki>");

  const extra: string[] = [];
  if (hints.length > 0) extra.push(`Possibly relevant: ${hints.map((h) => h.d.path).join(", ")}`);
  extra.push(...pages);
  return {
    catalog: lines.join("\n"),
    ...(extra.length > 0
      ? { preload: `<wiki_preload>\n${extra.join("\n\n")}\n</wiki_preload>` }
      : {}),
    preloaded: preloaded.map((d) => d.path),
  };
}

const WIKI_CATALOG_RE = /(^|\n)<wiki>\n[\s\S]*?\n<\/wiki>(?=\n|$)/;

/**
 * Tira o bloco `<wiki>` (catálogo e instruções de escrita) de um contexto já montado, junto com o
 * separador; `<wiki_preload>` fica. Para os agentes que só leem o diff e devolvem JSON
 * (passes de revisão, REPRODUCE, SIMPLIFY): nunca escrevem página, e o catálogo custava ~2,4k
 * tokens por chamada.
 */
export function withoutWikiCatalog(context: string): string {
  const m = WIKI_CATALOG_RE.exec(context);
  if (!m) return context;
  const start = m.index + (m[1] ?? "").length;
  const before = context.slice(0, start).replace(/\n+$/, "");
  const after = context.slice(m.index + m[0].length).replace(/^\n+/, "");
  return before && after ? `${before}\n\n${after}` : before + after;
}
