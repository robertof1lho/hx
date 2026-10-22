// SPEC-0013 Q14: `hx stats` — agregação do histórico de runs em `.ai/runs/`.
// Totais vêm dos `report.json` (fonte do spend do run); a quebra por perfil,
// modelo e fase vem dos `llm_call` de `events.jsonl`. Lê só o disco, sem LLM.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { resolveRunName } from "../observability/run-name.ts";

export interface Bucket {
  calls: number;
  inTokens: number;
  outTokens: number;
  usd: number;
}

export interface RunStats {
  dirs: number;
  withEvents: number;
  withReport: number;
  /** Diretórios sem `events.jsonl` nem `report.json`. */
  withoutArtifacts: number;
  totals: {
    runs: number;
    usdEquivalent: number;
    /** Runs cujo report marca `usdKnown: false`: o custo deles é piso (modelo sem preço). */
    usdUnknownRuns: number;
    inputTokens: number;
    tokensCached: number;
    outputTokens: number;
    tokens: number;
    /** tokensCached / inputTokens (0 sem input). */
    cacheHitRate: number;
  };
  outcomes: Record<string, number>;
  failureClass: Record<string, number>;
  byAgent: Record<string, Bucket>;
  byModel: Record<string, Bucket>;
  byPhase: Record<string, Bucket>;
  /** Tipos de aviso presentes em ≥ 2 runs, do mais frequente ao menos. */
  recurringWarnings: { kind: string; runs: number }[];
  /** Cada run com o nome curto (o do run, ou derivado da tarefa em run antigo), mais novo primeiro. */
  runs: { runId: string; name: string; outcome: string | null }[];
}

/** Quantos runs a saída em texto lista (o `--json` leva todos). */
const RECENT_RUNS = 10;

/** Eventos que contam como aviso: sinais de degradação, não de progresso. */
const WARNING_KIND =
  /warning|missing|inconclusive|error|max_iterations|not_applied|failed|interrupted|budget_stop|usage_estimated/;
const NO_PHASE = "(sem fase)";

type Json = Record<string, unknown>;

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const round6 = (v: number): number => Math.round(v * 1e6) / 1e6;

