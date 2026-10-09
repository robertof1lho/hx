// Confere as fixtures `tui/testdata/evals-*.json` contra o que o servidor real gera.
// Arquivo ausente é gravado (para regenerar: apague o `evals-*.json` e rode este teste; ou
// `EVALS_UPDATE=1 bun test tui/testdata/gen/gen-evals.test.ts` para regravar todos).
// Ver o cabeçalho de gen-evals.ts.
import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gerarEvals, TESTDATA } from "./gen-evals.ts";

const atualizar = process.env.EVALS_UPDATE === "1";

test("tui/testdata/evals-*.json batem com o que o servidor real gera", async () => {
  const out = await gerarEvals();
  expect(Object.keys(out).length).toBe(4); // list + 2 detalhes + compare
  for (const [nome, conteudo] of Object.entries(out)) {
    const arq = join(TESTDATA, nome);
    if (atualizar || !existsSync(arq)) {
      writeFileSync(arq, conteudo);
      continue;
    }
    expect(readFileSync(arq, "utf8")).toBe(conteudo);
  }
});
