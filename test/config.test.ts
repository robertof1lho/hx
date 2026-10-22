import { afterAll, beforeAll, expect, test } from "bun:test";
// paridade: reference/tests/test_config_spec0002.py (subconjunto)
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  DEFAULT_FALLBACK_MODELS,
  loadConfig,
  memoryActive,
  modelsWithoutFallback,
} from "../src/config/index.ts";
import { loadSkills } from "../src/skills/loader.ts";

test("[context] exploration_nudge_after / exploration_stop_after: default 8/20 (Q57.4) e lidos do TOML", async () => {
  const vazio = (await loadConfig(withToml(""))).compaction;
  expect(vazio.explorationNudgeAfter).toBe(8);
  expect(vazio.explorationStopAfter).toBe(20);
  const cfg = (
    await loadConfig(
      withToml("[context]\nexploration_nudge_after = 5\nexploration_stop_after = 0\n"),
    )
  ).compaction;
  expect(cfg.explorationNudgeAfter).toBe(5);
  expect(cfg.explorationStopAfter).toBe(0);
});

test("[context] exploration_nudge: default tool_result, user_message lido do TOML, inválido falha", async () => {
  expect((await loadConfig(withToml(""))).compaction.explorationNudge).toBe("tool_result");
  const cfg = await loadConfig(withToml('[context]\nexploration_nudge = "user_message"\n'));
  expect(cfg.compaction.explorationNudge).toBe("user_message");
  await expect(loadConfig(withToml('[context]\nexploration_nudge = "system"\n'))).rejects.toThrow(
    "exploration_nudge",
  );
});

test("[llm] start_cmd: ausente por padrão, lido do TOML; vazio ou não-texto falha", async () => {
  expect((await loadConfig(withToml(""))).llm.startCmd).toBeUndefined();
  const cfg = await loadConfig(withToml('[llm]\nstart_cmd = "  cli-proxy-api -config c.yaml "\n'));
  expect(cfg.llm.startCmd).toBe("cli-proxy-api -config c.yaml");
  await expect(loadConfig(withToml('[llm]\nstart_cmd = "  "\n'))).rejects.toThrow(
    "[llm].start_cmd",
  );
  await expect(loadConfig(withToml("[llm]\nstart_cmd = 3\n"))).rejects.toThrow("[llm].start_cmd");
});

test("[llm] timeout_s: default 300 s e lido do TOML", async () => {
  expect((await loadConfig(withToml(""))).llm.timeoutS).toBe(300);
  expect((await loadConfig(withToml("[llm]\ntimeout_s = 90\n"))).llm.timeoutS).toBe(90);
});

test("fallback_models, model_catalog e model_pools: defaults vazios e leitura snake_case", async () => {
  const vazio = await loadConfig(withToml(""));
  expect(vazio.fallbackModels).toEqual(DEFAULT_FALLBACK_MODELS);
  expect(vazio.modelCatalog).toEqual({});
  expect(vazio.modelPools).toEqual({});

  const cfg = await loadConfig(
    withToml(`
[fallback_models]
"gpt-5.5" = ["claude-sonnet-5"]

[model_catalog.claude-sonnet-5]
tier = "strong"
review = true
context_window = 200000

[model_pools]
executor = ["claude-sonnet-5"]
`),
  );
  expect(cfg.fallbackModels).toEqual({
    ...DEFAULT_FALLBACK_MODELS,
    "gpt-5.5": ["claude-sonnet-5"],
  });
  expect(cfg.modelCatalog["claude-sonnet-5"]).toEqual({
    tier: "strong",
    review: true,
    contextWindow: 200000,
  });
  expect(cfg.modelPools).toEqual({ executor: ["claude-sonnet-5"] });
});

// loadConfig agora mescla ~/.hx/config.toml por baixo do config.toml do projeto.
// Sem isolar, a suíte leria o ~/.hx real de quem roda: verde nesta máquina,
// vermelho na de outra pessoa que tenha um global. HX_HOME aponta para um
// tmpdir vazio, então estes testes medem só o lado do projeto.
const EMPTY_HOME = mkdtempSync(join(tmpdir(), "hx-home-empty-"));
const PREV_HOME = process.env.HX_HOME;

beforeAll(() => {
  process.env.HX_HOME = EMPTY_HOME;
});

