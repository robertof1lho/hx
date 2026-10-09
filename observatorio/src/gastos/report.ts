// Relatório "Gastos" (ADR-0040 do hx): tudo calculado dos dados — retratos das sessões do Claude
// Code (`$HX_HOME/cc-sessions`) e runs do hx (`report.json` spend, `llm_call` por modelo). Total =
// custo do CC + custo dos runs do hx (o hx paga o proxy à parte, o CC não o inclui).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createAggCache, type AggCache, type Project, type RunData, scanRuns } from "../aggregates/scan.ts";
import type { FileReader } from "../aggregates/reader.ts";
import type { GitRunner } from "../sources/runs.ts";
import { type CcSnapshot, listSnapshots } from "../sources/cc-sessions.ts";

export const PERIODOS = ["today", "24h", "7d", "all"] as const;
export type Periodo = (typeof PERIODOS)[number];

const HOUR_MS = 3_600_000;
const SERIE_MAX_HORAS = 168;
const TOP = 3;

export function isPeriodo(v: unknown): v is Periodo {
  return typeof v === "string" && (PERIODOS as readonly string[]).includes(v);
}

export interface ModeloGasto {
  modelo: string;
  /** `hx`: chamadas dos runs (tokens por modelo); `cc`: o Claude Code inteiro no modelo da sessão. */
  origem: "hx" | "cc";
  usd: number;
  chamadas: number | null;
  /** null no CC: sem tokens por modelo sem OpenTelemetry. */
  tokens: number | null;
  cacheHitRate: number | null;
  serieHoras: number[];
  nota?: string;
}

export interface RunCaro {
  projeto: string;
  runId: string;
  outcome: string;
  usd: number;
}

export interface GastosReport {
  periodo: Periodo;
  geradoEm: string;
  /** Início da janela (ISO); null em `all`. */
  desde: string | null;
  total: { usd: number; ccUsd: number; hxUsd: number };
  /** Variação do total desde a mudança anterior (estado em `$HX_HOME/observatorio`). */
  delta: { usd: number | null; desde: string | null; em: string | null };
  cc: { sessoes: number; modelos: string[]; efforts: string[]; apiMs: number; duracaoMs: number; usd: number };
  hx: { runs: number; porDesfecho: Record<string, number>; usd: number; tokens: number };
  porModelo: ModeloGasto[];
  maisCaros: RunCaro[];
  desperdicio: { usd: number; runs: number; pctHx: number };
}

export interface GastosOpts {
  periodo: Periodo;
  now: number;
  /** `$HX_HOME`. */
  home: string;
  projects: Project[];
  git?: GitRunner;
  reader?: FileReader;
  cache?: AggCache;
}

