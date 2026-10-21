// .ai/PROMPTING.md "Run context": o bloco `<run_context>` que o orquestrador injeta na
// primeira mensagem de usuário de todo agente, montado da configuração REAL do run
// (workflow, fase, papel, ambiente, allowlist, portões, orçamento, handoff). Os perfis e as
// skills referem-se a ele pelo nome e não repetem os fatos. Texto para o modelo: inglês.
import type { Budget } from "../kernel/budget.ts";
import { HANDOFF_OPEN, RUN_CONTEXT_CLOSE, RUN_CONTEXT_OPEN } from "../kernel/prompt-cache.ts";
import type { OperationsConfig } from "../operations/factory.ts";
import { describeShell } from "../operations/local.ts";
import type { PermissionMode } from "../permissions/mode.ts";
import type { NetworkAccess } from "../subagents/profiles.ts";
import { allowlistReason, parsePrefixes } from "../tools/shell.ts";
import type { GateSpec } from "../validation/gates.ts";

/** Portão do run: comando do config.toml ou checagem embutida do harness (`builtin`). */
export interface RunGate {
  name: string;
  cmd?: string;
  builtin?: string;
}

export interface RunEnvironment {
  backend: string;
  network: string;
  writable: string;
  readable: string;
  /** ADR-0027 / SPEC-0014 W4: o shell que roda `run_command` e os portões (ausente: não dito). */
  shell?: string;
}

export interface RunBudget {
  maxIterations: number;
  maxLlmCalls: number;
  maxWallSeconds: number;
  /** SPEC-0013 Q51: segundos sem nenhum evento do run até pará-lo (0 = sem limite). */
  maxIdleSeconds: number;
  maxUsd: number;
}

/** Onde o agente está e o que o orquestrador faz depois dele. */
export interface RunPosition {
  /** O que o agente faz nesta fase. */
  now: string;
  /** O que o orquestrador faz quando o agente termina. */
  next: string;
  /** O que o orquestrador espera de volta (forma da mensagem final). */
  expects: string;
}

export interface RunContext {
  workflow: string;
  phase: string;
  role: string;
  position: RunPosition;
  environment: RunEnvironment;
  /** Allowlist do `run_command`, literal; `"any"` com `--unsafe-yolo`; `null` = sem run_command. */
  commands: readonly string[] | "any" | null;
  gates: readonly RunGate[];
  budget: RunBudget;
  handoff?: string;
  /** SPEC-0013 Q55: no `auto`, o agente sabe o que roda sozinho, o piso e quem autoriza. */
  permissions?: { mode: "auto"; authority: boolean; agentic: boolean };
  /** KIT X7: o run começou no meio de um `git merge` parado em conflito. */
  merge?: MergeInProgress;
  /** P2 (C4): filho ou worker sem ferramenta de escrita (reader): `readOnlyView` corta o que
   *  ele não usa (comandos que escrevem ou commitam, portões que não consegue rodar). */
  readOnly?: boolean;
}

export interface MergeCommit {
  sha: string;
  message: string;
}

/** KIT X7: o merge parado, lido pelo harness na partida do run (o modelo pode não ter `git log`). */
export interface MergeInProgress {
  conflicted: string[];
  /** Commits de cada lado desde o merge-base, do mais novo ao mais velho, já cortados. */
  ours: MergeCommit[];
  theirs: MergeCommit[];
  omittedOurs: number;
  omittedTheirs: number;
  /** Nome do lado que entra (`feature`), ou o sha curto do MERGE_HEAD. */
  theirsRef: string;
}

const PIPE_NOTE =
  "a command runs only when its leading tokens match one entry; after `|` the filters head, tail, grep and wc are also allowed";

function limit(value: number, unit: string): string {
  return value > 0 ? `${value} ${unit}` : "no limit";
}

