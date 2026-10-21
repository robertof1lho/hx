// Links código→docs (RESEARCH-0004): um comentário de linha `decisão:` seguido de um ou mais
// IDs de ADR, no módulo que implementa a decisão. É o par do comentário `paridade:` (que aponta
// para a versão Python congelada), só que este o lint confere: o ADR precisa existir e, se foi
// substituído, a própria linha diz isso (nota com "substituído"/"superseded"/"histórico").
// Varre `src/` do projeto; roda dentro do `hx wiki lint`.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Finding } from "./lint.ts";

export type AdrState = "ausente" | "vigente" | "substituido";

const SOURCE_EXT = /\.(ts|tsx|js|mjs|cjs)$/;
const MARKER = /\/\/\s*decis[aã]o:(.*)$/;
const ADR_ID = /\bADR-\d{4}\b/g;
const SUPERSEDED_NOTE = /substitu|supersed|hist[oó]ric/i;
const SCAN_DIRS = ["src"];

function sourceFiles(dir: string, prefix: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir).sort()) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const abs = join(dir, entry);
    const rel = `${prefix}/${entry}`;
    if (statSync(abs).isDirectory()) out.push(...sourceFiles(abs, rel));
    else if (SOURCE_EXT.test(entry)) out.push(rel);
  }
  return out;
}

/** IDs de ADR dos marcadores `decisão` de um texto-fonte, na ordem em que aparecem. */
export function decisionAdrs(text: string): string[] {
  if (!text.includes("decis")) return [];
  const ids: string[] = [];
  for (const line of text.split("\n")) {
    const m = MARKER.exec(line);
    if (m) ids.push(...((m[1] ?? "").match(ADR_ID) ?? []));
  }
  return [...new Set(ids)];
}

export function lintDecisionLinks(root: string, adrState: (id: string) => AdrState): Finding[] {
  const findings: Finding[] = [];
  for (const top of SCAN_DIRS) {
    const base = join(root, top);
    if (!existsSync(base) || !statSync(base).isDirectory()) continue;
    for (const rel of sourceFiles(base, top)) {
      const text = readFileSync(join(root, rel), "utf-8");
      if (!text.includes("decis")) continue;
      text.split("\n").forEach((line, i) => {
        const m = MARKER.exec(line);
        if (!m) return;
        const where = `${rel}:${i + 1}`;
        const rest = m[1] ?? "";
        const ids = [...new Set(rest.match(ADR_ID) ?? [])];
        if (ids.length === 0) {
          findings.push({
            rule: "decisao-sem-adr",
            severity: "error",
            path: where,
            message: "o marcador `decisão:` precisa citar um ADR (ADR-NNNN)",
          });
          return;
        }
        for (const id of ids) {
          const state = adrState(id);
          if (state === "ausente") {
            findings.push({
              rule: "decisao-quebrada",
              severity: "error",
              path: where,
              message: `cita ${id}, que não existe em docs/adr/`,
            });
          } else if (state === "substituido" && !SUPERSEDED_NOTE.test(rest)) {
            findings.push({
              rule: "decisao-substituida",
              severity: "error",
              path: where,
              message: `cita ${id}, que foi substituído; aponte para o ADR vigente ou anote "(substituído por …)"`,
            });
          }
        }
      });
    }
  }
  return findings;
}
