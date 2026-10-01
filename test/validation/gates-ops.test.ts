import { expect, test } from "bun:test";
import { runGates } from "../../src/validation/gates.ts";
import { fakeOps } from "../fake-ops.ts";

test("D11: runGates com ops executa os portões pelo Operations", async () => {
  const ops = fakeOps((c) => (c === "lint" ? { exitCode: 1, stdout: "ruim" } : {}));
  const rep = await runGates(
    [
      { name: "a", cmd: "testes" },
      { name: "b", cmd: "lint" },
    ],
    "/nao-usado",
    { ops },
  );
  expect(ops.cmds).toEqual(["testes", "lint"]);
  expect(rep.passed).toBe(false);
  expect(rep.feedback()).toContain("ruim");
});
