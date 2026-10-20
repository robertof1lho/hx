// Leitor puro da pasta de um run do hx (.ai/runs/<runId>/).
// Nunca escreve; recebe caminhos por parâmetro (sem caminho fixo da máquina).
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { mergedVia, type MergedCheck } from "./branches.ts";
import { ccSessionIdOf } from "./cc-sessions.ts";
import { deriveRunName } from "./run-name.ts";
import { deriveStage, type RunStage, statePhaseFromText } from "./stage.ts";

export interface RunSummary {
  runId: string;
  /** Nome curto do run: o último `run_named`, o do report, ou derivado da tarefa (run antigo). */
  name: string;
  /** De onde veio o nome (`task-file|issue|goal|text|llm|manual`). */
  nameSource: string;
  /** Nome calculado aqui a partir da tarefa: o run não gravou nenhum. */
  nameDerived: boolean;
  task: string;
  outcome: string;
  phases: string[];
  /** `phase_done.ok` de cada fase de `phases` (mesma ordem): o mini-trilho da lista de runs. */
  phaseOk: boolean[];
  usdEquivalent: number;
  tokens: number;
  cacheHitRate: number;
  elapsedS: number;
  startedAt: string | null;
  endedAt: string | null;
  /** Horário (ISO) do último evento do run; base do estado "parado" nas interfaces. */
  lastEventAt: string | null;
  failureClass: string | null;
  warnings: string[];
  /** Basename da pasta do worktree em que o run está (da raiz, para o worktree principal). */
  worktree: string;
  /** Branch do worktree (`refs/heads/x` → `x`); null se detached/desconhecida. */
  branch: string | null;
  /** Só na lista (`listRuns`): o run está no checkout principal (a raiz do projeto), não num worktree. */
  mainCheckout?: boolean;
  /**
   * Só na lista (`listRuns`): a ponta da branch do worktree já está na branch do checkout principal
   * (`git merge-base --is-ancestor`). null no checkout principal, com HEAD destacado ou sem resposta do git.
   */
  branchMerged?: boolean | null;
  /** Run congelado por `hx pause` (`pause.json`), sem fim gravado: não é run parado nem abandonado. */
  paused: boolean;
  /** Sessão do Claude Code que começou o run (`cc-session.json`, ADR-0040 do hx); só quando houver. */
  ccSessionId?: string;
  /**
   * Etapa atual (`▶ etapa (agente)` da statusline do Claude Code, ver `stage.ts`); null quando o run
   * não está em andamento (terminado, vazio ou congelado por `hx pause`).
   */
  stage: RunStage | null;
}

export interface RunSpend {
  usdEquivalent?: number;
  tokens?: number;
  cacheHitRate?: number;
  elapsedS?: number;
}

export interface RunEvent {
  kind?: string;
  ts?: number | string;
  task?: string;
  phase?: string;
  outcome?: string;
  spend?: RunSpend;
  failureClass?: string | null;
}

export interface ReportJson {
  name?: string;
  nameSource?: string;
  outcome?: string;
  spend?: RunSpend;
  failureClass?: string | null;
}

const TASK_MAX_LEN = 80;

// Títulos de seção do formato de tarefa do hx (docs/templates/TAREFA.md): não descrevem a tarefa.
// Os títulos em inglês valem desde 2026-10-06 (prompts do hx 100% em inglês); os em português seguem
// aceitos para runs antigos.
const SECOES_TAREFA = new Set([
  "objetivo", "contexto", "escopo", "criterios", "pronto quando", "relatorio",
  "goal", "context", "scope", "criteria", "done when", "report",
]);
const dobra = (s: string): string =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

// Primeira linha não vazia sem `#`; um título genérico de seção TAREFA (`## Objetivo`) é pulado.
export function deriveTask(raw: string): string {
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const semHash = trimmed.replace(/^#+\s*/, "");
    if (semHash.length === 0) continue;
    if (semHash !== trimmed && SECOES_TAREFA.has(dobra(semHash))) continue;
    return semHash.slice(0, TASK_MAX_LEN);
  }
  return "";
}

/**
 * Estado reduzido dos eventos de um run: só o que o `RunSummary` usa. Acumulável linha a linha, para
 * o cache (`run-cache.ts`) ler um run em andamento de forma incremental.
 */
