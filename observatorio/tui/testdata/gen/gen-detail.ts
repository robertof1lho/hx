// Gerador das fixtures `tui/testdata/run-agentico.json`, `run-workflow-fases.json`, `run-criterios.json` e `run-acessos.json`
// (detalhe do run da TUI Go com os campos estruturados novos da timeline).
//
// Os JSON saem do CÓDIGO REAL (`readRun` e `readTimeline`), no formato `{summary, timeline}`
// de `GET /api/projects/:name/runs/:runId` (src/server.ts). Nada é editado à mão.
//   bun tui/testdata/gen/gen-detail.ts          (grava)
//   DETAIL_UPDATE=1 bun test tui/testdata/gen/gen-detail.test.ts   (regrava)
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { readCriteria } from "../../../src/sources/criteria.ts";
import { readRun } from "../../../src/sources/runs.ts";
import { readSteps } from "../../../src/sources/steps.ts";
import { readTimeline } from "../../../src/sources/timeline.ts";

const ROOT = join(import.meta.dir, "..", "..", "..");
export const TESTDATA = join(import.meta.dir, "..");

const RUNS: Record<string, string> = {
  "run-agentico.json": join(ROOT, "test", "fixtures", "runs-reais", "agentico"),
  "run-workflow-fases.json": join(ROOT, "test", "fixtures", "runs-reais", ".ai", "runs", "20261004T230900-ad4f55"),
  // Revisão com painel de juízes e duas rodadas (aba "critérios").
  "run-criterios.json": join(ROOT, "test", "fixtures", "runs-reais", "revisao-painel"),
  // Acessos web, autorizações e bloqueios no formato dos eventos do hx (aba "acessos").
  "run-acessos.json": join(ROOT, "test", "fixtures", "acessos"),
};

export function gerarDetalhes(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [nome, dir] of Object.entries(RUNS)) {
    out[nome] = `${JSON.stringify({ summary: readRun(dir), timeline: readTimeline(dir), steps: readSteps(dir), criteria: readCriteria(dir) }, null, 2)}\n`;
  }
  return out;
}

if (import.meta.main) {
  for (const [nome, conteudo] of Object.entries(gerarDetalhes())) writeFileSync(join(TESTDATA, nome), conteudo);
}