function readJson(path: string): Json | null {
  try {
    const v: unknown = JSON.parse(readFileSync(path, "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null;
  } catch {
    return null;
  }
}

function readEvents(path: string): Json[] {
  const out: Json[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const v: unknown = JSON.parse(line);
      if (v && typeof v === "object" && !Array.isArray(v)) out.push(v as Json);
    } catch {
      // linha truncada (run interrompido): ignora
    }
  }
  return out;
}

/**
 * Custo equivalente de API de um `report.spend`. Reports atuais trazem
 * `usdEquivalent` = `usd` + `usdSubscription`. Os anteriores à emenda (sem
 * `usdSubscription`) guardavam em `usdEquivalent` só a estimativa de `claude -p`
 * e o custo de modelo em `usd`: aí o total é a soma dos dois.
 */
function equivalentUsd(spend: Json): number {
  if (typeof spend.usdSubscription === "number") return num(spend.usdEquivalent);
  return num(spend.usd) + num(spend.usdEquivalent);
}

function add(map: Record<string, Bucket>, key: string, ev: Json): void {
  const b = map[key] ?? { calls: 0, inTokens: 0, outTokens: 0, usd: 0 };
  b.calls += 1;
  b.inTokens += num(ev.inTokens);
  b.outTokens += num(ev.outTokens);
  b.usd = round6(b.usd + num(ev.usd));
  map[key] = b;
}

export function collectStats(runsDir: string): RunStats {
  const s: RunStats = {
    dirs: 0,
    withEvents: 0,
    withReport: 0,
    withoutArtifacts: 0,
    totals: {
      runs: 0,
      usdEquivalent: 0,
      usdUnknownRuns: 0,
      inputTokens: 0,
      tokensCached: 0,
      outputTokens: 0,
      tokens: 0,
      cacheHitRate: 0,
    },
    outcomes: {},
    failureClass: {},
    byAgent: {},
    byModel: {},
    byPhase: {},
    recurringWarnings: [],
    runs: [],
  };
  if (!existsSync(runsDir)) return s;
  const warnRuns: Record<string, number> = {};
  const dirs = readdirSync(runsDir)
    .filter((d) => statSync(join(runsDir, d)).isDirectory())
    .sort();
  for (const d of dirs) {
    s.dirs += 1;
    const reportPath = join(runsDir, d, "report.json");
    const eventsPath = join(runsDir, d, "events.jsonl");
    const hasReport = existsSync(reportPath);
    const hasEvents = existsSync(eventsPath);
    if (!hasReport && !hasEvents) s.withoutArtifacts += 1;
    const rep = hasReport ? readJson(reportPath) : null;
    const events = hasEvents ? readEvents(eventsPath) : [];
    if (hasReport || hasEvents)
      s.runs.push({
        runId: d,
        name: resolveRunName(events, rep).name,
        outcome: typeof rep?.outcome === "string" ? rep.outcome : null,
      });

    if (hasReport) {
      s.withReport += 1;
      if (rep) {
        s.totals.runs += 1;
        const spend = (rep.spend ?? {}) as Json;
        s.totals.usdEquivalent = round6(s.totals.usdEquivalent + equivalentUsd(spend));
        if (spend.usdKnown === false) s.totals.usdUnknownRuns += 1;
        s.totals.inputTokens += num(spend.inputTokens);
        s.totals.tokensCached += num(spend.tokensCached);
        s.totals.outputTokens += num(spend.outputTokens);
        s.totals.tokens += num(spend.tokens);
        const outcome = String(rep.outcome ?? "(desconhecido)");
        s.outcomes[outcome] = (s.outcomes[outcome] ?? 0) + 1;
        if (typeof rep.failureClass === "string") {
          s.failureClass[rep.failureClass] = (s.failureClass[rep.failureClass] ?? 0) + 1;
        }
      }
    }

    if (hasEvents) {
      s.withEvents += 1;
      const warnKinds = new Set<string>();
      // A fase de um llm_call é a do próximo `phase_done`; o que vier depois do
      // último fica em "(sem fase)".
      let pending: Json[] = [];
      for (const ev of events) {
        const kind = String(ev.kind ?? "");
        if (WARNING_KIND.test(kind)) warnKinds.add(kind);
        if (kind === "llm_call") {
          add(s.byAgent, String(ev.agent ?? "(desconhecido)"), ev);
          add(s.byModel, String(ev.model ?? "(desconhecido)"), ev);
          pending.push(ev);
        } else if (kind === "phase_done") {
          const phase = String(ev.phase ?? NO_PHASE);
          for (const p of pending) add(s.byPhase, phase, p);
          pending = [];
        }
      }
      for (const p of pending) add(s.byPhase, NO_PHASE, p);
      for (const k of warnKinds) warnRuns[k] = (warnRuns[k] ?? 0) + 1;
    }
  }
  s.totals.cacheHitRate = s.totals.inputTokens ? s.totals.tokensCached / s.totals.inputTokens : 0;
  s.recurringWarnings = Object.entries(warnRuns)
    .filter(([, n]) => n >= 2)
    .map(([kind, runs]) => ({ kind, runs }))
    .sort((a, b) => b.runs - a.runs || a.kind.localeCompare(b.kind));
  s.runs.reverse();
  return s;
}

function table(title: string, map: Record<string, Bucket>): string[] {
  const rows = Object.entries(map).sort((a, b) => b[1].usd - a[1].usd || a[0].localeCompare(b[0]));
  if (!rows.length) return [`${title}: (nenhum llm_call)`];
  return [
    `${title}:`,
    ...rows.map(
      ([k, b]) => `  ${k}: ${b.calls} chamadas, in=${b.inTokens} out=${b.outTokens} usd=${b.usd}`,
    ),
  ];
}

const counts = (m: Record<string, number>): string =>
  Object.entries(m)
    .map(([k, n]) => `${k}=${n}`)
    .join(", ") || "(nenhum)";

export function formatStats(s: RunStats): string {
  const t = s.totals;
  return [
    `diretórios: ${s.dirs} (com events: ${s.withEvents}, com report: ${s.withReport}, sem events nem report: ${s.withoutArtifacts})`,
    `runs com report: ${t.runs}  usdEquivalent=${t.usdEquivalent}${t.usdUnknownRuns ? ` (piso: ${t.usdUnknownRuns} run(s) com modelo sem preço)` : ""}  tokens=${t.tokens} (in=${t.inputTokens} cached=${t.tokensCached} out=${t.outputTokens})  cacheHitRate=${t.cacheHitRate.toFixed(3)}`,
    `desfechos: ${counts(s.outcomes)}`,
    `failureClass: ${counts(s.failureClass)}`,
    ...table("por perfil", s.byAgent),
    ...table("por modelo", s.byModel),
    ...table("por fase", s.byPhase),
    `avisos recorrentes (≥ 2 runs): ${s.recurringWarnings.map((w) => `${w.kind} (${w.runs} runs)`).join(", ") || "(nenhum)"}`,
    ...(s.runs.length
      ? [
          `runs recentes (${Math.min(RECENT_RUNS, s.runs.length)} de ${s.runs.length}):`,
          ...s.runs
            .slice(0, RECENT_RUNS)
            .map((r) => `  ${r.runId}  ${r.name}  [${r.outcome ?? "em andamento"}]`),
        ]
      : []),
  ].join("\n");
}

// ---- SPEC-0013 Q39: Keep Rate dos commits da tool `commit` -------------------
// Keep Rate = linhas adicionadas pelos commits da tool `commit` que ainda são
// atribuídas a eles em `git blame HEAD` ÷ linhas que esses commits adicionaram.
// `commit_done` (src/tools/agentic.ts) grava o `sha` do commit (S1b): o evento
// casa direto por sha, desde que o commit ainda esteja no histórico do HEAD.
// Runs antigos não têm sha, só `ts` e a mensagem (≤ 120 chars); esses são
// reencontrados por mensagem + janela de tempo (fallback). Commit reescrito
// (squash/rebase) deixa de casar e fica fora do cálculo, visível em
// `matched` < `commitEvents`; evento com sha nunca cai no fallback.

export interface KeepRateCommit {
  sha: string;
  runId: string;
  added: number;
  kept: number;
}

export interface KeepRate {
  /** `commit_done` na janela. */
  commitEvents: number;
  /** Quantos deles foram reencontrados no histórico do HEAD. */
  matched: number;
  linesAdded: number;
  linesKept: number;
  /** linesKept / linesAdded; null sem linhas adicionadas. */
  keepRate: number | null;
  commits: KeepRateCommit[];
}

/** `commit_done` é emitido depois do `git commit`: o commit é até este tanto anterior. */
const COMMIT_BEFORE_EVENT_S = 120;
/** Tolerância de relógio para o commit aparecer depois do evento. */
const COMMIT_AFTER_EVENT_S = 5;

/** `30d`, `12h`, `2w` → segundos. */
export function parseSince(spec: string): number {
  const m = /^([1-9]\d*)([hdw])$/.exec(spec);
  if (!m) throw new Error(`--since inválido: "${spec}" (use Nh, Nd ou Nw, ex.: 30d)`);
  const unit = { h: 3600, d: 86_400, w: 604_800 }[m[2] as "h" | "d" | "w"];
  return Number(m[1]) * unit;
}

function git(cwd: string, args: string[]): string | null {
  const r = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  return r.exitCode === 0 ? r.stdout.toString() : null;
}

const squash = (s: string): string => s.replace(/\s+/g, " ").trim();

const SHA_RE = /^[0-9a-f]{40}$/;

/** O commit `sha` existe e é ancestral do HEAD (ou seja, não foi reescrito/descartado). */
function inHeadHistory(projectRoot: string, sha: string): boolean {
  return (
    Bun.spawnSync(["git", "merge-base", "--is-ancestor", sha, "HEAD"], {
      cwd: projectRoot,
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    }).exitCode === 0
  );
}

interface GitCommit {
  sha: string;
  ct: number;
  body: string;
}

function recentCommits(projectRoot: string, sinceEpoch: number): GitCommit[] {
  const out = git(projectRoot, [
    "log",
    "HEAD",
    `--since=${Math.max(0, Math.floor(sinceEpoch))}`,
    "--format=%H%x1f%ct%x1f%B%x1e",
  ]);
  if (!out) return [];
  const commits: GitCommit[] = [];
  for (const rec of out.split("\x1e")) {
    const [sha, ct, body] = rec.trim().split("\x1f");
    if (sha && ct && body !== undefined) commits.push({ sha, ct: Number(ct), body: squash(body) });
  }
  return commits;
}

/** Linhas adicionadas por arquivo (binários, sem contagem, ficam de fora). */
function addedByFile(projectRoot: string, sha: string): Map<string, number> {
  const out = git(projectRoot, [
    "diff-tree",
    "--root",
    "--no-commit-id",
    "--numstat",
    "-r",
    "--no-renames",
    sha,
  ]);
  const files = new Map<string, number>();
  for (const line of (out ?? "").split("\n")) {
    const [added, , ...path] = line.split("\t");
    const n = Number(added);
    if (path.length && Number.isFinite(n)) files.set(path.join("\t"), n);
  }
  return files;
}

/** sha → nº de linhas de `file` (em HEAD) atribuídas a ele; vazio se o arquivo não existe mais. */
function blameCounts(projectRoot: string, file: string): Map<string, number> {
  const counts = new Map<string, number>();
  const out = git(projectRoot, ["blame", "--line-porcelain", "HEAD", "--", file]);
  if (!out) return counts;
  for (const line of out.split("\n")) {
    // Cabeçalho de linha: "<sha40> <orig> <final> [<n>]"; o conteúdo começa com TAB.
    const m = /^([0-9a-f]{40}) \d+ \d+/.exec(line);
    if (m?.[1]) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
  }
  return counts;
}

export function collectKeepRate(
  runsDir: string,
  projectRoot: string,
  opts: { sinceSeconds?: number; now?: number } = {},
): KeepRate {
  const now = opts.now ?? Date.now() / 1000;
  const cutoff = opts.sinceSeconds === undefined ? 0 : now - opts.sinceSeconds;
  const result: KeepRate = {
    commitEvents: 0,
    matched: 0,
    linesAdded: 0,
    linesKept: 0,
    keepRate: null,
    commits: [],
  };
  if (!existsSync(runsDir)) return result;

  const events: { runId: string; ts: number; message: string; sha?: string }[] = [];
  for (const d of readdirSync(runsDir).sort()) {
    const eventsPath = join(runsDir, d, "events.jsonl");
    if (!existsSync(eventsPath)) continue;
    for (const ev of readEvents(eventsPath)) {
      if (ev.kind !== "commit_done" || typeof ev.ts !== "number" || ev.ts < cutoff) continue;
      const sha = typeof ev.sha === "string" ? ev.sha.toLowerCase() : undefined;
      events.push({
        runId: d,
        ts: ev.ts,
        message: squash(String(ev.message ?? "")),
        ...(sha && SHA_RE.test(sha) ? { sha } : {}),
      });
    }
  }
  events.sort((a, b) => a.ts - b.ts);
  result.commitEvents = events.length;
  if (!events.length) return result;

  const legacy = events.filter((e) => !e.sha);
  const first = legacy[0]?.ts ?? cutoff;
  const pool = legacy.length
    ? recentCommits(projectRoot, first - COMMIT_BEFORE_EVENT_S - 3600)
    : [];
  // commits já reivindicados por evento com sha não voltam para o fallback
  const used = new Set<string>(events.flatMap((e) => (e.sha ? [e.sha] : [])));
  const matched: { sha: string; runId: string; files: Map<string, number> }[] = [];
  const bySha = new Set<string>();
  for (const ev of events) {
    if (!ev.sha) continue;
    if (bySha.has(ev.sha) || !inHeadHistory(projectRoot, ev.sha)) continue;
    bySha.add(ev.sha);
    matched.push({ sha: ev.sha, runId: ev.runId, files: addedByFile(projectRoot, ev.sha) });
  }
  for (const ev of legacy) {
    // o commit mais próximo do evento, ainda não consumido, cuja mensagem começa igual
    let best: GitCommit | undefined;
    for (const c of pool) {
      if (used.has(c.sha) || !ev.message || !c.body.startsWith(ev.message)) continue;
      if (c.ct < ev.ts - COMMIT_BEFORE_EVENT_S || c.ct > ev.ts + COMMIT_AFTER_EVENT_S) continue;
      if (!best || Math.abs(c.ct - ev.ts) < Math.abs(best.ct - ev.ts)) best = c;
    }
    if (!best) continue;
    used.add(best.sha);
    matched.push({ sha: best.sha, runId: ev.runId, files: addedByFile(projectRoot, best.sha) });
  }
  result.matched = matched.length;

  const blame = new Map<string, Map<string, number>>();
  for (const m of matched) {
    for (const file of m.files.keys()) {
      if (!blame.has(file)) blame.set(file, blameCounts(projectRoot, file));
    }
  }
  for (const m of matched) {
    let added = 0;
    let kept = 0;
    for (const [file, n] of m.files) {
      added += n;
      // blame nunca atribui mais linhas do que o commit adicionou àquele arquivo
      kept += Math.min(n, blame.get(file)?.get(m.sha) ?? 0);
    }
    result.commits.push({ sha: m.sha, runId: m.runId, added, kept });
    result.linesAdded += added;
    result.linesKept += kept;
  }
  result.keepRate = result.linesAdded ? result.linesKept / result.linesAdded : null;
  return result;
}

export function formatKeepRate(k: KeepRate): string {
  const head = `commit_done: ${k.commitEvents} (casados com o histórico: ${k.matched})`;
  if (k.keepRate === null) {
    return `${head}\nkeep rate: n/d (sem commits da tool commit com linhas no histórico)`;
  }
  return [
    head,
    `linhas adicionadas: ${k.linesAdded}  ainda no HEAD: ${k.linesKept}`,
    `keep rate: ${(k.keepRate * 100).toFixed(1)}%`,
  ].join("\n");
}

/** `hx stats [--json] [--keep-rate [--since 30d]]`; devolve o exit code. */
export function statsCommand(
  rest: string[],
  cfg: { runsDir: string; projectRoot: string },
): number {
  const wantKeep = rest.includes("--keep-rate");
  const sinceAt = rest.indexOf("--since");
  try {
    if (sinceAt >= 0 && !wantKeep) throw new Error("--since só vale junto com --keep-rate");
    const since = sinceAt >= 0 ? parseSince(rest[sinceAt + 1] ?? "") : undefined;
    const stats = collectStats(cfg.runsDir);
    const keep = wantKeep
      ? collectKeepRate(cfg.runsDir, cfg.projectRoot, { sinceSeconds: since })
      : undefined;
    if (rest.includes("--json")) {
      console.log(JSON.stringify(keep ? { ...stats, keepRate: keep } : stats));
    } else {
      console.log(keep ? `${formatStats(stats)}\n${formatKeepRate(keep)}` : formatStats(stats));
    }
    return 0;
  } catch (e) {
    console.error(`Erro: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}