/** `<budget>` com os tetos deste agente (0 = sem teto). */
export function budgetBlock(b: RunBudget): string {
  const usd = b.maxUsd > 0 ? `USD ${b.maxUsd.toFixed(2)}` : "no limit";
  return `<budget>iterations: ${limit(b.maxIterations, "for this agent")}; LLM calls: ${limit(b.maxLlmCalls, "for the whole task")}; wall clock: ${limit(b.maxWallSeconds, "s for the whole task")}; idle: ${limit(b.maxIdleSeconds, "s without any activity stops the task")}; cost: ${usd}. Past half of the iterations a <budget>i/N iterations</budget> reminder is appended; at the limit this agent stops and the phase fails.</budget>`;
}

/** `<validation_gates>`: nome e comando literais, na ordem em que rodam. */
export function gatesBlock(gates: readonly RunGate[]): string {
  const lines = gates.map((g) =>
    g.cmd !== undefined ? `- ${g.name}: ${g.cmd}` : `- ${g.name}: (built-in) ${g.builtin ?? ""}`,
  );
  return `<validation_gates>\n${lines.join("\n") || "(none configured)"}\n</validation_gates>`;
}

/** `<task>`: o pedido original do operador, intacto. */
export function taskBlock(task: string): string {
  return `<task>\n${task.trim()}\n</task>`;
}

function commandsText(commands: RunContext["commands"]): string {
  if (commands === null) return "commands: none (this agent has no run_command tool)";
  if (commands === "any") {
    return "commands: any command (the operator disabled the run_command allowlist with --unsafe-yolo)";
  }
  if (commands.length === 0) return "commands: none allowed (the run_command allowlist is empty)";
  return `commands (run_command allowlist, verbatim; ${PIPE_NOTE}):\n${commands.map((c) => `- ${c}`).join("\n")}`;
}

const AUTO_FLOOR =
  "Hard floor, never allowed for anyone: writing or deleting outside the project root; .env*, credentials files, ~/.ssh and the CLIProxy config; sudo and other privilege escalation; disk/system commands (mkfs, dd of=, shutdown, reboot); git push --force and pushes to main/master.";
const AUTO_DESTRUCTIVE =
  "Destructive actions are rm -r/-f, kill/pkill/killall, find -delete/-exec, git push, git reset --hard, git clean, git checkout/restore over many files, chmod/chown -R, writes to protected paths, and commands the parser cannot check (redirection, `$(`).";

/** Q55: o que muda para o agente no modo auto (no strict, nada é acrescentado). */
export function autoPermissionsText(p: { authority: boolean; agentic: boolean }): string {
  const head =
    "permissions: auto — no human approves actions while you work; the sandbox and the hard floor are the barrier and you decide inside them. Commands outside the allowlist run directly and are logged.";
  const role = p.authority
    ? "You have authority: you may run destructive actions yourself, and you grant them to other agents with `authorize(agent, pattern, reason)` when a child reports `BLOCKED: needs authorization from the manager`; authorize only what the task needs, as narrowly as possible, then delegate again."
    : p.agentic
      ? "You do not have authority: a destructive action returns `BLOCKED: needs authorization from the manager`; do not retry it in another form — put the exact command and why it is needed in your final report so the manager can authorize it."
      : "You do not have authority and no manager is present: a destructive action returns BLOCKED; reach the goal another way or report that the operator must do it.";
  return `${head} ${AUTO_DESTRUCTIVE} ${role} ${AUTO_FLOOR}`;
}

function commitsText(label: string, commits: readonly MergeCommit[], omitted: number): string {
  const lines = commits.map((c) => `- ${c.sha} ${c.message.trim().replace(/\n(?=.)/g, "\n  ")}`);
  if (omitted > 0) lines.push(`(${omitted} older commits not shown)`);
  return `${label}, commits since the merge base, newest first:\n${lines.join("\n") || "(none)"}`;
}

