import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
// paridade: reference/harness/config.py (subconjunto da Fase 1)
// Configuração única, lida uma vez no startup. Bun importa .toml nativamente.
import { builtinFloor } from "./builtin-floor.ts";
import {
  DEFAULT_HOOK_TIMEOUT_S,
  type DeclarativeHook,
  HOOK_EVENTS,
  type HookEvent,
} from "./hooks/declarative.ts";
import { type Budget, defaultBudget } from "./kernel/budget.ts";
import { type CompactionConfig, DEFAULT_COMPACTION } from "./kernel/compaction.ts";
import { DEFAULT_MAX_IMAGE_BYTES } from "./kernel/images.ts";
import { type ResourcesConfig, resourcesFromToml } from "./kernel/resources.ts";
import type { McpServerConfig } from "./mcp/client.ts";
import type { OperationsConfig } from "./operations/factory.ts";
import { PERMISSION_MODES, type PermissionMode } from "./permissions/mode.ts";
import type { GateSpec } from "./validation/gates.ts";
import { DEFAULT_MAX_CATALOG, DEFAULT_MAX_PRELOAD_BYTES } from "./wiki/briefing.ts";

const DEFAULT_BASE_URL = "http://127.0.0.1:8317/v1";
const DEFAULT_API_KEY_ENV = "HX_PROXY_KEY";
// SPEC-0014 G3 / ADR-0028: nenhum comando de pilha fixo. Sem `[tools].allow_commands`, o agente
// principal roda estes mais os comandos dos portões do projeto (`defaultAllow`).
const DEFAULT_ALLOW = ["git status", "git diff", "git add", "git commit", "ls", "cat"];

function defaultAllow(gates: GateSpec[]): string[] {
  const fromGates = gates.filter((g) => g.enabled !== false).map((g) => g.cmd.trim());
  return [...new Set([...DEFAULT_ALLOW, ...fromGates.filter(Boolean)])];
}

const DEFAULT_OBSERVABILITY = {
  enabled: false,
  provider: "langfuse",
  hostEnv: "LANGFUSE_HOST",
  publicKeyEnv: "LANGFUSE_PUBLIC_KEY",
  secretKeyEnv: "LANGFUSE_SECRET_KEY",
} as const;

// `url`: porta padrão do `ai-memory serve --transport http` (127.0.0.1:49374); o cliente
// acrescenta `/mcp` (SPEC-0013 L16).
const DEFAULT_MEMORY = {
  enabled: false,
  url: "http://127.0.0.1:49374",
  tokenEnv: "AI_MEMORY_TOKEN",
  captureToolIo: false,
} as const;

// Wiki de conhecimento (ADR-0020). Ligada por padrão, mas só atua quando o projeto tem
// `docs/index.md`: sem wiki, nada muda.
const DEFAULT_WIKI = {
  enabled: true,
  maxPreloadBytes: DEFAULT_MAX_PRELOAD_BYTES,
  maxCatalog: DEFAULT_MAX_CATALOG,
} as const;

// SPEC-0013 Q51 (decisão do operador, 2026-10-05): o run para em 3 h de parede e em 1 h sem
// nenhum evento; trabalhando, segue até as 3 h. Vale para [budget] e [budget_agentic].
const DEFAULT_TIME_LIMITS = { maxWallSeconds: 10800, maxIdleSeconds: 3600 } as const;

// Tetos rígidos de gasto desligados por padrão (0 = off). A proteção contra runaway no
// modo agêntico é SUAVE: warn_usd/warn_tokens em [budget_agentic] emitem
// budget_warning e seguem. maxSubagentDepth continua ligado (guarda estrutural).
const DEFAULT_BUDGET_AGENTIC = {
  maxUsd: 0,
  maxTokens: 0,
  maxLlmCalls: 0,
  ...DEFAULT_TIME_LIMITS,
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
  "maxIdleSeconds",
  "maxToolCalls",
  "maxCorrectionLoops",
  "maxModelEscalations",
  "maxSubagentDepth",
  "maxSubscriptionCalls",
  "warnUsd",
  "warnTokens",
];

export interface ModelCatalogEntry {
  tier?: "fast" | "balanced" | "strong";
  coding?: boolean;
  review?: boolean;
  contextWindow?: number;
}

