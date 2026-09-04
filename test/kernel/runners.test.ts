// paridade: reference/tests/test_runners.py

import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend, defaultBudget } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { ClaudeAgentRunner } from "../../src/kernel/runners.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "hx-run-"));
const prof = (over: Partial<AgentProfile> = {}): AgentProfile => ({
  name: "worker",
  description: "d",
  model: null,
  tools: [],
  systemPrompt: "sp",
  maxIterations: 3,
  runtime: "claude_agent",
  eagerSkills: [],
  ...over,
});
// Windows: mesmo com Git Bash no PATH, Bun.spawn não executa script sem extensão
// (shebang + chmod). O caminho do fake `claude` só roda em POSIX.
const hasBash = process.platform !== "win32" && !!(Bun.which("bash") ?? Bun.which("sh"));

// script "claude" falso: ecoa um JSON no formato --output-format json
function fakeClaude(json: string): string {
  const d = mkdtempSync(join(tmpdir(), "hx-claude-"));
  writeFileSync(join(d, "claude"), `#!/usr/bin/env bash\ncat <<'EOF'\n${json}\nEOF\n`);
  chmodSync(join(d, "claude"), 0o755);
  return join(d, "claude");
}

test("binário ausente → AgentResult claude_cli_missing, sem throw", async () => {
  const r = new ClaudeAgentRunner(
    new EventLog(tmp(), { echo: false }),
    new Spend(),
    defaultBudget(),
    {
      binary: "claude-que-nao-existe-xyz",
    },
  );
  const res = await r.run(prof(), new ToolRegistry(), "faça");
  expect(res.ok).toBe(false);
  expect(res.reason).toBe("claude_cli_missing");
});

test("cota de assinatura estourada → subscription_quota_exceeded, claude nem roda", async () => {
  const spend = new Spend();
  spend.bumpSubscription("claude");
  spend.bumpSubscription("claude");
  const r = new ClaudeAgentRunner(
    new EventLog(tmp(), { echo: false }),
    spend,
    defaultBudget({ maxSubscriptionCalls: { claude: 2 } }),
    { binary: "claude-inexistente" },
  );
  const res = await r.run(prof(), new ToolRegistry(), "x");
  expect(res.reason).toBe("subscription_quota_exceeded");
});

test.skipIf(!hasBash)(
  "stdout JSON → AgentResult ok, conta cota, usdEquivalent recebe o custo",
  async () => {
    const bin = fakeClaude(
      '{"result":"pronto","total_cost_usd":0.42,"num_turns":3,"session_id":"s1"}',
    );
    const spend = new Spend();
    const r = new ClaudeAgentRunner(new EventLog(tmp(), { echo: false }), spend, defaultBudget(), {
      binary: bin,
    });
    const res = await r.run(prof(), new ToolRegistry(), "x");
    expect(res.ok).toBe(true);
    expect(res.output).toBe("pronto");
    expect(res.iterations).toBe(3);
    expect(spend.subscriptionFor("claude")).toBe(1);
    expect(spend.usdEquivalent).toBeCloseTo(0.42);
    expect(spend.usd).toBe(0); // assinatura não é fatura
  },
);

test.skipIf(!hasBash)("stdout não-JSON → reason invalid_json", async () => {
  const bin = fakeClaude("isto não é json");
  const r = new ClaudeAgentRunner(
    new EventLog(tmp(), { echo: false }),
    new Spend(),
    defaultBudget(),
    { binary: bin },
  );
  const res = await r.run(prof(), new ToolRegistry(), "x");
  expect(res.reason).toBe("invalid_json");
});