/** KIT X7: `<merge_in_progress>` com os arquivos em conflito e as mensagens dos dois lados. */
export function mergeBlock(m: MergeInProgress): string {
  return [
    "<merge_in_progress>",
    "The work starts in the middle of a `git merge` stopped on conflicts. Both sides were read before you started; each commit message states what that side was for, and the merged result must keep both intents.",
    `conflicted files:\n${m.conflicted.map((f) => `- ${f}`).join("\n") || "(none left)"}`,
    commitsText("ours (HEAD)", m.ours, m.omittedOurs),
    commitsText(`theirs (${m.theirsRef})`, m.theirs, m.omittedTheirs),
    "</merge_in_progress>",
  ].join("\n");
}

/** Ferramentas que escrevem no projeto: um perfil sem nenhuma delas é só leitura (P2, C4). */
export const WRITE_TOOLS: readonly string[] = ["write_file", "edit_file", "commit"];

/** Entradas da allowlist que escrevem no repositório ou no disco: um perfil só leitura não as vê. */
const WRITE_COMMAND =
  /^(?:git\s+(?:add|commit|push|pull|fetch|reset|checkout|restore|switch|stash|merge|rebase|cherry-pick|revert|rm|mv|clean|tag|branch|apply|am|init|clone)|rm|mv|cp|mkdir|rmdir|touch|chmod|chown|ln|tee|truncate)(?:\s|$)/;

/**
 * P2 (C4): o que um perfil só leitura vê de `commands` e dos portões. Os comandos que escrevem
 * saem; um portão fica só se ele consegue rodá-lo: comando do config.toml dentro da allowlist
 * filtrada (ou qualquer um com `any` ou no modo auto, em que comando fora da allowlist roda);
 * portão embutido (`builtin`) e agente sem `run_command` não rodam portão nenhum. Os fatos do
 * ambiente (backend, rede, caminhos legíveis) não mudam.
 */
export function readOnlyView(
  commands: RunContext["commands"],
  gates: readonly RunGate[],
  auto = false,
): { commands: RunContext["commands"]; gates: RunGate[] } {
  if (commands === null) return { commands, gates: [] };
  const kept =
    commands === "any" ? commands : commands.filter((c) => !WRITE_COMMAND.test(c.trim()));
  const prefixes = kept === "any" ? [] : parsePrefixes(kept);
  const runnable = gates.filter(
    (g) =>
      g.cmd !== undefined &&
      (kept === "any" || auto || allowlistReason(g.cmd, prefixes, "/") === null),
  );
  return { commands: kept, gates: runnable };
}

export function buildRunContext(c: RunContext): string {
  // As marcas vêm de `prompt-cache.ts`, que acha nelas o fim da parte estável (Q41.3).
  const view = c.readOnly
    ? readOnlyView(c.commands, c.gates, c.permissions !== undefined)
    : { commands: c.commands, gates: c.gates };
  const parts = [
    RUN_CONTEXT_OPEN,
    `workflow: ${c.workflow}`,
    `phase: ${c.phase} — ${c.position.now}`,
    `after_this_phase: ${c.position.next}`,
    `role: ${c.role} — ${c.position.expects}`,
    "environment:",
    `- backend: ${c.environment.backend}`,
    `- network: ${c.environment.network}`,
    `- writable: ${c.environment.writable}`,
    `- readable: ${c.environment.readable}`,
    ...(c.environment.shell ? [`- shell: ${c.environment.shell}`] : []),
    commandsText(view.commands),
    ...(c.permissions ? [autoPermissionsText(c.permissions)] : []),
    // Só leitura sem portão que consiga rodar: o bloco sai inteiro (o handoff traz a saída).
    ...(c.readOnly && view.gates.length === 0 ? [] : [gatesBlock(view.gates)]),
    budgetBlock(c.budget),
    ...(c.merge ? [mergeBlock(c.merge)] : []),
  ];
  const handoff = c.handoff?.trim();
  if (handoff) parts.push(`${HANDOFF_OPEN}\n${handoff}\n</handoff>`);
  parts.push(RUN_CONTEXT_CLOSE);
  return parts.join("\n");
}

