// Fiação das ferramentas do run: o registro que todo perfil recorta (`profileTools`) — fs,
// busca, shell, notas, inspeção, memória, web, MCP de terceiros, LSP, skills, delegate, agentic e
// spawn_team (com worktree por filho no backend local).
import { type Config, memoryActive } from "../config/index.ts";
import type { Budget, Spend } from "../kernel/budget.ts";
import type { EventLog } from "../kernel/events.ts";
import type { AgentLike } from "../kernel/loop.ts";
import type { Runner } from "../kernel/runners.ts";
import type { LspHub } from "../lsp/client.ts";
import type { McpServerHandle } from "../mcp/client.ts";
import { MemoryHttpClient } from "../memory/client.ts";
import { memoryTools } from "../memory/tools.ts";
import { buildOperations } from "../operations/factory.ts";
import { LocalOperations } from "../operations/local.ts";
import type { TeamIsolation } from "../prompts/run-context.ts";
import { type Skill, skillTools } from "../skills/loader.ts";
import type { AgentProfile } from "../subagents/profiles.ts";
import { agenticTools } from "../tools/agentic.ts";
import { Sandbox, fsTools } from "../tools/fs.ts";
import { inspectTools } from "../tools/inspect.ts";
import { lspTools } from "../tools/lsp.ts";
import { mcpTools } from "../tools/mcp.ts";
import { noteTools } from "../tools/notes.ts";
import { type Tool, ToolRegistry } from "../tools/registry.ts";
import { searchTools } from "../tools/search.ts";
import { shellTools } from "../tools/shell.ts";
import { editsProjectFiles, subagentTools } from "../tools/subagent.ts";
import { CONFLICT_SKILL, teamTools } from "../tools/team.ts";
import { type WebAccessLedger, proxyPorts, webTools } from "../tools/web.ts";
import { noGates, runGates } from "../validation/gates.ts";
import { type EnvSetup, setupNote } from "../validation/setup.ts";
import { ProjectContext } from "./project-context.ts";

export interface RunToolsDeps {
  cfg: Config;
  runDir: string;
  log: EventLog;
  yolo: boolean;
  llm: AgentLike;
  spend: Spend;
  budget: Budget;
  profiles: Record<string, AgentProfile>;
  skills: Record<string, Skill>;
  webAccess: WebAccessLedger;
  mcpServers: readonly McpServerHandle[];
  /** SPEC-0017: servidores LSP do run (`[[lsp.servers]]`); ausente = sem ferramentas `lsp_*`. */
  lspHub?: LspHub;
  /** ADR-0038: setup das dependências antes dos portões e do `run_command` do agente. */
  envSetup?: EnvSetup;
  runnerFor(
    profile: AgentProfile,
    depth: number,
    opts: { fraction?: number; deadline?: number },
  ): Runner;
  withEagerSkills(profile: AgentProfile): AgentProfile;
  childRunContext(
    profile: AgentProfile,
    tools: ToolRegistry,
    kind: "delegate" | "team",
    isolation?: TeamIsolation,
  ): string;
}

