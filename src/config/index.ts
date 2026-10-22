// paridade: reference/harness/config.py (subconjunto da Fase 1)
// Configuração única, lida uma vez no startup. Bun importa .toml nativamente. Este arquivo
// monta o `Config` (`loadConfig`); a leitura/mescla do TOML fica em `toml.ts`, os parsers que
// validam seções em `sections.ts`, modelos e fallback em `models.ts` e o piso embutido de
// perfis/skills em `builtin-floor.ts`.
import { homedir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import type { DeclarativeHook } from "../hooks/declarative.ts";
import type { Budget } from "../kernel/budget.ts";
import type { CompactionConfig } from "../kernel/compaction.ts";
import { DEFAULT_LLM_BASE_URL } from "../kernel/endpoint.ts";
import { DEFAULT_MAX_IMAGE_BYTES } from "../kernel/images.ts";
import type { FamilyGuardMode } from "../kernel/model-family.ts";
import type { ModelPrice } from "../kernel/models.ts";
import type { SystemPlacement } from "../kernel/prompt-cache.ts";
import { type ResourcesConfig, resourcesFromToml } from "../kernel/resources.ts";
import type { LspServerConfig } from "../lsp/client.ts";
import type { McpServerConfig } from "../mcp/client.ts";
import type { OperationsConfig } from "../operations/factory.ts";
import type { PermissionMode } from "../permissions/mode.ts";
import { type PricingCache, pricingPath, readPricingCache } from "../pricing/cache.ts";
import type { GateSpec } from "../validation/gates.ts";
import { DEFAULT_MAX_CATALOG, DEFAULT_MAX_PRELOAD_BYTES } from "../wiki/briefing.ts";
import { builtinFloor } from "./builtin-floor.ts";
import { modelLists, modelsTable, withDefaultChains } from "./models.ts";
import {
  type IntegrateConfig,
  type SetupConfig,
  type WorkflowSteps,
  authHeaderName,
  budgetFromToml,
  compactionFromToml,
  integrateFromToml,
  lspServersFromToml,
  mcpServersFromToml,
  modelEffortFromToml,
  parseDeclarativeHooks,
  parseOnEdit,
  parsePermissionMode,
  setupFromToml,
  startCommand,
  systemPlacement,
  workflowStepsFromToml,
} from "./sections.ts";
import { mergeRaw, readToml, stringMap } from "./toml.ts";

export {
  DEFAULT_FALLBACK_MODELS,
  modelsWithoutFallback,
  remapProfileModels,
} from "./models.ts";
export { parseDeclarativeHooks, parseOnEdit, parsePermissionMode } from "./sections.ts";

const DEFAULT_BASE_URL = DEFAULT_LLM_BASE_URL;
const DEFAULT_API_KEY_ENV = "HX_PROXY_KEY";
// SPEC-0014 G3 / ADR-0028: nenhum comando de pilha fixo. Sem `[tools].allow_commands`, o agente
// principal roda estes mais os comandos dos portões do projeto (`defaultAllow`).
export const DEFAULT_ALLOW = ["git status", "git diff", "git add", "git commit", "ls", "cat"];

/**
 * `[quota]` quando o config não declara a seção: qual cota de assinatura cada modelo consome (glob
 * no id, primeiro que casa vence). Sem ele, todo `llm_call` sai com `provider: null`. Só muda log
 * e contagem: os tetos de `[budget].max_subscription_calls` seguem desligados por padrão.
 * Um `[quota]` explícito, mesmo vazio, vale como escrito.
 */
export const DEFAULT_QUOTA: Readonly<Record<string, string>> = Object.freeze({
  "gpt-*": "codex",
  "claude-*": "claude",
  "gemini-*": "gemini",
});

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
    /** Sistema dentro da 1ª mensagem de usuário nos pedidos a Claude; `"auto"` = endpoint local padrão. */
    systemInFirstMessage: SystemPlacement;
    /**
     * ADR-0046 (emenda 2026-10-22): comando que sobe o endpoint quando `base_url` não responde;
     * o hx o roda em segundo plano, pelo shell da plataforma, antes do run e do doctor.
     */
    startCmd?: string;
  };
  /** `[prices]`: modelo → preço (USD por 1M tokens); vence o cache e o catálogo embutido. */
  prices: Record<string, ModelPrice>;
  /** ADR-0048: `[prices.aliases]` — id do proxy → chave do catálogo de `pricing.json`. */
  priceAliases: Record<string, string>;
  /** ADR-0048: `$HX_HOME/pricing.json` (`hx prices update`); `null` = ausente ou inválido. */
  pricingCache: PricingCache | null;
  quota: Record<string, string>;
  /**
   * ADR-0030: `[model_families]` — glob no id do modelo → família (ordem do arquivo). Vence a
   * família derivada do prefixo (`claude-*` anthropic, `gpt-*` openai, `gemini-*` google…).
   */
  modelFamilies: Record<string, string>;
  /** ADR-0042: `[model_effort]` — glob no id do modelo → `reasoning_effort` (ordem do arquivo). */
  modelEffort: Record<string, string>;
  /**
   * ADR-0030 (emenda 2026-10-09): `[models] family_guard`. `strict` = juiz sem modelo de outra
   * família falha fechado; `prefer` (padrão) = esgotada a outra família, usa um modelo diferente
   * da família do implementador e marca o run (`model_family_degraded`, `familyDegraded`);
   * `model` (emenda 2026-10-14) = a cadeia na ordem, sem os modelos do implementador, e o juiz da
   * família dele marcado do mesmo jeito.
   */
  familyGuard: FamilyGuardMode;
  /**
   * ADR-0043: `[models] panel_reviewer` — cadeia do segundo juiz (outra família) quando a revisão
   * roda degradada; `[]` desliga o painel. Padrão `["gemini-3-flash"]`.
   */
  panelReviewer: string[];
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
  /**
   * SPEC-0017 D2: `[[lsp.servers]]` — language servers das ferramentas `lsp_*` (só leitura,
   * fora do jail). Ausente quando o config não declara nenhum: o recurso fica desligado.
   */
  lsp: { servers?: LspServerConfig[] };
  budgetAgentic: Budget;
  /**
   * ADR-0034: `[agentic]` — fase de conclusão do `--agentic`. `completion_judge` (padrão: ligado
   * quando existe o perfil `completion-judge`) roda o juiz antes de um run terminar `completed`;
   * `completion_followups` (padrão 1) é quantas vezes o `missing` volta ao gerente.
   */
  agentic: { completionJudge: boolean; completionFollowups: number };
  /**
   * SPEC-0013 Q52: `[git] user_name/user_email` — identidade do `commit` do `--agentic` quando o
   * `git config` do projeto no host não a tem (fallback final: `hx <hx@localhost>`).
   */
  git?: { name?: string; email?: string };
  compaction: CompactionConfig;
  /** SPEC-0013 Q48: tetos de memória/CPU e admissão dos comandos pesados. */
  resources: ResourcesConfig;
  /** ADR-0032: `[workflow]` — passos opcionais do `implement` (todos desligados por padrão). */
  workflow: WorkflowSteps;
  /**
   * ADR-0038: `[setup]` — instalação das dependências que o harness roda, com rede, antes dos
   * portões e de novo quando um manifesto muda. Ausente ou sem comandos = nenhum setup.
   */
  setup?: SetupConfig;
  /** ADR-0044: `[integrate]` — integração determinística do run aprovado (desligada por padrão). */
  integrate: IntegrateConfig;
  /**
   * `[naming] model` — título curto do run por um modelo (uma chamada curta, sem ferramentas, em
   * paralelo à 1ª fase). O `hx init` e o `hx setup` o gravam com o modelo principal; ausente ou
   * `enabled = false` = só o nome derivado da tarefa, sem custo nem chamada extra.
   */
  naming: { model?: string };
}

