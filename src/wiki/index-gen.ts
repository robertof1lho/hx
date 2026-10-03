// `docs/index.md`: catálogo gerado de toda a wiki (ADR-0019). Determinístico e sem data,
// para que `hx wiki lint` detecte um índice desatualizado comparando texto.
import type { DocKind, WikiDoc } from "./docs.ts";

export const INDEX_PATH = "docs/index.md";

const SECTIONS: { kind: DocKind; title: string }[] = [
  { kind: "adr", title: "ADRs" },
  { kind: "spec", title: "SPECs" },
  { kind: "research", title: "Pesquisas" },
  { kind: "concept", title: "Conceitos" },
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
    const withSummary = kind === "concept";
    out.push(`## ${title}`, "");
    out.push(withSummary ? "| Página | Resumo | Status |" : "| ID | Título | Status |");
    out.push("|---|---|---|");
    for (const d of group) {
      const label = d.id ?? d.meta.title ?? shortTitle(d);
      const second = withSummary ? (d.meta.summary ?? "") : shortTitle(d);
      out.push(`| [${cell(label)}](${rel(d)}) | ${cell(second)} | ${cell(d.status ?? "—")} |`);
    }
    out.push("");
  }
  return `${out.join("\n").trimEnd()}\n`;
}