export interface RunEventsState {
  /** Avisos de linhas inválidas (`events.jsonl: linha N inválida, ignorada`). */
  warnings: string[];
  count: number;
  firstTs: unknown;
  lastTs: unknown;
  runStart: RunEvent | undefined;
  runEnd: RunEvent | undefined;
  /** Último `run_named` (o derivado na partida, o do modelo, o manual de `hx runs rename`). */
  named: { name: string; source: string } | undefined;
  phases: string[];
  phaseOk: boolean[];
  calls: number;
  usd: number;
  inTokens: number;
  outTokens: number;
  cachedTokens: number;
  /** Entradas da etapa atual (`stage.ts`): `.next` do último phase_done, `.agent` do último agent_start/llm_call. */
  phaseNext: string | null;
  agentStart: string | null;
  llmAgent: string | null;
}

export function freshEventsState(): RunEventsState {
  return {
    warnings: [],
    count: 0,
    firstTs: undefined,
    lastTs: undefined,
    runStart: undefined,
    runEnd: undefined,
    named: undefined,
    phases: [],
    phaseOk: [],
    calls: 0,
    usd: 0,
    inTokens: 0,
    outTokens: 0,
    cachedTokens: 0,
    phaseNext: null,
    agentStart: null,
    llmAgent: null,
  };
}

/** Cópia independente (o cache aplica a linha final provisória numa cópia). */
export function cloneEventsState(st: RunEventsState): RunEventsState {
  return { ...st, warnings: [...st.warnings], phases: [...st.phases], phaseOk: [...st.phaseOk] };
}

/** Aplica a linha `lineNo` (1-based) de events.jsonl ao estado. Linha vazia não conta. */
export function applyRunLine(st: RunEventsState, line: string, lineNo: number): void {
  const trimmed = line.trim();
  if (trimmed.length === 0) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    st.warnings.push(`events.jsonl: linha ${lineNo} inválida, ignorada`);
    return;
  }
  // JSON válido que não é objeto conta como evento sem campos (como antes).
  const e: RunEvent & Record<string, unknown> =
    typeof parsed === "object" && parsed !== null ? (parsed as RunEvent & Record<string, unknown>) : {};
  if (st.count === 0) st.firstTs = e.ts;
  st.lastTs = e.ts;
  st.count++;
  // Runs --agentic gravam agentic_run_start/agentic_run_end no lugar de run_start/run_end.
  if (st.runStart === undefined && (e.kind === "run_start" || e.kind === "agentic_run_start")) {
    st.runStart = { kind: e.kind, ts: e.ts, task: e.task };
  }
  if (st.runEnd === undefined && (e.kind === "run_end" || e.kind === "agentic_run_end")) {
    st.runEnd = { kind: e.kind, ts: e.ts, outcome: e.outcome, spend: e.spend, failureClass: e.failureClass };
  }
  if (e.kind === "run_named" && typeof e.name === "string" && e.name.trim()) {
    st.named = { name: e.name, source: typeof e.source === "string" ? e.source : "text" };
  }
  if (e.kind === "phase_done" && typeof e.phase === "string") {
    st.phases.push(e.phase);
    st.phaseOk.push(e.ok !== false);
  }
  if (e.kind === "phase_done") st.phaseNext = textOrNull(e.next);
  if (e.kind === "agent_start") st.agentStart = textOrNull(e.agent);
  if (e.kind === "llm_call") {
    st.calls++;
    st.usd += num(e.usd);
    st.inTokens += num(e.inTokens);
    st.outTokens += num(e.outTokens);
    st.cachedTokens += num(e.cachedTokens);
    st.llmAgent = textOrNull(e.agent);
  }
}

function textOrNull(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function readEvents(runDir: string): RunEventsState {
  const st = freshEventsState();
  const path = join(runDir, "events.jsonl");
  if (!existsSync(path)) return st;
  const lines = readFileSync(path, "utf8").split("\n");
  for (let i = 0; i < lines.length; i++) applyRunLine(st, lines[i] ?? "", i + 1);
  return st;
}

function readReport(runDir: string, warnings: string[]): ReportJson | null {
  const path = join(runDir, "report.json");
  if (!existsSync(path)) return null;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    warnings.push("report.json: JSON inválido, ignorado");
    return null;
  }
  return parseReport(text, warnings);
}

