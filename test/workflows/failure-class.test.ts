// Integração do pacote 2: `halted_killed` (registro fecha o run cujo processo morreu, p2-oom) é
// falha do ambiente (OOM, máquina desligada), não do agente.
import { expect, test } from "bun:test";
import { failureClassOf } from "../../src/workflows/types.ts";

test("halted_killed é falha de ambiente; os desfechos já mapeados não mudam", () => {
  expect(failureClassOf("halted_killed")).toBe("env");
  expect(failureClassOf("halted_resources")).toBe("env");
  expect(failureClassOf("halted_user")).toBe("user");
  expect(failureClassOf("completed")).toBeUndefined();
  expect(failureClassOf("halted_no_progress")).toBe("agent");
});