export interface Config {
  projectRoot: string;
  models: Record<string, string>;
  /**
   * SPEC-0014 G4 (D5): `[models.profiles]` — perfil → modelo. Remapeia o `model:` de um perfil
   * (inclusive os padrão do piso) sem copiar o arquivo do perfil.
   */
  modelProfiles: Record<string, string>;
  /** `[fallback_models]`: modelo → alternativas tentadas em 429 (cooldown). */
  fallbackModels: Record<string, string[]>;
  /** `[model_catalog.<id>]`: capacidades usadas pelo ModelRouter. */
  modelCatalog: Record<string, ModelCatalogEntry>;
  /** `[model_pools]`: papel → candidatos. Sem `executor`, vale `models.main`. */
  modelPools: Record<string, string[]>;
  budget: Budget;
  /** `timeoutS`: teto por chamada ao proxy; estourou → 1 retry e depois fallback. */
  llm: {
    baseUrl: string;
    apiKeyEnv: string;
    timeoutS: number;
    /** SPEC-0014 G5: `"bearer"` (padrão) ou o nome do cabeçalho que leva a chave (`x-api-key`). */
    authHeader: string;
    /** SPEC-0014 G5: cabeçalhos fixos enviados ao provedor em toda chamada. */
    extraHeaders: Record<string, string>;
    /** SPEC-0015 I1: teto por imagem anexada (`--image`); padrão 5 MB. */
    maxImageBytes: number;
  };
  prices: Record<string, { input: number; output: number }>;
  quota: Record<string, string>;
  gates: GateSpec[];
  /**
   * SPEC-0014 R1: `[validation] allow_no_gates`. Falso (padrão) = o `commit` agêntico recusa
   * quando não há portão nenhum; verdadeiro = entrega sem portões, só com o aviso no report.
   */
  allowNoGates?: boolean;
  allowCommands: string[];
  /**
   * SPEC-0015 E1 (D8): `[validation] on_edit` — comandos rápidos rodados depois de cada
   * `write_file`/`edit_file` bem-sucedido; a saída truncada vai no resultado. Padrão vazio.
   */
  onEdit?: string[];
  /**
   * SPEC-0015 H1/H2 (D9): `[[hooks]]` — hooks declarativos (shell ou HTTP) nos eventos do run.
   * O `[hooks] enabled` (tabela) continua sendo o dos hooks interceptivos; o TOML não deixa o
   * mesmo arquivo ter `[hooks]` e `[[hooks]]`.
   */
  declarativeHooks?: DeclarativeHook[];
  /**
   * SPEC-0013 Q55: `strict` (padrão) = allowlist e hooks negam; `auto` = sem aprovação
   * humana — piso rígido + jail; destrutivo só com autoridade ou autorização do gerente.
   */
  permissions: { mode: PermissionMode };
  reviewEnabled: boolean;
  /** SPEC-0012 §11: piso de iterações do reviewer em tarefa de UI (`max(perfil, piso)`). */
  uiReviewMaxIterations: number;
  observability: {
    enabled: boolean;
    provider: string;
    hostEnv: string;
    publicKeyEnv: string;
    secretKeyEnv: string;
    /** Q09: grava prompts e respostas (redigidos) nos eventos e no Langfuse. */
    logPayloads: boolean;
  };
  memory: {
    enabled: boolean;
    url: string;
    project: string;
    /** `true` só quando `[memory].project` veio do TOML; senão `project` é `basename(root)` (Q43.5). */
    projectExplicit: boolean;
    tokenEnv: string;
    captureToolIo: boolean;
    excludeKinds: string[];
    /** SPEC-0013 Q49.3: `lean` não exporta `tool_call` e força `captureToolIo = false`. */
    profile: MemoryProfile;
  };
  /** Wiki de conhecimento em `docs/` (ADR-0020): briefing no contexto e portão no VALIDATE. */
  wiki: {
    enabled: boolean;
    /** Teto de bytes de páginas que o harness lê para o agente por ID citado. */
    maxPreloadBytes: number;
    /** Teto de linhas do catálogo no contexto. */
    maxCatalog: number;
  };
  /** Diretório de perfis do projeto — usado nas mensagens de erro. */
  agentsDir: string;
  /** Roots de perfis em camadas (o último vence), ADR-0018 Fase 8c. */
  agentsDirs: string[];
  skillsDirs: string[];
  runsDir: string;
  /** SPEC-0013 Q37: AGENTS.md em ordem geral → específico: `.ai/AGENTS.md`, depois
   *  o `AGENTS.md` de cada diretório da raiz do projeto até o cwd (inclusive).
   *  Candidatos: a existência é checada na leitura. */
  instructionFiles: string[];
  /** Vocabulário/domínio do projeto (`.ai/CONTEXT.md`), mantido pela skill
   *  `modelo-de-dominio`. Opcional: ausente é o caso normal. */
  projectContext: string;
  operations: OperationsConfig;
  hooksEnabled: boolean;
  hooksDir: string;
  workflowsEnabled: boolean;
  workflowsDir: string;
  /** SPEC-0013 Q10: `[skills].strict_eager` — eager skill ausente aborta o run antes do LLM. */
  strictEager: boolean;
  mcp: {
    maxSessionUsd: number;
    maxSessionTokens: number;
    maxWorkflowCalls: number;
    /**
     * SPEC-0015 M1: `[[mcp.servers]]` — servidores MCP de terceiros cujas ferramentas viram
     * `mcp__<servidor>__<ferramenta>`. Ausente quando o config não declara nenhum.
     */
    servers?: McpServerConfig[];
  };
  budgetAgentic: Budget;
  /**
   * SPEC-0013 Q52: `[git] user_name/user_email` — identidade do `commit` do `--agentic` quando o
   * `git config` do projeto no host não a tem (fallback final: `hx <hx@localhost>`).
   */
  git?: { name?: string; email?: string };
  compaction: CompactionConfig;
  /** SPEC-0013 Q48: tetos de memória/CPU e admissão dos comandos pesados. */
  resources: ResourcesConfig;
}

