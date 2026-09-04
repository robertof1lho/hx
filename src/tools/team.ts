// paridade: reference/harness/tools/team.py
// spawn_team: o primitivo de map-reduce-and-manage. O gerente só pode mandar uma
// lista de tarefas para trabalhadores nomeados e receber os relatórios de volta.
// Nada de comunicação direta entre filhos. Paralelismo de verdade: Promise.all
// (cada child.run() aguarda um fetch), não sequencial disfarçado.
import type { Budget } from "../kernel/budget.ts";
import type { EventLog } from "../kernel/events.ts";
import type { AgentResult } from "../kernel/loop.ts";
import type { AgentProfile } from "../subagents/profiles.ts";
import type { Tool, ToolRegistry } from "./registry.ts";

interface ChildRunner {
  run(profile: AgentProfile, tools: ToolRegistry, task: string): Promise<AgentResult>;
}

export interface TeamDeps {
  log: EventLog;
  budget: Budget;
  depth: number;
  profiles: Record<string, AgentProfile>;
  toolRegistry: ToolRegistry;
  skillsTools: Tool[];
  runnerFactory: (p: AgentProfile, depth: number, fraction: number) => ChildRunner;
  withEagerSkills: (p: AgentProfile) => AgentProfile;
}

type Assignment = { agent?: unknown; task?: unknown };
type RunResult = [agent: string, task: string, ok: boolean, output: string];

export function teamTools(deps: TeamDeps): Tool[] {
  const { log, budget, depth, profiles, toolRegistry, skillsTools } = deps;
  const delegable: Record<string, AgentProfile> = {};
  for (const [n, p] of Object.entries(profiles)) if (n !== "manager") delegable[n] = p;

  const runOne = async (agent: string, task: string): Promise<RunResult> => {
    let profile = delegable[agent];
    if (!profile) {
      return [
        agent,
        task,
        false,
        `ERRO: agente '${agent}' não existe. Disponíveis: ${JSON.stringify(Object.keys(delegable).sort())}`,
      ];
    }
    profile = deps.withEagerSkills(profile);
    const fraction = 0.3 / Math.max(1, Object.keys(delegable).length);
    const child = deps.runnerFactory(profile, depth + 1, fraction);
    let subset: ToolRegistry;
    if (profile.runtime === "model") {
      subset = profile.tools.length ? toolRegistry.subset(profile.tools) : toolRegistry;
      for (const t of skillsTools) subset.add(t);
    } else {
      subset = toolRegistry; // o claude -p traz as próprias ferramentas
    }
    const res = await child.run(profile, subset, task);
    return [agent, task, res.ok, res.output];
  };

  const spawnTeam = async (args: Record<string, unknown>): Promise<string> => {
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
    const items = parsed as Assignment[];
    log.emit("spawn_team", { n: items.length, agents: items.map((i) => i.agent) });
    const results = await Promise.all(
      items.map((i) => runOne(String(i.agent ?? ""), String(i.task ?? ""))),
    );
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
        },
        required: ["assignments"],
      },
      fn: spawnTeam,
    },
  ];
}
