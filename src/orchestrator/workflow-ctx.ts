// O `Ctx` que um workflow declarativo recebe: `agent` (perfil com eager skills, contexto do
// projeto e `<run_context>` da fase), `worker` (worker isolado com capacidades e contrato de
// design), `gates` e `sh` pelas operações do run.
import type { buildOperations } from "../operations/factory.ts";
import { environmentOf, withNetworkAccess, workerEnvironment } from "../prompts/run-context.ts";
import { scopeCatalog } from "../skills/loader.ts";
import { inlineNamedSkills, stateRoutedSkillsText } from "../skills/routing.ts";
import { runStructured } from "../subagents/structured.ts";
import { confineWrites } from "../tools/confine.ts";
import { proxyPorts } from "../tools/web.ts";
import { runGates } from "../validation/gates.ts";
import { withWikiCatalog, withoutWikiCatalog } from "../wiki/briefing.ts";
import { runWorker } from "../workers/runner.ts";
import type { Ctx, Workflow, RunState as WorkflowRunState } from "../workflows/types.ts";
import { type DesignRun, type OrchestratorWiring, joinBlocks } from "./types.ts";

export type WorkflowCtxWiring = Pick<
  OrchestratorWiring,
  | "cfg"
  | "log"
  | "spend"
  | "hooks"
  | "runDir"
  | "webAccess"
  | "workerDeps"
  | "context"
  | "budget"
  | "registry"
  | "profiles"
  | "skills"
  | "mergeInProgress"
  | "skillsTools"
  | "lspHub"
  | "images"
  | "withEagerSkills"
  | "toolsOf"
  | "runnerFor"
  | "budgetFor"
  | "runContextFor"
  | "envSetup"
>;

/** Perfis que veem o catálogo inteiro da wiki: planejam, curam ou fazem o onboarding (P2, C2). */
export const FULL_WIKI_PROFILES: ReadonlySet<string> = new Set(["planner", "curator", "onboarder"]);