/** Início da janela em ms (hoje = meia-noite local). */
export function windowStart(periodo: Periodo, now: number): number {
  if (periodo === "all") return 0;
  if (periodo === "24h") return now - 24 * HOUR_MS;
  if (periodo === "7d") return now - 7 * 24 * HOUR_MS;
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function horas(periodo: Periodo, start: number, now: number): number {
  if (periodo === "all") return SERIE_MAX_HORAS;
  return Math.min(SERIE_MAX_HORAS, Math.max(1, Math.ceil((now - start) / HOUR_MS)));
}

/** Balde horário da série (o último é a hora corrente); fora → -1. */
function bucket(ts: number, now: number, n: number): number {
  const i = n - 1 - Math.floor((now - ts) / HOUR_MS);
  return i >= 0 && i < n ? i : -1;
}

/** Custo da sessão do CC dentro da janela: total − valor no início (pela série). */
function ccWindowUsd(s: CcSnapshot, start: number): number {
  if (start <= 0 || Date.parse(s.firstSeenAt) >= start) return s.cost.totalUsd;
  let base: number | null = null;
  for (const p of s.series) if (Date.parse(p.t) < start) base = p.usd;
  // Série cortada no teto: o ponto mais antigo que restou é a melhor base.
  if (base === null) base = s.series[0]?.usd ?? s.cost.totalUsd;
  return Math.max(0, s.cost.totalUsd - base);
}

function runOutcome(r: RunData): string {
  if (r.paused) return "paused";
  return r.outcome ?? (r.ended ? "unknown" : "running");
}

export function computeGastos(opts: GastosOpts): Omit<GastosReport, "delta"> {
  const { now, periodo } = opts;
  const start = windowStart(periodo, now);
  const n = horas(periodo, start, now);
  const inWin = (ms: number | null): boolean => ms !== null && ms >= start && ms <= now;

  // --- hx ---
  const runs = scanRuns(opts.projects, { git: opts.git, reader: opts.reader, cache: opts.cache ?? createAggCache() });
  const porDesfecho: Record<string, number> = {};
  const models = new Map<string, { usd: number; chamadas: number; tokens: number; inT: number; cached: number; serie: number[] }>();
  const caros: RunCaro[] = [];
  let hxUsd = 0;
  let hxTokens = 0;
  let desperdicio = 0;
  let desperdicioRuns = 0;
  for (const r of runs) {
    if (!inWin(r.state.firstTs)) continue;
    const outcome = runOutcome(r);
    porDesfecho[outcome] = (porDesfecho[outcome] ?? 0) + 1;
    const callsUsd = r.state.calls.reduce((a, c) => a + c.usd, 0);
    const usd = r.reportUsd ?? callsUsd;
    hxUsd += usd;
    caros.push({ projeto: r.projeto, runId: r.runId, outcome, usd });
    if (r.ended && outcome !== "completed") {
      desperdicio += usd;
      desperdicioRuns++;
    }
    for (const c of r.state.calls) {
      const m = models.get(c.model) ?? { usd: 0, chamadas: 0, tokens: 0, inT: 0, cached: 0, serie: new Array<number>(n).fill(0) };
      m.usd += c.usd;
      m.chamadas++;
      m.tokens += c.inTokens + c.outTokens;
      m.inT += c.inTokens;
      m.cached += c.cachedTokens;
      const b = bucket(c.ts ?? r.state.firstTs ?? now, now, n);
      if (b >= 0) m.serie[b] = (m.serie[b] ?? 0) + c.usd;
      models.set(c.model, m);
      hxTokens += c.inTokens + c.outTokens;
    }
  }

  // --- Claude Code ---
  const ccModels = new Map<string, { usd: number; serie: number[] }>();
  const efforts = new Set<string>();
  let ccUsd = 0;
  let apiMs = 0;
  let durMs = 0;
  let sessoes = 0;
  for (const s of listSnapshots(opts.home)) {
    if (Date.parse(s.lastSeenAt) < start) continue;
    const usd = ccWindowUsd(s, start);
    sessoes++;
    ccUsd += usd;
    apiMs += s.cost.totalApiDurationMs;
    durMs += s.cost.totalDurationMs;
    if (s.effort) efforts.add(s.effort);
    const key = s.model.id ?? "?";
    const m = ccModels.get(key) ?? { usd: 0, serie: new Array<number>(n).fill(0) };
    m.usd += usd;
    let prev: number | null = null;
    for (const p of s.series) {
      const t = Date.parse(p.t);
      if (prev !== null && t >= start) {
        const b = bucket(t, now, n);
        if (b >= 0) m.serie[b] = (m.serie[b] ?? 0) + Math.max(0, p.usd - prev);
      }
      prev = p.usd;
    }
    ccModels.set(key, m);
  }

  const porModelo: ModeloGasto[] = [
    ...[...models.entries()].map(([modelo, m]) => ({
      modelo,
      origem: "hx" as const,
      usd: m.usd,
      chamadas: m.chamadas,
      tokens: m.tokens,
      cacheHitRate: m.inT > 0 ? Math.min(1, m.cached / m.inT) : 0,
      serieHoras: m.serie,
    })),
    ...[...ccModels.entries()].map(([modelo, m]) => ({
      modelo,
      origem: "cc" as const,
      usd: m.usd,
      chamadas: null,
      tokens: null,
      cacheHitRate: null,
      serieHoras: m.serie,
      nota: "Claude Code: sem tokens por modelo (só via OpenTelemetry)",
    })),
  ].sort((a, b) => b.usd - a.usd || a.modelo.localeCompare(b.modelo));

  return {
    periodo,
    geradoEm: new Date(now).toISOString(),
    desde: start > 0 ? new Date(start).toISOString() : null,
    total: { usd: ccUsd + hxUsd, ccUsd, hxUsd },
    cc: { sessoes, modelos: [...ccModels.keys()].sort(), efforts: [...efforts].sort(), apiMs, duracaoMs: durMs, usd: ccUsd },
    hx: { runs: caros.length, porDesfecho, usd: hxUsd, tokens: hxTokens },
    porModelo,
    maisCaros: caros.sort((a, b) => b.usd - a.usd || a.runId.localeCompare(b.runId)).slice(0, TOP),
    desperdicio: { usd: desperdicio, runs: desperdicioRuns, pctHx: hxUsd > 0 ? desperdicio / hxUsd : 0 },
  };
}

// ---------- delta desde a mudança anterior ----------

interface Marca {
  total: number;
  at: string;
}
type EstadoDelta = Partial<Record<Periodo, { anterior: Marca | null; atual: Marca }>>;

export function estadoPath(home: string): string {
  return join(home, "observatorio", "gastos-estado.json");
}

function writeAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, path);
}

/**
 * Delta do total: quando o total muda, a marca atual vira a anterior. O delta é sempre o da última
 * mudança (a TUI pede a cada poucos segundos; "desde a chamada anterior" seria quase sempre zero).
 */
export function applyDelta(home: string, periodo: Periodo, total: number, now: number): GastosReport["delta"] {
  let estado: EstadoDelta = {};
  try {
    const v: unknown = JSON.parse(readFileSync(estadoPath(home), "utf8"));
    if (typeof v === "object" && v !== null) estado = v as EstadoDelta;
  } catch {
    estado = {};
  }
  const at = new Date(now).toISOString();
  const cur = estado[periodo];
  const round = (x: number): number => Math.round(x * 1e6) / 1e6;
  if (cur === undefined || round(cur.atual.total) !== round(total)) {
    estado[periodo] = { anterior: cur?.atual ?? null, atual: { total, at } };
    try {
      writeAtomic(estadoPath(home), estado);
    } catch {
      // sem estado: o delta some, o relatório não
    }
  }
  const e = estado[periodo];
  if (e === undefined || e.anterior === null) return { usd: null, desde: null, em: e?.atual.at ?? null };
  return { usd: round(e.atual.total - e.anterior.total), desde: e.anterior.at, em: e.atual.at };
}

export function gastosReport(opts: GastosOpts): GastosReport {
  const base = computeGastos(opts);
  return { ...base, delta: applyDelta(opts.home, opts.periodo, base.total.usd, opts.now) };
}