interface RawConfig {
  models?: Record<string, unknown>;
  fallback_models?: Record<string, string[]>;
  model_catalog?: Record<
    string,
    {
      tier?: "fast" | "balanced" | "strong";
      coding?: boolean;
      review?: boolean;
      context_window?: number;
    }
  >;
  model_pools?: Record<string, string[]>;
  llm?: {
    base_url?: string;
    api_key_env?: string;
    timeout_s?: number;
    auth_header?: unknown;
    extra_headers?: unknown;
    max_image_bytes?: number;
  };
  prices?: Record<string, { input: number; output: number }>;
  quota?: Record<string, string>;
  budget?: Record<string, unknown>;
  validation?: {
    gates?: GateSpec[];
    allow_no_gates?: boolean;
    on_edit?: unknown;
    review_enabled?: boolean;
    ui_review_max_iterations?: number;
  };
  tools?: { allow_commands?: string[] };
  permissions?: { mode?: string };
  observability?: {
    enabled?: boolean;
    provider?: string;
    host_env?: string;
    public_key_env?: string;
    secret_key_env?: string;
    log_payloads?: boolean;
  };
  wiki?: { enabled?: boolean; max_preload_bytes?: number; max_catalog?: number };
  memory?: {
    enabled?: boolean;
    url?: string;
    project?: string;
    token_env?: string;
    capture_tool_io?: boolean;
    exclude_kinds?: string[];
    profile?: string;
  };
  operations?: {
    backend?: string;
    root?: string;
    ssh_host?: string;
    ssh_opts?: string[];
    container_name?: string;
    timeout?: number;
  };
  /** `[hooks] enabled` (interceptivos, ADR-0008) ou `[[hooks]]` (declarativos, SPEC-0015 D9). */
  hooks?: { enabled?: boolean } | unknown[];
  workflows?: { enabled?: boolean };
  skills?: { strict_eager?: boolean };
  mcp?: {
    max_session_usd?: number;
    max_session_tokens?: number;
    max_workflow_calls?: number;
    servers?: unknown;
  };
  budget_agentic?: Record<string, unknown>;
  git?: { user_name?: string; user_email?: string };
  resources?: Record<string, unknown>;
  context?: {
    enabled?: boolean;
    threshold_tokens?: number;
    keep_last_turns?: number;
    summarizer_model?: string;
    exploration_nudge_after?: number;
    exploration_stop_after?: number;
  };
}

/** SPEC-0015 M1: nome do servidor entra no nome da ferramenta (`mcp__<nome>__x`). */
const MCP_SERVER_NAME = /^[A-Za-z0-9-]{1,32}$/;
const DEFAULT_MCP_SERVER_TIMEOUT_S = 30;

/**
 * SPEC-0015 M1: `[[mcp.servers]]` com `name` e exatamente um de `command` (stdio, com `args` e
 * `env`) ou `url` (HTTP); `timeout_s` opcional. Entrada inválida falha fechada (erro de config).
 */