/** Monta o registro de ferramentas do run; `skillsTools` vai também aos workers. */
export function buildRunTools(d: RunToolsDeps): { registry: ToolRegistry; skillsTools: Tool[] } {
  const ops = buildOperations(d.cfg.projectRoot, d.cfg.operations);
  const sandbox = new Sandbox(ops);
  const reg = new ToolRegistry();
  for (const t of fsTools(sandbox, { onEdit: d.cfg.onEdit ?? [] })) reg.add(t);
  for (const t of searchTools(sandbox)) reg.add(t);
  const setup = d.envSetup;
  // ADR-0038: o shell do agente roda depois do setup (manifesto novo → dependências instaladas).
  const beforeRun = setup ? async () => setupNote(await setup.ensure(), d.cfg.setup) : undefined;
  for (const t of shellTools(sandbox, d.cfg.allowCommands, {
    yolo: d.yolo,
    ...(beforeRun ? { beforeRun } : {}),
  }))
    reg.add(t);
  for (const t of noteTools(d.runDir)) reg.add(t);
  for (const t of inspectTools(d.runDir)) reg.add(t);
  if (memoryActive(d.cfg.memory)) {
    const client = new MemoryHttpClient(d.cfg.memory.url, process.env[d.cfg.memory.tokenEnv] ?? "");
    for (const t of memoryTools(client, d.cfg.memory.project)) reg.add(t);
  }
  // NET: no registry do run, mas `profileTools` só as entrega a perfil com `network: open`.
  for (const t of webTools({
    log: d.log,
    ledger: d.webAccess,
    blockedPorts: proxyPorts(d.cfg.llm.baseUrl),
  }))
    reg.add(t);
  // SPEC-0015 M1: `mcp__<servidor>__<ferramenta>`, fora do jail como o ai-memory; só chegam a
  // perfil que as lista (`profileTools`). Os filhos stdio morrem no fim do run (`McpHub`).
  for (const t of mcpTools(d.mcpServers)) reg.add(t);
  // SPEC-0017: `lsp_*` só com `[[lsp.servers]]`; o servidor roda no host, fora do jail, e lê o
  // arquivo da raiz local do projeto (caminho contido nela, symlink incluído).
  if (d.lspHub) {
    const local = new Sandbox(d.cfg.projectRoot);
    for (const t of lspTools(d.lspHub, {
      root: d.cfg.projectRoot,
      resolve: (rel) => local.resolve(rel),
    }))
      reg.add(t);
  }
  const skillsList = skillTools(d.skills, d.cfg.projectRoot);
  // Filho de delegate/spawn_team que edita arquivos recebe o AGENTS.md (só `<run_context>` e
  // `<task>` chegavam: o implementer escrevia código sem as convenções). Sem catálogo da wiki nem
  // CONTEXT.md: o vocabulário vem na tarefa do pai e o arquivo está a um `read_file`.
  const instructions = new ProjectContext(d.cfg, d.log);
  const projectInstructions = (p: AgentProfile): string | null =>
    editsProjectFiles(p) ? instructions.instructionsDoc() : null;
  for (const t of skillsList) reg.add(t);
  for (const t of subagentTools({
    llm: d.llm,
    log: d.log,
    spend: d.spend,
    budget: d.budget,
    depth: 0,
    profiles: d.profiles,
    toolRegistry: reg,
    skillsTools: skillsList,
    runnerFactory: (p, depth, frac, deadline) =>
      d.runnerFor(p, depth, { fraction: frac, deadline }),
    withEagerSkills: d.withEagerSkills,
    runContext: (p, tools) => d.childRunContext(p, tools, "delegate"),
    projectInstructions,
  })) {
    reg.add(t);
  }
  for (const t of agenticTools(d.cfg, d.log, setup ? { setup } : {})) reg.add(t);
  // `conflitos-de-merge` vai com o 1º `CONFLICT:` do `spawn_team` (o gerente não tem `skill_open`).
  const conflictSkill = d.skills[CONFLICT_SKILL];
  for (const t of teamTools({
    log: d.log,
    budget: d.budget,
    depth: 0,
    profiles: d.profiles,
    toolRegistry: reg,
    skillsTools: skillsList,
    runnerFactory: (p, depth, frac, _span, deadline) =>
      d.runnerFor(p, depth, { fraction: frac, deadline }),
    withEagerSkills: d.withEagerSkills,
    runContext: (p, tools, isolation) => d.childRunContext(p, tools, "team", isolation),
    projectInstructions,
    ...(conflictSkill ? { conflictProcedure: conflictSkill.body } : {}),
    // Q30: isolamento por worktree só com backend local (o worktree vive em tmpdir,
    // fora do que ssh/container/jail enxergam). As ferramentas do filho ficam presas
    // ao worktree (Sandbox com realpath), com a mesma política de shell do pai;
    // delegate/spawn_team/agentic ficam fora porque operariam no root comum.
    ...(d.cfg.operations.backend === "local"
      ? {
          worktree: {
            repoRoot: d.cfg.projectRoot,
            toolsFor: (cwd: string) => {
              const wt = new Sandbox(cwd);
              const child = new ToolRegistry();
              for (const t of fsTools(wt, { onEdit: d.cfg.onEdit ?? [] })) child.add(t);
              for (const t of searchTools(wt)) child.add(t);
              for (const t of shellTools(wt, d.cfg.allowCommands, { yolo: d.yolo })) child.add(t);
              for (const t of noteTools(d.runDir)) child.add(t);
              for (const name of reg.names()) {
                const t = reg.get(name);
                if (t && (name.startsWith("memory_") || name.startsWith("web_"))) child.add(t);
              }
              return child;
            },
          },
          // ADR-0034: best-of-N roda os portões em cada candidato, no worktree dele, em código.
          select: {
            runGates: async (cwd: string) => {
              if (noGates(d.cfg.gates)) return { passed: true, summary: "no gates configured" };
              const report = await runGates(d.cfg.gates, cwd, {
                stopOnFirstFailure: false,
                ops: new LocalOperations(cwd),
              });
              return { passed: report.passed, summary: report.summary() };
            },
          },
        }
      : {}),
  })) {
    reg.add(t);
  }
  return { registry: reg, skillsTools: skillsList };
}
