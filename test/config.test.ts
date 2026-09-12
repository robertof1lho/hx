import { expect, test } from "bun:test";
// paridade: reference/tests/test_config_spec0002.py (subconjunto)
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { loadConfig } from "../src/config.ts";

function withToml(body: string): string {
  const d = mkdtempSync(join(tmpdir(), "hx-cfg-"));
  writeFileSync(join(d, "config.toml"), body);
  return d;
}

test("defaults quando o toml é mínimo", async () => {
  const cfg = await loadConfig(withToml('[models]\nmain = "gpt-5.5"\n'));
  expect(cfg.models.main).toBe("gpt-5.5");
  expect(cfg.llm.baseUrl).toBe("http://127.0.0.1:8317/v1");
  expect(cfg.llm.apiKeyEnv).toBe("HX_PROXY_KEY");
  expect(cfg.budget.maxUsd).toBe(0); // tetos rígidos desligados por padrão (só warn_* protege)
  expect(cfg.reviewEnabled).toBe(true);
  expect(cfg.workflowsEnabled).toBe(true);
  expect(cfg.workflowsDir).toBe(`${cfg.projectRoot}/.ai/workflows`);
  expect(cfg.mcp).toEqual({ maxSessionUsd: 5, maxSessionTokens: 0, maxWorkflowCalls: 40 });
});

test("lê [llm], [prices], [quota], [budget], [[validation.gates]]", async () => {
  const cfg = await loadConfig(
    withToml(`
[llm]
base_url = "http://localhost:9999/v1"
[models]
main = "gpt-5.5"
[prices]
"gpt-5.5" = { input = 1.25, output = 10.0 }
[quota]
"gpt-*" = "codex"
[budget]
max_usd = 0.2
max_subscription_calls = { codex = 3, claude = 3 }
[[validation.gates]]
name = "testes"
cmd = "bun test"
`),
  );
  expect(cfg.llm.baseUrl).toBe("http://localhost:9999/v1");
  expect(cfg.prices["gpt-5.5"]).toEqual({ input: 1.25, output: 10 });
  expect(cfg.quota).toEqual({ "gpt-*": "codex" });
  expect(cfg.budget.maxUsd).toBe(0.2);
  expect(cfg.budget.maxSubscriptionCalls).toEqual({ codex: 3, claude: 3 });
  expect(cfg.gates).toEqual([{ name: "testes", cmd: "bun test" }]);
});

test("[workflows] respeita a chave enabled", async () => {
  const cfg = await loadConfig(withToml('[models]\nmain = "m"\n[workflows]\nenabled = false\n'));
  expect(cfg.workflowsEnabled).toBe(false);
});

test("[memory] ausente → default opt-in e projeto derivado do root", async () => {
  const dir = withToml('[models]\nmain = "m"\n');
  const cfg = await loadConfig(dir);
  expect(cfg.memory).toEqual({
    enabled: false,
    url: "http://127.0.0.1:7077",
    project: basename(dir),
    tokenEnv: "AI_MEMORY_TOKEN",
    captureToolIo: false,
    excludeKinds: [],
  });
});

test("[memory] lê overrides e nunca recebe token do TOML", async () => {
  const cfg = await loadConfig(
    withToml(
      '[models]\nmain = "m"\n[memory]\nenabled = true\nurl = "http://memory"\nproject = "shared"\ntoken_env = "MEM_TOKEN"\ncapture_tool_io = true\nexclude_kinds = ["tool_call"]\n',
    ),
  );
  expect(cfg.memory).toEqual({
    enabled: true,
    url: "http://memory",
    project: "shared",
    tokenEnv: "MEM_TOKEN",
    captureToolIo: true,
    excludeKinds: ["tool_call"],
  });
});

test("[observability] ausente → default desligado", async () => {
  const cfg = await loadConfig(withToml('[models]\nmain = "m"\n'));
  expect(cfg.observability).toEqual({
    enabled: false,
    provider: "langfuse",
    hostEnv: "LANGFUSE_HOST",
    publicKeyEnv: "LANGFUSE_PUBLIC_KEY",
    secretKeyEnv: "LANGFUSE_SECRET_KEY",
  });
});

test("[observability] lido do toml; [budget] warn_* chega no budget", async () => {
  const cfg = await loadConfig(
    withToml(`
[models]
main = "m"
[budget]
warn_usd = 0.3
warn_tokens = 180000
[observability]
enabled = true
host_env = "LF_HOST"
`),
  );
  expect(cfg.observability.enabled).toBe(true);
  expect(cfg.observability.hostEnv).toBe("LF_HOST");
  expect(cfg.observability.provider).toBe("langfuse"); // default preservado
  expect(cfg.budget.warnUsd).toBe(0.3);
  expect(cfg.budget.warnTokens).toBe(180000);
});

test("[operations] default = local; lido do toml com snake_case", async () => {
  const d1 = await loadConfig(withToml('[models]\nmain = "m"\n'));
  expect(d1.operations).toEqual({
    backend: "local",
    root: "",
    sshHost: "",
    sshOpts: [],
    containerName: "",
    timeout: 30,
  });
  const d2 = await loadConfig(
    withToml(
      '[models]\nmain = "m"\n[operations]\nbackend = "ssh"\nssh_host = "u@h"\nroot = "/app"\nssh_opts = ["-p", "22"]\n',
    ),
  );
  expect(d2.operations.backend).toBe("ssh");
  expect(d2.operations.sshHost).toBe("u@h");
  expect(d2.operations.sshOpts).toEqual(["-p", "22"]);
  const d3 = await loadConfig(withToml('[models]\nmain = "m"\n[operations]\nbackend = "jail"\n'));
  expect(d3.operations.backend).toBe("jail");
});

test("[hooks].enabled default true; [budget_agentic] usa DEFAULT_BUDGET_AGENTIC + overrides", async () => {
  const d1 = await loadConfig(withToml('[models]\nmain = "m"\n'));
  expect(d1.hooksEnabled).toBe(true);
  expect(d1.budgetAgentic.maxUsd).toBe(0); // teto rígido desligado por padrão
  expect(d1.budgetAgentic.maxSubagentDepth).toBe(3);
  const d2 = await loadConfig(
    withToml('[models]\nmain = "m"\n[hooks]\nenabled = false\n[budget_agentic]\nmax_usd = 9\n'),
  );
  expect(d2.hooksEnabled).toBe(false);
  expect(d2.budgetAgentic.maxUsd).toBe(9);
  expect(d2.budgetAgentic.maxLlmCalls).toBe(0); // default (desligado) preservado
});

test("[context] lido do TOML com snake_case", async () => {
  const dir = withToml(
    '[models]\nmain = "m"\n[context]\nenabled = false\nthreshold_tokens = 90000\nkeep_last_turns = 3\nsummarizer_model = "gpt-5.5"\n',
  );
  const cfg = await loadConfig(dir);
  expect(cfg.compaction).toEqual({
    enabled: false,
    thresholdTokens: 90000,
    keepLastTurns: 3,
    summarizerModel: "gpt-5.5",
  });
});

test("[context] ausente → defaults (enabled, 200k, 6 turnos)", async () => {
  const cfg = await loadConfig(withToml('[models]\nmain = "m"\n'));
  expect(cfg.compaction).toEqual({
    enabled: true,
    thresholdTokens: 200_000,
    keepLastTurns: 6,
    summarizerModel: null,
  });
});
