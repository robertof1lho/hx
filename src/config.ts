// paridade: reference/harness/config.py (subconjunto da Fase 1)
// Configuração única, lida uma vez no startup. Bun importa .toml nativamente.
import { existsSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { type Budget, defaultBudget } from "./kernel/budget.ts";
import { type CompactionConfig, DEFAULT_COMPACTION } from "./kernel/compaction.ts";
import type { OperationsConfig } from "./operations/factory.ts";
import type { GateSpec } from "./validation/gates.ts";

const DEFAULT_BASE_URL = "http://127.0.0.1:8317/v1";
const DEFAULT_API_KEY_ENV = "HX_PROXY_KEY";
const DEFAULT_ALLOW = [
  "bun test",
  "bun x tsc",
  "bun x biome",
  "git status",
  "git diff",
  "git add",
  "git commit",
  "ls",
  "cat",
];

const DEFAULT_OBSERVABILITY = {
  enabled: false,
  provider: "langfuse",
  hostEnv: "LANGFUSE_HOST",
  publicKeyEnv: "LANGFUSE_PUBLIC_KEY",
  secretKeyEnv: "LANGFUSE_SECRET_KEY",
} as const;

const DEFAULT_MEMORY = {
  enabled: false,
  url: "http://127.0.0.1:7077",
  tokenEnv: "AI_MEMORY_TOKEN",
  captureToolIo: false,
} as const;

// Tetos rígidos desligados por padrão (0 = off). A proteção contra runaway no
// modo agêntico é SUAVE: warn_usd/warn_tokens em [budget_agentic] emitem
// budget_warning e seguem. maxSubagentDepth continua ligado (guarda estrutural).
const DEFAULT_BUDGET_AGENTIC = {
  maxUsd: 0,
  maxTokens: 0,
  maxLlmCalls: 0,
  maxWallSeconds: 0,
  maxToolCalls: 0,
  maxSubagentDepth: 3,
  maxSubscriptionCalls: 0,
} as const;

const DEFAULT_MCP = {
  maxSessionUsd: 5,
  maxSessionTokens: 0,
  maxWorkflowCalls: 40,
} as const;

const BUDGET_KEYS: (keyof Budget)[] = [
  "maxUsd",
  "maxTokens",
  "maxLlmCalls",
  "maxWallSeconds",
  "maxToolCalls",
  "maxCorrectionLoops",
  "maxModelEscalations",
  "maxSubagentDepth",
  "maxSubscriptionCalls",
  "warnUsd",
  "warnTokens",
];

export interface Config {
  projectRoot: string;
  models: Record<string, string>;
  budget: Budget;
  llm: { baseUrl: string; apiKeyEnv: string };
  prices: Record<string, { input: number; output: number }>;
  quota: Record<string, string>;
  gates: GateSpec[];
  allowCommands: string[];
  reviewEnabled: boolean;
  observability: {
    enabled: boolean;
    provider: string;
    hostEnv: string;
    publicKeyEnv: string;
    secretKeyEnv: string;
  };
  memory: {
    enabled: boolean;
    url: string;
    project: string;
    tokenEnv: string;
    captureToolIo: boolean;
    excludeKinds: string[];
  };
  agentsDir: string;
  skillsDirs: string[];
  runsDir: string;
  projectInstructions: string;
  /** Vocabulário/domínio do projeto (`.ai/CONTEXT.md`), mantido pela skill
   *  `modelo-de-dominio`. Opcional: ausente é o caso normal. */
  projectContext: string;
  operations: OperationsConfig;
  hooksEnabled: boolean;
  hooksDir: string;
  workflowsEnabled: boolean;
  workflowsDir: string;
  mcp: {
    maxSessionUsd: number;
    maxSessionTokens: number;
    maxWorkflowCalls: number;
  };
  budgetAgentic: Budget;
  compaction: CompactionConfig;
}

interface RawConfig {
  models?: Record<string, string>;
  llm?: { base_url?: string; api_key_env?: string };
  prices?: Record<string, { input: number; output: number }>;
  quota?: Record<string, string>;
  budget?: Record<string, unknown>;
  validation?: { gates?: GateSpec[]; review_enabled?: boolean };
  tools?: { allow_commands?: string[] };
  observability?: {
    enabled?: boolean;
    provider?: string;
    host_env?: string;
    public_key_env?: string;
    secret_key_env?: string;
  };
  memory?: {
    enabled?: boolean;
    url?: string;
    project?: string;
    token_env?: string;
    capture_tool_io?: boolean;
    exclude_kinds?: string[];
  };
  operations?: {
    backend?: string;
    root?: string;
    ssh_host?: string;
    ssh_opts?: string[];
    container_name?: string;
    timeout?: number;
  };
  hooks?: { enabled?: boolean };
  workflows?: { enabled?: boolean };
  mcp?: {
    max_session_usd?: number;
    max_session_tokens?: number;
    max_workflow_calls?: number;
  };
  budget_agentic?: Record<string, unknown>;
  context?: {
    enabled?: boolean;
    threshold_tokens?: number;
    keep_last_turns?: number;
    summarizer_model?: string;
  };
}

function snakeToCamel(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(o).map(([k, v]) => [k.replace(/_(\w)/g, (_, c: string) => c.toUpperCase()), v]),
  );
}

