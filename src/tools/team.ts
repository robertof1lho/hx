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
import { taskBlock } from "../prompts/run-context.ts";
import { type AgentProfile, profileTools } from "../subagents/profiles.ts";
import { runStructured } from "../subagents/structured.ts";
import type { Tool, ToolContext, ToolRegistry } from "./registry.ts";
import { FAILED_NOTE, type ReportStatus, thrownReason, withReportStatus } from "./subagent.ts";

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
  /** `<run_context>` do filho (.ai/PROMPTING.md); com ele, a tarefa vai em `<task>`. */
  runContext?: (profile: AgentProfile, tools: ToolRegistry, isolation?: "worktree") => string;
}

type Assignment = { agent?: unknown; task?: unknown };
type RunResult = [
  agent: string,
  task: string,
  ok: boolean,
  output: string,
  span: ChildSpan | null,
  reason: string,
  /** Linha de status do relatório (`implementer`); ausente quando o filho não a escreveu. */
  status?: ReportStatus,
];

function requireWorktree(deps: TeamDeps): NonNullable<TeamDeps["worktree"]> {
  if (!deps.worktree) throw new Error("isolation 'worktree' is not supported in this run");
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
    fraction: number,
    deadline?: number,
    wt?: ChildWorktree,
  ): Promise<RunResult> => {
    let profile = delegable[agent];
    if (!profile) {
      return [
        agent,
        task,
        false,
        `ERROR: agent '${agent}' does not exist. Available: ${JSON.stringify(Object.keys(delegable).sort())}`,
        null,
        "unknown_agent",
      ];
    }
    profile = deps.withEagerSkills(profile);
    const span: ChildSpan = {
      parentSpanId,
      spanId: newSpanId(),
      agentPath: `${basePath}/${agent}#${idx}`,
    };
    const child = deps.runnerFactory(profile, depth + 1, fraction, span, deadline);
    const registry = wt ? requireWorktree(deps).toolsFor(wt.path) : toolRegistry;
    // claude -p traz as próprias ferramentas; as do hx seguem a rede do perfil (NET).
    const subset = profileTools(registry, profile);
    if (profile.runtime === "model") for (const t of skillsTools) subset.add(t);
    log.emit("child_start", { ...span, agent, task: task.slice(0, 200) });
    const message = deps.runContext
      ? `${deps.runContext(profile, subset, wt ? "worktree" : undefined)}\n\n${taskBlock(task)}`
      : task;
    try {
      const res = withReportStatus(await runStructured(child, profile, subset, message, log));
      return [agent, task, res.ok, res.output, span, res.reason, res.status];
    } catch (e) {
      // Q54.6: um filho que lança vira resultado com falha (e `child_done ok=false`), em vez de
      // derrubar o `spawn_team` inteiro sem nenhum `child_done` para o desfecho do run.
      const why = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      return [agent, task, false, `ERROR: ${why}`, span, thrownReason(e)];
    }
  };

  const spawnTeam = async (args: Record<string, unknown>, ctx?: ToolContext): Promise<string> => {
    const assignments = String(args.assignments ?? "");
    let parsed: unknown;
    try {
      parsed = JSON.parse(assignments);
    } catch (e) {
      return `ERROR: 'assignments' must be a JSON list. ${String(e)}`;
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return 'ERROR: \'assignments\' is empty. Format: [{"agent": "...", "task": "..."}]';
    }
    if (depth >= budget.maxSubagentDepth) {
      return `BLOCKED: maximum sub-agent depth (${budget.maxSubagentDepth}) reached. Do the work yourself.`;
    }
    // Q30: isolamento pedido e não suportado falha FECHADO, antes de qualquer filho rodar.
    const isolation = args.isolation ?? "none";
    if (isolation !== "none" && isolation !== "worktree") {
      return `ERROR: invalid isolation '${String(isolation)}'. Use "none" or "worktree".`;
    }
    if (isolation === "worktree" && !deps.worktree) {
      return "ERROR: isolation 'worktree' is not supported in this run (no local git repository, or the operations backend is not local). No worker was started; retry without 'isolation' to run in the shared root.";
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
      // SPEC-0013 A40: 30% do teto dividido pelas atribuições deste time (não pelos perfis
      // delegáveis, que com 16 perfis davam ~2% a cada trabalhador).
      const fraction = 0.3 / items.length;
      results = await Promise.all(
        items.map((i, idx) =>
          runOne(
            String(i.agent ?? ""),
            String(i.task ?? ""),
            idx,
            fraction,
            ctx?.deadline,
            wts[idx],
          ),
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
    for (const [agent, , ok, , span, reason, status] of results) {
      if (!span) continue;
      const share = (usdByAgent.get(agent) ?? 0) / (runsPerAgent.get(agent) ?? 1);
      childrenUsd += share;
      // `reason`: o desfecho do `--agentic` lê o motivo da falha (Q52).
      log.emit("child_done", {
        ...span,
        agent,
        ok,
        reason,
        ...(status ? { status } : {}),
        spendUsd: share,
      });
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
        ([agent, task, ok, output, , , status]) =>
          `## ${agent} ${ok ? "✓" : "✗"}${status ? ` status=${status}` : ""}\ntask: ${task.slice(0, 150)}\n${output}${ok ? "" : `\n${FAILED_NOTE}`}`,
      )
      .concat(applied.length ? [`## patches\n${applied.join("\n")}`] : [])
      .join("\n\n");
  };

  const listing =
    Object.entries(delegable)
      .map(([n, p]) => `- ${n}: ${p.description}`)
      .join("\n") || "(none)";
  const description = `Run several independent tasks in parallel on named workers and return all their reports together, sorted by agent. Use it only for work with no dependency between tasks (different files or modules, no shared edits); for sequential steps, call \`delegate\` once per step, in order. Each worker sees only its own task text, never your history or the other workers; together the workers get about 30% of your budget, split evenly across the assignments.\nAvailable workers:\n${listing}`;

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
              'JSON list: [{"agent": "implementer", "task": "complete, self-contained instruction"}]',
          },
          ...(deps.worktree
            ? {
                isolation: {
                  type: "string",
                  enum: ["none", "worktree"],
                  description:
                    "'worktree': each worker edits its own git worktree; patches are applied back in assignment order and conflicts are reported. Default 'none': all workers share the project root.",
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