/** Ctx de um workflow: agentes e workers recebem o contexto do projeto e o `<run_context>`. */
export function workflowCtx(
  w: WorkflowCtxWiring,
  workflow: Workflow,
  state: WorkflowRunState,
  design: DesignRun,
  input: Record<string, unknown>,
  ops: ReturnType<typeof buildOperations>,
): Ctx {
  return {
    cfg: w.cfg,
    input,
    log: w.log,
    spend: w.spend,
    budget: w.budget(),
    hooks: w.hooks,
    registry: w.registry(),
    runDir: w.runDir,
    state,
    agent: async (profileName, instruction, opts = {}) => {
      const base = w.profiles()[profileName];
      if (!base)
        throw new Error(
          `perfil '${profileName}' não encontrado em ${w.cfg.agentsDir}/${profileName}.md`,
        );
      const profile = w.withEagerSkills({ ...base, model: opts.model ?? base.model });
      const budget = w.budgetFor(opts);
      const runner = w.runnerFor(profile, 0, { budget });
      // SPEC-0013 Q36: fase confinada (PLAN) — escrita só nos `writePaths`, e o <run_context>
      // diz isso no lugar de "o projeto inteiro".
      const confined = opts.writePaths;
      // ADR-0032: REPRODUCE/SIMPLIFY mantêm o `run_command` para os comandos de teste.
      const commands = confined ? opts.commands : undefined;
      const tools = confined
        ? confineWrites(w.toolsOf(profile), confined, commands ? { commands } : {})
        : w.toolsOf(profile);
      const runContext = w.runContextFor({
        workflow: workflow.name,
        phase: state.phase,
        profile,
        tools,
        budget,
        ...(confined
          ? {
              environment: {
                ...withNetworkAccess(environmentOf(w.cfg.operations), profile.network ?? "none"),
                writable: `${confined.join(", ") || "nothing"} (file tools refuse any other write with BLOCKED)`,
              },
              ...(commands ? { commands } : {}),
            }
          : {}),
        history: state.history,
        correctionLoops: state.correctionLoops,
        ...(opts.handoff ? { handoff: opts.handoff } : {}),
      });
      // P2 (C2): o contexto padrão leva o `<wiki>` enxuto quando a wiki é grande; quem precisa do
      // mapa inteiro (planner, curator, onboarder) recebe o catálogo completo de volta.
      const fullWiki = state.data.wikiCatalog as string | undefined;
      const rawTail = state.data.contextTail as string | undefined;
      const tail =
        rawTail && fullWiki && FULL_WIKI_PROFILES.has(profileName)
          ? withWikiCatalog(rawTail, fullWiki)
          : rawTail;
      // ADR-0033 (rota T): quem não tem `skill_open` (o `main`) recebe o corpo da skill que a
      // instrução ou o handoff mandam abrir; sem isso a ordem caía numa ferramenta inexistente.
      // Rotas de estado (STATE_ROUTES): merge parado na partida nomeia `conflitos-de-merge`, e o
      // `--ui` com contrato aplicado nomeia `frontend-web`, para o `main` no IMPLEMENT/CORRECT; o
      // corpo chega pelo mesmo `inlineNamedSkills`.
      const byState = stateRoutedSkillsText(
        {
          profile: profileName,
          phase: state.phase,
          mergeInProgress: w.mergeInProgress?.() === true,
          uiDesign: design.applied,
        },
        w.skills(),
      );
      const given = byState ? `${instruction}\n\n${byState}` : instruction;
      const inlined = tools.get("skill_open")
        ? ""
        : inlineNamedSkills(`${given}\n${opts.handoff ?? ""}`, w.skills(), base.eagerSkills);
      const task = inlined ? `${given}\n\n${inlined}` : given;
      // SPEC-0013 Q34: perfil com `output_schema` é validado aqui também (mesmo nudge e falha
      // `output_schema` do `delegate`/`spawn_team`); sem schema, `runStructured` só repassa.
      return runStructured(runner, profile, tools, task, w.log, {
        // Q41: estável → `<run_context>` → volátil (wiki, design); ver `withRunContext`.
        // ADR-0033: o contexto do run traz o catálogo padrão; este agente vê o do seu perfil.
        extraContext: joinBlocks(
          scopeCatalog(
            opts.extraContext ?? (state.data.context as string | undefined) ?? "",
            w.skills(),
            profile,
          ),
          runContext,
          tail && opts.wiki === false ? withoutWikiCatalog(tail) : tail,
        ),
        // SPEC-0015 I1: cada execução do `main` (inclusive correção) vê as imagens da tarefa.
        ...(profileName === "main" && w.images().length ? { images: w.images() } : {}),
        ...(opts.explorationLastCall ? { explorationLastCall: true } : {}),
      });
    },
    worker: async (name, task, opts = {}) => {
      await w.context.assertWorkerReadsDesign(design, name, opts.grant);
      return runWorker(
        name,
        // `model` casa com WorkerRunOptions.model (trilha A1); spread condicional evita
        // enviar a chave quando ausente.
        { task, grant: opts.grant, ...(opts.model ? { model: opts.model } : {}) },
        {
          root: w.cfg.projectRoot,
          ops,
          log: w.log,
          profiles: w.profiles(),
          skills: w.skills(),
          skillsTools: w.skillsTools(),
          lsp: w.lspHub(),
          runnerFor: (profile) => w.runnerFor(profile, 0, { worker: true }),
          web: { ledger: w.webAccess, blockedPorts: proxyPorts(w.cfg.llm.baseUrl) },
          extraContext: state.data.context as string,
          gateCommands: w.cfg.gates.filter((g) => g.enabled !== false).map((g) => g.cmd),
          // Q41: o runner do worker junta `extraContext` (estável) e isto; a parte volátil
          // vem depois do `<run_context>`, como no agente.
          runContext: (profile, capability) =>
            joinBlocks(
              w.runContextFor({
                workflow: workflow.name,
                phase: state.phase,
                profile,
                budget: w.budget(),
                environment: workerEnvironment(capability),
                commands: capability.tools.includes("run_command")
                  ? capability.allowCommands
                  : null,
                // P2 (C4): worker sem caminho de escrita (reader, test-runner) é só leitura.
                ...(capability.writePaths.length === 0 ? { readOnly: true } : {}),
                history: state.history,
                correctionLoops: state.correctionLoops,
                ...(opts.handoff ? { handoff: opts.handoff } : {}),
              }),
              state.data.contextTail as string | undefined,
            ),
          ...w.workerDeps,
        },
      );
    },
    gates: (specs) =>
      runGates(specs ?? w.cfg.gates, w.cfg.projectRoot, {
        ops,
        ...(w.envSetup ? { setup: w.envSetup } : {}),
      }),
    sh: async (cmd) => {
      const result = await ops.run(cmd, w.cfg.operations.timeout);
      return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
    },
  };
}
