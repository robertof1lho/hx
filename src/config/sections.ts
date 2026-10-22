// Parsers das seções da config que validam e falham fechado: orçamento, compactação,
// servidores MCP e LSP, modo de permissão, `on_edit`, hooks declarativos e cabeçalho de auth do LLM.
import {
  DEFAULT_HOOK_TIMEOUT_S,
  type DeclarativeHook,
  HOOK_EVENTS,
  type HookEvent,
} from "../hooks/declarative.ts";
import { type Budget, defaultBudget } from "../kernel/budget.ts";
import {
  type CompactionConfig,
  DEFAULT_COMPACTION,
  EXPLORATION_NUDGE_MODES,
  type ExplorationNudgeMode,
} from "../kernel/compaction.ts";
import { REASONING_EFFORTS } from "../kernel/llm.ts";
import type { SystemPlacement } from "../kernel/prompt-cache.ts";
import type { LspServerConfig } from "../lsp/client.ts";
import type { McpServerConfig } from "../mcp/client.ts";
import { PERMISSION_MODES, type PermissionMode } from "../permissions/mode.ts";
import { STACK_IDS, STACK_PRESETS, type StackId, parseStackId } from "./stack-presets.ts";
import { isPlainObject, snakeToCamel, stringMap } from "./toml.ts";

const BUDGET_KEYS: (keyof Budget)[] = [
  "maxUsd",
  "maxTokens",
  "maxLlmCalls",
  "maxWallSeconds",
  "maxIdleSeconds",
  "maxToolCalls",
  "maxCorrectionLoops",
  "maxModelEscalations",
  "maxReviewRounds",
  "maxSubagentDepth",
  "maxSubscriptionCalls",
  "warnUsd",
  "warnTokens",
];

/** SPEC-0015 M1: nome do servidor entra no nome da ferramenta (`mcp__<nome>__x`). */
const MCP_SERVER_NAME = /^[A-Za-z0-9-]{1,32}$/;
const DEFAULT_MCP_SERVER_TIMEOUT_S = 30;

/**
 * SPEC-0015 M1: `[[mcp.servers]]` com `name` e exatamente um de `command` (stdio, com `args` e
 * `env`) ou `url` (HTTP); `timeout_s` opcional. Entrada inválida falha fechada (erro de config).
 */