/**
 * `[prices]`: cada `modelo = { input, output, ... }` (USD por 1M tokens) e a subtabela
 * `[prices.aliases]` (id do proxy → chave do catálogo, ADR-0048), que não é um modelo.
 */
function pricesFromToml(raw: Record<string, unknown> | undefined): {
  prices: Record<string, ModelPrice>;
  priceAliases: Record<string, string>;
} {
  const { aliases, ...models } = raw ?? {};
  return {
    prices: models as Record<string, ModelPrice>,
    priceAliases: stringMap(aliases, "[prices.aliases]"),
  };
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
    system_in_first_message?: unknown;
    start_cmd?: unknown;
  };
  prices?: Record<string, unknown>;
  quota?: Record<string, string>;
  model_families?: unknown;
  model_effort?: unknown;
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
  workflow?: unknown;
  setup?: unknown;
  integrate?: unknown;
  skills?: { strict_eager?: boolean };
  mcp?: {
    max_session_usd?: number;
    max_session_tokens?: number;
    max_workflow_calls?: number;
    servers?: unknown;
  };
  lsp?: { servers?: unknown };
  budget_agentic?: Record<string, unknown>;
  agentic?: { completion_judge?: boolean; completion_followups?: number };
  git?: { user_name?: string; user_email?: string };
  resources?: Record<string, unknown>;
  naming?: { model?: unknown; enabled?: unknown };
  context?: {
    enabled?: boolean;
    threshold_tokens?: number;
    keep_last_turns?: number;
    summarizer_model?: string;
    exploration_nudge_after?: number;
    exploration_stop_after?: number;
    exploration_nudge?: string;
  };
}

