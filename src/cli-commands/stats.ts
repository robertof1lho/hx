// SPEC-0013 Q14: `hx stats` — agregação do histórico de runs em `.ai/runs/`.
// Totais vêm dos `report.json` (fonte do spend do run); a quebra por perfil,
// modelo e fase vem dos `llm_call` de `events.jsonl`. Lê só o disco, sem LLM.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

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
}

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

    if (hasReport) {
      s.withReport += 1;
      const rep = readJson(reportPath);
      if (rep) {
        s.totals.runs += 1;
        const spend = (rep.spend ?? {}) as Json;
        s.totals.usdEquivalent = round6(s.totals.usdEquivalent + num(spend.usdEquivalent));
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
      for (const ev of readEvents(eventsPath)) {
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
    `runs com report: ${t.runs}  usdEquivalent=${t.usdEquivalent}  tokens=${t.tokens} (in=${t.inputTokens} cached=${t.tokensCached} out=${t.outputTokens})  cacheHitRate=${t.cacheHitRate.toFixed(3)}`,
    `desfechos: ${counts(s.outcomes)}`,
    `failureClass: ${counts(s.failureClass)}`,
    ...table("por perfil", s.byAgent),
    ...table("por modelo", s.byModel),
    ...table("por fase", s.byPhase),
    `avisos recorrentes (≥ 2 runs): ${s.recurringWarnings.map((w) => `${w.kind} (${w.runs} runs)`).join(", ") || "(nenhum)"}`,
  ].join("\n");
}
