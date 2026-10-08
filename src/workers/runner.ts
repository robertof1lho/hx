import { readFileSync } from "node:fs";
import type { EventLog, EventSubscriber } from "../kernel/events.ts";
import type { AgentResult } from "../kernel/loop.ts";
import { redactForEvent } from "../kernel/redact.ts";
import type { Runner } from "../kernel/runners.ts";
import type { LspHub } from "../lsp/client.ts";
import {
  JAIL_UNAVAILABLE,
  type JailCapabilities,
  JailOperations,
  type NetworkDenial,
  jailAvailable,
  parseNetworkAllowlist,
} from "../operations/jail.ts";
import { LocalOperations, type Operations } from "../operations/local.ts";
import { sweepOrphanWorktrees } from "../operations/worktree.ts";
import { type Skill, scopeCatalog } from "../skills/loader.ts";
import type { AgentProfile } from "../subagents/profiles.ts";
import { runStructured } from "../subagents/structured.ts";
import { Sandbox, fsTools } from "../tools/fs.ts";
import { lspTools } from "../tools/lsp.ts";
import { type Tool, ToolRegistry } from "../tools/registry.ts";
import { shellTools } from "../tools/shell.ts";
import { type WebOptions, webTools } from "../tools/web.ts";
import {
  type EffectiveWorkerCapabilities,
  type WorkerGrant,
  resolveWorkerCapabilities,
} from "./capabilities.ts";
import { UNSANDBOXED_WORKERS, loadWorkerPolicies, unsandboxedShellEnabled } from "./config.ts";
import { WorkerFileOps, scopedSearchTools } from "./scoped-fs.ts";
import { wikiIngestTool } from "./wiki-tools.ts";

/**
 * Falha de preparação do worker, ANTES de qualquer modelo: `failureClass` diz de quem é o
 * conserto (`env`: instalar/ligar algo na máquina; `config`: corrigir a política/backend).
 * O runner de workflows grava essa classe no report.json.
 */
export class WorkerSetupError extends Error {
  readonly failureClass: "env" | "config";
  constructor(failureClass: "env" | "config", message: string) {
    super(message);
    this.name = "WorkerSetupError";
    this.failureClass = failureClass;
  }
}

export type WorkerRequest =
  | { kind: "context.read_file"; path: string; reason: string }
  | { kind: "context.search"; query: string; reason: string }
  | { kind: "capability.path"; access: "read" | "write"; path: string; reason: string }
  | { kind: "capability.command"; command: string; reason: string }
  | { kind: "capability.network"; target: string; reason: string };

export type OrchestratorResponse =
  | { status: "provided"; content: string; truncated: boolean }
  | { status: "granted"; grant: Record<string, unknown> }
  | { status: "denied"; reason: string }
  | { status: "delegated"; workerId: string };

export interface WorkerRunOptions {
  task: string;
  grant?: WorkerGrant;
  /** Modelo do worker (ex.: escalada do CORRECT do curador); default: o do perfil de agente. */
  model?: string;
}

export interface WorkerSandboxCapabilities extends JailCapabilities {
  network: string[];
}

export interface WorkerRunnerDeps {
  root: string;
  ops: Operations;
  log: EventLog;
  profiles: Record<string, AgentProfile>;
  skills: Record<string, Skill>;
  skillsTools: Tool[];
  /** SPEC-0017: servidores LSP do run; `lsp_*` do worker lê só dentro do escopo dele. */
  lsp?: LspHub;
  runnerFor(profile: AgentProfile): Runner;
  extraContext: string;
  /** Comandos dos portões do projeto: teto de comandos dos workers com shell (ADR-0028). */
  gateCommands?: string[];
  /** `<run_context>` do worker (.ai/PROMPTING.md), montado com a capacidade efetiva. */
  runContext?(profile: AgentProfile, capability: EffectiveWorkerCapabilities): string;
  /** NET: opções de `web_fetch`/`web_search` (porta do proxy; resolver/fetch nos testes). */
  web?: WebOptions;
  /** Backoff entre tentativas (ms); limitado a 5s. Default 1000. */
  retryDelayMs?: number;
  /** Constrói o backend isolado do worker; default `workerOperations` (ai-jail). */
  sandboxFor?(
    ops: Operations,
    capability: WorkerSandboxCapabilities,
    hooks?: WorkerSandboxHooks,
  ): Operations;
}

export interface WorkerSandboxHooks {
  /** Conexão de rede negada pelo gateway de allowlist (Q38) — vira `network_denied`. */
  onNetworkDenied?(denial: NetworkDenial): void;
}