afterAll(() => {
  // `delete` é obrigatório aqui: em Node, `process.env.X = undefined` guarda a
  // STRING "undefined" em vez de remover a variável, e o autofix do Biome
  // (noDelete) vazaria um HX_HOME="undefined" para as outras suítes.
  // biome-ignore lint/performance/noDelete: preciso remover a env var, não vazá-la como "undefined"
  if (PREV_HOME === undefined) delete process.env.HX_HOME;
  else process.env.HX_HOME = PREV_HOME;
});

function withToml(body: string): string {
  const d = mkdtempSync(join(tmpdir(), "hx-cfg-"));
  writeFileSync(join(d, "config.toml"), body);
  return d;
}

/** Cria um ~/.hx sintético com config.toml e/ou skills/<nome>/SKILL.md. */
function withHome(body?: string, skills: Record<string, string> = {}): string {
  const d = mkdtempSync(join(tmpdir(), "hx-home-"));
  if (body !== undefined) writeFileSync(join(d, "config.toml"), body);
  for (const [name, content] of Object.entries(skills)) {
    mkdirSync(join(d, "skills", name), { recursive: true });
    writeFileSync(join(d, "skills", name, "SKILL.md"), content);
  }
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
  expect(cfg.skillsDirs).toEqual([
    `${cfg.projectRoot}/.hx/lib/skills`,
    join(EMPTY_HOME, "skills"),
    `${cfg.projectRoot}/.ai/skills`,
  ]);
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
    // L16: 49374 é a porta padrão do `ai-memory serve --transport http` (a 7077 não era de ninguém)
    url: "http://127.0.0.1:49374",
    project: basename(dir),
    projectExplicit: false,
    tokenEnv: "AI_MEMORY_TOKEN",
    captureToolIo: false,
    excludeKinds: [],
    profile: "default",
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
    projectExplicit: true,
    tokenEnv: "MEM_TOKEN",
    captureToolIo: true,
    excludeKinds: ["tool_call"],
    profile: "default",
  });
});

test("Q49.3 [memory].profile lean é lido; valor desconhecido é recusado", async () => {
  const lean = await loadConfig(
    withToml('[models]\nmain = "m"\n[memory]\nenabled = true\nprofile = "lean"\n'),
  );
  expect(lean.memory.profile).toBe("lean");
  await expect(
    loadConfig(withToml('[models]\nmain = "m"\n[memory]\nprofile = "magro"\n')),
  ).rejects.toThrow(/\[memory\].profile/);
});

test("Q49.5 memoryActive exige [memory].enabled e [memory].project explícito", async () => {
  const semProjeto = await loadConfig(withToml('[models]\nmain = "m"\n[memory]\nenabled = true\n'));
  expect(memoryActive(semProjeto.memory)).toBe(false);
  const comProjeto = await loadConfig(
    withToml('[models]\nmain = "m"\n[memory]\nenabled = true\nproject = "hx"\n'),
  );
  expect(memoryActive(comProjeto.memory)).toBe(true);
  const desligada = await loadConfig(withToml('[models]\nmain = "m"\n[memory]\nproject = "hx"\n'));
  expect(memoryActive(desligada.memory)).toBe(false);
});

test("Q43.5 projectExplicit: string vazia em [memory].project conta como não explícito", async () => {
  const cfg = await loadConfig(
    withToml('[models]\nmain = "m"\n[memory]\nenabled = true\nproject = ""\n'),
  );
  expect(cfg.memory.projectExplicit).toBe(false);
});