/** report.json já lido; conteúdo inválido vira aviso e null. */
export function parseReport(text: string, warnings: string[]): ReportJson | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      warnings.push("report.json: conteúdo não é um objeto, ignorado");
      return null;
    }
    return parsed as ReportJson;
  } catch {
    warnings.push("report.json: JSON inválido, ignorado");
    return null;
  }
}

// `ts` real do hx é número (segundos desde a época, com fração); fixtures antigas usam texto ISO.
// Sempre devolve texto ISO 8601 (UTC) ou null.
export function toIso(ts: unknown): string | null {
  let ms: number;
  if (typeof ts === "number") {
    ms = Math.round(ts * 1000);
  } else if (typeof ts === "string") {
    ms = Date.parse(ts);
  } else {
    return null;
  }
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * `hx pause` grava `<runDir>/pause.json` com `paused: true` enquanto o run está congelado (quem
 * pausa é outro processo; o run congelado não escreve). Ausente ou ilegível = não pausado.
 */
export function pausedFromText(text: string | null): boolean {
  if (text === null) return false;
  try {
    const o: unknown = JSON.parse(text);
    return typeof o === "object" && o !== null && (o as Record<string, unknown>).paused === true;
  } catch {
    return false;
  }
}

export function isPaused(runDir: string): boolean {
  const path = join(runDir, "pause.json");
  if (!existsSync(path)) return false;
  try {
    return pausedFromText(readFileSync(path, "utf8"));
  } catch {
    return false;
  }
}

// runId começa com AAAAMMDDTHHMMSS (UTC); usado quando não há run_start.
function isoFromRunId(runId: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})/.exec(runId);
  if (m === null) return null;
  return toIso(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`);
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** Gasto parcial de um run sem `spend`: soma dos `llm_call` (cache pelo `cachedTokens` do hx Q54). */
function partialSpend(st: RunEventsState): RunSpend | undefined {
  if (st.calls === 0) return undefined;
  const startTs = st.runStart?.ts;
  const start = typeof startTs === "number" ? startTs : num(st.firstTs);
  const last = num(st.lastTs);
  return {
    usdEquivalent: st.usd,
    tokens: st.inTokens + st.outTokens,
    cacheHitRate: st.inTokens > 0 ? st.cachedTokens / st.inTokens : 0,
    elapsedS: start > 0 && last >= start ? last - start : 0,
  };
}

/** O que, além dos eventos, entra no resumo de um run (lido direto ou do cache). */
export interface RunParts {
  events: RunEventsState;
  hasEvents: boolean;
  hasReport: boolean;
  report: ReportJson | null;
  /** Avisos da leitura do report.json. */
  reportWarnings: string[];
  /** `pause.json` com `paused: true` (só pesa sem fim gravado). */
  paused: boolean;
  ccSessionId: string | null;
  /** `.phase` do state.json (só pesa na etapa de run em andamento sem phase_done). */
  statePhase: string | null;
}

/** Monta o `RunSummary` a partir das partes já lidas. Pura. */
export function summarizeRun(runDir: string, parts: RunParts): RunSummary {
  const { events, hasEvents, hasReport, report } = parts;
  const warnings = [...events.warnings, ...parts.reportWarnings];
  const runStart = events.runStart;
  const runEnd = events.runEnd;

  const task = typeof runStart?.task === "string" ? deriveTask(runStart.task) : "";
  const recorded =
    events.named ??
    (typeof report?.name === "string" && report.name.trim()
      ? { name: report.name, source: typeof report.nameSource === "string" ? report.nameSource : "text" }
      : undefined);
  const derived = recorded === undefined ? deriveRunName(typeof runStart?.task === "string" ? runStart.task : "") : undefined;
  const startedAt = toIso(runStart?.ts);
  const endedAt = toIso(runEnd?.ts);
  const lastEventAt = events.count > 0 ? toIso(events.lastTs) : null;

  let outcome = report?.outcome ?? runEnd?.outcome ?? "running";
  if (!hasEvents && !hasReport) {
    outcome = "empty";
    warnings.push("pasta de run vazia: sem events.jsonl e sem report.json");
  }
  // Run em andamento ainda não tem `spend` (só sai no run_end/report): soma os llm_call até agora,
  // senão a lista mostra US$ 0,00 e 0 tokens enquanto o run trabalha (visto no terminal real).
  const spend = report?.spend ?? runEnd?.spend ?? partialSpend(events);
  const failureClass = report?.failureClass ?? runEnd?.failureClass ?? null;

  const ccSessionId = parts.ccSessionId;
  const paused = runEnd === undefined && !hasReport && parts.paused;
  const live = outcome === "running" && !paused;
  return {
    runId: basename(runDir),
    name: recorded?.name ?? derived?.name ?? "",
    nameSource: recorded?.source ?? derived?.source ?? "text",
    nameDerived: recorded === undefined,
    task,
    outcome,
    phases: [...events.phases],
    phaseOk: [...events.phaseOk],
    usdEquivalent: spend?.usdEquivalent ?? 0,
    tokens: spend?.tokens ?? 0,
    cacheHitRate: spend?.cacheHitRate ?? 0,
    elapsedS: spend?.elapsedS ?? 0,
    startedAt,
    endedAt,
    lastEventAt,
    failureClass,
    warnings,
    // Padrão a partir do caminho `<raiz>/.ai/runs/<runId>`; `listRuns` sobrescreve com o worktree real.
    worktree: basename(dirname(dirname(dirname(resolve(runDir))))),
    branch: null,
    paused,
    ...(ccSessionId !== null ? { ccSessionId } : {}),
    stage: live
      ? deriveStage({
          phaseNext: events.phaseNext,
          statePhase: parts.statePhase,
          agentStart: events.agentStart,
          llmAgent: events.llmAgent,
        })
      : null,
  };
}

/** Lê a pasta do run inteira, sem cache (o servidor usa `createRunCache`). */
export function readRun(runDir: string): RunSummary {
  const reportWarnings: string[] = [];
  const hasEvents = existsSync(join(runDir, "events.jsonl"));
  const hasReport = existsSync(join(runDir, "report.json"));
  const events = readEvents(runDir);
  const report = readReport(runDir, reportWarnings);
  return summarizeRun(runDir, {
    events,
    hasEvents,
    hasReport,
    report,
    reportWarnings,
    paused: isPaused(runDir),
    ccSessionId: ccSessionIdOf(runDir),
    statePhase: hasReport ? null : readStatePhase(runDir),
  });
}

function readStatePhase(runDir: string): string | null {
  const path = join(runDir, "state.json");
  if (!existsSync(path)) return null;
  try {
    return statePhaseFromText(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

export interface Worktree {
  path: string;
  branch: string | null;
  /** Sha do HEAD do worktree (linha `HEAD` do porcelain); ausente quando o git não informou. */
  head?: string;
}

/** Executa um comando e devolve o stdout; null em falha. Injetável nos testes. */
export type GitRunner = (cmd: string[]) => string | null;

export const realGit: GitRunner = (cmd) => {
  // `git -C <dir> ...` só roda em pasta que é raiz de repositório/worktree (tem `.git`); senão, "falha".
  const dir = cmd[0] === "git" && cmd[1] === "-C" ? cmd[2] : undefined;
  if (dir !== undefined && !existsSync(join(dir, ".git"))) return null;
  try {
    const r = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "ignore" });
    return r.exitCode === 0 ? r.stdout.toString() : null;
  } catch {
    return null;
  }
};

// Saída de `git worktree list --porcelain`: blocos separados por linha vazia
// (`worktree <caminho>`, `HEAD ...`, `branch refs/heads/x` | `detached` | `bare`).
export function parseWorktrees(out: string): Worktree[] {
  const list: Worktree[] = [];
  for (const block of out.split(/\n\s*\n/)) {
    let path: string | null = null;
    let branch: string | null = null;
    let head: string | undefined;
    for (const line of block.split("\n")) {
      if (line.startsWith("worktree ")) path = line.slice("worktree ".length).trim();
      else if (line.startsWith("HEAD ")) head = line.slice("HEAD ".length).trim();
      else if (line.startsWith("branch ")) branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
    }
    if (path !== null && path !== "") list.push(head !== undefined && head !== "" ? { path, branch, head } : { path, branch });
  }
  return list;
}

function samePath(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return resolve(a) === resolve(b);
  }
}

/** Worktrees do projeto; o primeiro é sempre a raiz. Falha do git = só a raiz. */
export function listWorktrees(projectRoot: string, git: GitRunner = realGit): Worktree[] {
  let out: string | null = null;
  try {
    out = git(["git", "-C", projectRoot, "worktree", "list", "--porcelain"]);
  } catch {
    out = null;
  }
  const root: Worktree = { path: projectRoot, branch: null };
  if (out === null) return [root];
  const parsed = parseWorktrees(out);
  const main = parsed[0];
  // Raiz que é só uma subpasta de um repositório (não o topo de um worktree): não varre os do repositório.
  if (main === undefined || !samePath(main.path, projectRoot)) return [root];
  root.branch = main.branch;
  if (main.head !== undefined) root.head = main.head;
  const rest = parsed.slice(1).filter((w) => !samePath(w.path, projectRoot));
  return [root, ...rest];
}

/** Nomes das pastas em `<root>/.ai/runs` (entradas que não são pasta ficam de fora). */
function runDirNames(root: string): string[] {
  const runsDir = join(root, ".ai", "runs");
  if (!existsSync(runsDir)) return [];
  return readdirSync(runsDir).filter((name) => {
    try {
      return statSync(join(runsDir, name)).isDirectory();
    } catch {
      return false;
    }
  });
}

/** Lê o resumo de uma pasta de run; o servidor injeta o do cache (`run-cache.ts`). */
export type RunSummaryReader = (runDir: string) => RunSummary;

function runsOf(root: string, branch: string | null, summary: RunSummaryReader): RunSummary[] {
  const runsDir = join(root, ".ai", "runs");
  return runDirNames(root).map((name) => ({ ...summary(join(runsDir, name)), worktree: basename(resolve(root)), branch }));
}

/** Pasta de run `<runId>` em algum worktree do projeto, com o worktree a que pertence. */
export function findRunDir(
  projectRoot: string,
  runId: string,
  git: GitRunner = realGit,
): { runDir: string; worktree: string; branch: string | null } | null {
  for (const wt of listWorktrees(projectRoot, git)) {
    const runDir = join(wt.path, ".ai", "runs", runId);
    try {
      if (statSync(runDir).isDirectory()) return { runDir, worktree: basename(resolve(wt.path)), branch: wt.branch };
    } catch {
      // segue para o próximo worktree
    }
  }
  return null;
}

// Inclui as `.ai/runs` de todos os worktrees git do projeto (`git` injetável; falha = só a raiz).
// Cada run leva `mainCheckout` e `branchMerged` (a branch do worktree já integrada na do checkout
// principal); o servidor injeta `merged` com cache (`createMergedCache`).
export function listRuns(
  projectRoot: string,
  git: GitRunner = realGit,
  summary: RunSummaryReader = readRun,
  merged: MergedCheck = mergedVia(git),
): RunSummary[] {
  const summaries: RunSummary[] = [];
  const seen = new Set<string>();
  const worktrees = listWorktrees(projectRoot, git);
  const base = worktrees[0]?.head;
  worktrees.forEach((wt, i) => {
    const mainCheckout = i === 0;
    const branchMerged =
      mainCheckout || wt.branch === null || wt.head === undefined || base === undefined
        ? null
        : merged(projectRoot, wt.head, base);
    for (const s0 of runsOf(wt.path, wt.branch, summary)) {
      const s = { ...s0, mainCheckout, branchMerged };
      const key = `${s.worktree}/${s.runId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      summaries.push(s);
    }
  });
  const sortKey = (s: RunSummary): string => s.startedAt ?? isoFromRunId(s.runId) ?? "";
  summaries.sort((a, b) => {
    const byStart = sortKey(b).localeCompare(sortKey(a));
    return byStart !== 0 ? byStart : b.runId.localeCompare(a.runId);
  });
  return summaries;
}

/**
 * Quantos runs `listRuns` devolveria, sem ler nenhum events.jsonl: só as pastas de cada worktree
 * (a contagem de `/api/projects` é consultada a cada ~2 s pela TUI).
 */
export function countRuns(projectRoot: string, git: GitRunner = realGit): number {
  const seen = new Set<string>();
  for (const wt of listWorktrees(projectRoot, git)) {
    const worktree = basename(resolve(wt.path));
    for (const name of runDirNames(wt.path)) seen.add(`${worktree}/${name}`);
  }
  return seen.size;
}

/** Aplica worktree/branch a um resumo lido diretamente de `readRun`. */
export function withWorktree(summary: RunSummary, worktree: string, branch: string | null): RunSummary {
  return { ...summary, worktree, branch };
}
