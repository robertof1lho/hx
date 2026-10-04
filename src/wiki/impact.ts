// Análise de impacto (ADR-0020): dado o conjunto de arquivos alterados por uma run, quais
// páginas da wiki citam esses caminhos. É o que o lint não alcança: a página cujo arquivo
// ainda existe mas cujo comportamento mudou. Não decide nada; alimenta o revisor.
import { loadDocs } from "./docs.ts";
import { checksCodePaths, citedCodePaths } from "./lint.ts";

export interface Affected {
  page: string;
  because: string[];
}

/** Saída de `git status --porcelain` → caminhos (origem e destino de renomeações). */
export function parseGitStatus(output: string): string[] {
  const paths: string[] = [];
  for (const line of output.split("\n")) {
    if (line.length < 4) continue;
    for (const part of line.slice(3).split(" -> ")) {
      const p = part.trim().replace(/^"|"$/g, "");
      if (p !== "") paths.push(p);
    }
  }
  return paths;
}

function withSlash(p: string): string {
  return p.endsWith("/") ? p : `${p}/`;
}

function matches(cited: string, changed: string): boolean {
  if (cited === changed) return true;
  if (cited.endsWith("/") && changed.startsWith(cited)) return true; // página cita o diretório
  return changed.endsWith("/") && cited.startsWith(withSlash(changed)); // diretório novo/removido
}

export function affectedPages(root: string, changed: string[]): Affected[] {
  const code = changed.filter((p) => !p.startsWith("docs/"));
  if (code.length === 0) return [];
  const touched = new Set(changed);
  const out: Affected[] = [];
  for (const d of loadDocs(root)) {
    if (!checksCodePaths(d) || touched.has(d.path)) continue;
    const because = citedCodePaths(d.body).filter((p) => code.some((c) => matches(p, c)));
    if (because.length > 0) out.push({ page: d.path, because });
  }
  return out;
}

export function impactNote(affected: Affected[], max = 10): string {
  if (affected.length === 0) return "";
  const lines = affected
    .slice(0, max)
    .map((a) => `- ${a.page} (cites ${a.because.map((p) => `\`${p}\``).join(", ")})`);
  if (affected.length > max) lines.push(`(+${affected.length - max} more page(s))`);
  return [
    "Wiki pages that cite files changed by this diff and were not edited:",
    ...lines,
    "Check that they still describe the real behaviour; if not, the page must be updated (a reason to REJECT).",
  ].join("\n");
}