const MAX_CONTEXT = 40_000;

/**
 * Backend do SHELL e das ESCRITAS do worker (F31): `ai-jail` por caminho derivado da
 * capacidade efetiva (ver `operations/jail.ts`: só `readPaths` ro, só `writePaths` rw, segredos
 * mascarados). Backend local vira jail no mesmo root; container/SSH não têm jail aplicável e
 * falham fechado. Rede (Q38): o jail segue `--no-network`; `network` só admite hostnames
 * exatos, atendidos por um gateway SOCKS5 no host. Entrada inválida ou `loopback:<porta>`
 * falha fechado. A leitura de arquivo do worker NÃO passa por aqui: roda no processo do hx
 * (`scoped-fs.ts`).
 */
export function workerOperations(
  ops: Operations,
  capability: WorkerSandboxCapabilities,
  hooks: WorkerSandboxHooks = {},
): Operations {
  const jailCaps: JailCapabilities = {
    readPaths: capability.readPaths,
    writePaths: capability.writePaths,
    mounts: capability.mounts,
    envAllowlist: capability.envAllowlist,
    network: parseNetworkAllowlist(capability.network),
    ...(capability.git ? { git: true } : {}),
  };
  const net = { onDenied: hooks.onNetworkDenied };
  if (ops instanceof JailOperations) return ops.forWorker(jailCaps, net);
  if (ops instanceof LocalOperations) return new JailOperations(ops.root).forWorker(jailCaps, net);
  throw new Error("backend de operations sem sandbox ai-jail aplicável para workers");
}

/**
 * SPEC-0014 D7/D10: preparo da partida do run, chamado UMA vez pelo orquestrador.
 * - R6: com `[workers] unsandboxed_shell = true`, acrescenta `unsandboxed_workers` aos avisos
 *   do run (que o report grava, como `unsandboxed_run`) e emite o evento. Valor inválido não
 *   marca nada aqui: `loadWorkerPolicies` recusa o run (falha fechada).
 * - R7: dispara a limpeza dos worktrees de filho órfãos (`sweepOrphanWorktrees`) sem segurar
 *   a partida; só os de runs mortos saem, e a remoção vira `worktree_swept`.
 */
export function prepareRunStart(root: string, log: EventLog, warnings: string[]): void {
  try {
    if (unsandboxedShellEnabled(root)) {
      if (!warnings.includes(UNSANDBOXED_WORKERS)) warnings.push(UNSANDBOXED_WORKERS);
      log.emit(UNSANDBOXED_WORKERS, { source: "[workers] unsandboxed_shell", scope: "run" });
    }
  } catch {
    // ver acima: a validação da política de workers decide
  }
  void sweepOrphanWorktrees(root).then((r) => {
    try {
      if (r.removed.length) {
        log.emit("worktree_swept", { removed: r.removed.length, pruned: r.pruned });
      }
    } catch {
      // run já encerrado (diretório removido): a limpeza já aconteceu, só o evento se perde
    }
  });
}

// Redação vive em src/kernel/redact.ts (Q09.5); reexportada por compatibilidade.
export { redactForEvent };

function scopedSkillTool(skills: Record<string, Skill>, allowed: string[]): Tool {
  return {
    name: "skill_open",
    description:
      "Load the full text of a skill granted to this worker. Use it when a task step matches a " +
      "skill's description; skills not granted to this worker are refused.",
    parameters: {
      type: "object",
      properties: { name: { type: "string", description: "Exact skill name." } },
      required: ["name"],
    },
    fn(args): string {
      const name = String(args.name ?? "");
      if (!allowed.includes(name)) return "BLOCKED: skill not granted to this worker.";
      const skill = skills[name];
      return skill
        ? `# SKILL: ${skill.name}\n\n${skill.body}`
        : `ERROR: skill '${name}' does not exist.`;
    },
  };
}

/**
 * `eager_skills` do perfil entram no prompt do worker (como `Orchestrator.withEagerSkills`
 * faz para os agentes em processo), mas só as que a capacidade efetiva concede: uma skill
 * fora de `skills` continua inalcançável, também pela via do perfil (SPEC-0013 Q44).
 */
function withEagerSkills(
  profile: AgentProfile,
  skills: Record<string, Skill>,
  granted: string[],
): string {
  const blocks: string[] = [];
  for (const name of profile.eagerSkills) {
    const skill = skills[name];
    if (skill && granted.includes(name)) {
      blocks.push(`<skill name="${skill.name}">\n${skill.body}\n</skill>`);
    }
  }
  return blocks.length ? `${profile.systemPrompt}\n\n${blocks.join("\n\n")}` : profile.systemPrompt;
}

