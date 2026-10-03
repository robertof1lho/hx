// paridade: reference/harness/tools/subagent.py
// Delegação. O sub-agente roda o mesmo loop, com contexto isolado, ferramentas
// reduzidas e uma fatia do orçamento. Só o texto final volta ao pai.
import { type Budget, type Spend, childBudgetFrom } from "../kernel/budget.ts";
import type { EventLog } from "../kernel/events.ts";
import type { Message } from "../kernel/llm.ts";
import { type AgentLike, AgentLoop, type AgentResult } from "../kernel/loop.ts";
import type { AgentProfile } from "../subagents/profiles.ts";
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

export function subagentTools(deps: SubagentDeps): Tool[] {
  const { llm, log, spend, budget, depth, profiles, toolRegistry, skillsTools } = deps;
  const delegable: Record<string, AgentProfile> = {};
  for (const [n, p] of Object.entries(profiles)) if (n !== "main") delegable[n] = p;

  const delegate = async (args: Record<string, unknown>, ctx?: ToolContext): Promise<string> => {
    const agent = String(args.agent ?? "");
    const task = String(args.task ?? "");
    if (depth >= budget.maxSubagentDepth) {
      return `BLOQUEADO: profundidade máxima de sub-agentes (${budget.maxSubagentDepth}) atingida. Resolva a tarefa você mesmo.`;
    }
    let profile = delegable[agent];
    if (!profile) {
      return `ERRO: agente '${agent}' não existe. Disponíveis: ${JSON.stringify(Object.keys(delegable).sort())}`;
    }
    if (deps.withEagerSkills) profile = deps.withEagerSkills(profile);
    // Mesmo cálculo do runner real (`machine.runnerFor` → childBudgetFrom): o
    // evento registra o teto do filho efetivo, não uma estimativa (Q15.1).
    const childBud = budgetWithDeadline(childBudgetFrom(budget, spend, 0.3), spend, ctx?.deadline);
    const child: ChildRunner = deps.runnerFactory
      ? deps.runnerFactory(profile, depth + 1, 0.3, ctx?.deadline)
      : new AgentLoop(llm, log, spend, childBud, { depth: depth + 1 });

    let subset: ToolRegistry;
    if (profile.runtime === "model") {
      subset = profile.tools.length ? toolRegistry.subset(profile.tools) : toolRegistry;
      for (const t of skillsTools) subset.add(t);
    } else {
      subset = toolRegistry; // o claude -p traz as próprias ferramentas
    }
    log.emit("delegate", {
      parentDepth: depth,
      agent,
      task: task.slice(0, 200),
      childBudgetUsd: (child.budget ?? childBud).maxUsd,
      childWallSeconds: (child.budget ?? childBud).maxWallSeconds,
    });
    const result = await runStructured(child, profile, subset, task, log);
    return `[relatório de ${agent} | ok=${result.ok} | iterações=${result.iterations}]\n${result.output}`;
  };

  const listing =
    Object.entries(delegable)
      .map(([n, p]) => `- ${n}: ${p.description}`)
      .join("\n") || "(nenhum)";

  return [
    {
      name: "delegate",
      description: `Delega uma subtarefa a um agente especializado com contexto isolado. Use para exploração ampla (pesquisa) ou revisão independente. Agentes disponíveis:\n${listing}`,
      parameters: {
        type: "object",
        properties: {
          agent: { type: "string" },
          task: {
            type: "string",
            description: "Instrução completa e autocontida: o sub-agente não vê o seu histórico.",
          },
        },
        required: ["agent", "task"],
      },
      fn: delegate,
    },
  ];
}
