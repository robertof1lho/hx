// paridade: reference/harness/tools/team.py
// spawn_team: o primitivo de map-reduce-and-manage. O gerente só pode mandar uma
// lista de tarefas para trabalhadores nomeados e receber os relatórios de volta.
// Nada de comunicação direta entre filhos. Paralelismo de verdade: Promise.all
// (cada child.run() aguarda um fetch), não sequencial disfarçado.
import type { Budget } from "../kernel/budget.ts";
import type { EventLog } from "../kernel/events.ts";
import type { Message } from "../kernel/llm.ts";
import type { AgentResult } from "../kernel/loop.ts";
import { type ChildWorktree, addWorktree, applyPatches } from "../operations/worktree.ts";
import type { AgentProfile } from "../subagents/profiles.ts";
import { runStructured } from "../subagents/structured.ts";
import type { Tool, ToolContext, ToolRegistry } from "./registry.ts";

/** 16 hex aleatórios — um span (W3C trace-context) por filho. */
export function newSpanId(): string {
  const b = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

/** Identidade de um filho no trace do run (Q15.2). */
export interface ChildSpan {
  parentSpanId: string;
  spanId: string;
  agentPath: string;
}

interface ChildRunner {
  /** Histórico do filho (AgentLoop): nudge de schema na mesma conversa (Q34). */
  readonly messages?: Message[];
  run(
    profile: AgentProfile,
    tools: ToolRegistry,
    task: string,
    opts?: { extraContext?: string; continueFrom?: Message[] },
  ): Promise<AgentResult>;
}

export interface TeamDeps {
  log: EventLog;
  budget: Budget;
  depth: number;
  profiles: Record<string, AgentProfile>;
  toolRegistry: ToolRegistry;
  skillsTools: Tool[];
  runnerFactory: (
    p: AgentProfile,
    depth: number,
    fraction: number,
    span?: ChildSpan,
    /** Fim do wall-clock do run (epoch ms) que o filho herda (Q20.3). */
    deadline?: number,
  ) => ChildRunner;
  withEagerSkills: (p: AgentProfile) => AgentProfile;
  /** Span do gerente; filhos o carregam como `parentSpanId` (Q15.2). */
  parentSpanId?: string;
  /** Caminho do gerente na árvore de agentes (ex.: "main/manager"). */
  agentPath?: string;
  /**
   * Q30: habilita `isolation: "worktree"`. `toolsFor(cwd)` monta o registro de
   * ferramentas do filho enraizado no worktree dele. Ausente, um pedido de
   * isolamento é recusado com erro (falha fechada), nunca roda no root comum.
   */
  worktree?: { repoRoot: string; toolsFor: (cwd: string) => ToolRegistry };
}

type Assignment = { agent?: unknown; task?: unknown };
type RunResult = [agent: string, task: string, ok: boolean, output: string, span: ChildSpan | null];

function requireWorktree(deps: TeamDeps): NonNullable<TeamDeps["worktree"]> {
  if (!deps.worktree) throw new Error("isolation 'worktree' sem suporte");
  return deps.worktree;
}

export function teamTools(deps: TeamDeps): Tool[] {
  const { log, budget, depth, profiles, toolRegistry, skillsTools } = deps;
  const parentSpanId = deps.parentSpanId ?? newSpanId();
  const basePath = deps.agentPath ?? "manager";
  const delegable: Record<string, AgentProfile> = {};
  for (const [n, p] of Object.entries(profiles)) if (n !== "manager") delegable[n] = p;

  const runOne = async (
    agent: string,
    task: string,
    idx: number,
    deadline?: number,
    wt?: ChildWorktree,
  ): Promise<RunResult> => {
    let profile = delegable[agent];
    if (!profile) {
      return [
        agent,
        task,
        false,
        `ERRO: agente '${agent}' não existe. Disponíveis: ${JSON.stringify(Object.keys(delegable).sort())}`,
        null,
      ];
    }
    profile = deps.withEagerSkills(profile);
    const fraction = 0.3 / Math.max(1, Object.keys(delegable).length);
    const span: ChildSpan = {
      parentSpanId,
      spanId: newSpanId(),
      agentPath: `${basePath}/${agent}#${idx}`,
    };
    const child = deps.runnerFactory(profile, depth + 1, fraction, span, deadline);
    const registry = wt ? requireWorktree(deps).toolsFor(wt.path) : toolRegistry;
    let subset: ToolRegistry;
    if (profile.runtime === "model") {
      subset = profile.tools.length ? registry.subset(profile.tools) : registry;
      for (const t of skillsTools) subset.add(t);
    } else {
      subset = registry; // o claude -p traz as próprias ferramentas
    }
    log.emit("child_start", { ...span, agent, task: task.slice(0, 200) });
    const res = await runStructured(child, profile, subset, task, log);
    return [agent, task, res.ok, res.output, span];
  };

  const spawnTeam = async (args: Record<string, unknown>, ctx?: ToolContext): Promise<string> => {
    const assignments = String(args.assignments ?? "");
    let parsed: unknown;
    try {
      parsed = JSON.parse(assignments);
    } catch (e) {
      return `ERRO: 'assignments' precisa ser uma lista JSON. ${String(e)}`;
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return 'ERRO: \'assignments\' vazio. Formato: [{"agent": "...", "task": "..."}]';
    }
    if (depth >= budget.maxSubagentDepth) {
      return `BLOQUEADO: profundidade máxima (${budget.maxSubagentDepth}) atingida.`;
    }
    // Q30: isolamento pedido e não suportado falha FECHADO, antes de qualquer filho rodar.
    const isolation = args.isolation ?? "none";
    if (isolation !== "none" && isolation !== "worktree") {
      return `ERRO: isolation '${String(isolation)}' inválido. Use "none" ou "worktree".`;
    }
    if (isolation === "worktree" && !deps.worktree) {
      return "ERRO: isolation 'worktree' não é suportado nesta execução (repositório git local ausente ou backend de operações não local). Nenhum filho foi iniciado; repita sem 'isolation' para rodar no root compartilhado.";
    }
    const wtCfg = isolation === "worktree" ? deps.worktree : undefined;
    const items = parsed as Assignment[];
    log.emit("spawn_team", { n: items.length, agents: items.map((i) => i.agent) });
    // Gasto por filho (Q15.3): soma `llm_call.usd` pelo nome do agente enquanto
    // o time roda; irmãos homônimos dividem a parcela (a soma segue exata).
    const usdByAgent = new Map<string, number>();
    const names = new Set(Object.keys(delegable));
    const unsubscribe = log.subscribe((rec) => {
      if (rec.kind !== "llm_call") return;
      const a = String(rec.agent ?? "");
      if (!names.has(a)) return;
      usdByAgent.set(a, (usdByAgent.get(a) ?? 0) + Number(rec.usd ?? 0));
    });
    const wts: (ChildWorktree | undefined)[] = [];
    let results: RunResult[];
    let applied: string[] = [];
    try {
      if (wtCfg) {
        for (const [idx, i] of items.entries()) {
          const label = `${String(i.agent ?? "")}-${idx}`;
          wts.push(
            await addWorktree(wtCfg.repoRoot, label, (n) =>
              log.emit("node_modules_copy", { label, ...n }),
            ),
          );
        }
      }
      results = await Promise.all(
        items.map((i, idx) =>
          runOne(String(i.agent ?? ""), String(i.task ?? ""), idx, ctx?.deadline, wts[idx]),
        ),
      );
      if (wtCfg && !ctx?.signal?.aborted) {
        // patches na ordem das atribuições; conflito recusa o patch inteiro
        const patches: { label: string; patch: string }[] = [];
        for (const [idx, wt] of wts.entries()) {
          if (!wt) continue;
          patches.push({
            label: `${String(items[idx]?.agent ?? "")}#${idx}`,
            patch: await wt.patch(),
          });
        }
        const outcomes = await applyPatches(wtCfg.repoRoot, patches);
        for (const o of outcomes) log.emit("worktree_patch", { label: o.label, ok: o.ok });
        applied = outcomes.map((o) => `patch ${o.label}: ${o.detail}`);
      }
    } finally {
      unsubscribe();
      // remoção garantida em sucesso, erro e abort (Q30.3)
      await Promise.all(wts.map((w) => w?.remove()));
    }
    const runsPerAgent = new Map<string, number>();
    for (const r of results) if (r[4]) runsPerAgent.set(r[0], (runsPerAgent.get(r[0]) ?? 0) + 1);
    let childrenUsd = 0;
    for (const [agent, , ok, , span] of results) {
      if (!span) continue;
      const share = (usdByAgent.get(agent) ?? 0) / (runsPerAgent.get(agent) ?? 1);
      childrenUsd += share;
      log.emit("child_done", { ...span, agent, ok, spendUsd: share });
    }
    log.emit("team_spend", { parentSpanId, agentPath: basePath, childrenUsd });
    // ordena por agente antes de juntar (determinismo — risco #4 da spec)
    results.sort((x, y) => {
      if (x[0] < y[0]) return -1;
      if (x[0] > y[0]) return 1;
      return 0;
    });
    return results
      .map(
        ([agent, task, ok, output]) =>
          `## ${agent} ${ok ? "✓" : "✗"}\ntarefa: ${task.slice(0, 150)}\n${output}`,
      )
      .concat(applied.length ? [`## patches\n${applied.join("\n")}`] : [])
      .join("\n\n");
  };

  const listing =
    Object.entries(delegable)
      .map(([n, p]) => `- ${n}: ${p.description}`)
      .join("\n") || "(nenhum)";
  const description = `Despacha várias tarefas independentes em paralelo para trabalhadores nomeados e devolve todos os relatórios juntos (map-reduce). Use SÓ para trabalho que não depende um do outro — arquivos ou módulos diferentes, sem edição compartilhada. Para trabalho sequencial (um passo depende do resultado do anterior), use \`delegate\` várias vezes em ordem, não \`spawn_team\`. Os trabalhadores não se comunicam entre si — cada um só vê a própria tarefa.\nTrabalhadores disponíveis:\n${listing}`;

  return [
    {
      name: "spawn_team",
      description,
      parameters: {
        type: "object",
        properties: {
          assignments: {
            type: "string",
            description:
              'Lista JSON: [{"agent": "implementer", "task": "instrução completa e autocontida"}]',
          },
          ...(deps.worktree
            ? {
                isolation: {
                  type: "string",
                  enum: ["none", "worktree"],
                  description:
                    "'worktree': cada filho trabalha num worktree git próprio; os patches voltam ao repo em sequência e conflitos são reportados.",
                },
              }
            : {}),
        },
        required: ["assignments"],
      },
      fn: spawnTeam,
    },
  ];
}