function responseTool(workerId: string, profile: string, sandbox: Sandbox, log: EventLog): Tool {
  return {
    name: "request_orchestrator",
    description:
      "Send a typed request to the orchestrator when your own tools and scope cannot do it. " +
      "`context.read_file` returns the file content (truncated) if it is within your effective " +
      "capability; capability requests (`capability.path`, `capability.command`, " +
      "`capability.network`) are recorded and denied in this run, since widening scope needs a " +
      "worker restart. Returns a JSON `{status, ...}` response.",
    parameters: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          description:
            "One of context.read_file, context.search, capability.path, capability.command, capability.network.",
        },
        path: {
          type: "string",
          description: "File path, for context.read_file / capability.path.",
        },
        query: { type: "string", description: "Search query, for context.search." },
        access: { type: "string", description: "`read` or `write`, for capability.path." },
        command: { type: "string", description: "Command, for capability.command." },
        target: { type: "string", description: "Host or other target, for capability.network." },
        reason: { type: "string", description: "Why you need it; required." },
      },
      required: ["kind", "reason"],
    },
    fn(args): string {
      const kind = String(args.kind ?? "");
      const reason = String(args.reason ?? "");
      const requestKind = [
        "context.read_file",
        "context.search",
        "capability.path",
        "capability.command",
        "capability.network",
      ].includes(kind)
        ? kind
        : "invalid";
      const target = String(args.path ?? args.query ?? args.command ?? args.target ?? "");
      log.emit("worker_message_requested", {
        workerId,
        profile,
        phase: "worker",
        requestKind,
        target: redactForEvent(target),
        reason: redactForEvent(reason),
      });
      let response: OrchestratorResponse;
      if (kind === "context.read_file" && typeof args.path === "string" && reason) {
        try {
          // Prefere conteúdo limitado a ampliar o sandbox (F33).
          const text = readFileSync(sandbox.resolve(args.path), "utf8");
          const content = text.slice(0, MAX_CONTEXT);
          response = { status: "provided", content, truncated: content.length < text.length };
        } catch {
          response = {
            status: "denied",
            reason: "file outside your effective capability, or unavailable",
          };
        }
      } else if (requestKind === "invalid" || !reason) {
        response = {
          status: "denied",
          reason:
            "invalid request: kind must be one of the listed kinds and reason must be non-empty",
        };
      } else {
        response = {
          status: "denied",
          reason:
            "widening capability needs the orchestrator to restart this worker with a larger grant; finish with what you have and report what is missing",
        };
      }
      // O conteúdo fornecido nunca vai para o evento — só o status.
      log.emit("orchestrator_message_responded", {
        workerId,
        profile,
        phase: "worker",
        status: response.status,
        responseKind: requestKind,
        reason: redactForEvent(reason),
      });
      if (response.status === "denied")
        log.emit("worker_capability_denied", {
          workerId,
          profile,
          phase: "worker",
          requestKind,
          policyReason: response.reason,
        });
      return JSON.stringify(response);
    },
  };
}

function isTransientError(error: unknown): boolean {
  if (error instanceof Error) {
    const msg = error.message.toLowerCase();
    return (
      msg.includes("timeout") ||
      msg.includes("econnreset") ||
      msg.includes("etimedout") ||
      msg.includes("econnrefused") ||
      msg.includes("temporary failure") ||
      msg.includes("service unavailable") ||
      msg.includes("rate limit")
    );
  }
  return false;
}

// Traduz os `llm_call` do loop do agente deste worker em `worker_iteration` (F34).
function iterationRelay(log: EventLog, agent: string, workerId: string): EventSubscriber {
  return (rec) => {
    if (rec.kind !== "llm_call" || rec.agent !== agent) return;
    log.emit("worker_iteration", {
      workerId,
      profile: agent,
      phase: "worker",
      iteration: rec.iteration,
      usage: { inTokens: rec.inTokens, outTokens: rec.outTokens, usd: rec.usd },
    });
  };
}

