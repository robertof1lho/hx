// Briefing da wiki no contexto de cada run (ADR-0020). Divulgação progressiva, como o
// contrato de design (ADR-0017): catálogo barato sempre; corpo só das páginas que a tarefa
// nomeia por ID. Determinístico: nenhuma chamada de LLM decide o que entra.
// SPEC-0013 Q41: o catálogo (`<wiki>`) só depende da wiki, nunca da tarefa; dicas e páginas
// pré-carregadas (`<wiki_preload>`) variam com a tarefa e saem em bloco próprio, para que o
// orquestrador ponha cada um no seu lugar da ordem estável → volátil do contexto.
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { type WikiDoc, loadDocs } from "./docs.ts";
import { INDEX_PATH } from "./index-gen.ts";
import { decisionAdrs } from "./lint-decisoes.ts";
import { HISTORICAL, OPEN_STATUS as OPEN } from "./lint.ts";

export const DEFAULT_MAX_PRELOAD_BYTES = 24 * 1024;
export const DEFAULT_MAX_CATALOG = 60;
const MAX_PAGE_BYTES = 12 * 1024;
const MAX_HINTS = 3;
/** P2 (C2): wiki com mais páginas vivas que isto ganha catálogo enxuto para `main`/`manager`. */
export const DEFAULT_FOCUS_THRESHOLD = 25;
/** Fração dos títulos acima da qual uma palavra é comum demais para casar (catálogo enxuto). */
const COMMON_TITLE_SHARE = 0.1;
/** Teto de páginas do catálogo enxuto (fora a de entrada). */
const MAX_FOCUSED = 12;
/** ADRs pré-carregados pelos marcadores `decisão` dos arquivos citados na tarefa. */
export const MAX_DECISION_PAGES = 3;
const MAX_SOURCE_BYTES = 512 * 1024;
/** Página de entrada da wiki: entra em todo catálogo enxuto. */
const ENTRY_RE = /(?:visao-geral|overview|por-onde-comecar|where-to-start|getting-started)/i;
/** Caminho de arquivo citado na tarefa: com extensão, delimitado por espaço, crase, aspas ou pontuação. */
const PATH_RE =
  /(?:^|[\s`'"(\[])((?:\.\/)?[\w@-][\w@.-]*(?:\/[\w@.-]+)*\.[A-Za-z0-9]{1,5})(?=$|[\s`'"),:;.\]])/g;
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
  /** Páginas vivas acima das quais sai o catálogo enxuto (`focused`). */
  focusThreshold?: number;
}

export interface Briefing {
  /** `<wiki>`: instruções e catálogo. Estável por run: não depende da tarefa. */
  catalog: string;
  /** `<wiki>` enxuto (P2, C2): só as páginas que casam com a tarefa e a de entrada. Ausente com
   *  wiki pequena ou sem página que case — aí vale o `catalog`. */
  focused?: string;
  /** `<wiki_preload>`: dicas por título, páginas nomeadas por ID e ADRs dos marcadores `decisão` dos
   *  arquivos citados. Ausente se a tarefa não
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

/** Arquivos do projeto que a tarefa cita por caminho (`src/x.ts`, `./a/b.md`), existentes e
 *  dentro da raiz, na ordem em que aparecem. */
export function taskFiles(root: string, task: string): string[] {
  const base = resolve(root);
  const out: string[] = [];
  for (const m of task.matchAll(PATH_RE)) {
    const rel = m[1] ?? "";
    const abs = resolve(base, rel);
    const inside = relative(base, abs);
    if (!inside || inside.startsWith("..") || isAbsolute(inside) || out.includes(inside)) continue;
    try {
      const st = statSync(abs);
      if (st.isFile() && st.size <= MAX_SOURCE_BYTES) out.push(inside);
    } catch {
      // caminho citado que não existe: nada a ler
    }
  }
  return out;
}

/** P2 (C2): ADRs dos marcadores `decisão` dos arquivos que a tarefa cita, na ordem dos arquivos. */
export function decisionPages(root: string, task: string): string[] {
  const ids: string[] = [];
  for (const rel of taskFiles(root, task)) {
    try {
      for (const id of decisionAdrs(readFileSync(join(root, rel), "utf-8")))
        if (!ids.includes(id)) ids.push(id);
    } catch {
      // ilegível: segue sem ele
    }
  }
  return ids;
}

function catalogLines(pages: readonly WikiDoc[]): string[] {
  return pages.map((d) => {
    // Página sem ID: o título é o rótulo, sem repetir.
    const head = d.id ? `${d.id} [${d.statusKey ?? "?"}] ` : `[${d.statusKey ?? "?"}] `;
    return `- ${head}${shortTitle(d)} → ${d.path}`;
  });
}

/**
 * P2 (C2): catálogo enxuto para quem implementa (`main`, `manager`): só as páginas cujo ID ou
 * palavras do título aparecem na tarefa, mais a página de entrada. Null (catálogo inteiro) quando
 * a wiki é pequena ou nada casa.
 */
function focusPages(live: readonly WikiDoc[], task: string, ids: Set<string>): WikiDoc[] | null {
  const taskWords = words(task);
  const titles = live.map((d) => ({ d, own: words(shortTitle(d)) }));
  // palavra que está em muitos títulos ("agente", "harness") não distingue página nenhuma
  const df = new Map<string, number>();
  for (const { own } of titles) for (const w of own) df.set(w, (df.get(w) ?? 0) + 1);
  const common = Math.max(2, Math.ceil(live.length * COMMON_TITLE_SHARE));
  const scored = titles
    .map(({ d, own }) => {
      let score = d.id && ids.has(d.id) ? 10 : 0;
      for (const w of own) if (taskWords.has(w) && (df.get(w) ?? 0) <= common) score += 1;
      return { d, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.d.path.localeCompare(b.d.path))
    .slice(0, MAX_FOCUSED)
    .map((x) => x.d);
  if (scored.length === 0) return null;
  const entry = live.find((d) => ENTRY_RE.test(d.path));
  const pages = entry && !scored.includes(entry) ? [entry, ...scored] : scored;
  // ordem do catálogo inteiro, para o agente reconhecer a lista
  return live.filter((d) => pages.includes(d));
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

  // --- páginas lidas pelo harness: as nomeadas por ID (tarefa ou --spec) primeiro; depois, até
  // MAX_DECISION_PAGES, os ADRs vigentes dos marcadores `decisão` dos arquivos que a tarefa cita ---
  const wanted = [
    ...new Set([...(opts.task.match(ID_RE) ?? []), ...(opts.spec ? [opts.spec] : [])]),
  ];
  const byId = new Map<string, WikiDoc>();
  for (const d of docs) if (d.id && !byId.has(d.id)) byId.set(d.id, d);
  const decided = decisionPages(root, opts.task)
    .filter((id) => !wanted.includes(id))
    .filter((id) => {
      const d = byId.get(id);
      return d !== undefined && !HISTORICAL.has(d.statusKey ?? "");
    })
    .slice(0, MAX_DECISION_PAGES);
  let budget = opts.maxPreloadBytes ?? DEFAULT_MAX_PRELOAD_BYTES;
  const preloaded: WikiDoc[] = [];
  const pages: string[] = [];
  for (const id of [...wanted, ...decided]) {
    const d = byId.get(id);
    if (!d || budget <= 0) continue;
    const { text, truncated } = clip(d.body.trim(), Math.min(MAX_PAGE_BYTES, budget));
    budget -= Buffer.byteLength(text);
    preloaded.push(d);
    const why = decided.includes(id) ? ' reason="decision cited by a file the task names"' : "";
    pages.push(
      `<page path="${d.path}" status="${d.status ?? "?"}"${why}>\n${text}${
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
  const head = [
    "<wiki>",
    "The project's knowledge base lives in docs/ (schema: docs/WIKI.md); write its pages in English",
    "(older pages may still be in Brazilian Portuguese). The `wiki-regressao` gate checks the wiki: a",
    "cited path that does not exist, a broken link or a target SPEC still 'proposed' fails validation.",
    '- Search the catalog before creating a page. New pages: `hx wiki new <adr|spec|research|concept> "<title>"`.',
    "- Changed code that a page cites? Update that page. Leave docs/index.md, docs/log.md and docs/raw/",
    "  alone (the index and log are regenerated for you).",
    "- Supersede, do not delete: `- **Supersedes:** ID` in the new page and `superseded by ID` in the old one.",
  ];
  if (open.length > 0) head.push(`Open proposals: ${open.map((d) => d.id).join(", ")}`);
  const lines = [...head, "Catalog:", ...catalogLines(catalogable)];
  if (cut > 0) lines.push(`(+${cut} more page(s) in docs/index.md)`);
  if (omitted > 0) lines.push(`(${omitted} superseded/obsolete page(s) left out of the catalog)`);
  lines.push("</wiki>");

  const threshold = opts.focusThreshold ?? DEFAULT_FOCUS_THRESHOLD;
  const focus =
    live.length > threshold ? focusPages(live, opts.task, new Set([...wanted, ...decided])) : null;
  const focused = focus
    ? [
        ...head,
        `Catalog (only the ${focus.length} of ${live.length} pages that match this task; the full catalog is docs/index.md — read it before creating a page):`,
        ...catalogLines(focus),
        "</wiki>",
      ].join("\n")
    : undefined;

  const extra: string[] = [];
  if (hints.length > 0) extra.push(`Possibly relevant: ${hints.map((h) => h.d.path).join(", ")}`);
  extra.push(...pages);
  return {
    catalog: lines.join("\n"),
    ...(focused ? { focused } : {}),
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

/**
 * P2 (C2): troca o `<wiki>` de um contexto já montado por `catalog` (o inteiro, para quem precisa
 * do mapa da wiki quando o contexto padrão leva o enxuto). Sem `<wiki>` no contexto, nada muda.
 */
export function withWikiCatalog(context: string, catalog: string): string {
  const m = WIKI_CATALOG_RE.exec(context);
  if (!m) return context;
  const start = m.index + (m[1] ?? "").length;
  return context.slice(0, start) + catalog + context.slice(m.index + m[0].length);
}