// ---------- fatos do run → campos ----------

/** Ambiente do agente em processo, a partir de `[operations]`. Caminhos relativos à raiz do
 *  projeto (o que as ferramentas recebem); sem o caminho absoluto local, o prompt não muda
 *  de uma máquina para outra. */
export function environmentOf(
  ops: OperationsConfig,
  localShell: () => string = describeShell,
): RunEnvironment {
  switch (ops.backend) {
    case "local":
      return {
        backend:
          "local — no sandbox: tools and commands run directly on the operator's machine, in the project root",
        network: "not restricted",
        writable: "the whole project; tool paths are relative to the project root",
        readable: "the whole project",
        shell: localShell(),
      };
    case "jail":
      return {
        backend: "jail — every command runs inside ai-jail, with the project root mounted",
        network:
          "none — run_command and the validation gates run inside ai-jail with --no-network (loopback only)",
        writable:
          "the project root; tool paths are relative to it. Writes outside it do not reach the host",
        readable: "the project root",
        shell: "sh -c inside ai-jail — POSIX syntax",
      };
    case "ssh":
      return {
        backend: `ssh — files and commands live on the remote host ${ops.sshHost}, under ${ops.root}`,
        network: "whatever the remote host allows",
        writable: "the project root on the remote host; tool paths are relative to it",
        readable: "the project root on the remote host",
        shell: "sh -c on the remote host — POSIX syntax",
      };
    case "container":
      return {
        backend: `container — files and commands live inside the container ${ops.containerName}, under ${ops.root}`,
        network: "whatever the container allows",
        writable: "the project root inside the container; tool paths are relative to it",
        readable: "the project root inside the container",
        shell: "sh -c inside the container — POSIX syntax",
      };
  }
}

const WEB_ACCESS =
  "web_fetch and web_search reach the open internet; every access is logged with its URL or query";

/** Rede do perfil (NET): `open` acrescenta as ferramentas de internet; o shell segue igual. */
export function withNetworkAccess(env: RunEnvironment, access: NetworkAccess): RunEnvironment {
  return access === "open" ? { ...env, network: `${env.network}. ${WEB_ACCESS}` } : env;
}

/** Ambiente de um worker: jail por caminho com a capacidade efetiva (ADR-0016). */
export function workerEnvironment(cap: {
  readPaths: readonly string[];
  writePaths: readonly string[];
  network: readonly string[];
  networkAccess?: NetworkAccess;
}): RunEnvironment {
  const list = (paths: readonly string[]) => (paths.length ? paths.join(", ") : "nothing");
  return withNetworkAccess(
    {
      backend:
        "worker jail — file tools enforce the paths below; run_command runs inside ai-jail with only these paths mounted; secrets (.env, keys, .git internals, run logs) are denied",
      network: cap.network.length
        ? `only these hosts: ${cap.network.join(", ")}`
        : "none (no network access)",
      writable: list(cap.writePaths),
      readable: list(cap.readPaths),
    },
    cap.networkAccess ?? "none",
  );
}

/** Gates do config.toml que rodam (os `enabled = false` ficam de fora). */
export function configGates(gates: readonly GateSpec[]): RunGate[] {
  return gates.filter((g) => g.enabled !== false).map((g) => ({ name: g.name, cmd: g.cmd }));
}

export const WIKI_GATE: RunGate = {
  name: "wiki-regressao",
  builtin:
    "runs after the gates above pass; fails when wiki lint finds errors that did not exist at the start of the task, or when the target SPEC is still `proposed`",
};

/** Portões que o workflow `spec` roda no lugar dos do config.toml. */
export const SPEC_GATES: readonly RunGate[] = [
  { name: "escopo-docs", builtin: "fails when any file outside docs/ changed during the task" },
  {
    name: "spec-completa",
    builtin:
      "fails when the target SPEC lacks a required section, still contains template text, or has an empty criteria table",
  },
  WIKI_GATE,
];

