// paridade: reference/harness/tools/subagent.py
// Delegação. O sub-agente roda o mesmo loop, com contexto isolado, ferramentas
// reduzidas e uma fatia do orçamento. Só o texto final volta ao pai.
import { type Budget, type Spend, childBudgetFrom } from "../kernel/budget.ts";
import type { EventLog } from "../kernel/events.ts";
import { LLMError, type Message } from "../kernel/llm.ts";
import { type AgentLike, AgentLoop, type AgentResult } from "../kernel/loop.ts";
import { parseVerdict } from "../prompts/review.ts";
import { taskBlock } from "../prompts/run-context.ts";
import { type AgentProfile, profileTools } from "../subagents/profiles.ts";
import { runStructured } from "../subagents/structured.ts";
import {
  type Tool,
  type ToolContext,
  type ToolRegistry,
  effectOf,
  isMutating,
} from "./registry.ts";
import { SELECTION_JUDGE } from "./select.ts";

interface ChildRunner {
  /** Teto efetivo do runner — o que `delegate.childBudgetUsd` registra (Q15.1). */
  readonly budget?: Budget;
  /** Histórico do filho (AgentLoop): permite o nudge de schema na mesma conversa (Q34). */
  readonly messages?: Message[];
  run(
    profile: AgentProfile,
    tools: ToolRegistry,
    task: string,
    opts?: { extraContext?: string; continueFrom?: Message[] },
  ): Promise<AgentResult>;
}

export interface SubagentDeps {
  llm: AgentLike;
  log: EventLog;
  spend: Spend;
  budget: Budget;
  depth: number;
  profiles: Record<string, AgentProfile>;
  toolRegistry: ToolRegistry;
  skillsTools: Tool[];
  /** `deadline` (epoch ms, Q20.3): fim do wall-clock que o filho herda. */
  runnerFactory?: (
    profile: AgentProfile,
    depth: number,
    fraction: number,
    deadline?: number,
  ) => ChildRunner;
  withEagerSkills?: (profile: AgentProfile) => AgentProfile;
  /** `<run_context>` do filho (.ai/PROMPTING.md); com ele, a tarefa vai em `<task>`. */
  runContext?: (profile: AgentProfile, tools: ToolRegistry) => string;
  /**
   * `<project_instructions>` (AGENTS.md) para o filho que edita arquivos do projeto; null para os
   * demais. Abre a mensagem, antes do `<run_context>` (ordem estável → volátil, SPEC-0013 Q41).
   */
  projectInstructions?: (profile: AgentProfile) => string | null;
}

/**
 * Filho que edita arquivos do projeto (implementer, test-engineer, simplifier, planner...): o loop
 * do hx com `edit_file` (ou o registry inteiro). Só ele recebe as convenções do projeto; quem lê e
 * relata dispensa os ~1,2k tokens. Runtimes `claude_*` leem o CLAUDE.md por conta própria.
 */
export function editsProjectFiles(profile: Pick<AgentProfile, "tools" | "runtime">): boolean {
  return (
    profile.runtime === "model" && (!profile.tools.length || profile.tools.includes("edit_file"))
  );
}

/** Primeira mensagem do filho: instruções do projeto (quando há), `<run_context>` e `<task>`. */
export function childMessage(
  task: string,
  runContext: string | undefined,
  instructions: string | null | undefined,
): string {
  if (runContext === undefined) return instructions ? `${instructions}\n\n${task}` : task;
  return [instructions, runContext, taskBlock(task)].filter(Boolean).join("\n\n");
}

/**
 * SPEC-0013 Q20.3: o filho herda o deadline restante do pai — `maxWallSeconds`
 * (absoluto no eixo do `Spend` compartilhado) vira no máximo decorrido + restante.
 */
export function budgetWithDeadline(b: Budget, spend: Spend, deadline?: number): Budget {
  if (deadline === undefined) return b;
  const left = Math.max(1, Math.ceil((deadline - Date.now()) / 1000));
  const cap = Math.floor(spend.elapsedSeconds) + left;
  return { ...b, maxWallSeconds: b.maxWallSeconds > 0 ? Math.min(b.maxWallSeconds, cap) : cap };
}

