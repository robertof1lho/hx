// paridade: reference/tests/test_runners.py

import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend, defaultBudget } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import {
  ApiClaudeRunner,
  ClaudeAgentRunner,
  type ProcessResult,
} from "../../src/kernel/runners.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "hx-run-"));
const log = () => new EventLog(tmp(), { echo: false });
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

// Subclasse de teste: pula o gate `available()` e devolve um ProcessResult canned,
// capturando o argv que `run()` montou. Roda em qualquer OS (sem binário real).
class FakeClaude extends ClaudeAgentRunner {
  argv: string[] = [];
  canned: ProcessResult;
  constructor(spend: Spend, canned: Partial<ProcessResult> & { stdout: string }) {
    super(log(), spend, defaultBudget());
    this.canned = { exitCode: 0, stderr: "", timedOut: false, ...canned };
  }
  override available(): boolean {
    return true;
  }
  protected override runProcess(argv: string[]): Promise<ProcessResult> {
    this.argv = argv;
    return Promise.resolve(this.canned);
  }
}

// script "claude" falso: ecoa um JSON no formato --output-format json
function fakeClaude(json: string): string {
  const d = mkdtempSync(join(tmpdir(), "hx-claude-"));
  writeFileSync(join(d, "claude"), `#!/usr/bin/env bash\ncat <<'EOF'\n${json}\nEOF\n`);
  chmodSync(join(d, "claude"), 0o755);
  return join(d, "claude");
}

test("binário ausente → AgentResult claude_cli_missing, sem throw", async () => {
  const r = new ClaudeAgentRunner(log(), new Spend(), defaultBudget(), {
    binary: "claude-que-nao-existe-xyz",
  });
  const res = await r.run(prof(), new ToolRegistry(), "faça");
  expect(res.ok).toBe(false);
  expect(res.reason).toBe("claude_cli_missing");
});

test("cota de assinatura estourada → subscription_quota_exceeded, claude nem roda", async () => {
  const spend = new Spend();
  spend.bumpSubscription("claude");
  spend.bumpSubscription("claude");
  const r = new ClaudeAgentRunner(
    log(),
    spend,
    defaultBudget({ maxSubscriptionCalls: { claude: 2 } }),
    { binary: "claude-inexistente" },
  );
  const res = await r.run(prof(), new ToolRegistry(), "x");
  expect(res.reason).toBe("subscription_quota_exceeded");
  expect(spend.subscriptionFor("claude")).toBe(2); // o gate volta sem bumpar
});

test("seam: stdout JSON → ok, conta cota, usdSubscription/usdEquivalent recebem o custo", async () => {
  const spend = new Spend();
  const r = new FakeClaude(spend, {
    stdout: '{"result":"pronto","total_cost_usd":0.42,"num_turns":3,"session_id":"s1"}',
  });
  const res = await r.run(prof(), new ToolRegistry(), "x");
  expect(res.ok).toBe(true);
  expect(res.output).toBe("pronto");
  expect(res.iterations).toBe(3);
  expect(res.reason).toBe("completed");
  expect(spend.subscriptionFor("claude")).toBe(1);
  expect(spend.usdEquivalent).toBeCloseTo(0.42);
  expect(spend.usdSubscription).toBeCloseTo(0.42); // Q06.10: rótulo "assinatura", fora do max_usd
  expect(spend.usd).toBe(0); // assinatura não é fatura
});

test("seam: stdout não-JSON → reason invalid_json", async () => {
  const r = new FakeClaude(new Spend(), { stdout: "não é json", stderr: "boom" });
  const res = await r.run(prof(), new ToolRegistry(), "x");
  expect(res.ok).toBe(false);
  expect(res.reason).toBe("invalid_json");
  expect(res.output).toBe("não é json");
});

test("seam: exitCode != 0 → reason claude_cli_error", async () => {
  const r = new FakeClaude(new Spend(), { exitCode: 1, stdout: '{"result":"x"}' });
  const res = await r.run(prof(), new ToolRegistry(), "x");
  expect(res.ok).toBe(false);
  expect(res.reason).toBe("claude_cli_error");
});

test("seam: argv monta todas as flags na ordem, sem --bare", async () => {
  const r = new FakeClaude(new Spend(), { stdout: '{"result":"ok","num_turns":1}' });
  await r.run(
    prof({
      systemPrompt: "revise o diff",
      tools: ["read_file", "grep"],
      model: "claude-sonnet-5",
    }),
    new ToolRegistry(),
    "faça",
  );
  expect(r.argv).toEqual([
    "claude",
    "-p",
    "faça",
    "--output-format",
    "json",
    "--permission-mode",
    "acceptEdits",
    "--append-system-prompt",
    "revise o diff",
    "--allowedTools",
    "read_file,grep",
    "--model",
    "claude-sonnet-5",
  ]);
  expect(r.argv).not.toContain("--bare");
});

test("seam: argv omite os 3 pares de flag quando o perfil não tem tools/model/prompt", async () => {
  const r = new FakeClaude(new Spend(), { stdout: '{"result":"ok","num_turns":1}' });
  await r.run(prof({ systemPrompt: "", tools: [], model: null }), new ToolRegistry(), "faça");
  expect(r.argv).toEqual([
    "claude",
    "-p",
    "faça",
    "--output-format",
    "json",
    "--permission-mode",
    "acceptEdits",
  ]);
  expect(r.argv).not.toContain("--append-system-prompt");
  expect(r.argv).not.toContain("--allowedTools");
  expect(r.argv).not.toContain("--model");
  expect(r.argv).not.toContain("--bare");
});

test("seam: extraContext é prependado ao prompt", async () => {
  const r = new FakeClaude(new Spend(), { stdout: '{"result":"ok","num_turns":1}' });
  await r.run(prof(), new ToolRegistry(), "faça", { extraContext: "ctx" });
  expect(r.argv[2]).toBe("ctx\n\nfaça");
});

test("ApiClaudeRunner: custo de assinatura vira fatura em dólar (test_runners.py:73)", async () => {
  const spend = new Spend();
  const budget = defaultBudget();
  const inner = new FakeClaude(spend, {
    stdout: '{"result":"pronto","total_cost_usd":0.42,"num_turns":2}',
  });
  const api = new ApiClaudeRunner(log(), spend, budget, {}, inner);
  const res = await api.run(prof(), new ToolRegistry(), "x");

  expect(res).toEqual({ ok: true, output: "pronto", iterations: 2, reason: "completed" });
  expect(spend.usd).toBeCloseTo(0.42); // movido para fatura
  // Q06.10: o equivalente de API não muda ao virar fatura — só deixa de ser "assinatura".
  expect(spend.usdSubscription).toBe(0);
  expect(spend.usdEquivalent).toBeCloseTo(0.42);
  expect(spend.subscriptionFor("claude")).toBe(0); // inner +1, ApiClaudeRunner -1
});

test.skipIf(process.platform === "win32" || !hasBash)(
  "smoke e2e: spawn de script fake real → AgentResult ok",
  async () => {
    const bin = fakeClaude(
      '{"result":"pronto","total_cost_usd":0.42,"num_turns":3,"session_id":"s1"}',
    );
    const spend = new Spend();
    const r = new ClaudeAgentRunner(log(), spend, defaultBudget(), { binary: bin });
    const res = await r.run(prof(), new ToolRegistry(), "x");
    expect(res.ok).toBe(true);
    expect(res.output).toBe("pronto");
    expect(spend.subscriptionFor("claude")).toBe(1);
    expect(spend.usdEquivalent).toBeCloseTo(0.42);
  },
);
