import { expect, test } from "bun:test";
// paridade: reference/tests/test_gates.py
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { condenseOutput, runGates } from "../../src/validation/gates.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "hx-g-"));

test("para no primeiro portão que falha", async () => {
  const rep = await runGates(
    [
      { name: "ok", cmd: "true" },
      { name: "falha", cmd: "echo boom >&2; false" },
      { name: "nunca", cmd: "true" },
    ],
    tmp(),
  );
  expect(rep.passed).toBe(false);
  expect(rep.results.map((r) => r.name)).toEqual(["ok", "falha"]);
  expect(rep.feedback()).toContain("boom");
});

test("Q21.1 saída de 50k chars com a falha no fim chega ao feedback()", async () => {
  const cmd =
    "yes 'linha de ruido ok' | head -c 50000; echo; echo '(fail) soma > devolve 4'; echo 'error: expected 4 received 5'; false";
  const rep = await runGates([{ name: "testes", cmd }], tmp());
  const fb = rep.feedback();
  expect(fb).toContain("(fail) soma > devolve 4");
  expect(fb).toContain("expected 4 received 5");
  expect(fb.length).toBeLessThan(10_000);
});

test("portão desabilitado conta como skip", async () => {
  const rep = await runGates([{ name: "tipos", cmd: "false", enabled: false }], tmp());
  expect(rep.passed).toBe(true);
  expect(rep.summary()).toContain("tipos=skip");
});

// SPEC-0013 Q21 (auditoria ondas 1-5): entrada do auditor — 300 linhas de erro do tsc
// com ~200 chars (61 879 chars) saíam com 70 192 chars, acima da entrada e do teto.
function tscFlood(n = 300): string {
  return Array.from(
    { length: n },
    (_, i) =>
      `src/mod${i}.ts(${i},5): error TS2322: Type 'string' is not assignable to type 'number'. ${"d".repeat(120)}`,
  ).join("\n");
}

test("Q21.2 condenseOutput respeita o teto com linhas de falha longas (entrada do auditor)", () => {
  const raw = tscFlood();
  const out = condenseOutput(raw);
  expect(out.length).toBeLessThanOrEqual(6_000);
  expect(out.length).toBeLessThan(raw.length);
  // A falha mais recente (fim da saída) continua presente.
  expect(out).toContain("src/mod299.ts(299,5)");
});

test("Q21.3 condenseOutput nunca passa de max, para qualquer max", () => {
  const raw = tscFlood();
  for (const max of [0, 1, 10, 50, 100, 500, 1_000, 3_000, 12_000]) {
    expect(condenseOutput(raw, max).length).toBeLessThanOrEqual(max);
  }
});

test("Q21.4 bloco de falha que esgota o orçamento não vira slice(-0) (texto inteiro)", () => {
  const raw = `${"x".repeat(20_000)}\n${"error: y\n".repeat(40)}`;
  const out = condenseOutput(raw, 200);
  expect(out.length).toBeLessThanOrEqual(200);
  expect(out).toContain("error: y");
});

test("S5.1 feedback de portão reprovado mostra o comando real do portão", async () => {
  const cmd = "echo 'bun test src server' >/dev/null; false";
  const rep = await runGates([{ name: "testes", cmd }], tmp());
  const fb = rep.feedback();
  expect(fb).toContain(`Comando: ${cmd}\n`);
  expect(fb).not.toMatch(/Comando: corrija/);
});