/** Portões que o workflow `onboard` (ADR-0037) roda no lugar dos do config.toml. */
export const ONBOARD_GATES: readonly RunGate[] = [
  {
    name: "onboard-completo",
    builtin:
      "fails when AGENTS.md still has a TODO line, the stage's pages are missing or incomplete, or the JSON lacks what the stage needs (questions, gates, ADRs, scaffold task)",
  },
  WIKI_GATE,
];

/** Orçamento visível do agente: iterações do perfil e tetos do `Budget` que o runner usa. */
export function runBudget(maxIterations: number, budget: Budget): RunBudget {
  return {
    maxIterations,
    maxLlmCalls: budget.maxLlmCalls,
    maxWallSeconds: budget.maxWallSeconds,
    maxIdleSeconds: budget.maxIdleSeconds,
    maxUsd: budget.maxUsd,
  };
}

// ---------- posição: fase → o que fazer agora e o que vem depois ----------

export interface PositionInput {
  workflow: string;
  phase: string;
  /** Nome do perfil/worker. */
  role: string;
  reviewEnabled: boolean;
  maxCorrectionLoops: number;
  /** Laços de correção já usados neste ciclo (CORRECT). */
  correctionLoops?: number;
}

const REPORT =
  "your final message (no tool calls) ends your turn and is the report: in Brazilian Portuguese, each criterion of the task with its state (done, with file:line and how you verified it, or already satisfied, with file:line), the files you changed and the assumptions you made";

function afterImplement(p: PositionInput): string {
  const review = p.reviewEnabled
    ? "If all pass, an independent reviewer reads your diff against <task>: APPROVED completes the task; REJECTED sends its notes and the failing criteria back to you in a CORRECT phase, and correction rounds continue while the set of failing criteria shrinks (the task halts when two reviews in a row fail without fewer criteria failing)."
    : "If all pass, the task completes (review is disabled for this task).";
  return `every gate in <validation_gates> runs, in order, on the repository as you left it. ${review} A failing gate sends its output back to you in a CORRECT phase (up to ${p.maxCorrectionLoops} correction loops, then one retry on a stronger model, then the task halts). Stopping without finishing (iteration, exploration or repetition limit) halts the task.`;
}

function afterSpec(p: PositionInput): string {
  const review = p.reviewEnabled
    ? "If all pass, an independent reviewer judges the SPEC: APPROVED completes the task; REJECTED sends its notes back to you in a CORRECT phase."
    : "If all pass, the task completes (review is disabled for this task).";
  return `the gates in <validation_gates> run. ${review} A failing gate sends its output back to you in a CORRECT phase (up to ${p.maxCorrectionLoops} correction loops).`;
}

const STRUCTURED =
  "only the JSON object your output_schema asks for, as the summary of complete_task; it is parsed by code, and anything else fails this step";

/**
 * ADR-0032: posição dos passos opcionais do `implement` (oracle, REPRODUCE, SIMPLIFY, passes de
 * revisão); `null` fora deles.
 */
function stepPosition(p: PositionInput): RunPosition | null {
  if (p.workflow !== "implement") return null;
  if (p.role === "oracle")
    return {
      now: "advise the implementing agent, whose corrections keep failing, from <handoff> (why it is correcting, the diff and its notes) and the agent's trace",
      next: "your JSON goes into the handoff of the next CORRECT phase; assessment blocker with confidence high ends the task instead.",
      expects: STRUCTURED,
    };
  if (p.phase === "REPRODUCE")
    return {
      now: "write tests that fail now and pass once <task> is implemented; you may write only the test paths <environment> lists",
      next: "each test command is re-run and only those that fail are kept; the implementing agent then works with them as extra gates, and your test files stay frozen.",
      expects: STRUCTURED,
    };
  if (p.phase === "SIMPLIFY")
    return {
      now: "simplify the code of the current diff without changing its behaviour; you may edit only the files <environment> lists",
      next: "every gate runs again: if any fails, these files are restored to their state before this phase; then the independent review runs.",
      expects: STRUCTURED,
    };
  if (
    p.phase === "REVIEW" &&
    (p.role === "security-reviewer" || p.role === "silent-failure-hunter")
  )
    return {
      now: "run your review pass over the current diff of the repository, in parallel with the independent reviewer",
      next: "the verdict is computed from your findings: BLOCK with a critical or high finding sends them to the implementing agent in a CORRECT phase.",
      expects: STRUCTURED,
    };
  return null;
}

