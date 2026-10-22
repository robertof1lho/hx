// paridade: reference/harness/tools/team.py
// spawn_team: o primitivo de map-reduce-and-manage. O gerente só pode mandar uma
// lista de tarefas para trabalhadores nomeados e receber os relatórios de volta.
// Nada de comunicação direta entre filhos. Paralelismo de verdade: Promise.all
// (cada child.run() aguarda um fetch), não sequencial disfarçado.
// ADR-0034: `select: "best"` roda N candidatos na MESMA tarefa, cada um no seu worktree, e
// aplica no máximo um patch, escolhido pelo `selection-judge` com a ordem trocada.
// decisão: ADR-0034
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Budget } from "../kernel/budget.ts";
import type { EventLog } from "../kernel/events.ts";
import type { Message } from "../kernel/llm.ts";
import type { AgentResult } from "../kernel/loop.ts";
import {
  type ChildWorktree,
  type JudgingDir,
  addJudgingDir,
  addWorktree,
  applyPatches,
} from "../operations/worktree.ts";
import type { TeamIsolation } from "../prompts/run-context.ts";
import { type AgentProfile, profileTools } from "../subagents/profiles.ts";
import { runStructured } from "../subagents/structured.ts";
import type { Tool, ToolContext, ToolRegistry } from "./registry.ts";
import {
  type JudgedCandidate,
  SELECTION_JUDGE,
  decideSelection,
  parseSelection,
  selectionRequest,
  shuffle,
} from "./select.ts";
import {
  BLOCKED_INFERRED_NOTE,
  type ChildOutcome,
  FAILED_NOTE,
  childMessage,
  childOutcome,
  judgeVerdict,
  statusFields,
  statusTags,
  thrownReason,
  watchChild,
} from "./subagent.ts";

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
  /**
   * ADR-0034: habilita `select: "best"` (exige `worktree`). `runGates(cwd)` roda os portões no
   * diretório do candidato, em código; `random` embaralha os ids (testes: semente fixa).
   */
  select?: {
    runGates: (cwd: string) => Promise<{ passed: boolean; summary: string }>;
    random?: () => number;
  };
  /** `<run_context>` do filho (.ai/PROMPTING.md); com ele, a tarefa vai em `<task>`. */
  runContext?: (profile: AgentProfile, tools: ToolRegistry, isolation?: TeamIsolation) => string;
  /** `<project_instructions>` do filho que edita arquivos (ver `SubagentDeps`). */
  projectInstructions?: (profile: AgentProfile) => string | null;
  /**
   * Corpo da skill `conflitos-de-merge` (`CONFLICT_SKILL`), quando o projeto a tem: vai junto do
   * 1º `CONFLICT:` do run, porque o gerente não tem `skill_open`. Ausente, nada é acrescentado.
   */
  conflictProcedure?: string;
}

/** A skill que resolve um patch recusado; o gerente a recebe com o 1º `CONFLICT:`. */
export const CONFLICT_SKILL = "conflitos-de-merge";

/**
 * Bloco anexado ao resultado com `CONFLICT:`: o procedimento inteiro na 1ª vez do run (estas
 * ferramentas são montadas por run), depois só a referência a ele.
 */
export function conflictProcedureBlock(body: string, first: boolean): string {
  if (!first)
    return `## conflict procedure\nFollow the \`${CONFLICT_SKILL}\` procedure given with the first CONFLICT: result above.`;
  return `## conflict procedure\nA patch above was refused with CONFLICT: and none of it is in the tree. Integrate it by following this procedure (the \`${CONFLICT_SKILL}\` skill); it is given once per run.\n\n<skill name="${CONFLICT_SKILL}">\n${body.trim()}\n</skill>`;
}

type Assignment = { agent?: unknown; task?: unknown };
type RunResult = [
  agent: string,
  task: string,
  ok: boolean,
  output: string,
  span: ChildSpan | null,
  reason: string,
  /** Status do filho (Tarefa J): linha de status do relatório ou BLOCKED pelo rastro. */
  outcome?: ChildOutcome,
  /** ADR-0034: veredito de juiz no relatório (`APPROVED`, `INCOMPLETE`…), quando há. */
  verdict?: string,
];