export function mcpServersFromToml(raw: unknown): { servers?: McpServerConfig[] } {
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

const LSP_SERVER_NAME = /^[A-Za-z0-9-]{1,32}$/;
const DEFAULT_LSP_SERVER_TIMEOUT_S = 30;
const DEFAULT_LSP_READY_TIMEOUT_S = 30;

/**
 * SPEC-0017 D2/C8: `[[lsp.servers]]` com `name`, `command` (stdio), `args`, `env`, `languages`
 * (extensões `.ts` ou `languageId`, não vazia), `root_uri` e `timeout_s` opcionais. Um servidor
 * por extensão (§7). §9: `initialization_options` (tabela, vai literal no `initialize`) e
 * `ready_timeout_s` (teto da espera pelo fim do carregamento do projeto). Entrada inválida falha
 * fechada citando o campo.
 */
export function lspServersFromToml(raw: unknown): { servers?: LspServerConfig[] } {
  if (raw === undefined) return {};
  if (!Array.isArray(raw)) throw new Error("[[lsp.servers]]: esperado uma lista de tabelas");
  const seen = new Set<string>();
  const owner = new Map<string, string>();
  const servers = raw.map((entry, i): LspServerConfig => {
    const where = `[[lsp.servers]] #${i + 1}`;
    if (!isPlainObject(entry)) throw new Error(`${where}: esperado uma tabela`);
    const name = entry.name;
    if (typeof name !== "string" || !LSP_SERVER_NAME.test(name)) {
      throw new Error(`${where}: name obrigatório (letras, dígitos e '-', até 32)`);
    }
    if (seen.has(name)) throw new Error(`${where}: name '${name}' repetido`);
    seen.add(name);
    const at = `${where} '${name}'`;
    const command = typeof entry.command === "string" ? entry.command.trim() : "";
    if (!command) throw new Error(`${at}: command obrigatório (o executável do language server)`);
    if (entry.args !== undefined && !Array.isArray(entry.args)) {
      throw new Error(`${at}: args precisa ser uma lista`);
    }
    const langs = entry.languages;
    if (
      !Array.isArray(langs) ||
      langs.length === 0 ||
      !langs.every((l) => typeof l === "string" && l.trim() !== "")
    ) {
      throw new Error(
        `${at}: languages precisa ser uma lista não vazia de extensões ou languageId (ex.: [".ts", ".tsx"])`,
      );
    }
    const languages = [
      ...new Set(
        (langs as string[]).map((l) =>
          l.trim().startsWith(".") ? l.trim().toLowerCase() : l.trim(),
        ),
      ),
    ];
    for (const lang of languages) {
      const other = owner.get(lang);
      if (other) throw new Error(`${at}: languages '${lang}' já coberta pelo servidor '${other}'`);
      owner.set(lang, name);
    }
    if (entry.root_uri !== undefined && (typeof entry.root_uri !== "string" || !entry.root_uri)) {
      throw new Error(`${at}: root_uri precisa ser um caminho ou URI file:// não vazio`);
    }
    const timeout = entry.timeout_s ?? DEFAULT_LSP_SERVER_TIMEOUT_S;
    if (typeof timeout !== "number" || !(timeout > 0)) {
      throw new Error(`${at}: timeout_s precisa ser um número positivo`);
    }
    const ready = entry.ready_timeout_s ?? DEFAULT_LSP_READY_TIMEOUT_S;
    if (typeof ready !== "number" || !(ready > 0)) {
      throw new Error(`${at}: ready_timeout_s precisa ser um número positivo`);
    }
    const init = entry.initialization_options;
    if (init !== undefined && !isPlainObject(init)) {
      throw new Error(
        `${at}: initialization_options precisa ser uma tabela (ex.: { tsserver = { useSyntaxServer = "never" } })`,
      );
    }
    return {
      name,
      command,
      args: ((entry.args as unknown[] | undefined) ?? []).map(String),
      env: stringMap(entry.env, `${at}.env`),
      ...(typeof entry.root_uri === "string" ? { rootUri: entry.root_uri } : {}),
      languages,
      timeoutS: timeout,
      readyTimeoutS: ready,
      ...(init !== undefined ? { initializationOptions: init } : {}),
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

export function budgetFromToml(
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
  "explorationNudge",
];

export function compactionFromToml(table: Record<string, unknown>): CompactionConfig {
  const camel = snakeToCamel(table);
  const out: CompactionConfig = { ...DEFAULT_COMPACTION };
  for (const key of COMPACTION_KEYS) {
    if (key in camel) (out as unknown as Record<string, unknown>)[key] = camel[key];
  }
  const mode: unknown = out.explorationNudge;
  if (!EXPLORATION_NUDGE_MODES.includes(mode as ExplorationNudgeMode)) {
    throw new Error(
      `[context].exploration_nudge ${JSON.stringify(mode)}: esperado ${EXPLORATION_NUDGE_MODES.map((m) => `"${m}"`).join(" ou ")}`,
    );
  }
  return out;
}

/**
 * SPEC-0014 G5: `[llm].auth_header` — `"bearer"` (padrão) ou o nome de um cabeçalho HTTP que
 * leva a chave crua (`"x-api-key"`, `"api-key"`).
 */
export function authHeaderName(raw: unknown): string {
  if (raw === undefined) return "bearer";
  if (typeof raw !== "string" || !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(raw)) {
    throw new Error(
      `[llm].auth_header ${JSON.stringify(raw)}: esperado "bearer" ou o nome de um cabeçalho (ex.: "x-api-key")`,
    );
  }
  return raw.toLowerCase();
}

/**
 * ADR-0046 (emenda 2026-10-22): `[llm].start_cmd` — o comando (texto, pelo shell da plataforma)
 * que sobe o endpoint quando `base_url` não responde. Ausente = nenhum; vazio ou outro tipo falha.
 */
export function startCommand(raw: unknown): { startCmd?: string } {
  if (raw === undefined) return {};
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error(
      `[llm].start_cmd ${JSON.stringify(raw)}: esperado o comando (texto) que sobe o endpoint, ex.: "cli-proxy-api -config config.yaml"`,
    );
  }
  return { startCmd: raw.trim() };
}

/**
 * `[llm].system_in_first_message`: `"auto"` (padrão: só no endpoint local padrão), `true` ou
 * `false`. Outro valor falha ao carregar.
 */
export function systemPlacement(raw: unknown): SystemPlacement {
  if (raw === undefined || raw === "auto") return "auto";
  if (typeof raw === "boolean") return raw;
  throw new Error(
    `[llm].system_in_first_message ${JSON.stringify(raw)}: esperado "auto", true ou false`,
  );
}

/**
 * ADR-0042: `[model_effort]` — glob no id do modelo → `reasoning_effort`. Valor fora da lista
 * falha ao carregar: um esforço errado mudaria custo e comportamento sem aviso.
 */
export function modelEffortFromToml(raw: unknown): Record<string, string> {
  const map = stringMap(raw, "[model_effort]");
  for (const [model, effort] of Object.entries(map)) {
    if (!(REASONING_EFFORTS as readonly string[]).includes(effort)) {
      throw new Error(
        `[model_effort] '${model}' = ${JSON.stringify(effort)}: esperado ${REASONING_EFFORTS.join("|")}`,
      );
    }
  }
  return map;
}

// ---------- ADR-0032: passos opcionais do workflow `implement` ----------

/** Passes de revisão extra (perfil próprio, JSON com `verdict`), ao lado do `reviewer`. */
export const REVIEW_PASSES = ["security", "silent-failure"] as const;
export type ReviewPass = (typeof REVIEW_PASSES)[number];
/** Passe → perfil em `.ai/agents/`. */
export const REVIEW_PASS_PROFILE: Record<ReviewPass, string> = {
  security: "security-reviewer",
  "silent-failure": "silent-failure-hunter",
};

/** Onde o REPRODUCE pode escrever (globs relativos à raiz) quando `test_paths` não vem. */
export const DEFAULT_TEST_PATHS = [
  "test/**",
  "tests/**",
  "__tests__/**",
  "**/*.test.*",
  "**/*.spec.*",
  "**/*_test.*",
  "**/test_*.py",
];

export interface WorkflowSteps {
  /** O CORRECT de número N consulta o `oracle` antes; 0 = desligado. */
  oracleAfterCorrections: number;
  /** Fase REPRODUCE (`test-engineer`) antes do IMPLEMENT. */
  reproduce: boolean;
  /** Fase SIMPLIFY (`simplifier`) entre um VALIDATE verde e o REVIEW. */
  simplify: boolean;
  /** Passes candidatos; cada um só roda quando a regra do diff o seleciona. */
  reviewPasses: ReviewPass[];
  /** Globs em que o REPRODUCE escreve. */
  testPaths: string[];
}

const WORKFLOW_KEYS = [
  "oracle_after_corrections",
  "reproduce",
  "simplify",
  "review_passes",
  "test_paths",
];

/**
 * ADR-0032: `[workflow]` — todo passo desligado por padrão; chave desconhecida ou valor fora do
 * tipo falha fechado (um erro de digitação não liga nem desliga um passo calado).
 * `oracle_after_corrections` acima de `max_correction_loops` nunca dispararia: recusado.
 */
export function workflowStepsFromToml(raw: unknown, maxCorrectionLoops: number): WorkflowSteps {
  const out: WorkflowSteps = {
    oracleAfterCorrections: 0,
    reproduce: false,
    simplify: false,
    reviewPasses: [],
    testPaths: [...DEFAULT_TEST_PATHS],
  };
  if (raw === undefined) return out;
  if (!isPlainObject(raw)) throw new Error("[workflow]: esperado uma tabela");
  for (const key of Object.keys(raw)) {
    if (!WORKFLOW_KEYS.includes(key))
      throw new Error(`[workflow].${key}: chave desconhecida (use ${WORKFLOW_KEYS.join(", ")})`);
  }
  const n = raw.oracle_after_corrections;
  if (n !== undefined) {
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0)
      throw new Error(
        `[workflow].oracle_after_corrections ${JSON.stringify(n)}: esperado inteiro ≥ 0 (0 desliga)`,
      );
    if (n > maxCorrectionLoops)
      throw new Error(
        `[workflow].oracle_after_corrections = ${n} nunca dispara: o CORRECT para em [budget].max_correction_loops = ${maxCorrectionLoops}`,
      );
    out.oracleAfterCorrections = n;
  }
  for (const key of ["reproduce", "simplify"] as const) {
    const v = raw[key];
    if (v === undefined) continue;
    if (typeof v !== "boolean")
      throw new Error(`[workflow].${key} ${JSON.stringify(v)}: esperado true ou false`);
    out[key] = v;
  }
  const passes = raw.review_passes;
  if (passes !== undefined) {
    const known: readonly string[] = REVIEW_PASSES;
    if (
      !Array.isArray(passes) ||
      !passes.every((p) => typeof p === "string" && known.includes(p)) ||
      new Set(passes).size !== passes.length
    )
      throw new Error(
        `[workflow].review_passes ${JSON.stringify(passes)}: esperado lista sem repetição de ${REVIEW_PASSES.map((p) => `"${p}"`).join(", ")}`,
      );
    out.reviewPasses = passes as ReviewPass[];
  }
  const paths = raw.test_paths;
  if (paths !== undefined) {
    if (
      !Array.isArray(paths) ||
      paths.length === 0 ||
      !paths.every(
        (p) => typeof p === "string" && p.trim() !== "" && !p.startsWith("/") && !p.includes(".."),
      )
    )
      throw new Error(
        `[workflow].test_paths ${JSON.stringify(paths)}: esperado lista não vazia de globs relativos à raiz (ex.: ["test/**"])`,
      );
    out.testPaths = paths as string[];
  }
  return out;
}

// ---------- ADR-0038: instalação das dependências pelo harness ----------

/** `[setup]`: o que o harness roda, com rede, antes dos portões (nunca o modelo). */
export interface SetupConfig {
  /** Pilha declarada (`stack = "python-uv"`); preenche `commands` e `manifests` que faltarem. */
  stack?: StackId;
  /** Comandos de instalação, em ordem; vazio = sem setup. */
  commands: string[];
  /** Arquivos cujo conteúdo, ao mudar, faz o setup rodar de novo. */
  manifests: string[];
  /** Teto de cada comando (baixar dependências demora mais que um portão). */
  timeoutS: number;
}

export const DEFAULT_SETUP_TIMEOUT_S = 900;
const SETUP_KEYS = ["stack", "commands", "manifests", "timeout_s"];

function stringList(v: unknown, where: string): string[] {
  if (Array.isArray(v) && v.every((c) => typeof c === "string" && c.trim() !== ""))
    return (v as string[]).map((c) => c.trim());
  throw new Error(`${where} ${JSON.stringify(v)}: esperado lista de textos não vazios`);
}

/**
 * ADR-0038: `[setup]` — `stack` (um de STACK_IDS), `commands`, `manifests` e `timeout_s`. Sem a
 * tabela, nenhum setup. Com `stack`, os comandos e manifestos do preset valem para o que não foi
 * declarado. Chave desconhecida ou valor fora do tipo falha fechado.
 */
export function setupFromToml(raw: unknown): SetupConfig {
  const out: SetupConfig = { commands: [], manifests: [], timeoutS: DEFAULT_SETUP_TIMEOUT_S };
  if (raw === undefined) return out;
  if (!isPlainObject(raw)) throw new Error("[setup]: esperado uma tabela");
  for (const key of Object.keys(raw)) {
    if (!SETUP_KEYS.includes(key))
      throw new Error(`[setup].${key}: chave desconhecida (use ${SETUP_KEYS.join(", ")})`);
  }
  if (raw.stack !== undefined) {
    const stack = parseStackId(raw.stack);
    if (!stack)
      throw new Error(
        `[setup].stack ${JSON.stringify(raw.stack)}: pilha desconhecida (use ${STACK_IDS.map((s) => `"${s}"`).join(", ")})`,
      );
    out.stack = stack;
    out.commands = [...STACK_PRESETS[stack].setup];
    out.manifests = [...STACK_PRESETS[stack].manifests];
  }
  if (raw.commands !== undefined) out.commands = stringList(raw.commands, "[setup].commands");
  if (raw.manifests !== undefined) {
    const m = stringList(raw.manifests, "[setup].manifests");
    if (m.some((p) => p.startsWith("/") || p.split("/").includes("..")))
      throw new Error(
        `[setup].manifests ${JSON.stringify(m)}: caminhos relativos à raiz, sem '..'`,
      );
    out.manifests = m;
  }
  const t = raw.timeout_s;
  if (t !== undefined) {
    if (typeof t !== "number" || !(t > 0))
      throw new Error(`[setup].timeout_s ${JSON.stringify(t)}: esperado número positivo`);
    out.timeoutS = t;
  }
  return out;
}

/**
 * ADR-0044: `[integrate]` — integração determinística de um run aprovado no `target`. Desligada
 * por padrão (C5); `hx run --integrate` liga para um run. `require_review` existe só para ser
 * explícito: `false` é recusado (C11: nada chega ao `target` sem a aprovação dos juízes).
 */
export interface IntegrateConfig {
  enabled: boolean;
  /** Branch que recebe o merge `--no-ff` e o push (padrão `main`). */
  target: string;
  /** Remoto do fetch e do push (padrão `origin`). */
  remote: string;
  /** Depois do push: remove o worktree e a branch do run e varre os worktrees já integrados. */
  cleanup: boolean;
  requireReview: true;
  /**
   * Como o run aprovado chega ao `target` (emenda 2026-10-21): `push` = merge `--no-ff` e push
   * do alvo pelo hx (padrão, o comportamento original); `pr` = push da branch do run e um PR
   * aberto pelo `gh` para o `target`.
   */
  delivery: IntegrateDelivery;
  /** Só com `delivery = "pr"`: o PR sai como rascunho. Padrão false. */
  draft: boolean;
}

export type IntegrateDelivery = "push" | "pr";
const DELIVERIES: readonly IntegrateDelivery[] = ["push", "pr"];

export const DEFAULT_INTEGRATE: IntegrateConfig = {
  enabled: false,
  target: "main",
  remote: "origin",
  cleanup: true,
  requireReview: true,
  delivery: "push",
  draft: false,
};

const INTEGRATE_KEYS = [
  "enabled",
  "target",
  "remote",
  "cleanup",
  "require_review",
  "delivery",
  "draft",
];
/** Nome de branch/remoto: sem espaço, sem `..`, sem começar por `-` (viraria flag do git). */
const REF_NAME = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]+$/;

/** ADR-0044: `[integrate]`. Chave desconhecida, tipo errado ou `require_review = false` falham. */
export function integrateFromToml(raw: unknown): IntegrateConfig {
  const out: IntegrateConfig = { ...DEFAULT_INTEGRATE };
  if (raw === undefined) return out;
  if (!isPlainObject(raw)) throw new Error("[integrate]: esperado uma tabela");
  for (const key of Object.keys(raw)) {
    if (!INTEGRATE_KEYS.includes(key))
      throw new Error(`[integrate].${key}: chave desconhecida (use ${INTEGRATE_KEYS.join(", ")})`);
  }
  for (const key of ["enabled", "cleanup", "require_review", "draft"] as const) {
    const v = raw[key];
    if (v !== undefined && typeof v !== "boolean")
      throw new Error(`[integrate].${key} ${JSON.stringify(v)}: esperado true ou false`);
  }
  if (raw.require_review === false)
    throw new Error(
      "[integrate].require_review = false não é permitido: a integração exige revisão aprovada (remova a chave)",
    );
  for (const key of ["target", "remote"] as const) {
    const v = raw[key];
    if (v === undefined) continue;
    if (typeof v !== "string" || !REF_NAME.test(v))
      throw new Error(`[integrate].${key} ${JSON.stringify(v)}: esperado um nome de branch/remoto`);
    out[key] = v;
  }
  if (raw.delivery !== undefined) {
    if (!DELIVERIES.includes(raw.delivery as IntegrateDelivery))
      throw new Error(
        `[integrate].delivery ${JSON.stringify(raw.delivery)}: esperado "push" ou "pr"`,
      );
    out.delivery = raw.delivery as IntegrateDelivery;
  }
  out.enabled = raw.enabled === true;
  out.cleanup = raw.cleanup !== false;
  out.draft = raw.draft === true;
  return out;
}
