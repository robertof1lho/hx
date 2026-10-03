import { expect, test } from "bun:test";
// paridade: reference/tests/test_gates.py
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runGates } from "../../src/validation/gates.ts";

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