/** Anexo ao relatório de um filho que falhou: o que isso muda no desfecho do run (Q52). */
export const FAILED_NOTE =
  "This assignment is NOT done. Unless a later assignment to the same agent succeeds, the run will not end as completed; retry it with a smaller scope or report it as pending.";

/**
 * Linha de status do relatório (perfil `implementer`): a 1ª linha é exatamente um destes tokens.
 * `NEEDS_CONTEXT` e `BLOCKED` são trabalho não feito, e viram `ok=false` mesmo com o loop do
 * filho terminado bem. Tabela de tokens em `.ai/PROMPTING.md`.
 */
export const REPORT_STATUSES = ["DONE", "DONE_WITH_CONCERNS", "NEEDS_CONTEXT", "BLOCKED"] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];
const FAILING_STATUS: Partial<Record<ReportStatus, string>> = {
  NEEDS_CONTEXT: "status_needs_context",
  BLOCKED: "status_blocked",
};

/** Status da 1ª linha não vazia, exata (sem markdown nem pontuação); ausente → `undefined`. */
export function parseReportStatus(output: string): ReportStatus | undefined {
  const first = output.trimStart().split(/\r?\n/, 1)[0]?.trim() ?? "";
  return (REPORT_STATUSES as readonly string[]).includes(first)
    ? (first as ReportStatus)
    : undefined;
}

/**
 * Aplica a linha de status ao resultado de um filho: `NEEDS_CONTEXT`/`BLOCKED` num filho que
 * terminou `ok` viram `ok=false` com `reason` `status_*` (o `AgenticLedger` os conta como
 * delegação que falhou). Relatório sem linha de status passa inalterado.
 */
export function withReportStatus(result: AgentResult): AgentResult & { status?: ReportStatus } {
  const status = parseReportStatus(result.output);
  if (!status) return result;
  const failing = FAILING_STATUS[status];
  if (result.ok && failing) return { ...result, ok: false, reason: failing, status };
  return { ...result, status };
}

/** Anexo ao relatório que o hx marcou BLOCKED pelo rastro (o filho não escreveu status). */
export const BLOCKED_INFERRED_NOTE =
  "status set to BLOCKED: the edits to the blocked targets above were refused, and the agent changed none of them. Its report has no status line.";

/** Uma chamada mutante vetada (`tool_call_blocked`): o caminho, ou a ferramenta e o comando. */
interface BlockedCall {
  label: string;
  path?: string;
}

/** O que o filho tentou e conseguiu mudar, visto de fora do loop dele. */
export interface ChildTrace {
  blocked: BlockedCall[];
  /** Caminhos escritos com sucesso (efeito `write` com `path`). */
  written: Set<string>;
  /** Alguma escrita com sucesso, com ou sem caminho. */
  wrote: boolean;
  /** Escrita sem caminho conhecido (`run_command` que mudou a árvore): o rastro não decide. */
  opaque: boolean;
}

const normPath = (p: string): string => p.trim().replace(/^\.\//, "");

function pathArg(args: Record<string, unknown>): string | undefined {
  for (const k of ["path", "file_path", "file"]) {
    const v = args[k];
    if (typeof v === "string" && v.trim()) return normPath(v);
  }
  return undefined;
}

/** Alvo de uma chamada vetada, dos `args` do evento `tool_call` (JSON, talvez cortado). */
function blockedCall(tool: string, rawArgs: string): BlockedCall {
  let args: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(rawArgs);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      args = parsed as Record<string, unknown>;
    }
  } catch {
    // args cortados pelo log: o caminho costuma vir antes do conteúdo
    const m = /"(path|file_path|file|command|cmd)"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(rawArgs);
    if (m?.[1] && m[2] !== undefined) args = { [m[1]]: m[2] };
  }
  const path = pathArg(args);
  if (path) return { label: path, path };
  const cmd = args.command ?? args.cmd;
  return { label: typeof cmd === "string" ? `${tool}: ${cmd.slice(0, 80)}` : tool };
}

