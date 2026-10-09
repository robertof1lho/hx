// Run governado de verdade para os testes do MCP: o Orchestrator real (o mesmo de `hx run`) com um
// guard de recursos de mentira, para o próprio processo gravar o `process.json` (pid, starttime).
// Conta em `<cwd>/work/c` até FAKE_RUN_MS; SIGINT encerra.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../../../src/config/index.ts";
import { Orchestrator } from "../../../src/orchestrator/machine.ts";

const args = process.argv.slice(2);
const runId = args[args.indexOf("--run-id") + 1] ?? "";
const cfg = await loadConfig(process.cwd());
const guard = {
  report: { cgroup: false, unit: null, nested: false } as never,
  admission: () => ({ ok: true }) as never,
  oomKilled: () => false,
};
const orch = await Orchestrator.create(cfg, { echo: false, resources: guard, runId });
orch.log.emit("agentic_run_start", { task: "contagem" });
const work = join(process.cwd(), "work");
mkdirSync(work, { recursive: true });
let n = 0;
const end = Date.now() + Number(process.env.FAKE_RUN_MS ?? 20000);
while (Date.now() < end) {
  writeFileSync(join(work, "c"), String(++n));
  await Bun.sleep(30);
}
orch.log.emit("agentic_run_end", { outcome: "completed" });
process.exit(0);
