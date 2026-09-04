#!/usr/bin/env bun
// paridade: reference/harness/cli.py (subconjunto Fase 1 — sem TUI)
// hx run "<task>" [--root .] [--budget-usd N] [--no-review] · hx check · hx doctor
import { loadConfig } from "./config.ts";
import { Orchestrator } from "./orchestrator/machine.ts";
import { runTui } from "./tui/run.ts";
import { runGates } from "./validation/gates.ts";

const [, , cmd, ...rest] = process.argv;

const VALUE_FLAGS = new Set(["--root", "--budget-usd"]);

function flag(name: string): string | undefined {
  const i = rest.indexOf(name);
  return i >= 0 ? rest[i + 1] : undefined;
}

// primeiro argumento posicional, pulando flags E o valor das flags que têm valor.
function positional(): string | undefined {
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === undefined) continue;
    if (a.startsWith("--")) {
      if (VALUE_FLAGS.has(a)) i += 1;
      continue;
    }
    return a;
  }
  return undefined;
}

const root = flag("--root") ?? ".";

if (cmd === "check") {
  const cfg = await loadConfig(root);
  const rep = await runGates(cfg.gates, cfg.projectRoot, { stopOnFirstFailure: false });
  console.log(rep.summary());
  process.exit(rep.passed ? 0 : 1);
} else if (cmd === "doctor") {
  const cfg = await loadConfig(root);
  const orch = await Orchestrator.create(cfg, { echo: false });
  console.log(`projeto:   ${cfg.projectRoot}`);
  console.log(`modelos:   ${JSON.stringify(cfg.models)}`);
  console.log(`orçamento: maxUsd=${cfg.budget.maxUsd} maxTokens=${cfg.budget.maxTokens}`);
  console.log(`agentes:   ${Object.keys(orch.profiles).sort().join(", ")}`);
  console.log(`skills:    ${Object.keys(orch.skills).sort().join(", ")}`);
  console.log(`tools:     ${orch.registry.names().join(", ")}`);
  console.log(`gates:     ${cfg.gates.map((g) => g.name).join(", ")}`);
  console.log(`llm:       ${cfg.llm.baseUrl}  (chave via $${cfg.llm.apiKeyEnv})`);
  const obs = cfg.observability;
  console.log(
    `observabilidade: ${obs.provider} (${obs.enabled ? `ligada → $${obs.hostEnv}` : "desligada"})`,
  );
  console.log(
    `cota:      ${
      Object.entries(cfg.quota)
        .map(([g, p]) => `${g}→${p}`)
        .join(", ") || "(nenhuma)"
    }`,
  );
  try {
    const key = process.env[cfg.llm.apiKeyEnv] ?? "";
    const r = await fetch(`${cfg.llm.baseUrl}/models`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(2000),
    });
    console.log(`proxy:     ${r.ok ? `OK (${r.status})` : `HTTP ${r.status}`}`);
  } catch (e) {
    console.log(`proxy:     inacessível — ${String(e)}`);
  }
} else if (cmd === "run" || cmd === "--headless" || rest.includes("--headless")) {
  const task = cmd === "run" || cmd === "--headless" ? positional() : (cmd ?? positional());
  if (!task) {
    console.error('uso: hx run "<tarefa>"  (ou: hx --headless "<tarefa>")');
    process.exit(2);
  }
  const cfg = await loadConfig(root);
  const budgetFlag = flag("--budget-usd");
  if (budgetFlag) (cfg.budget as { maxUsd: number }).maxUsd = Number(budgetFlag);
  if (rest.includes("--no-review")) (cfg as { reviewEnabled: boolean }).reviewEnabled = false;
  const orch = await Orchestrator.create(cfg);
  const summary = rest.includes("--agentic") ? await orch.runAgentic(task) : await orch.run(task);
  console.log(`\n${JSON.stringify(summary, null, 2)}`);
  process.exit(summary.outcome === "completed" ? 0 : 1);
} else {
  const seed = cmd && !cmd.startsWith("--") ? cmd : undefined;
  const cfg = await loadConfig(root);
  process.exit(await runTui(cfg, seed));
}