/**
 * Observa um filho (Tarefa J): devolve o registro de ferramentas dele, embrulhado para anotar
 * cada escrita que executou, e lê do log as chamadas mutantes vetadas do perfil `agent`
 * (`tool_call_blocked` seguido do `tool_call` com os args, emitidos juntos pelo loop). `stop()`
 * encerra a assinatura e devolve o rastro.
 */
export function watchChild(
  log: EventLog,
  agent: string,
  tools: ToolRegistry,
): { tools: ToolRegistry; stop: () => ChildTrace } {
  const trace: ChildTrace = { blocked: [], written: new Set(), wrote: false, opaque: false };
  const call: ToolRegistry["call"] = async (name, args, ctx) => {
    const out = await tools.call(name, args, ctx);
    let parsed: Record<string, unknown> = {};
    try {
      const v: unknown = typeof args === "string" ? JSON.parse(args) : args;
      if (v && typeof v === "object" && !Array.isArray(v)) parsed = v as Record<string, unknown>;
    } catch {
      // JSON inválido: a chamada não executou
    }
    if (effectOf(tools.get(name), parsed, out) === "write") {
      trace.wrote = true;
      const p = pathArg(parsed);
      if (p) trace.written.add(p);
      else trace.opaque = true;
    }
    return out;
  };
  // Proxy, não cópia: o registro do filho mantém a classe e os campos (o do worktree, p.ex.).
  const wrapped = new Proxy(tools, {
    get(target, prop) {
      if (prop === "call") return call;
      const v: unknown = Reflect.get(target, prop, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  let pending: string | null = null;
  const unsubscribe = log.subscribe((rec) => {
    if (rec.agent !== agent) return;
    if (rec.kind === "tool_call_blocked") {
      const tool = String(rec.tool ?? "");
      pending = isMutating(tools.get(tool)) ? tool : null;
    } else if (rec.kind === "tool_call" && pending !== null) {
      if (rec.tool === pending) trace.blocked.push(blockedCall(pending, String(rec.args ?? "")));
      pending = null;
    }
  });
  return {
    tools: wrapped,
    stop: () => {
      unsubscribe();
      return trace;
    },
  };
}

const uniq = (xs: string[]): string[] => [...new Set(xs)];

/**
 * Alvos que deixam o filho BLOCKED pelo rastro, ou `undefined`: houve chamada mutante vetada e
 * o filho não mudou nada, ou não mudou nenhum caminho vetado que a tarefa cita. Uma escrita sem
 * caminho conhecido (shell) deixa a decisão com o relatório.
 */
export function blockedTargets(trace: ChildTrace, task: string): string[] | undefined {
  if (!trace.blocked.length) return undefined;
  if (!trace.wrote) return uniq(trace.blocked.map((b) => b.label));
  if (trace.opaque) return undefined;
  const asked = trace.blocked.filter(
    (b) => b.path !== undefined && !trace.written.has(b.path) && task.includes(b.path),
  );
  return asked.length ? uniq(asked.map((b) => b.label)) : undefined;
}

export type ChildOutcome = AgentResult & {
  status?: ReportStatus;
  /** Alvos vetados de um filho BLOCKED. */
  blocked?: string[];
  /** O status veio do rastro, não da linha de status do relatório. */
  inferred?: boolean;
};

/**
 * Status de um filho (Tarefa J): 1) a linha de status do relatório, quando há; 2) sem ela, um
 * filho que terminou `ok` com chamadas mutantes vetadas e sem a mudança (`blockedTargets`) vira
 * `BLOCKED`, `ok=false`, `reason` `tool_calls_blocked`; 3) senão, o resultado como veio. Um
 * BLOCKED, explícito ou não, leva os alvos vetados.
 */
export function childOutcome(result: AgentResult, trace: ChildTrace, task: string): ChildOutcome {
  const r = withReportStatus(result);
  if (r.status) {
    if (r.status !== "BLOCKED" || !trace.blocked.length) return r;
    return { ...r, blocked: uniq(trace.blocked.map((b) => b.label)) };
  }
  if (!r.ok) return r;
  const blocked = blockedTargets(trace, task);
  if (!blocked) return r;
  return {
    ...r,
    ok: false,
    reason: "tool_calls_blocked",
    status: "BLOCKED",
    blocked,
    inferred: true,
  };
}

/** Campos de status para `delegate_done`/`child_done`. */
export function statusFields(o: ChildOutcome): Record<string, unknown> {
  return {
    ...(o.status ? { status: o.status } : {}),
    ...(o.blocked ? { blocked: o.blocked } : {}),
  };
}

/** `status=X blocked=a, b` para o cabeçalho do relatório (até 5 alvos). */
export function statusTags(o: ChildOutcome, sep: string): string[] {
  const tags = o.status ? [`status=${o.status}`] : [];
  if (o.blocked?.length) {
    const more = o.blocked.length > 5 ? `, +${o.blocked.length - 5} more` : "";
    tags.push(`blocked=${o.blocked.slice(0, 5).join(", ")}${more}`);
  }
  return tags.map((t) => `${sep}${t}`);
}

const JSON_VERDICTS = new Set(["COMPLETE", "INCOMPLETE", "BLOCKED"]);

/**
 * ADR-0034: veredito de um juiz no relatório do filho, para o desfecho do `--agentic`. JSON com
 * `verdict` (`completion-judge`: `COMPLETE`/`INCOMPLETE`/`BLOCKED`) vale para qualquer perfil;
 * a 1ª linha `APPROVED`/`REJECTED` só para perfis de juiz (`avoid_family: implementer`, como o
 * `reviewer`), para o relatório de um implementer nunca virar veredito por acaso.
 */
export function judgeVerdict(profile: AgentProfile, output: string): string | undefined {
  try {
    const v = (JSON.parse(output) as { verdict?: unknown }).verdict;
    if (typeof v === "string" && JSON_VERDICTS.has(v)) return v;
  } catch {
    // não é JSON: segue para o veredito em texto
  }
  if (profile.avoidFamily !== "implementer") return undefined;
  const approved = parseVerdict(output);
  return approved === null ? undefined : approved ? "APPROVED" : "REJECTED";
}

/**
 * Motivo de uma delegação cujo filho lançou em vez de devolver resultado (SPEC-0013 Q54.6): o
 * desfecho do `--agentic` precisa ver a falha, e não só os `ok=false` que o filho relata.
 */
export function thrownReason(e: unknown): string {
  return e instanceof LLMError ? "llm_error" : "exception";
}

/**
 * Perfis fora da lista de alvos que o modelo lê (delegate e spawn_team): `main` e `manager`
 * são os chamadores (o registro é um só por run, então o chamador sai por nome); `onboarder` roda pelo `hx onboard`; `selection-judge` é chamado pelo
 * próprio `spawn_team` com `select: "best"`. Continuam executáveis — só não são anunciados
 * (medição dos runs: nenhum deles foi alvo do gerente, e a lista custava ~2,9k tokens).
 */
const UNLISTED_TARGETS = new Set(["main", "manager", "onboarder", SELECTION_JUDGE]);
const TARGET_SENTENCE_MAX = 200;

/** 1ª frase da `description` do perfil, cortada em palavra inteira acima de 200 caracteres. */
export function firstSentence(description: string): string {
  const flat = description.replace(/\s+/g, " ").trim();
  const end = flat.search(/[.!?](\s|$)/);
  const sentence = end === -1 ? flat : flat.slice(0, end + 1);
  if (sentence.length <= TARGET_SENTENCE_MAX) return sentence;
  const cut = sentence.slice(0, TARGET_SENTENCE_MAX - 1);
  return `${cut.slice(0, cut.lastIndexOf(" ")).replace(/[\s,;:-]+$/, "")}…`;
}

/**
 * Lista de alvos que `delegate` (e, por referência, `spawn_team`) mostra ao modelo: um perfil por
 * linha, uma frase cada, sem os perfis de `UNLISTED_TARGETS`.
 */
export function targetListing(profiles: Record<string, AgentProfile>): string {
  return (
    Object.entries(profiles)
      .filter(([n]) => !UNLISTED_TARGETS.has(n))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([n, p]) => `- ${n}: ${firstSentence(p.description)}`)
      .join("\n") || "(none)"
  );
}

export function subagentTools(deps: SubagentDeps): Tool[] {
  const { llm, log, spend, budget, depth, profiles, toolRegistry, skillsTools } = deps;
  const delegable: Record<string, AgentProfile> = {};
  for (const [n, p] of Object.entries(profiles)) if (n !== "main") delegable[n] = p;

  const delegate = async (args: Record<string, unknown>, ctx?: ToolContext): Promise<string> => {
    const agent = String(args.agent ?? "");
    const task = String(args.task ?? "");
    if (depth >= budget.maxSubagentDepth) {
      return `BLOCKED: maximum sub-agent depth (${budget.maxSubagentDepth}) reached. Do the task yourself.`;
    }
    let profile = delegable[agent];
    if (!profile) {
      return `ERROR: agent '${agent}' does not exist. Available: ${JSON.stringify(Object.keys(delegable).sort())}`;
    }
    if (deps.withEagerSkills) profile = deps.withEagerSkills(profile);
    // Mesmo cálculo do runner real (`machine.runnerFor` → childBudgetFrom): o
    // evento registra o teto do filho efetivo, não uma estimativa (Q15.1).
    const childBud = budgetWithDeadline(childBudgetFrom(budget, spend, 0.3), spend, ctx?.deadline);
    const child: ChildRunner = deps.runnerFactory
      ? deps.runnerFactory(profile, depth + 1, 0.3, ctx?.deadline)
      : new AgentLoop(llm, log, spend, childBud, { depth: depth + 1 });

    // claude -p traz as próprias ferramentas; as do hx seguem a rede do perfil (NET).
    const subset = profileTools(toolRegistry, profile);
    if (profile.runtime === "model") for (const t of skillsTools) subset.add(t);
    log.emit("delegate", {
      parentDepth: depth,
      agent,
      task: task.slice(0, 200),
      childBudgetUsd: (child.budget ?? childBud).maxUsd,
      childWallSeconds: (child.budget ?? childBud).maxWallSeconds,
    });
    const message = childMessage(
      task,
      deps.runContext?.(profile, subset),
      deps.projectInstructions?.(profile),
    );
    const watched = watchChild(log, profile.name, subset);
    let result: ChildOutcome;
    try {
      const raw = await runStructured(child, profile, watched.tools, message, log);
      result = childOutcome(raw, watched.stop(), task);
    } catch (e) {
      watched.stop();
      // Q54.6: filho que lança também é delegação que falhou; o erro segue para a ferramenta.
      log.emit("delegate_done", { parentDepth: depth, agent, ok: false, reason: thrownReason(e) });
      throw e;
    }
    // SPEC-0013 Q52: o desfecho do `--agentic` lê este evento (delegação que falhou sem nova
    // tentativa ok do mesmo agente não termina `completed`).
    // ADR-0034: veredito negativo de um juiz não é coberto por um commit posterior.
    const verdict = result.ok ? judgeVerdict(profile, result.output) : undefined;
    log.emit("delegate_done", {
      parentDepth: depth,
      agent,
      ok: result.ok,
      reason: result.reason,
      ...statusFields(result),
      ...(verdict ? { verdict } : {}),
    });
    const tags = statusTags(result, " | ").join("");
    const head = `[report from ${agent} | ok=${result.ok}${tags} | iterations=${result.iterations}]\n${result.output}`;
    if (result.ok) return head;
    return `${head}\n\n${result.inferred ? `${BLOCKED_INFERRED_NOTE}\n` : ""}${FAILED_NOTE}`;
  };

  const listing = targetListing(delegable);

  return [
    {
      name: "delegate",
      description: `Hand one subtask to a specialised agent that runs in a fresh context with its own tools and about 30% of your remaining budget; only its final report comes back. Use it for broad exploration or an independent review; for several independent subtasks at once, use spawn_team. Available agents:\n${listing}`,
      parameters: {
        type: "object",
        properties: {
          agent: { type: "string", description: "Name of one of the available agents." },
          task: {
            type: "string",
            description:
              "Complete, self-contained instruction: the agent sees only this text, not your history.",
          },
        },
        required: ["agent", "task"],
      },
      fn: delegate,
    },
  ];
}
