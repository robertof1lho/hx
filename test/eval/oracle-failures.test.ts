// Validação real pós-auditoria: o caso 08 falhou 3/3 e o resultado só guardava o exit do
// oráculo — impossível saber qual critério falhou. A tentativa passa a guardar as falhas.
import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { oracleFailures } from "../../src/eval/oracle.ts";
import { runSuite } from "../../src/eval/runner.ts";
import type { AgentResult, Suite } from "../../src/eval/types.ts";

const SAIDA = [
  "ok    C3 a rota trata /resumo",
  "FALHA C1/C2/C3 testes ocultos: filtros, 400, resumo",
  "        (fail) GET ?status= vazio responde 400",
  "ok    C4 testes novos",
  "FALHA escopo: UI e módulos de servidor fora da rota intactos",
  "        alterado: server/db.ts",
  "2 critério(s) falharam",
].join("\n");

test("OF.1: oracleFailures extrai as linhas FALHA e seus detalhes indentados", () => {
  expect(oracleFailures(SAIDA)).toEqual([
    "FALHA C1/C2/C3 testes ocultos: filtros, 400, resumo",
    "        (fail) GET ?status= vazio responde 400",
    "FALHA escopo: UI e módulos de servidor fora da rota intactos",
    "        alterado: server/db.ts",
  ]);
  expect(oracleFailures("ok    tudo certo")).toEqual([]);
});

test("OF.2: oracleFailures limita linhas e tamanho (o JSONL não incha)", () => {
  const muitas = Array.from({ length: 200 }, (_, i) => `FALHA item ${i} ${"x".repeat(300)}`);
  const r = oracleFailures(muitas.join("\n"));
  expect(r.length).toBeLessThanOrEqual(40);
  expect(r.every((l) => l.length <= 240)).toBe(true);
});

test("OF.3: a tentativa reprovada grava oracleFailures; a aprovada não", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "hx-of-"));
  try {
    const mk = (name: string, body: string) => {
      const p = join(tmp, name);
      writeFileSync(p, `#!/usr/bin/env bash\n${body}\n`);
      chmodSync(p, 0o755);
      return p;
    };
    const caso = (id: string, checkPath: string) => ({
      id,
      dir: tmp,
      task: "t",
      repo: "r",
      sha: "s",
      checkPath,
      ui: false,
      overlayDir: null,
      repoDir: null,
      referenceDir: null,
    });
    const suite: Suite = {
      name: "s",
      dir: tmp,
      overlayDir: null,
      ui: false,
      cases: [
        caso("falha", mk("f.sh", `cat <<'FIM'\n${SAIDA}\nFIM\nexit 1`)),
        caso("ok", mk("o.sh", "echo 'ok    tudo'; exit 0")),
      ],
    };
    const r: AgentResult = {
      outcome: "completed",
      failureClass: null,
      usdEquivalent: 0,
      tokens: 0,
      tokensCached: 0,
      inputTokens: 0,
      iterations: 0,
      tools: {},
      runId: null,
    };
    const out = await runSuite({
      suite,
      repeat: 1,
      runAgent: async () => r,
      workspaces: {
        prepare: async () => mkdtempSync(join(tmp, "w-")),
        dispose: async (d) => rmSync(d, { recursive: true, force: true }),
      },
    });
    expect(out[0]?.pass).toBe(false);
    expect(out[0]?.oracleFailures?.[0]).toBe("FALHA C1/C2/C3 testes ocultos: filtros, 400, resumo");
    expect(out[1]?.pass).toBe(true);
    expect(out[1]?.oracleFailures).toBeUndefined();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
