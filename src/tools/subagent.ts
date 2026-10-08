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
import type { Tool, ToolContext, ToolRegistry } from "./registry.ts";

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
  "This assignment is NOT done. Unless a later assignment to the same agent succeeds, the run will not end as completed; retry it with a smaller scope or report it as pendente.";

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

const JSON_VERDICTS = new Set(["COMPLETE", "INCOMPLETE", "BLOCKED"]);

/**
 * ADR-0032: veredito de um juiz no relatório do filho, para o desfecho do `--agentic`. JSON com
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
    const message = deps.runContext
      ? `${deps.runContext(profile, subset)}\n\n${taskBlock(task)}`
      : task;
    let result: AgentResult & { status?: ReportStatus };
    try {
      result = withReportStatus(await runStructured(child, profile, subset, message, log));
    } catch (e) {
      // Q54.6: filho que lança também é delegação que falhou; o erro segue para a ferramenta.
      log.emit("delegate_done", { parentDepth: depth, agent, ok: false, reason: thrownReason(e) });
      throw e;
    }
    // SPEC-0013 Q52: o desfecho do `--agentic` lê este evento (delegação que falhou sem nova
    // tentativa ok do mesmo agente não termina `completed`).
    const status = result.status;
    // ADR-0032: veredito negativo de um juiz não é coberto por um commit posterior.
    const verdict = result.ok ? judgeVerdict(profile, result.output) : undefined;
    log.emit("delegate_done", {
      parentDepth: depth,
      agent,
      ok: result.ok,
      reason: result.reason,
      ...(status ? { status } : {}),
      ...(verdict ? { verdict } : {}),
    });
    const statusTag = status ? ` | status=${status}` : "";
    const head = `[report from ${agent} | ok=${result.ok}${statusTag} | iterations=${result.iterations}]\n${result.output}`;
    return result.ok ? head : `${head}\n\n${FAILED_NOTE}`;
  };

  const listing =
    Object.entries(delegable)
      .map(([n, p]) => `- ${n}: ${p.description}`)
      .join("\n") || "(none)";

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