function mcpServersFromToml(raw: unknown): { servers?: McpServerConfig[] } {
  if (raw === undefined) return {};
  if (!Array.isArray(raw)) throw new Error("[[mcp.servers]]: esperado uma lista de tabelas");
  const seen = new Set<string>();
  const servers = raw.map((entry, i): McpServerConfig => {
    const where = `[[mcp.servers]] #${i + 1}`;
    if (!isPlainObject(entry)) throw new Error(`${where}: esperado uma tabela`);
    const name = entry.name;
    if (typeof name !== "string" || !MCP_SERVER_NAME.test(name)) {
      throw new Error(`${where}: name obrigatório (letras, dígitos e '-', até 32)`);
    }
    if (seen.has(name)) throw new Error(`${where}: name '${name}' repetido`);
    seen.add(name);
    const command = typeof entry.command === "string" ? entry.command.trim() : "";
    const url = typeof entry.url === "string" ? entry.url.trim() : "";
    if (Boolean(command) === Boolean(url)) {
      throw new Error(`${where} '${name}': declare exatamente um de command (stdio) ou url (HTTP)`);
    }
    if (entry.args !== undefined && !Array.isArray(entry.args)) {
      throw new Error(`${where} '${name}': args precisa ser uma lista`);
    }
    const timeout = entry.timeout_s ?? DEFAULT_MCP_SERVER_TIMEOUT_S;
    if (typeof timeout !== "number" || !(timeout > 0)) {
      throw new Error(`${where} '${name}': timeout_s precisa ser um número positivo`);
    }
    return {
      name,
      ...(command ? { command } : { url }),
      args: ((entry.args as unknown[] | undefined) ?? []).map(String),
      env: stringMap(entry.env, `${where} '${name}'.env`),
      timeoutS: timeout,
    };
  });
  return servers.length ? { servers } : {};
}

/** Valida o modo (falha fechada: valor desconhecido não vira `auto` nem `strict` calado). */
export function parsePermissionMode(v: unknown): PermissionMode {
  if (v === undefined) return "strict";
  if (typeof v === "string" && (PERMISSION_MODES as readonly string[]).includes(v)) {
    return v as PermissionMode;
  }
  throw new Error(`[permissions].mode inválido: ${JSON.stringify(v)} (use "strict" ou "auto")`);
}

/** SPEC-0015 E1: `[validation] on_edit` é lista de strings (falha fechada no resto). */
export function parseOnEdit(v: unknown): string[] {
  if (v === undefined) return [];
  if (Array.isArray(v) && v.every((c) => typeof c === "string")) return v as string[];
  throw new Error(
    `[validation].on_edit inválido: ${JSON.stringify(v)} (use uma lista de comandos)`,
  );
}

/**
 * SPEC-0015 H1/H2: `[[hooks]]` — cada entrada com `event` conhecido e exatamente um de `command`
 * ou `url`; `timeout_s` positivo (padrão 10). A tabela `[hooks]` (interceptivos) não tem hook
 * declarativo.
 */
export function parseDeclarativeHooks(v: unknown): DeclarativeHook[] {
  if (!Array.isArray(v)) return [];
  return v.map((entry, i) => {
    const where = `[[hooks]] #${i + 1}`;
    if (!isPlainObject(entry)) throw new Error(`${where}: esperado uma tabela`);
    const { event, command, url, timeout_s } = entry;
    if (typeof event !== "string" || !(HOOK_EVENTS as readonly string[]).includes(event)) {
      throw new Error(
        `${where}: event inválido ${JSON.stringify(event)} (use ${HOOK_EVENTS.join(", ")})`,
      );
    }
    const hasCommand = typeof command === "string" && command.trim() !== "";
    const hasUrl = typeof url === "string" && /^https?:\/\//.test(url);
    if (hasCommand === hasUrl) {
      throw new Error(`${where}: declare exatamente um de command (shell) ou url (http/https)`);
    }
    if (timeout_s !== undefined && !(typeof timeout_s === "number" && timeout_s > 0)) {
      throw new Error(`${where}: timeout_s inválido ${JSON.stringify(timeout_s)}`);
    }
    return {
      event: event as HookEvent,
      ...(hasCommand ? { command: command as string } : { url: url as string }),
      timeoutS: typeof timeout_s === "number" ? timeout_s : DEFAULT_HOOK_TIMEOUT_S,
    };
  });
}

function permissionsFromToml(raw: RawConfig["permissions"]): Config["permissions"] {
  return { mode: parsePermissionMode(raw?.mode) };
}