function budgetFromToml(
  table: Record<string, unknown>,
  defaults: Record<string, unknown> = {},
): Budget {
  const camel = snakeToCamel({ ...defaults, ...table });
  const overrides: Record<string, unknown> = {};
  for (const key of BUDGET_KEYS) {
    if (key in camel) overrides[key] = camel[key];
  }
  return defaultBudget(overrides as Partial<Budget>);
}

const COMPACTION_KEYS: (keyof CompactionConfig)[] = [
  "enabled",
  "thresholdTokens",
  "keepLastTurns",
  "summarizerModel",
];

function compactionFromToml(table: Record<string, unknown>): CompactionConfig {
  const camel = snakeToCamel(table);
  const out: CompactionConfig = { ...DEFAULT_COMPACTION };
  for (const key of COMPACTION_KEYS) {
    if (key in camel) (out as unknown as Record<string, unknown>)[key] = camel[key];
  }
  return out;
}

export async function loadConfig(root = "."): Promise<Config> {
  const abs = resolve(root);
  const path = join(abs, "config.toml");
  const raw: RawConfig = existsSync(path)
    ? ((await import(pathToFileURL(path).href, { with: { type: "toml" } })).default as RawConfig)
    : {};
  return {
    projectRoot: abs,
    models: raw.models ?? { main: "gpt-5.5" },
    budget: budgetFromToml(raw.budget ?? {}),
    llm: {
      baseUrl: raw.llm?.base_url ?? DEFAULT_BASE_URL,
      apiKeyEnv: raw.llm?.api_key_env ?? DEFAULT_API_KEY_ENV,
    },
    prices: raw.prices ?? {},
    quota: raw.quota ?? {},
    gates: raw.validation?.gates ?? [],
    allowCommands: raw.tools?.allow_commands ?? [...DEFAULT_ALLOW],
    reviewEnabled: raw.validation?.review_enabled ?? true,
    observability: {
      enabled: raw.observability?.enabled ?? DEFAULT_OBSERVABILITY.enabled,
      provider: raw.observability?.provider ?? DEFAULT_OBSERVABILITY.provider,
      hostEnv: raw.observability?.host_env ?? DEFAULT_OBSERVABILITY.hostEnv,
      publicKeyEnv: raw.observability?.public_key_env ?? DEFAULT_OBSERVABILITY.publicKeyEnv,
      secretKeyEnv: raw.observability?.secret_key_env ?? DEFAULT_OBSERVABILITY.secretKeyEnv,
    },
    memory: {
      enabled: raw.memory?.enabled ?? DEFAULT_MEMORY.enabled,
      url: raw.memory?.url ?? DEFAULT_MEMORY.url,
      project: raw.memory?.project || basename(abs),
      tokenEnv: raw.memory?.token_env ?? DEFAULT_MEMORY.tokenEnv,
      captureToolIo: raw.memory?.capture_tool_io ?? DEFAULT_MEMORY.captureToolIo,
      excludeKinds: raw.memory?.exclude_kinds ?? [],
    },
    agentsDir: join(abs, ".ai/agents"),
    skillsDirs: [join(abs, ".ai/skills")],
    runsDir: join(abs, ".ai/runs"),
    projectInstructions: join(abs, ".ai/AGENTS.md"),
    projectContext: join(abs, ".ai/CONTEXT.md"),
    operations: {
      backend: (raw.operations?.backend ?? "local") as OperationsConfig["backend"],
      root: raw.operations?.root ?? "",
      sshHost: raw.operations?.ssh_host ?? "",
      sshOpts: raw.operations?.ssh_opts ?? [],
      containerName: raw.operations?.container_name ?? "",
      timeout: raw.operations?.timeout ?? 30,
    },
    hooksEnabled: raw.hooks?.enabled ?? true,
    hooksDir: join(abs, ".ai/hooks"),
    workflowsEnabled: raw.workflows?.enabled ?? true,
    workflowsDir: join(abs, ".ai/workflows"),
    mcp: {
      maxSessionUsd: raw.mcp?.max_session_usd ?? DEFAULT_MCP.maxSessionUsd,
      maxSessionTokens: raw.mcp?.max_session_tokens ?? DEFAULT_MCP.maxSessionTokens,
      maxWorkflowCalls: raw.mcp?.max_workflow_calls ?? DEFAULT_MCP.maxWorkflowCalls,
    },
    budgetAgentic: budgetFromToml(raw.budget_agentic ?? {}, { ...DEFAULT_BUDGET_AGENTIC }),
    compaction: compactionFromToml((raw.context ?? {}) as Record<string, unknown>),
  };
}
