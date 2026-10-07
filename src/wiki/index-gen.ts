// `docs/index.md`: catálogo gerado de toda a wiki (ADR-0019). Determinístico e sem data,
// para que `hx wiki lint` detecte um índice desatualizado comparando texto.
import type { DocKind, WikiDoc } from "./docs.ts";

export const INDEX_PATH = "docs/index.md";

const SECTIONS: { kind: DocKind; title: string }[] = [
  { kind: "adr", title: "ADRs" },
  { kind: "spec", title: "SPECs" },
  { kind: "research", title: "Pesquisas" },
  { kind: "concept", title: "Conceitos" },
  { kind: "feature", title: "Features" },
  { kind: "raw", title: "Fontes brutas" },
  { kind: "other", title: "Outros" },
];

function cell(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

// "ADR-0017: Contrato…" → "Contrato…"; o ID já aparece na coluna do link.
function shortTitle(doc: WikiDoc): string {
  const t = doc.title ?? doc.path;
  return t.replace(/^(?:ADR|SPEC|RESEARCH)-\d{4}\s*[:—–-]\s*/, "");
}

// Q63: uma linha por página para o agente decidir o que abrir sem ler (padrão LLM-wiki).
// `summary` do frontmatter vence; senão, a primeira frase da seção que decide a página.
const SUMMARY_SECTIONS: Partial<Record<DocKind, string[]>> = {
  adr: ["decisao"],
  spec: ["objetivo", "problema", "contexto"],
  research: ["pergunta", "conclusao", "recomendacao", "contexto"],
  feature: ["resumo"],
};
const SUMMARY_MAX = 160;

function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/^[\d.\s]+/, "")
    .trim();
}

/** Primeiro parágrafo de prosa de um trecho (pula títulos, bullets de cabeçalho e cercas). */
function firstProse(text: string): string {
  const lines: string[] = [];
  let fence = false;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("```")) {
      fence = !fence;
      continue;
    }
    if (fence || line.startsWith("#") || line.startsWith("|") || /^- \*\*[^:*]+:\*\*/.test(line)) {
      if (lines.length) break;
      continue;
    }
    if (!line) {
      if (lines.length) break;
      continue;
    }
    lines.push(line.replace(/^(?:\d+\.|[-*>])\s+/, ""));
  }
  return lines.join(" ");
}

function firstSentence(text: string): string {
  const flat = text
    .replace(/\*\*|__/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const end = flat.search(/[.!?](\s|$)/);
  const sentence = end >= 0 ? flat.slice(0, end + 1) : flat;
  return sentence.length <= SUMMARY_MAX
    ? sentence
    : `${sentence.slice(0, SUMMARY_MAX - 1).trimEnd()}…`;
}

export function docSummary(doc: WikiDoc): string {
  if (doc.meta.summary) return doc.meta.summary;
  const sections = doc.body.split(/^## /m);
  for (const want of SUMMARY_SECTIONS[doc.kind] ?? []) {
    const hit = sections.find((sec) => fold(sec.split("\n", 1)[0] ?? "").startsWith(want));
    const prose = hit ? firstProse(hit.slice(hit.indexOf("\n") + 1)) : "";
    if (prose) return firstSentence(prose);
  }
  const fallback = sections
    .slice(1)
    .map((sec) => firstProse(sec.slice(sec.indexOf("\n") + 1)))
    .find(Boolean);
  return fallback ? firstSentence(fallback) : "";
}

function rel(doc: WikiDoc): string {
  return doc.path.replace(/^docs\//, "");
}

export function renderIndex(docs: WikiDoc[]): string {
  const out: string[] = [
    "# Índice da wiki",
    "",
    "<!-- Gerado por `hx wiki index`. Não edite à mão: o lint compara este texto. -->",
    "",
    "Antes de criar uma página, procure aqui. Esquema e convenções: [WIKI.md](WIKI.md).",
    "Histórico de operações: [log.md](log.md).",
    "",
  ];
  for (const { kind, title } of SECTIONS) {
    const group = docs
      .filter((d) => d.kind === kind)
      .sort((a, b) => (a.id ?? a.path).localeCompare(b.id ?? b.path));
    if (group.length === 0) continue;
    const byTitle = kind === "concept" || kind === "raw" || kind === "other" || kind === "feature";
    out.push(`## ${title}`, "");
    out.push(byTitle ? "| Página | Resumo | Status |" : "| ID | Título | Resumo | Status |");
    out.push(byTitle ? "|---|---|---|" : "|---|---|---|---|");
    for (const d of group) {
      const label = d.id ?? d.meta.title ?? shortTitle(d);
      // SPEC-0016 L5: a feature resume pela seção Resumo que o agente escreve.
      const middle = byTitle
        ? cell(kind === "feature" ? docSummary(d) : (d.meta.summary ?? ""))
        : `${cell(shortTitle(d))} | ${cell(docSummary(d))}`;
      out.push(`| [${cell(label)}](${rel(d)}) | ${middle} | ${cell(d.status ?? "—")} |`);
    }
    out.push("");
  }
  return `${out.join("\n").trimEnd()}\n`;
}