/**
 * Diretório de configuração por USUÁRIO (escopo global, fora de qualquer repo).
 *
 * `HX_HOME` sobrepõe o padrão. Isso não é só para testes: sem ele, a suíte leria
 * o `~/.hx/config.toml` real da máquina de quem roda e passaria ou falharia
 * conforme o ambiente. Testes precisam apontar para um tmpdir.
 *
 * Nota: `~/.hx/history` (src/tui/app.tsx) já usava este diretório; aqui ele
 * ganha `config.toml` e `skills/` ao lado.
 */
export function globalConfigDir(): string {
  return process.env.HX_HOME || join(homedir(), ".hx");
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Merge recursivo de duas tabelas TOML. `override` vence.
 *
 * Regras (deliberadamente previsíveis):
 * - Tabelas aninhadas são mescladas chave a chave, então o projeto pode
 *   sobrescrever `[llm].base_url` sem perder `[llm].api_key_env` do global.
 * - Arrays são SUBSTITUÍDOS por inteiro, nunca concatenados. Um projeto que
 *   define `allow_commands` declara a lista completa; concatenar deixaria o
 *   usuário sem meio de REMOVER um comando herdado do global.
 * - `undefined` no override não apaga o valor do base.
 */
function mergeRaw(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(override)) {
    if (v === undefined) continue;
    const prev = out[k];
    out[k] = isPlainObject(prev) && isPlainObject(v) ? mergeRaw(prev, v) : v;
  }
  return out;
}

async function readToml(path: string): Promise<Record<string, unknown>> {
  if (!existsSync(path)) return {};
  const mod = await import(pathToFileURL(path).href, { with: { type: "toml" } });
  const raw = mod.default as unknown;
  return isPlainObject(raw) ? raw : {};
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
  "microThresholdTokens",
  "microPlaceholder",
  "explorationNudgeAfter",
  "explorationStopAfter",
];

function compactionFromToml(table: Record<string, unknown>): CompactionConfig {
  const camel = snakeToCamel(table);
  const out: CompactionConfig = { ...DEFAULT_COMPACTION };
  for (const key of COMPACTION_KEYS) {
    if (key in camel) (out as unknown as Record<string, unknown>)[key] = camel[key];
  }
  return out;
}

/** SPEC-0013 Q37: teto, em bytes, das instruções concatenadas. Acima dele o
 *  excedente é cortado COM o evento `instructions_truncated` (nunca em silêncio). */
export const INSTRUCTIONS_MAX_BYTES = 32 * 1024;

/** Candidatos a instruções de projeto: `.ai/AGENTS.md` e `AGENTS.md` da raiz até
 *  o `cwd`. Um `cwd` fora da raiz não sobe para fora dela: vale só a raiz. */
export function instructionFileCandidates(root: string, cwd: string): string[] {
  const files = [join(root, ".ai/AGENTS.md"), join(root, "AGENTS.md")];
  const rel = relative(root, resolve(cwd));
  if (rel !== "" && !rel.startsWith("..") && resolve(root, rel) === resolve(cwd)) {
    let dir = root;
    for (const part of rel.split(/[\\/]/)) {
      dir = join(dir, part);
      files.push(join(dir, "AGENTS.md"));
    }
  }
  return files;
}

/**
 * `[fallback_models]`: cada valor tem de ser uma lista de modelos. Nome de modelo com ponto
 * sem aspas (`gpt-5.6-terra = [...]`) vira tabela aninhada no TOML e o fallback sumia em
 * silêncio (e o `hx doctor` quebrava) — recusa com a dica.
 */
function modelLists(raw: unknown): Record<string, string[]> {
  if (raw === undefined) return {};
  const out: Record<string, string[]> = {};
  for (const [model, alts] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(alts) || alts.some((a) => typeof a !== "string")) {
      throw new Error(
        `[fallback_models] '${model}': esperado uma lista de modelos; nome de modelo com ponto precisa de aspas (ex.: "gpt-5.6-terra" = ["claude-sonnet-5"])`,
      );
    }
    out[model] = alts as string[];
  }
  return out;
}

/**
 * SPEC-0013 Q54.7: cadeias padrão dos modelos que os perfis vanilla (`.ai/agents`, piso do
 * ADR-0018) nomeiam. O perfil chega a todo projeto pelo piso, a cadeia só existia no
 * `config.toml` do repo do hx — num projeto com `[fallback_models]` próprio, o reviewer em
 * `gpt-5.6-terra` ficava sem reserva (429 de cota matou a delegação). Ficam sob as do usuário e
 * do projeto, que vencem modelo a modelo; `modelo = []` desliga uma cadeia.
 */