/** Fase → instrução de posição. Fase desconhecida (workflow do projeto) → texto genérico. */
export function describePosition(p: PositionInput): RunPosition {
  const key = `${p.workflow}:${p.phase}`;
  switch (key) {
    case "implement:IMPLEMENT":
      return {
        now: "implement the change that <task> asks for in the repository",
        next: afterImplement(p),
        expects: REPORT,
      };
    // SPEC-0013 Q36: PLAN opt-in (`hx run --plan`), antes do IMPLEMENT.
    case "implement:PLAN":
      return {
        now: "write the implementation plan for <task> to the plan file the instruction names; the code stays untouched in this phase",
        next: "IMPLEMENT runs next: the implementing agent receives your plan verbatim in its context and carries it out; then the gates and the review run.",
        expects:
          "the plan in the plan file; your final message (no tool calls) ends your turn: its first line is the status token alone (DONE, DONE_WITH_CONCERNS, NEEDS_CONTEXT or BLOCKED); below it, in Brazilian Portuguese, a two-line summary of the plan and any open question",
      };
    // SPEC-0016 L4: DOCUMENT escreve as seções da página da feature, que é wiki (inglês).
    case "implement:DOCUMENT":
      return {
        now: "write the three sections of the feature page for the change that <task> asked for; it already passed the gates and the review",
        next: "your sections are written into the feature page for you; then ARCHIVE marks the spec implemented and the run ends.",
        expects:
          "your final message (no tool calls) is exactly the three sections the instruction names, in English, because the page is part of the wiki",
      };
    case "implement:CORRECT":
      return {
        now: `fix exactly what <handoff> reports (failing gate output or reviewer notes), starting from the repository state shown in its diff; keep the work already done (correction loop ${p.correctionLoops ?? 1} of ${p.maxCorrectionLoops})`,
        next: afterImplement(p),
        expects: REPORT,
      };
    case "spec:DRAFT":
      return {
        now: "write or revise the SPEC that <task> asks for, under docs/ only; code stays untouched",
        next: afterSpec(p),
        expects:
          "your final message (no tool calls) ends your turn: in Brazilian Portuguese, the SPEC id and path, the decisions recorded and any open question",
      };
    case "spec:CORRECT":
      return {
        now: `fix exactly what <handoff> reports in the SPEC (failing gate output or reviewer notes); stay under docs/ (correction loop ${p.correctionLoops ?? 1} of ${p.maxCorrectionLoops})`,
        next: afterSpec(p),
        expects:
          "your final message (no tool calls) ends your turn: in Brazilian Portuguese, what you changed in the SPEC and why",
      };
    case "onboard:SURVEY":
      return {
        now: "survey this existing project: fill AGENTS.md, write the current-state page and prepare the interview questions; code stays untouched",
        next: "AGENTS.md, the page and the wiki lint are checked by code; a failure comes back to you with the list. Then the operator answers your questions and a spec task turns the answers into a backlog SPEC.",
        expects: "complete_task with the JSON of your output schema",
      };
    case "onboard:QUESTIONS":
      return {
        now: "write the interview questions for a project that starts from zero; nothing is written to disk",
        next: "the operator answers your questions; then the FOUNDATION stage receives the description and the answers.",
        expects: "complete_task with the JSON of your output schema",
      };
    case "onboard:FOUNDATION":
      return {
        now: "lay the foundation of a new project: vision SPEC, stack ADRs, AGENTS.md, gates and the scaffold task; no code yet",
        next: "your ADRs are written for you and the SPEC, AGENTS.md and the wiki lint are checked by code; a failure comes back to you with the list. The scaffold is built later as an implement task; the gates are configured once it exists.",
        expects: "complete_task with the JSON of your output schema",
      };
    case "agentic:RUN":
      return {
        now: "deliver <task> end to end: you decide when to research, delegate, validate and commit",
        next: "there are no fixed phases. `run_validation` runs the gates and reports; `commit` runs them again and refuses unless all pass. The task ends when you send a final message without tool calls.",
        expects:
          "your final message ends the task: in Brazilian Portuguese, what was delivered, the commit(s) made and anything left open",
      };
    case "session:TURN":
      return {
        now: "answer the operator's messages in this interactive session; each message is one turn",
        next: `after a turn in which you changed files, the gates run; a failure comes back as a "[validation failed]" message, up to ${p.maxCorrectionLoops} times per turn.`,
        expects: "a reply to the operator in Brazilian Portuguese",
      };
  }
  const step = stepPosition(p);
  if (step) return step;
  if (p.phase === "REVIEW") {
    return {
      now: "independently review the current diff of the repository against <task>",
      next: "APPROVED completes the task. REJECTED sends your notes verbatim to the implementing agent in a CORRECT phase; then the gates and this review run again.",
      expects:
        "the first line is exactly APPROVED or REJECTED; below it, the justification in Brazilian Portuguese. On REJECTED, list each problem with file:line and what must change",
    };
  }
  return {
    now: `phase ${p.phase} of the ${p.workflow} workflow: follow the instruction in this message`,
    next: "the next phase is chosen from your result.",
    expects: "your final message (no tool calls) is your result, in Brazilian Portuguese",
  };
}

