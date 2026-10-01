// Guarda do config.toml versionado deste repo — não do loader (isso é config.test.ts).
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";

test("débito #6: [budget_agentic] do repo tem teto rígido de custo e de tempo", async () => {
  // HX_HOME vazio: o ~/.hx real da máquina não pode mascarar o arquivo do repo.
  const prev = process.env.HX_HOME;
  process.env.HX_HOME = mkdtempSync(join(tmpdir(), "hx-home-repo-"));
  try {
    const cfg = await loadConfig(join(import.meta.dir, ".."));
    // Delegação externa (Claude Code → hx --agentic) não vê o custo da subtarefa;
    // sem estes tetos, nada a para.
    expect(cfg.budgetAgentic.maxUsd).toBeGreaterThan(0);
    expect(cfg.budgetAgentic.maxWallSeconds).toBeGreaterThan(0);
  } finally {
    // biome-ignore lint/performance/noDelete: preciso remover a env var, não vazá-la como "undefined"
    if (prev === undefined) delete process.env.HX_HOME;
    else process.env.HX_HOME = prev;
  }
});
