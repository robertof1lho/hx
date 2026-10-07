import { expect, test } from "bun:test";
// paridade: reference/tests/test_compaction.py (fiação — cfg.compaction chega ao AgentLoop)
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { AgentLoop } from "../../src/kernel/loop.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

function projeto(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-cw-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(join(d, ".ai", "agents", "main.md"), "---\nname: main\ndescription: d\n---\np\n");
  writeFileSync(
    join(d, ".ai", "agents", "manager.md"),
    "---\nname: manager\ndescription: d\n---\np\n",
  );
  writeFileSync(
    join(d, "config.toml"),
    '[operations]\nbackend = "local"\n[models]\nmain = "m"\n[context]\nthreshold_tokens = 123456\n',
  );
  return d;
}

test("runnerFor injeta cfg.compaction no AgentLoop", async () => {
  const orch = await Orchestrator.create(await loadConfig(projeto()), { echo: false });
  const main = orch.profiles.main;
  if (!main) throw new Error("perfil main ausente no fixture");
  const runner = orch.runnerFor(main);
  expect(runner).toBeInstanceOf(AgentLoop);
  expect((runner as AgentLoop).compaction.thresholdTokens).toBe(123456);
  // campos não sobrescritos vêm do DEFAULT_COMPACTION
  expect((runner as AgentLoop).compaction.keepLastTurns).toBe(6);
});