/**
 * Isolamento de um filho de `spawn_team`: `worktree` (patches aplicados em ordem), `candidate`
 * (best-of-N: no máximo um patch fica) e `selection` (o juiz do best-of-N), ADR-0034.
 */
export type TeamIsolation = "worktree" | "candidate" | "selection";

/** Posição de um agente filho (`delegate`/`spawn_team`) dentro da fase do pai. */
export function childPosition(
  kind: "delegate" | "team",
  parent: { workflow: string; phase: string; agent: string },
  isolation?: TeamIsolation,
): RunPosition {
  if (isolation === "selection") {
    // ADR-0034: o juiz do best-of-N não é membro do time; o veredito é o resultado.
    return {
      now: `you are the selection judge of a best-of-N spawn_team of ${parent.agent}, during phase ${parent.phase} of the ${parent.workflow} workflow. The candidates are listed in this message; the order carries no meaning.`,
      next: "the same question is asked again with the candidates in another order; only a winner named both times is applied, and nothing is applied otherwise.",
      expects: "only the JSON your output_schema describes, through complete_task",
    };
  }
  const where =
    kind === "delegate"
      ? `you are a subagent that ${parent.agent} started with delegate`
      : `you are one member of a team that ${parent.agent} started with spawn_team, running in parallel with siblings you cannot talk to`;
  const tree =
    isolation === "worktree"
      ? " You work in your own git worktree; when the team finishes, your diff is applied back to the shared repository in order, and a conflicting patch is refused whole."
      : isolation === "candidate"
        ? " You are one of several candidates working on the same task, each in its own git worktree; an independent judge keeps at most one candidate's diff and discards the others."
        : "";
  return {
    now: `${where}, during phase ${parent.phase} of the ${parent.workflow} workflow. Do only the task in <task>; you do not see the parent's history.${tree}`,
    next: `only your final message returns to ${parent.agent}, as your report; it does not see your tool calls. The parent's phase continues from there.`,
    expects:
      "a self-contained final report: what you found or changed, with file:line evidence, and what is left open",
  };
}