export const DEFAULT_FALLBACK_MODELS: Readonly<Record<string, string[]>> = {
  "claude-sonnet-5-5": ["claude-sonnet-5", "claude-haiku-4-5-20251001"],
  "claude-opus-5-5": ["claude-opus-5"],
  "gpt-5.6-terra": ["claude-sonnet-5"],
  "claude-haiku-4-5-20251001": ["gemini-3.1-flash-lite"],
  "gpt-oss-120b-medium": ["claude-haiku-4-5-20251001"],
};

function withDefaultChains(own: Record<string, string[]>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [model, alts] of Object.entries(DEFAULT_FALLBACK_MODELS)) out[model] = [...alts];
  return { ...out, ...own };
}

/**
 * SPEC-0014 G4: `[models]` guarda papéis (`main`, `strong`, `reviewer` → modelo) e a subtabela
 * `[models.profiles]` (perfil → modelo). Separa as duas; valor de papel que não é texto é
 * recusado (nome com ponto sem aspas vira tabela no TOML, como em `[fallback_models]`).
 */
function modelsTable(raw: Record<string, unknown> | undefined): {
  models: Record<string, string>;
  profiles: Record<string, string>;
} {
  if (raw === undefined) return { models: { main: "gpt-5.5" }, profiles: {} };
  const models: Record<string, string> = {};
  let profiles: Record<string, string> = {};
  for (const [role, value] of Object.entries(raw)) {
    if (role === "profiles") {
      profiles = stringMap(value, "[models.profiles]");
      continue;
    }
    if (typeof value !== "string") {
      throw new Error(
        `[models] '${role}': esperado o nome de um modelo; para remapear perfis use [models.profiles] (ex.: reader = "gpt-4o-mini")`,
      );
    }
    models[role] = value;
  }
  return { models, profiles };
}

/** Tabela TOML de texto → texto (`[models.profiles]`, `[llm].extra_headers`). */
function stringMap(raw: unknown, where: string): Record<string, string> {
  if (raw === undefined) return {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`${where}: esperado uma tabela de chave = "texto"`);
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== "string") throw new Error(`${where} '${k}': esperado texto`);
    out[k] = v;
  }
  return out;
}

/**
 * SPEC-0014 G5: `[llm].auth_header` — `"bearer"` (padrão) ou o nome de um cabeçalho HTTP que
 * leva a chave crua (`"x-api-key"`, `"api-key"`).
 */
function authHeaderName(raw: unknown): string {
  if (raw === undefined) return "bearer";
  if (typeof raw !== "string" || !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(raw)) {
    throw new Error(
      `[llm].auth_header ${JSON.stringify(raw)}: esperado "bearer" ou o nome de um cabeçalho (ex.: "x-api-key")`,
    );
  }
  return raw.toLowerCase();
}

/**
 * SPEC-0014 G4: aplica `[models.profiles]` aos perfis carregados — o `model:` do arquivo cede ao
 * remapeamento, sem copiar o perfil para o projeto. Devolve cópias; perfil ausente é ignorado.
 */
export function remapProfileModels<P extends { model: string | null }>(
  profiles: Record<string, P>,
  remap: Readonly<Record<string, string>>,
): Record<string, P> {
  const out: Record<string, P> = { ...profiles };
  for (const [name, model] of Object.entries(remap)) {
    const p = out[name];
    if (p && model) out[name] = { ...p, model };
  }
  return out;
}

/** Modelos em uso (papéis, perfis) sem nenhuma alternativa na cadeia — o `hx doctor` avisa. */
export function modelsWithoutFallback(
  models: readonly string[],
  chains: Readonly<Record<string, readonly string[]>>,
): string[] {
  return [...new Set(models.filter((m) => m && !chains[m]?.length))].sort();
}

export type MemoryProfile = "default" | "lean";

/** `[memory].profile`: valor desconhecido é recusado (um erro de digitação não liga o padrão). */
function memoryProfile(raw: string | undefined): MemoryProfile {
  if (raw === undefined || raw === "default" || raw === "lean") return raw ?? "default";
  throw new Error(`[memory].profile '${raw}': esperado "default" ou "lean"`);
}

/**
 * SPEC-0013 Q49.5: o hx só fala com o ai-memory com `[memory].enabled` E `[memory].project`
 * explícito. Sem projeto, o nome da pasta (worktree, raiz do workspace) misturaria repositórios
 * (ADR-0022 item 4): a memória fica desligada na run e o `hx doctor` diz por quê.
 */
