// Confere `tui/testdata/run-agentico.json`, `run-workflow-fases.json`, `run-criterios.json` e `run-acessos.json` contra readRun/readTimeline.
// Arquivo ausente é gravado; `DETAIL_UPDATE=1` regrava. Ver gen-detail.ts.
import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gerarDetalhes, TESTDATA } from "./gen-detail.ts";

const atualizar = process.env.DETAIL_UPDATE === "1";

test("tui/testdata/run-agentico.json, run-workflow-fases.json, run-criterios.json e run-acessos.json batem com o código real", () => {
  const out = gerarDetalhes();
  expect(Object.keys(out).sort()).toEqual(["run-acessos.json", "run-agentico.json", "run-criterios.json", "run-workflow-fases.json"]);
  for (const [nome, conteudo] of Object.entries(out)) {
    const arq = join(TESTDATA, nome);
    if (atualizar || !existsSync(arq)) {
      writeFileSync(arq, conteudo);
      continue;
    }
    expect(readFileSync(arq, "utf8")).toBe(conteudo);
  }
});