export async function runWorker(
  name: string,
  options: WorkerRunOptions,
  deps: WorkerRunnerDeps,
): Promise<AgentResult> {
  const policies = await loadWorkerPolicies(deps.root);
  const policy = policies[name];
  if (!policy) throw new Error(`worker '${name}' não encontrado na política do projeto`);
  const capability = resolveWorkerCapabilities(policy, options.grant, {
    gateCommands: deps.gateCommands ?? [],
  });
  const workerId = crypto.randomUUID();
  const profileBase =
    deps.profiles[policy.agent ?? name] ?? deps.profiles[policy.base] ?? deps.profiles.main;
  if (!profileBase) throw new Error(`perfil de agente ausente para worker '${name}'`);
  // Só o loop do hx usa o ToolRegistry/jail do worker; claude_agent/claude_api trariam
  // ferramentas próprias fora do sandbox efetivo (F31) — falha fechado.
  if (profileBase.runtime !== "model") {
    throw new Error(
      `runtime '${profileBase.runtime}' não suportado para worker '${name}': sem sandbox efetivo`,
    );
  }
  const profile = {
    ...profileBase,
    name,
    model: options.model ?? profileBase.model,
    maxIterations: capability.maxIterations,
    systemPrompt: withEagerSkills(profileBase, deps.skills, capability.skills),
  };

  // F31: pré-condição de jail, ANTES de qualquer modelo e com mensagem acionável — não como
  // ferramenta que falha no meio do loop e deixa o fluxo parar com "sem_spec"/sem progresso.
  // `sandboxFor` injetado (teste/integração) substitui o jail; `jail = false` na política é a
  // única recusa declarada: só para worker sem shell, ou com o opt-in do projeto
  // (`[workers] unsandboxed_shell = true`, SPEC-0014 D7), que deixa o shell no backend do run.
  const jailRequired = policy.jail !== false;
  const wantsShell = capability.tools.includes("run_command");
  const sandboxCaps: WorkerSandboxCapabilities = {
    readPaths: capability.readPaths,
    writePaths: capability.writePaths,
    mounts: capability.mounts,
    envAllowlist: capability.envAllowlist,
    network: capability.network,
    // `git` no shell: o jail passa a montar o projeto inteiro só-leitura (ver `JailCapabilities.git`)
    git: capability.allowCommands.some((c) => /^git(\s|$)/.test(c)),
  };
  let jail: Operations | undefined;
  if (jailRequired) {
    try {
      jail = (deps.sandboxFor ?? workerOperations)(deps.ops, sandboxCaps, {
        onNetworkDenied: (denial) =>
          deps.log.emit("network_denied", {
            workerId,
            profile: capability.profile,
            phase: "worker",
            host: redactForEvent(denial.host),
            port: denial.port,
            reason: denial.reason,
          }),
      });
    } catch (error) {
      if (error instanceof WorkerSetupError) throw error;
      throw new WorkerSetupError("config", error instanceof Error ? error.message : String(error));
    }
    // Política e backend válidos; só falta o binário (por último: erro de config vem antes).
    if (deps.sandboxFor === undefined && !jailAvailable()) {
      // SPEC-0014 D7: worker com shell só roda sem jail pelo opt-in explícito do projeto.
      const optIn = wantsShell
        ? "; para rodar worker com shell sem ai-jail nesta máquina, declare [workers] unsandboxed_shell = true na config do projeto (auditado como unsandboxed_workers)"
        : "";
      throw new WorkerSetupError("env", `worker '${name}': ${JAIL_UNAVAILABLE}${optIn}`);
    }
  }

  // Arquivos: leitura/lista/busca NO PROCESSO do hx contra o disco local, com a política em
  // código (escopo por glob, realpath, segredos negados); escrita passa pela política e depois
  // é gravada dentro do jail por caminho. Só `run_command` roda inteiro no jail.
  const fileOps = new WorkerFileOps(new LocalOperations(deps.root), jail);
  const sandbox = new Sandbox(fileOps, {
    readPaths: capability.readPaths,
    writePaths: capability.writePaths,
    denySecrets: true,
  });
  const available: Tool[] = [
    ...fsTools(sandbox),
    ...scopedSearchTools(sandbox),
    scopedSkillTool(deps.skills, capability.skills),
    responseTool(workerId, capability.profile, sandbox, deps.log),
    wikiIngestTool(sandbox, deps.log, { workerId, profile: capability.profile }),
  ];
  // NET: internet só para worker com `network = "open"`, no processo do hx (o jail do shell
  // segue `--no-network`); cada acesso vira `web_access` com o id do worker.
  if (capability.networkAccess === "open") {
    available.push(
      ...webTools({
        ...deps.web,
        log: deps.log,
        eventFields: { workerId, profile: capability.profile, phase: "worker" },
      }),
    );
  }
  // SPEC-0017: `lsp_*` no processo do hx, contra o servidor do run; o arquivo pedido passa pelo
  // escopo de leitura e pela política de segredos do worker antes de ir ao servidor.
  if (deps.lsp) {
    available.push(
      ...lspTools(deps.lsp, { root: deps.root, resolve: (rel) => sandbox.resolve(rel) }),
    );
  }
  // SPEC-0014 R6: sem jail, o shell só existe pelo opt-in do projeto e roda no backend do run.
  const shellOps = jail ?? (policy.unsandboxed ? deps.ops : undefined);
  if (wantsShell && shellOps) {
    available.push(
      ...shellTools(
        new Sandbox(shellOps, {
          readPaths: capability.readPaths,
          writePaths: capability.writePaths,
        }),
        capability.allowCommands,
      ),
    );
  }
  if (policy.unsandboxed) {
    deps.log.emit(UNSANDBOXED_WORKERS, {
      workerId,
      name,
      profile: capability.profile,
      phase: "worker",
      source: "[workers] unsandboxed_shell",
      shell: wantsShell,
    });
  }
  const tools = new ToolRegistry(available);
  // `lsp_*` concedida sem `[[lsp.servers]]` no projeto não existe: sai em vez de derrubar o worker.
  const names = [
    ...capability.tools.filter((t) => !t.startsWith("lsp_") || tools.get(t)),
    "request_orchestrator",
  ];
  const registry = tools.subset(names);
  deps.log.emit("worker_spawned", {
    workerId,
    name,
    task: redactForEvent(options.task),
    profile: capability.profile,
    phase: "worker",
    // Só nomes de variáveis/mounts, nunca valores (F35).
    capabilitySummary: {
      tools: capability.tools,
      readPaths: capability.readPaths,
      writePaths: capability.writePaths,
      network: capability.network,
      networkAccess: capability.networkAccess,
      envAllowlist: capability.envAllowlist,
      // como o worker é contido: jail por caminho (shell e escritas) ou só a política em código
      jail: jailRequired,
      ...(policy.unsandboxed ? { unsandboxed: true } : {}),
      fileTools: "in_process",
    },
    grantSummary: Object.keys(options.grant ?? {}),
  });
  const runContext = deps.runContext?.(profile, capability);
  // ADR-0032: o catálogo do worker é o do perfil, limitado às skills que a capacidade concede.
  const granted = Object.fromEntries(
    Object.entries(deps.skills).filter(([n]) => capability.skills.includes(n)),
  );
  const scoped = deps.extraContext
    ? scopeCatalog(deps.extraContext, granted, {
        tools: capability.tools,
        runtime: profile.runtime,
        ...(profile.skills ? { skills: profile.skills } : {}),
      })
    : deps.extraContext;
  const extraContext = [scoped, runContext].filter(Boolean).join("\n\n");
  const maxAttempts = Math.min(policy.maxRetries + 1, 2);
  const delayMs = Math.min(Math.max(deps.retryDelayMs ?? 1000, 0), 5000);
  let lastError: Error | null = null;
  const relay = iterationRelay(deps.log, name, workerId);
  deps.log.subscribers.push(relay);
  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      deps.log.emit("worker_started", {
        workerId,
        profile: capability.profile,
        phase: "worker",
        runtime: profile.runtime,
        attempt,
      });
      try {
        // SPEC-0013 Q34: o worker também valida o `output_schema` do perfil (1 nudge, depois
        // `reason: "output_schema"`); perfil sem schema roda como antes.
        const result = await runStructured(
          deps.runnerFor(profile),
          profile,
          registry,
          options.task,
          deps.log,
          { extraContext },
        );
        deps.log.emit("worker_completed", {
          workerId,
          profile: capability.profile,
          phase: "worker",
          outcome: result.reason,
          spend: {},
          iterations: result.iterations,
          attempt,
        });
        return result;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        const cause = redactForEvent(lastError.message);
        const retryable = isTransientError(lastError);
        deps.log.emit("worker_failed", {
          workerId,
          profile: capability.profile,
          phase: "worker",
          cause,
          attempt,
          retryable,
        });
        if (attempt === maxAttempts || !retryable) break;
        deps.log.emit("worker_retry_scheduled", {
          workerId,
          profile: capability.profile,
          phase: "worker",
          attempt: attempt + 1,
          cause,
          delayMs,
        });
        if (delayMs > 0) await Bun.sleep(delayMs);
      }
    }
  } finally {
    const i = deps.log.subscribers.indexOf(relay);
    if (i >= 0) deps.log.subscribers.splice(i, 1);
  }
  throw lastError;
}