export function memoryActive(memory: Config["memory"]): boolean {
  return memory.enabled && memory.projectExplicit;
}

/**
 * Camadas mais baixas de perfis e skills, da mais fraca à mais forte: o piso embutido (Q63,
 * `src/builtin-floor.ts`: sempre presente, no código-fonte é o `.ai/` do checkout) e o pacote
 * da release que `hx init` fixa em `.hx/lib` (ADR-0018). A release vence por nome; o piso só
 * preenche o que falta — um `.hx/lib` antigo sem `reader` continua com `reader`.
 */
function floorLayers(abs: string, home: string): { agents: string[]; skills: string[] } {
  const builtin = builtinFloor(abs, home);
  const lib = { agents: join(abs, ".hx/lib/agents"), skills: join(abs, ".hx/lib/skills") };
  return {
    agents: [...(builtin ? [builtin.agents] : []), lib.agents],
    skills: [...(builtin ? [builtin.skills] : []), lib.skills],
  };
}

/**
 * Carrega a config efetiva: `~/.hx/config.toml` (usuário) sob
 * `<root>/config.toml` (projeto), com o projeto vencendo chave a chave.
 *
 * O global guarda preferência pessoal que vale em todo projeto (modelo padrão,
 * preços, endpoint do proxy). O do projeto guarda o que pertence ao repo e é
 * versionado (gates, orçamento, backend de operações).
 */
