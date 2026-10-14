// Fábrica de wikis temporárias para os testes de src/wiki.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadDocs } from "../../src/wiki/docs.ts";
import { renderIndex } from "../../src/wiki/index-gen.ts";
import type { Finding } from "../../src/wiki/lint.ts";
import { LOG_HEADER } from "../../src/wiki/log.ts";

export interface Fixture {
  root: string;
  write(rel: string, content: string): void;
  cleanup(): void;
}

export function makeFixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "hx-wiki-"));
  return {
    root,
    write(rel, content) {
      const abs = join(root, rel);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content);
    },
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

export const NOW = new Date("2026-10-03T12:00:00Z");

export function syncIndex(fx: Fixture): void {
  fx.write("docs/index.md", renderIndex(loadDocs(fx.root)));
}

// Wiki saudável: ADR + SPEC que se referenciam, índice e log em dia.
export function healthy(fx: Fixture): void {
  fx.write("docs/adr/ADR-0001-um-loop.md", ADR_1);
  fx.write("docs/spec/SPEC-0001-fiacao.md", SPEC_1.replace("proposta", "implementada"));
  syncIndex(fx);
  fx.write("docs/log.md", LOG_HEADER);
}

export function rules(findings: Finding[]): string[] {
  return findings.map((f) => `${f.severity}:${f.rule}`).sort();
}

export const ADR_1 = `# ADR-0001: Um loop só

- **Status:** aceito
- **Data:** 2026-08-30

## Contexto
Texto. Implementado em SPEC-0001.
`;

export const SPEC_1 = `# SPEC-0001 — Fiação

- **Status:** proposta
- **Data:** 2026-09-01
- **Depende de:** ADR-0001

## Problema
Texto.
`;

// Os mesmos documentos com o vocabulário inglês (decisão de 2026-10-14): a wiki aceita os dois.
export const ADR_1_EN = `# ADR-0001: One loop only

- **Status:** accepted
- **Date:** 2026-08-30

## Context
Text. Implemented in SPEC-0001.

## Decision
The harness runs a single loop. Second sentence.
`;

export const SPEC_1_EN = `# SPEC-0001 — Wiring

- **Status:** proposed
- **Date:** 2026-09-01
- **Depends on:** ADR-0001

## Problem
The wire is loose. Second sentence.
`;

// Wiki saudável em inglês: o mesmo par ADR + SPEC de `healthy`.
export function healthyEnglish(fx: Fixture): void {
  fx.write("docs/adr/ADR-0001-one-loop.md", ADR_1_EN);
  fx.write("docs/spec/SPEC-0001-wiring.md", SPEC_1_EN.replace("proposed", "implemented"));
  syncIndex(fx);
  fx.write("docs/log.md", LOG_HEADER);
}

/** Spec completa escrita no template inglês (todas as seções preenchidas). */
export function ENGLISH_SPEC(id: string, date: string): string {
  return `# ${id} — Review flow

- **Status:** proposed
- **Date:** ${date}
- **Depends on:**
- **Sources:**

## 1. Problem
The reviewer approves diffs without reading the spec (run 20261003T1).

## 2. Domain
- **Context:** —
- **Terms:** Reviewer

## 3. Decisions
D1. The harness hands the spec to the reviewer, because without it the criterion does not exist.

## 5. Acceptance criteria
| # | Criterion | How to verify |
|---|---|---|
| F1 | The reviewer receives the spec | test \`review receives spec\` in test/orchestrator |
| F2 | Without a spec, the old flow keeps working | \`bun test\` green |

## 7. Out of scope
Human review.

## 8. Risks and open questions
None.
`;
}