function requireWorktree(deps: TeamDeps): NonNullable<TeamDeps["worktree"]> {
  if (!deps.worktree) throw new Error("isolation 'worktree' is not supported in this run");
  return deps.worktree;
}

/** Falha da seleção best-of-N: o que o gerente lê (nada foi aplicado). */
const SELECTION_FAILED_NOTE =
  "Nothing was applied. Unless a later best-of-N selection applies a winner, the run will not end as completed; retry with a clearer task or report it as pending.";

export function teamTools(deps: TeamDeps): Tool[] {
  const { log, budget, depth, profiles, toolRegistry, skillsTools } = deps;
  /** O procedimento de conflito já foi entregue neste run (`conflictProcedureBlock`). */
  let procedureSent = false;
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
    isolation: TeamIsolation | undefined = wt ? "worktree" : undefined,
    /**
     * Outro membro do time roda o mesmo perfil: os eventos do loop só trazem o nome do perfil,
     * então os vetos não são atribuíveis a um deles e o status vem só do relatório.
     */
    shared = false,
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
    const message = childMessage(
      task,
      deps.runContext?.(profile, subset, isolation),
      deps.projectInstructions?.(profile),
    );
    const watched = watchChild(log, profile.name, subset);
    try {
      const raw = await runStructured(child, profile, watched.tools, message, log);
      const trace = watched.stop();
      if (shared) trace.blocked = [];
      const res = childOutcome(raw, trace, task);
      const verdict = res.ok ? judgeVerdict(profile, res.output) : undefined;
      return [agent, task, res.ok, res.output, span, res.reason, res, verdict];
    } catch (e) {
      watched.stop();
      // Q54.6: um filho que lança vira resultado com falha (e `child_done ok=false`), em vez de
      // derrubar o `spawn_team` inteiro sem nenhum `child_done` para o desfecho do run.
      const why = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      return [agent, task, false, `ERROR: ${why}`, span, thrownReason(e)];
    }
  };

  /** Gasto por filho (Q15.3): soma `llm_call.usd` pelo nome do agente enquanto o time roda. */
  const trackSpend = () => {
    const usdByAgent = new Map<string, number>();
    const names = new Set(Object.keys(delegable));
    const unsubscribe = log.subscribe((rec) => {
      if (rec.kind !== "llm_call") return;
      const a = String(rec.agent ?? "");
      if (!names.has(a)) return;
      usdByAgent.set(a, (usdByAgent.get(a) ?? 0) + Number(rec.usd ?? 0));
    });
    return { usdByAgent, unsubscribe };
  };

  /** `child_done` de cada filho com a parcela do gasto; devolve a soma (`team_spend`). */
  const emitChildDone = (
    results: RunResult[],
    usdByAgent: Map<string, number>,
    extra: Record<string, unknown> = {},
  ): number => {
    // irmãos homônimos dividem a parcela (a soma segue exata)
    const runsPerAgent = new Map<string, number>();
    for (const r of results) if (r[4]) runsPerAgent.set(r[0], (runsPerAgent.get(r[0]) ?? 0) + 1);
    let childrenUsd = 0;
    for (const [agent, , ok, , span, reason, outcome, verdict] of results) {
      if (!span) continue;
      const share = (usdByAgent.get(agent) ?? 0) / (runsPerAgent.get(agent) ?? 1);
      childrenUsd += share;
      // `reason`: o desfecho do `--agentic` lê o motivo da falha (Q52).
      log.emit("child_done", {
        ...span,
        agent,
        ok,
        reason,
        ...(outcome ? statusFields(outcome) : {}),
        ...(verdict ? { verdict } : {}),
        spendUsd: share,
        ...extra,
      });
    }
    return childrenUsd;
  };

  /** Perfis que aparecem em mais de uma atribuição deste time (ver `shared` em `runOne`). */
  const homonyms = (items: Assignment[]): ((agent: string) => boolean) => {
    const count = new Map<string, number>();
    for (const i of items) {
      const a = String(i.agent ?? "");
      count.set(a, (count.get(a) ?? 0) + 1);
    }
    return (agent) => (count.get(agent) ?? 0) > 1;
  };

  const spawnBest = async (items: Assignment[], ctx?: ToolContext): Promise<string> => {
    const wtCfg = deps.worktree;
    const sel = deps.select;
    const shared = homonyms(items);
    if (!wtCfg || !sel) {
      return "ERROR: select 'best' needs worktree isolation, which this run does not support (no local git repository, or the operations backend is not local). No worker was started.";
    }
    if (items.length < 2) {
      return "ERROR: select 'best' needs at least 2 assignments, one per candidate. No worker was started.";
    }
    const task = String(items[0]?.task ?? "");
    if (items.some((i) => String(i.task ?? "") !== task)) {
      return "ERROR: select 'best' runs every candidate on the SAME assignment: all 'task' values must be identical (the agents may differ). No worker was started.";
    }
    const judgeBase = delegable[SELECTION_JUDGE];
    if (!judgeBase) {
      return `ERROR: select 'best' needs the '${SELECTION_JUDGE}' profile, which is not available in this run. No worker was started.`;
    }
    log.emit("spawn_team", {
      n: items.length,
      agents: items.map((i) => i.agent),
      select: "best",
    });
    const { usdByAgent, unsubscribe } = trackSpend();
    const wts: ChildWorktree[] = [];
    let judging: JudgingDir | undefined;
    // N candidatos + 2 chamadas do juiz dividem os 30% do time.
    const fraction = 0.3 / (items.length + 2);
    const labels = items.map((i, idx) => `${String(i.agent ?? "")}#${idx}`);
    const discarded: string[] = [];
    let results: RunResult[] = [];
    const finish = (
      applied: boolean,
      reason: string,
      fields: Record<string, unknown> = {},
    ): void => {
      log.emit("selection", {
        applied,
        reason,
        candidates: items.length,
        discarded,
        ...fields,
      });
    };
    try {
      for (const [idx, i] of items.entries()) {
        const label = `cand-${String(i.agent ?? "")}-${idx}`;
        wts.push(
          await addWorktree(wtCfg.repoRoot, label, (n) =>
            log.emit("node_modules_copy", { label, ...n }),
          ),
        );
      }
      results = await Promise.all(
        items.map((i, idx) =>
          runOne(
            String(i.agent ?? ""),
            task,
            idx,
            fraction,
            ctx?.deadline,
            wts[idx],
            "candidate",
            shared(String(i.agent ?? "")),
          ),
        ),
      );
      if (ctx?.signal?.aborted) {
        finish(false, "interrupted");
        return "ERROR: best-of-N interrupted; nothing was applied.";
      }
      // Portões em código, em cada candidato; quem falha (ou não mudou nada) sai antes do juiz.
      const survivors: { idx: number; wt: ChildWorktree; patch: string; gates: string }[] = [];
      for (const [idx, wt] of wts.entries()) {
        const r = results[idx];
        const label = labels[idx] ?? String(idx);
        if (!r?.[2]) {
          discarded.push(`${label}: worker failed (${r?.[5] ?? "unknown"})`);
          continue;
        }
        const patch = await wt.patch();
        if (!patch.trim()) {
          discarded.push(`${label}: no changes`);
          continue;
        }
        const gates = await sel.runGates(wt.path);
        log.emit("candidate_gates", { label, passed: gates.passed, summary: gates.summary });
        if (!gates.passed) {
          discarded.push(`${label}: gates failed (${gates.summary})`);
          continue;
        }
        survivors.push({ idx, wt, patch, gates: gates.summary });
      }
      if (!survivors.length) {
        const reason = "no candidate passed the gates";
        finish(false, reason);
        return report(false, `${reason}.`);
      }
      // Ids neutros embaralhados: nem o agente nem a ordem das atribuições chegam ao juiz.
      const shuffled = shuffle(survivors, sel.random ?? Math.random);
      judging = await addJudgingDir(wtCfg.repoRoot);
      mkdirSync(join(judging.path, "patches"), { recursive: true });
      const byId = new Map<string, (typeof survivors)[number]>();
      const listed: JudgedCandidate[] = [];
      for (const [k, s] of shuffled.entries()) {
        const id = `C${k + 1}`;
        await judging.adopt(s.wt, id);
        writeFileSync(join(judging.path, "patches", `${id}.patch`), s.patch);
        byId.set(id, s);
        listed.push({ id, dir: id, patchFile: `patches/${id}.patch`, gates: s.gates });
      }
      const ids = listed.map((c) => c.id);
      const base = wts[0]?.base ?? "";
      const orders = listed.length > 1 ? [listed, [...listed].reverse()] : [listed];
      const winners: string[] = [];
      for (const [k, order] of orders.entries()) {
        const out = await judgeOnce(judgeBase, judging.path, task, base, order, k, fraction, ctx);
        if (!out.ok) {
          const reason = `selection judge failed: ${out.reason}`;
          finish(false, reason, { ids });
          return report(false, `${reason}.`);
        }
        winners.push(out.winner);
      }
      const decision = decideSelection(winners[0] ?? "", winners.at(-1) ?? "", ids);
      if (!decision.ok) {
        finish(false, decision.reason, { ids, winners });
        return report(false, `${decision.reason}.`);
      }
      const chosen = byId.get(decision.winner);
      const chosenLabel = chosen ? (labels[chosen.idx] ?? "") : "";
      const [outcome] = await applyPatches(wtCfg.repoRoot, [
        { label: chosenLabel, patch: chosen?.patch ?? "" },
      ]);
      log.emit("worktree_patch", { label: chosenLabel, ok: outcome?.ok === true });
      if (!outcome?.ok) {
        const reason = `the winner's patch did not apply: ${outcome?.detail ?? "unknown"}`;
        finish(false, reason, { ids, winners, winner: decision.winner });
        return report(false, `${reason}.`);
      }
      finish(true, "applied", { ids, winners, winner: decision.winner, worker: chosenLabel });
      const r = chosen ? results[chosen.idx] : undefined;
      return report(
        true,
        `applied candidate ${decision.winner} (worker ${chosenLabel}); the selection judge chose it in both orders.`,
        r?.[3],
      );
    } finally {
      unsubscribe();
      // Sondas e candidatos somem em sucesso, erro e abort (Q30.3).
      await judging?.remove();
      await Promise.all(wts.map((w) => w.remove()));
      const childrenUsd = emitChildDone(results, usdByAgent, { candidate: true });
      log.emit("team_spend", { parentSpanId, agentPath: basePath, childrenUsd });
    }

    function report(applied: boolean, headline: string, winnerReport?: string): string {
      const lines = [
        applied ? `## best-of-N: ${headline}` : `ERROR: best-of-N applied nothing: ${headline}`,
      ];
      if (discarded.length) {
        lines.push(`Discarded before the judge:\n${discarded.map((d) => `- ${d}`).join("\n")}`);
      }
      if (applied && winnerReport) lines.push(`## winner's report\n${winnerReport}`);
      if (!applied) lines.push(SELECTION_FAILED_NOTE);
      return lines.join("\n\n");
    }
  };

  /** Uma chamada do `selection-judge` com os candidatos na ordem dada. */
  const judgeOnce = async (
    base: AgentProfile,
    root: string,
    task: string,
    baseSha: string,
    order: JudgedCandidate[],
    call: number,
    fraction: number,
    ctx?: ToolContext,
  ): Promise<{ ok: true; winner: string } | { ok: false; reason: string }> => {
    const profile = deps.withEagerSkills(base);
    const span: ChildSpan = {
      parentSpanId,
      spanId: newSpanId(),
      agentPath: `${basePath}/${SELECTION_JUDGE}#${call}`,
    };
    const child = deps.runnerFactory(profile, depth + 1, fraction, span, ctx?.deadline);
    const subset = profileTools(requireWorktree(deps).toolsFor(root), profile);
    const request = selectionRequest(task, baseSha, order);
    const message = deps.runContext
      ? `${deps.runContext(profile, subset, "selection")}\n\n${request}`
      : request;
    log.emit("child_start", { ...span, agent: SELECTION_JUDGE, task: "best-of-N selection" });
    try {
      const res = await runStructured(child, profile, subset, message, log);
      log.emit("child_done", {
        ...span,
        agent: SELECTION_JUDGE,
        ok: res.ok,
        reason: res.reason,
        candidate: true,
      });
      if (!res.ok) return { ok: false, reason: res.reason || "not_ok" };
      const parsed = parseSelection(res.output);
      if (!parsed) return { ok: false, reason: "output_schema" };
      log.emit("selection_judge", {
        call,
        order: order.map((c) => c.id),
        winner: parsed.winner,
        ranking: parsed.ranking,
        confidence: parsed.confidence,
        decided_by: parsed.decidedBy,
      });
      return { ok: true, winner: parsed.winner };
    } catch (e) {
      const reason = `${thrownReason(e)}: ${e instanceof Error ? e.message : String(e)}`;
      log.emit("child_done", {
        ...span,
        agent: SELECTION_JUDGE,
        ok: false,
        reason: thrownReason(e),
        candidate: true,
      });
      return { ok: false, reason: reason.slice(0, 300) };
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
    const select = args.select ?? "all";
    if (select !== "all" && select !== "best") {
      return `ERROR: invalid select '${String(select)}'. Use "all" or "best".`;
    }
    if (select === "best") return spawnBest(parsed as Assignment[], ctx);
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
    const { usdByAgent, unsubscribe } = trackSpend();
    const wts: (ChildWorktree | undefined)[] = [];
    let results: RunResult[];
    let applied: string[] = [];
    let conflict = "";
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
      const shared = homonyms(items);
      results = await Promise.all(
        items.map((i, idx) =>
          runOne(
            String(i.agent ?? ""),
            String(i.task ?? ""),
            idx,
            fraction,
            ctx?.deadline,
            wts[idx],
            undefined,
            shared(String(i.agent ?? "")),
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
        if (deps.conflictProcedure && outcomes.some((o) => o.detail.startsWith("CONFLICT:"))) {
          conflict = conflictProcedureBlock(deps.conflictProcedure, !procedureSent);
          procedureSent = true;
        }
      }
    } finally {
      unsubscribe();
      // remoção garantida em sucesso, erro e abort (Q30.3)
      await Promise.all(wts.map((w) => w?.remove()));
    }
    const childrenUsd = emitChildDone(results, usdByAgent);
    log.emit("team_spend", { parentSpanId, agentPath: basePath, childrenUsd });
    // ordena por agente antes de juntar (determinismo — risco #4 da spec)
    results.sort((x, y) => {
      if (x[0] < y[0]) return -1;
      if (x[0] > y[0]) return 1;
      return 0;
    });
    return results
      .map(([agent, task, ok, output, , , outcome]) => {
        const tags = outcome ? statusTags(outcome, " ").join("") : "";
        const inferred = outcome?.inferred ? `\n${BLOCKED_INFERRED_NOTE}` : "";
        return `## ${agent} ${ok ? "✓" : "✗"}${tags}\ntask: ${task.slice(0, 150)}\n${output}${ok ? "" : `${inferred}\n${FAILED_NOTE}`}`;
      })
      .concat(applied.length ? [`## patches\n${applied.join("\n")}`] : [])
      .concat(conflict ? [conflict] : [])
      .join("\n\n");
  };

  const best =
    deps.worktree && deps.select && delegable[SELECTION_JUDGE]
      ? '\nWith select "best", every assignment carries the SAME task (agents may differ): each worker attempts it in its own git worktree, candidates that fail the validation gates are dropped, and an independent selection judge picks one; only the winner\'s patch is applied, and nothing is applied when the judge finds no winner.'
      : "";
  // A lista de alvos fica só no `delegate` (`targetListing`): todo perfil com spawn_team também
  // tem delegate (teste em perfis-repo), e repeti-la custava ~1,4k tokens por chamada do gerente.
  const description = `Run several independent tasks in parallel on named workers and return all their reports together, sorted by agent. Use it only for work with no dependency between tasks (different files or modules, no shared edits); for sequential steps, call \`delegate\` once per step, in order. Each worker sees only its own task text, never your history or the other workers; together the workers get about 30% of your budget, split evenly across the assignments.${best}\nWorkers: the agents listed in the \`delegate\` description.`;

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
          ...(best
            ? {
                select: {
                  type: "string",
                  enum: ["all", "best"],
                  description:
                    "'best': best-of-N — 2 or more assignments with the same task; at most one patch (the judged winner) is applied. Default 'all': every assignment is independent.",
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