export async function loadConfig(root = ".", opts: { cwd?: string } = {}): Promise<Config> {
  const abs = resolve(root);
  const home = globalConfigDir();
  const globalSkills = join(home, "skills");
  const floor = floorLayers(abs, home);

  // O projeto vence o global. Ausência de qualquer um dos arquivos é normal.
  // `.hx/config.toml` é onde `hx init` grava a config do projeto (ADR-0018,
  // Fase 8c); o `config.toml` da raiz continua vencendo por compatibilidade com
  // repositórios anteriores ao executável portável (inclusive este).
  const rawGlobal = await readToml(join(home, "config.toml"));
  const rawHx = await readToml(join(abs, ".hx/config.toml"));
  const rawProject = await readToml(join(abs, "config.toml"));
  const raw = mergeRaw(mergeRaw(rawGlobal, rawHx), rawProject) as RawConfig;

  const modelsCfg = modelsTable(raw.models);
  return {
    projectRoot: abs,
    models: modelsCfg.models,
    modelProfiles: modelsCfg.profiles,
    fallbackModels: withDefaultChains(modelLists(raw.fallback_models)),
    modelCatalog: Object.fromEntries(
      Object.entries(raw.model_catalog ?? {}).map(([id, { context_window, ...entry }]) => [
        id,
        context_window === undefined ? entry : { ...entry, contextWindow: context_window },
      ]),
    ),
    modelPools: raw.model_pools ?? {},
    budget: budgetFromToml(raw.budget ?? {}, { ...DEFAULT_TIME_LIMITS }),
    llm: {
      baseUrl: raw.llm?.base_url ?? DEFAULT_BASE_URL,
      apiKeyEnv: raw.llm?.api_key_env ?? DEFAULT_API_KEY_ENV,
      timeoutS: raw.llm?.timeout_s ?? 300,
      authHeader: authHeaderName(raw.llm?.auth_header),
      extraHeaders: stringMap(raw.llm?.extra_headers, "[llm].extra_headers"),
      maxImageBytes: raw.llm?.max_image_bytes ?? DEFAULT_MAX_IMAGE_BYTES,
    },
    prices: raw.prices ?? {},
    quota: raw.quota ?? {},
    gates: raw.validation?.gates ?? [],
    allowNoGates: raw.validation?.allow_no_gates === true,
    allowCommands: raw.tools?.allow_commands ?? defaultAllow(raw.validation?.gates ?? []),
    onEdit: parseOnEdit(raw.validation?.on_edit),
    declarativeHooks: parseDeclarativeHooks(raw.hooks),
    permissions: permissionsFromToml(raw.permissions),
    reviewEnabled: raw.validation?.review_enabled ?? true,
    uiReviewMaxIterations: raw.validation?.ui_review_max_iterations ?? 30,
    observability: {
      enabled: raw.observability?.enabled ?? DEFAULT_OBSERVABILITY.enabled,
      provider: raw.observability?.provider ?? DEFAULT_OBSERVABILITY.provider,
      hostEnv: raw.observability?.host_env ?? DEFAULT_OBSERVABILITY.hostEnv,
      publicKeyEnv: raw.observability?.public_key_env ?? DEFAULT_OBSERVABILITY.publicKeyEnv,
      secretKeyEnv: raw.observability?.secret_key_env ?? DEFAULT_OBSERVABILITY.secretKeyEnv,
      // Padrão ligado (operador, 2026-10-06): todo run, headless inclusive, grava o que foi ao
      // modelo e o que voltou, já redigido; `log_payloads = false` desliga por projeto.
      logPayloads: raw.observability?.log_payloads ?? true,
    },
    wiki: {
      enabled: raw.wiki?.enabled ?? DEFAULT_WIKI.enabled,
      maxPreloadBytes: raw.wiki?.max_preload_bytes ?? DEFAULT_WIKI.maxPreloadBytes,
      maxCatalog: raw.wiki?.max_catalog ?? DEFAULT_WIKI.maxCatalog,
    },
    memory: {
      enabled: raw.memory?.enabled ?? DEFAULT_MEMORY.enabled,
      url: raw.memory?.url ?? DEFAULT_MEMORY.url,
      project: raw.memory?.project || basename(abs),
      projectExplicit: Boolean(raw.memory?.project),
      tokenEnv: raw.memory?.token_env ?? DEFAULT_MEMORY.tokenEnv,
      captureToolIo: raw.memory?.capture_tool_io ?? DEFAULT_MEMORY.captureToolIo,
      excludeKinds: raw.memory?.exclude_kinds ?? [],
      profile: memoryProfile(raw.memory?.profile),
    },
    agentsDir: join(abs, ".ai/agents"),
    // Q63/ADR-0018: piso embutido < perfis versionados (`hx init`) < globais do usuário <
    // os do projeto em `.ai/agents` < customização local em `.agents/`.
    agentsDirs: [
      ...floor.agents,
      join(home, "lib/agents"),
      join(abs, ".ai/agents"),
      join(abs, ".agents"),
    ],
    // Ordem importa: loadSkills() itera os roots e o ÚLTIMO a definir um nome
    // vence, então uma skill do projeto sobrepõe a global de mesmo nome. As
    // versionadas que `hx init` baixa em `.hx/lib/skills` são o piso (vanilla).
    skillsDirs: [...floor.skills, globalSkills, join(abs, ".ai/skills")],
    runsDir: join(abs, ".ai/runs"),
    instructionFiles: instructionFileCandidates(abs, opts.cwd ?? process.cwd()),
    projectContext: join(abs, ".ai/CONTEXT.md"),
    operations: {
      // Q31: padrão "jail" (ADR-0009, adendo 2026-10-03). Sem ai-jail, `buildOperations`
      // falha fechado — comandos que não executam ferramentas (wiki lint, doctor) seguem.
      backend: (raw.operations?.backend ?? "jail") as OperationsConfig["backend"],
      backendDefaulted: raw.operations?.backend === undefined,
      root: raw.operations?.root ?? "",
      sshHost: raw.operations?.ssh_host ?? "",
      sshOpts: raw.operations?.ssh_opts ?? [],
      containerName: raw.operations?.container_name ?? "",
      timeout: raw.operations?.timeout ?? 30,
    },
    hooksEnabled: (Array.isArray(raw.hooks) ? undefined : raw.hooks?.enabled) ?? true,
    hooksDir: join(abs, ".ai/hooks"),
    workflowsEnabled: raw.workflows?.enabled ?? true,
    workflowsDir: join(abs, ".ai/workflows"),
    strictEager: raw.skills?.strict_eager ?? false,
    mcp: {
      maxSessionUsd: raw.mcp?.max_session_usd ?? DEFAULT_MCP.maxSessionUsd,
      maxSessionTokens: raw.mcp?.max_session_tokens ?? DEFAULT_MCP.maxSessionTokens,
      maxWorkflowCalls: raw.mcp?.max_workflow_calls ?? DEFAULT_MCP.maxWorkflowCalls,
      ...mcpServersFromToml(raw.mcp?.servers),
    },
    budgetAgentic: budgetFromToml(raw.budget_agentic ?? {}, { ...DEFAULT_BUDGET_AGENTIC }),
    git: {
      ...(raw.git?.user_name ? { name: raw.git.user_name } : {}),
      ...(raw.git?.user_email ? { email: raw.git.user_email } : {}),
    },
    compaction: compactionFromToml((raw.context ?? {}) as Record<string, unknown>),
    resources: resourcesFromToml(raw.resources ?? {}),
  };
}
