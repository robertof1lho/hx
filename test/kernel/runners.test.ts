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
  type ClaudeRunnerOpts,
  type ProcessResult,
} from "../../src/kernel/runners.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { esperarProcesso, esperarSemProcesso, sleepUnico } from "../proc-util.ts";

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
  timeoutMs: number | undefined;
  signal: AbortSignal | undefined;
  spawned = 0;
  canned: ProcessResult;
  constructor(
    spend: Spend,
    canned: Partial<ProcessResult> & { stdout: string },
    opts: ClaudeRunnerOpts = {},
  ) {
    super(log(), spend, defaultBudget(), opts);
    this.canned = { exitCode: 0, stderr: "", timedOut: false, ...canned };
  }
  override available(): boolean {
    return true;
  }
  protected override runProcess(
    argv: string[],
    _cwd?: string,
    timeoutMs?: number,
    signal?: AbortSignal,
  ): Promise<ProcessResult> {
    this.argv = argv;
    this.timeoutMs = timeoutMs;
    this.signal = signal;
    this.spawned += 1;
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

// Q20.3 — prazo do pai nos runners claude_agent / claude_api (D1).
test("D1.1 claude_agent: deadline do run limita o timeout do processo ao prazo restante", async () => {
  const r = new FakeClaude(new Spend(), { stdout: '{"result":"ok"}' });
  await r.run(prof(), new ToolRegistry(), "x", { deadline: Date.now() + 5_000 });
  expect(r.timeoutMs).toBeGreaterThan(3_000);
  expect(r.timeoutMs).toBeLessThanOrEqual(5_000); // < 900s do default
});

test("D1.2 claude_agent: deadline do construtor vale; o menor entre prazo e timeout próprio ganha", async () => {
  const a = new FakeClaude(
    new Spend(),
    { stdout: '{"result":"ok"}' },
    { deadline: Date.now() + 4_000 },
  );
  await a.run(prof(), new ToolRegistry(), "x");
  expect(a.timeoutMs).toBeLessThanOrEqual(4_000);
  const b = new FakeClaude(new Spend(), { stdout: '{"result":"ok"}' }, { timeout: 2 });
  await b.run(prof(), new ToolRegistry(), "x", { deadline: Date.now() + 60_000 });
  expect(b.timeoutMs).toBe(2_000);
});

test("D1.3 claude_agent: prazo já vencido → time_limit sem subir o processo", async () => {
  const spend = new Spend();
  const r = new FakeClaude(spend, { stdout: '{"result":"ok"}' });
  const res = await r.run(prof(), new ToolRegistry(), "x", { deadline: Date.now() - 1 });
  expect(res.ok).toBe(false);
  expect(res.reason).toBe("time_limit");
  expect(r.spawned).toBe(0);
  expect(spend.subscriptionFor("claude")).toBe(0);
});

test("D1.4 claude_agent: processo estourado pelo prazo → reason time_limit; pelo timeout próprio → timeout", async () => {
  const dl = new FakeClaude(new Spend(), { stdout: "", timedOut: true });
  const r1 = await dl.run(prof(), new ToolRegistry(), "x", { deadline: Date.now() + 1_000 });
  expect(r1.reason).toBe("time_limit");
  const own = new FakeClaude(new Spend(), { stdout: "", timedOut: true });
  const r2 = await own.run(prof(), new ToolRegistry(), "x");
  expect(r2.reason).toBe("timeout");
});

test("D1.5 claude_api: o prazo vira AbortSignal.timeout repassado ao processo", async () => {
  const spend = new Spend();
  const inner = new FakeClaude(spend, { stdout: '{"result":"ok","num_turns":1}' });
  const api = new ApiClaudeRunner(log(), spend, defaultBudget(), {}, inner);
  await api.run(prof(), new ToolRegistry(), "x", { deadline: Date.now() + 30_000 });
  expect(inner.signal).toBeInstanceOf(AbortSignal);
  expect(inner.signal?.aborted).toBe(false);
  const dead = await api.run(prof(), new ToolRegistry(), "x", { deadline: Date.now() - 1 });
  expect(dead.reason).toBe("time_limit");
});

test.skipIf(!hasBash)(
  "D1.6 e2e: prazo estoura → mata o GRUPO do claude -p (sem órfão)",
  async () => {
    const marker = sleepUnico(47);
    const d = mkdtempSync(join(tmpdir(), "hx-claude-"));
    writeFileSync(join(d, "claude"), `#!/usr/bin/env bash\n${marker} &\nwait\n`);
    chmodSync(join(d, "claude"), 0o755);
    const r = new ClaudeAgentRunner(log(), new Spend(), defaultBudget(), {
      binary: join(d, "claude"),
    });
    const t0 = performance.now();
    const res = await r.run(prof(), new ToolRegistry(), "x", { deadline: Date.now() + 700 });
    expect(res.reason).toBe("time_limit");
    expect(performance.now() - t0).toBeLessThan(5_000);
    expect(await esperarSemProcesso(marker)).toBe(true);
  },
  15_000,
);

// Trilha S1: o abort do run (SIGINT do `hx run` headless) mata o `claude -p` em curso e a
// fase termina `interrupted` na hora, não só na fronteira de fase.
for (const runtime of ["claude_agent", "claude_api"] as const) {
  test.skipIf(!hasBash)(
    `S1.2 ${runtime}: abort → mata o GRUPO do processo e retorna interrupted em < 2 s`,
    async () => {
      const marker = sleepUnico(31);
      const d = mkdtempSync(join(tmpdir(), "hx-claude-"));
      writeFileSync(join(d, "claude"), `#!/usr/bin/env bash\n${marker} &\nwait\n`);
      chmodSync(join(d, "claude"), 0o755);
      const cancel = new AbortController();
      const opts: ClaudeRunnerOpts = { binary: join(d, "claude"), cancel: cancel.signal };
      const r =
        runtime === "claude_agent"
          ? new ClaudeAgentRunner(log(), new Spend(), defaultBudget(), opts)
          : new ApiClaudeRunner(log(), new Spend(), defaultBudget(), opts);
      const running = r.run(prof({ runtime }), new ToolRegistry(), "x");
      expect(await esperarProcesso(marker)).toBe(true);
      const t0 = performance.now();
      cancel.abort();
      const res = await running;
      expect(performance.now() - t0).toBeLessThan(2_000);
      expect(res.ok).toBe(false);
      expect(res.reason).toBe("interrupted");
      expect(await esperarSemProcesso(marker)).toBe(true);
    },
    10_000,
  );
}

test("S1.2 claude_agent: abort antes de começar → interrupted sem subir o processo", async () => {
  const cancel = new AbortController();
  cancel.abort();
  const r = new FakeClaude(new Spend(), { stdout: "{}" }, { cancel: cancel.signal });
  const res = await r.run(prof(), new ToolRegistry(), "x");
  expect(res.reason).toBe("interrupted");
  expect(r.spawned).toBe(0);
});