test("[observability] ausente → Langfuse desligado, payloads ligados (padrão desde 2026-10-06)", async () => {
  const cfg = await loadConfig(withToml('[models]\nmain = "m"\n'));
  expect(cfg.observability).toEqual({
    enabled: false,
    provider: "langfuse",
    hostEnv: "LANGFUSE_HOST",
    publicKeyEnv: "LANGFUSE_PUBLIC_KEY",
    secretKeyEnv: "LANGFUSE_SECRET_KEY",
    logPayloads: true,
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

test("[operations] default = jail (Q31); lido do toml com snake_case", async () => {
  const d1 = await loadConfig(withToml('[models]\nmain = "m"\n'));
  expect(d1.operations).toEqual({
    backend: "jail",
    backendDefaulted: true,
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
  expect(cfg.compaction).toMatchObject({
    enabled: false,
    thresholdTokens: 90000,
    keepLastTurns: 3,
    summarizerModel: "gpt-5.5",
  });
});

test("[context] ausente → defaults (enabled, 200k, 6 turnos)", async () => {
  const cfg = await loadConfig(withToml('[models]\nmain = "m"\n'));
  expect(cfg.compaction).toMatchObject({
    enabled: true,
    thresholdTokens: 200_000,
    keepLastTurns: 6,
    summarizerModel: null,
  });
});

// ---------------------------------------------------------------------------
// Merge global (~/.hx/config.toml) + projeto (<root>/config.toml)
// ---------------------------------------------------------------------------

/** Roda `fn` com HX_HOME apontando para `home`, restaurando o isolamento depois. */
async function withGlobalHome(home: string, fn: () => Promise<void>): Promise<void> {
  process.env.HX_HOME = home;
  try {
    await fn();
  } finally {
    process.env.HX_HOME = EMPTY_HOME;
  }
}

test("global sozinho: aplica quando o projeto não tem config.toml", async () => {
  const home = withHome('[models]\nmain = "global-model"\n[llm]\nbase_url = "http://global/v1"\n');
  await withGlobalHome(home, async () => {
    const cfg = await loadConfig(mkdtempSync(join(tmpdir(), "hx-proj-vazio-")));
    expect(cfg.models.main).toBe("global-model");
    expect(cfg.llm.baseUrl).toBe("http://global/v1");
    expect(cfg.llm.apiKeyEnv).toBe("HX_PROXY_KEY"); // default ainda vale
  });
});

test("projeto vence o global na mesma chave", async () => {
  await withGlobalHome(withHome('[models]\nmain = "global-model"\n'), async () => {
    const cfg = await loadConfig(withToml('[models]\nmain = "projeto-model"\n'));
    expect(cfg.models.main).toBe("projeto-model");
  });
});

test("merge é por chave dentro da tabela, não troca da tabela inteira", async () => {
  // O global define os dois campos de [llm]; o projeto sobrescreve só um.
  // O outro precisa SOBREVIVER — é este teste que pega um merge raso.
  const home = withHome('[llm]\nbase_url = "http://global/v1"\napi_key_env = "GLOBAL_KEY"\n');
  await withGlobalHome(home, async () => {
    const cfg = await loadConfig(
      withToml('[models]\nmain = "m"\n[llm]\nbase_url = "http://proj/v1"\n'),
    );
    expect(cfg.llm.baseUrl).toBe("http://proj/v1");
    expect(cfg.llm.apiKeyEnv).toBe("GLOBAL_KEY"); // herdado, não perdido
  });
});

test("arrays são substituídos, nunca concatenados", async () => {
  // Concatenar deixaria o usuário sem como REMOVER um comando herdado do global.
  const home = withHome('[tools]\nallow_commands = ["git push", "rm -rf /"]\n');
  await withGlobalHome(home, async () => {
    const cfg = await loadConfig(
      withToml('[models]\nmain = "m"\n[tools]\nallow_commands = ["ls"]\n'),
    );
    expect(cfg.allowCommands).toEqual(["ls"]);
  });
});

test("tabelas presentes em só um dos lados coexistem", async () => {
  const home = withHome('[prices]\n"m" = { input = 1.0, output = 2.0 }\n');
  await withGlobalHome(home, async () => {
    const cfg = await loadConfig(
      withToml('[models]\nmain = "m"\n[validation]\ngates = [{ name = "t", cmd = "bun test" }]\n'),
    );
    expect(cfg.prices.m).toEqual({ input: 1.0, output: 2.0 }); // só no global
    expect(cfg.gates).toEqual([{ name: "t", cmd: "bun test" }]); // só no projeto
  });
});

test("HX_HOME apontando para diretório inexistente não quebra", async () => {
  await withGlobalHome(join(tmpdir(), "hx-home-inexistente-12345"), async () => {
    const cfg = await loadConfig(withToml('[models]\nmain = "m"\n'));
    expect(cfg.models.main).toBe("m");
  });
});

test("skillsDirs: global antes do projeto (projeto sobrepõe por nome)", async () => {
  const home = withHome(undefined, { revisar: "---\nname: revisar\n---\nglobal\n" });
  await withGlobalHome(home, async () => {
    const cfg = await loadConfig(withToml('[models]\nmain = "m"\n'));
    expect(cfg.skillsDirs).toEqual([
      `${cfg.projectRoot}/.hx/lib/skills`,
      join(home, "skills"),
      `${cfg.projectRoot}/.ai/skills`,
    ]);
  });
});

// Fase 8c (ADR-0018): `hx init` grava a config do projeto em `.hx/config.toml`.
test(".hx/config.toml fica entre o global e o config.toml da raiz", async () => {
  const home = withHome('[models]\nmain = "global"\nreviewer = "g-rev"\ncoder = "g-coder"\n');
  const root = withToml('[models]\nmain = "raiz"\n');
  mkdirSync(join(root, ".hx"));
  writeFileSync(join(root, ".hx/config.toml"), '[models]\nmain = "hx"\nreviewer = "hx-rev"\n');
  await withGlobalHome(home, async () => {
    const cfg = await loadConfig(root);
    expect(cfg.models).toEqual({ main: "raiz", reviewer: "hx-rev", coder: "g-coder" });
  });
});

test("agentsDirs: vanilla versionado < ~/.hx/lib/agents < .ai/agents < .agents", async () => {
  const cfg = await loadConfig(withToml(""));
  expect(cfg.agentsDirs).toEqual([
    `${cfg.projectRoot}/.hx/lib/agents`,
    join(EMPTY_HOME, "lib/agents"),
    `${cfg.projectRoot}/.ai/agents`,
    `${cfg.projectRoot}/.agents`,
  ]);
  expect(cfg.agentsDir).toBe(`${cfg.projectRoot}/.ai/agents`); // mensagens de erro
});

test("skills versionadas em .hx/lib/skills são as mais fracas", async () => {
  const home = withHome(undefined, {
    revisar: "---\nname: revisar\ndescription: global\n---\ng\n",
  });
  const proj = withToml("");
  for (const name of ["revisar", "vanilla"]) {
    mkdirSync(join(proj, ".hx/lib/skills", name), { recursive: true });
    writeFileSync(
      join(proj, ".hx/lib/skills", name, "SKILL.md"),
      `---\nname: ${name}\ndescription: versionada\n---\nv\n`,
    );
  }
  await withGlobalHome(home, async () => {
    const skills = loadSkills((await loadConfig(proj)).skillsDirs);
    expect(skills.vanilla?.description).toBe("versionada");
    expect(skills.revisar?.description).toBe("global");
  });
});

test("skills globais carregam de fato, e a do projeto sobrepõe a de mesmo nome", async () => {
  // Ponta a ponta: a ordem de skillsDirs só vale se loadSkills honrar ela.
  const home = withHome(undefined, {
    revisar: "---\nname: revisar\ndescription: versão global\n---\ncorpo global\n",
    pessoal: "---\nname: pessoal\ndescription: só no global\n---\ncorpo\n",
  });
  const proj = withToml('[models]\nmain = "m"\n');
  mkdirSync(join(proj, ".ai/skills/revisar"), { recursive: true });
  writeFileSync(
    join(proj, ".ai/skills/revisar/SKILL.md"),
    "---\nname: revisar\ndescription: versão do projeto\n---\ncorpo do projeto\n",
  );

  await withGlobalHome(home, async () => {
    const cfg = await loadConfig(proj);
    const skills = loadSkills(cfg.skillsDirs);
    expect(Object.keys(skills).sort()).toEqual(["pessoal", "revisar"]); // global soma
    expect(skills.revisar?.description).toBe("versão do projeto"); // projeto vence
    expect(skills.pessoal?.description).toBe("só no global"); // global preservado
  });
});

// SPEC-0004 §5.1 — chaves da microcompactação em [context].
test("[context] microcompactação: snake_case do TOML e defaults conservadores", async () => {
  const lido = await loadConfig(
    withToml(
      '[models]\nmain = "m"\n[context]\nmicro_threshold_tokens = 120000\nmicro_placeholder = "[x]"\n',
    ),
  );
  expect(lido.compaction.microThresholdTokens).toBe(120_000);
  expect(lido.compaction.microPlaceholder).toBe("[x]");

  const padrao = await loadConfig(withToml('[models]\nmain = "m"\n'));
  expect(padrao.compaction.microThresholdTokens).toBe(150_000); // abaixo do teto cheio (200k)
  expect(padrao.compaction.microPlaceholder).toBe(
    "[output elided by microcompaction; rerun the tool if you need it]",
  );
});

test("Q31.3 [operations].backend ausente → jail (padrão), marcado como não declarado; declarado vale", async () => {
  const prev = process.env.HX_HOME;
  process.env.HX_HOME = mkdtempSync(join(tmpdir(), "hx-home-q31-")); // ~/.hx real não interfere
  try {
    const padrao = (await loadConfig(withToml(""))).operations;
    expect(padrao.backend).toBe("jail");
    expect(padrao.backendDefaulted).toBe(true);
    const local = (await loadConfig(withToml('[operations]\nbackend = "local"\n'))).operations;
    expect(local.backend).toBe("local");
    expect(local.backendDefaulted).toBe(false);
    const jail = (await loadConfig(withToml('[operations]\nbackend = "jail"\n'))).operations;
    expect(jail.backend).toBe("jail");
    expect(jail.backendDefaulted).toBe(false);
  } finally {
    // biome-ignore lint/performance/noDelete: preciso remover a env var, não vazá-la como "undefined"
    if (prev === undefined) delete process.env.HX_HOME;
    else process.env.HX_HOME = prev;
  }
});

test("fallback_models: chave com ponto sem aspas (vira tabela aninhada) é recusada com dica", async () => {
  await expect(
    loadConfig(withToml('[fallback_models]\ngpt-5.6-terra = ["claude-sonnet-5"]\n')),
  ).rejects.toThrow(/fallback_models.*aspas/);
  const ok = await loadConfig(
    withToml('[fallback_models]\n"gpt-5.6-terra" = ["claude-sonnet-5"]\n'),
  );
  expect(ok.fallbackModels["gpt-5.6-terra"]).toEqual(["claude-sonnet-5"]);
});

test("IDLE.1/IDLE.4: max_idle_seconds lido em [budget] e [budget_agentic]; defaults 3 h de parede e 1 h ociosa", async () => {
  const d1 = await loadConfig(withToml('[models]\nmain = "m"\n'));
  expect(d1.budget.maxWallSeconds).toBe(10800);
  expect(d1.budget.maxIdleSeconds).toBe(3600);
  expect(d1.budgetAgentic.maxWallSeconds).toBe(10800);
  expect(d1.budgetAgentic.maxIdleSeconds).toBe(3600);
  const d2 = await loadConfig(
    withToml(
      '[models]\nmain = "m"\n[budget]\nmax_idle_seconds = 0\n[budget_agentic]\nmax_idle_seconds = 120\n',
    ),
  );
  expect(d2.budget.maxIdleSeconds).toBe(0); // 0 = desligado
  expect(d2.budget.maxWallSeconds).toBe(10800); // default preservado
  expect(d2.budgetAgentic.maxIdleSeconds).toBe(120);
});

// SPEC-0013 Q54.7: run real 20261005T203037-248ba4 (observatório) — o reviewer vanilla roda em
// `gpt-5.6-terra`, o `config.toml` do projeto só tinha a cadeia do sonnet e o 429 de cota do
// terra matou a delegação: a cadeia `terra → sonnet-5` só existia no config.toml do repo do hx.
test("Q54.7: cadeias padrão dos modelos dos perfis vanilla ficam sob as do projeto", async () => {
  const cfg = await loadConfig(
    withToml(
      '[models]\nmain = "claude-sonnet-5-5"\n[fallback_models]\nclaude-sonnet-5-5 = ["claude-haiku-4-5-20251001"]\n"gpt-oss-120b-medium" = []\n',
    ),
  );
  // as que o projeto não declara ficam iguais às padrão (valores em modelos-padrao.test.ts)
  expect(cfg.fallbackModels["gpt-5.6-terra"]).toEqual([
    ...(DEFAULT_FALLBACK_MODELS["gpt-5.6-terra"] ?? []),
  ]);
  expect(cfg.fallbackModels["claude-opus-5-5"]).toEqual([
    ...(DEFAULT_FALLBACK_MODELS["claude-opus-5-5"] ?? []),
  ]);
  // o projeto vence chave a chave; lista vazia desliga a cadeia padrão
  expect(cfg.fallbackModels["claude-sonnet-5-5"]).toEqual(["claude-haiku-4-5-20251001"]);
  expect(cfg.fallbackModels["gpt-oss-120b-medium"]).toEqual([]);
});

test("Q54.7: modelsWithoutFallback aponta modelo em uso sem cadeia", () => {
  expect(
    modelsWithoutFallback(["a", "gpt-5.6-terra", "a", "b"], {
      ...DEFAULT_FALLBACK_MODELS,
      b: [],
    }),
  ).toEqual(["a", "b"]);
});
