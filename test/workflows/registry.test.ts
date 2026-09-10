import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkflowRegistry, loadProjectWorkflows } from "../../src/workflows/registry.ts";
import type { Workflow } from "../../src/workflows/types.ts";

const workflow: Workflow = {
  name: "sample",
  describe: "Workflow de teste",
  input: { type: "object" },
  initial: "START",
  phases: {
    START: {
      async run() {
        return { ok: true };
      },
      next() {
        return "DONE";
      },
    },
  },
};

test("registry ordena nomes e rejeita duplicata", () => {
  const registry = new WorkflowRegistry();
  registry.register({ ...workflow, name: "zeta" });
  registry.register({ ...workflow, name: "alpha" });
  expect(registry.names()).toEqual(["alpha", "zeta"]);
  expect(() => registry.register({ ...workflow, name: "alpha" })).toThrow("workflow duplicado");
  expect(() => registry.get("missing")).toThrow("não encontrado");
});

test("carregador importa workflows de projeto somente quando habilitado", async () => {
  const root = mkdtempSync(join(tmpdir(), "hx-workflows-"));
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(root, "deploy.ts"),
    `export default {
      name: "deploy",
      describe: "Faz deploy",
      input: { type: "object" },
      initial: "START",
      phases: { START: { async run() { return { ok: true }; }, next() { return "DONE"; } } },
    };`,
  );
  const disabled = new WorkflowRegistry();
  await loadProjectWorkflows(root, false, disabled);
  expect(disabled.names()).toEqual([]);
  const enabled = new WorkflowRegistry();
  await loadProjectWorkflows(root, true, enabled);
  expect(enabled.get("deploy").describe).toBe("Faz deploy");
});

test("carregador rejeita módulo sem workflow válido", async () => {
  const root = mkdtempSync(join(tmpdir(), "hx-workflows-invalid-"));
  writeFileSync(join(root, "broken.ts"), "export const value = 1;");
  await expect(loadProjectWorkflows(root, true, new WorkflowRegistry())).rejects.toThrow(
    "workflow inválido",
  );
});