/** Inteiro ≥ 0 do TOML; ausente ou inválido → `fallback`. */
function nonNegativeInt(v: unknown, fallback: number): number {
  const n = Number(v ?? fallback);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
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
 * `src/config/builtin-floor.ts`: sempre presente, no código-fonte é o `.ai/` do checkout) e o pacote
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
  const budget = budgetFromToml(raw.budget ?? {}, { ...DEFAULT_TIME_LIMITS });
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
    budget,
    llm: {
      baseUrl: raw.llm?.base_url ?? DEFAULT_BASE_URL,
      apiKeyEnv: raw.llm?.api_key_env ?? DEFAULT_API_KEY_ENV,
      timeoutS: raw.llm?.timeout_s ?? 300,
      authHeader: authHeaderName(raw.llm?.auth_header),
      extraHeaders: stringMap(raw.llm?.extra_headers, "[llm].extra_headers"),
      maxImageBytes: raw.llm?.max_image_bytes ?? DEFAULT_MAX_IMAGE_BYTES,
      systemInFirstMessage: systemPlacement(raw.llm?.system_in_first_message),
      ...startCommand(raw.llm?.start_cmd),
    },
    ...pricesFromToml(raw.prices),
    pricingCache: readPricingCache(pricingPath(home)),
    quota: raw.quota ?? { ...DEFAULT_QUOTA },
    modelFamilies: stringMap(raw.model_families, "[model_families]"),
    modelEffort: modelEffortFromToml(raw.model_effort),
    familyGuard: modelsCfg.familyGuard,
    panelReviewer: modelsCfg.panelReviewer,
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
    lsp: lspServersFromToml(raw.lsp?.servers),
    budgetAgentic: budgetFromToml(raw.budget_agentic ?? {}, { ...DEFAULT_BUDGET_AGENTIC }),
    agentic: {
      completionJudge: raw.agentic?.completion_judge !== false,
      completionFollowups: nonNegativeInt(raw.agentic?.completion_followups, 1),
    },
    git: {
      ...(raw.git?.user_name ? { name: raw.git.user_name } : {}),
      ...(raw.git?.user_email ? { email: raw.git.user_email } : {}),
    },
    compaction: compactionFromToml((raw.context ?? {}) as Record<string, unknown>),
    resources: resourcesFromToml(raw.resources ?? {}),
    workflow: workflowStepsFromToml(raw.workflow, budget.maxCorrectionLoops),
    setup: setupFromToml(raw.setup),
    integrate: integrateFromToml(raw.integrate),
    naming:
      raw.naming?.enabled === false
        ? {}
        : typeof raw.naming?.model === "string" && raw.naming.model.trim()
          ? { model: raw.naming.model.trim() }
          : {},
  };
}
