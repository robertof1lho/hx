// Confere as fixtures `tui/testdata/painel-*.json` contra o que o servidor real gera.
// Arquivo ausente é gravado (para regenerar: apague o `painel-*.json` e rode este teste; ou
// `PAINEL_UPDATE=1 bun test tui/testdata/gen/gen-painel.test.ts` para regravar todos).
// Ver o cabeçalho de gen-painel.ts.
import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gerarPainel, TESTDATA } from "./gen-painel.ts";

const atualizar = process.env.PAINEL_UPDATE === "1";

test("tui/testdata/painel-*.json batem com o que o servidor real gera", async () => {
  const out = await gerarPainel();
  expect(Object.keys(out).length).toBe(17); // vms 1+4×2, proxies 1+2×2, sessions 2, local 1
  for (const [nome, conteudo] of Object.entries(out)) {
    const arq = join(TESTDATA, nome);
    if (atualizar || !existsSync(arq)) {
      writeFileSync(arq, conteudo);
      continue;
    }
    expect(readFileSync(arq, "utf8")).toBe(conteudo);
  }
});
