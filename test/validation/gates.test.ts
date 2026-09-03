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

test("portão desabilitado conta como skip", async () => {
  const rep = await runGates([{ name: "tipos", cmd: "false", enabled: false }], tmp());
  expect(rep.passed).toBe(true);
  expect(rep.summary()).toContain("tipos=skip");
});
