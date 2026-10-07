// SPEC-0013 Q56: o `hx_start` do MCP decide o runId antes de lançar o run destacado
// (`hx run --run-id <id>`), para devolvê-lo na hora sem esperar o processo filho.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

function projeto(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-runid-"));
  writeFileSync(join(d, "config.toml"), `[operations]\nbackend = "local"\n`);
  return d;
}

test("Q56.1: runId dado de fora vira o runId e a pasta do run", async () => {
  const cfg = await loadConfig(projeto());
  const orch = await Orchestrator.create(cfg, { echo: false, runId: "20261005T230000-abc123" });
  expect(orch.runId).toBe("20261005T230000-abc123");
  expect(orch.runDir).toBe(join(cfg.runsDir, "20261005T230000-abc123"));
});

test("Q56.1: runId inválido (caminho, '..') é recusado antes de criar qualquer coisa", async () => {
  const cfg = await loadConfig(projeto());
  await expect(Orchestrator.create(cfg, { echo: false, runId: "../fora" })).rejects.toThrow(
    "runId inválido",
  );
  await expect(Orchestrator.create(cfg, { echo: false, runId: ".." })).rejects.toThrow(
    "runId inválido",
  );
});
