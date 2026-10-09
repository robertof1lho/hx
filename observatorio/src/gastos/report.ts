// Relatório "Gastos" (ADR-0040 do hx): tudo calculado dos dados — retratos das sessões do Claude
// Code (`$HX_HOME/cc-sessions`) e runs do hx (`report.json` spend, `llm_call` por modelo). Total =
// custo do CC + custo dos runs do hx (o hx paga o proxy à parte, o CC não o inclui).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createAggCache, type AggCache, type Project, type RunData, scanRuns } from "../aggregates/scan.ts";
import type { FileReader } from "../aggregates/reader.ts";
import type { GitRunner } from "../sources/runs.ts";
import { type CcFonte, type CcSnapshot, listSnapshots, sessionModels } from "../sources/cc-sessions.ts";
import type { OtelModelo } from "../otel/store.ts";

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
  /** De onde vêm os números: `hx` (chamadas dos runs), `otel` (OpenTelemetry do Claude Code) ou `statusline` (a sessão inteira no modelo dela). */
  fonte: "hx" | CcFonte;
  usd: number;
  chamadas: number | null;
  /** null no CC pela statusline: sem tokens por modelo sem OpenTelemetry. */
  tokens: number | null;
  /** Só com OTel: principal × subagentes × auxiliares (`query_source`). */
  porOrigem?: OtelModelo["porOrigem"];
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
  /** Variação do total a partir do ponto de referência escolhido (`since`). */
  delta: { usd: number | null; desde: string | null; em: string | null; ref: SinceRef };
  cc: { sessoes: number; modelos: string[]; efforts: string[]; apiMs: number; duracaoMs: number; usd: number };
  hx: { runs: number; porDesfecho: Record<string, number>; usd: number; tokens: number };
  porModelo: ModeloGasto[];
  maisCaros: RunCaro[];
  desperdicio: { usd: number; runs: number; pctHx: number };
}

/** Referência do delta: a última mudança do total, o início do período, ontem 00:00 ou a última visita. */
export const SINCE_REFS = ["change", "period", "yesterday", "visit"] as const;
export type SinceRef = (typeof SINCE_REFS)[number];

export function isSinceRef(v: unknown): v is SinceRef {
  return typeof v === "string" && (SINCE_REFS as readonly string[]).includes(v);
}

export interface GastosOpts {
  periodo: Periodo;
  /** Referência do delta (padrão `change`). */
  since?: SinceRef;
  /** Início da janela em ms, no lugar do do período (cálculo do delta desde ontem 00:00). */
  startMs?: number;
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
  const start = opts.startMs ?? windowStart(periodo, now);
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
  // Por modelo e fonte: tokens e custo reais do OTel quando a sessão os tem; senão a sessão inteira
  // no modelo dela (statusline). Janela parcial: as parcelas seguem a fração do custo da sessão.
  interface CcAcc {
    usd: number;
    tokens: number;
    inT: number;
    cacheRead: number;
    cacheTotal: number;
    serie: number[];
    porOrigem: OtelModelo["porOrigem"];
  }
  const ccRows = new Map<string, CcAcc & { modelo: string; fonte: CcFonte }>();
  const ccModelNames = new Set<string>();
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
    const uso = sessionModels(opts.home, s);
    const frac = s.cost.totalUsd > 0 ? Math.min(1, usd / s.cost.totalUsd) : 1;
    const somaUsd = uso.modelos.reduce((a, m) => a + m.usd, 0);
    // Série horária da sessão (variação do custo por ponto), repartida pela fatia de cada modelo.
    const serieSessao = new Array<number>(n).fill(0);
    let prev: number | null = null;
    for (const p of s.series) {
      const t = Date.parse(p.t);
      if (prev !== null && t >= start) {
        const b = bucket(t, now, n);
        if (b >= 0) serieSessao[b] = (serieSessao[b] ?? 0) + Math.max(0, p.usd - prev);
      }
      prev = p.usd;
    }
    for (const mo of uso.modelos) {
      const k = `${mo.modelo}|${mo.fonte}`;
      const acc = ccRows.get(k) ?? {
        modelo: mo.modelo,
        fonte: mo.fonte,
        usd: 0,
        tokens: 0,
        inT: 0,
        cacheRead: 0,
        cacheTotal: 0,
        serie: new Array<number>(n).fill(0),
        porOrigem: { main: { usd: 0, tokens: 0 }, subagent: { usd: 0, tokens: 0 }, auxiliary: { usd: 0, tokens: 0 } },
      };
      const share = somaUsd > 0 ? mo.usd / somaUsd : 1 / uso.modelos.length;
      // OTel: o custo do próprio modelo (na fração da janela); statusline: a janela inteira.
      const mUsd = mo.fonte === "otel" ? mo.usd * frac : usd * share;
      acc.usd += mUsd;
      acc.tokens += (mo.tokens.entrada + mo.tokens.saida) * frac;
      acc.cacheRead += mo.tokens.cacheLeitura * frac;
      acc.cacheTotal += (mo.tokens.entrada + mo.tokens.cacheLeitura + mo.tokens.cacheCriacao) * frac;
      for (let i = 0; i < n; i++) acc.serie[i] = (acc.serie[i] ?? 0) + (serieSessao[i] ?? 0) * share;
      if (mo.porOrigem !== null) {
        for (const q of ["main", "subagent", "auxiliary"] as const) {
          acc.porOrigem[q].usd += mo.porOrigem[q].usd * frac;
          acc.porOrigem[q].tokens += mo.porOrigem[q].tokens * frac;
        }
      }
      ccRows.set(k, acc);
      ccModelNames.add(mo.modelo);
    }
  }

  const porModelo: ModeloGasto[] = [
    ...[...models.entries()].map(([modelo, m]) => ({
      modelo,
      origem: "hx" as const,
      fonte: "hx" as const,
      usd: m.usd,
      chamadas: m.chamadas,
      tokens: m.tokens,
      cacheHitRate: m.inT > 0 ? Math.min(1, m.cached / m.inT) : 0,
      serieHoras: m.serie,
    })),
    ...[...ccRows.values()].map((m): ModeloGasto => {
      const otel = m.fonte === "otel";
      return {
        modelo: m.modelo,
        origem: "cc",
        fonte: m.fonte,
        usd: m.usd,
        chamadas: null,
        tokens: otel ? Math.round(m.tokens) : null,
        cacheHitRate: otel && m.cacheTotal > 0 ? m.cacheRead / m.cacheTotal : null,
        serieHoras: m.serie,
        ...(otel ? { porOrigem: m.porOrigem } : { nota: "Claude Code (statusline): a sessão inteira no modelo dela; sem OpenTelemetry não há tokens por modelo" }),
      };
    }),
  ].sort((a, b) => b.usd - a.usd || a.modelo.localeCompare(b.modelo) || a.fonte.localeCompare(b.fonte));

  return {
    periodo,
    geradoEm: new Date(now).toISOString(),
    desde: start > 0 ? new Date(start).toISOString() : null,
    total: { usd: ccUsd + hxUsd, ccUsd, hxUsd },
    cc: { sessoes, modelos: [...ccModelNames].sort(), efforts: [...efforts].sort(), apiMs, duracaoMs: durMs, usd: ccUsd },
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
  if (e === undefined || e.anterior === null) return { usd: null, desde: null, em: e?.atual.at ?? null, ref: "change" };
  return { usd: round(e.atual.total - e.anterior.total), desde: e.anterior.at, em: e.atual.at, ref: "change" };
}

// ---------- última visita (total e hora na saída anterior da TUI) ----------

export function visitaPath(home: string): string {
  return join(home, "observatorio", "ultima-visita.json");
}

type Visitas = Partial<Record<Periodo, Marca>>;

export function readVisitas(home: string): Visitas {
  try {
    const v: unknown = JSON.parse(readFileSync(visitaPath(home), "utf8"));
    const out: Visitas = {};
    if (typeof v !== "object" || v === null) return out;
    for (const p of PERIODOS) {
      const m = (v as Record<string, unknown>)[p];
      if (typeof m === "object" && m !== null) {
        const { total, at } = m as Record<string, unknown>;
        if (typeof total === "number" && Number.isFinite(total) && typeof at === "string") out[p] = { total, at };
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Grava o total de cada período na saída da TUI; períodos não enviados mantêm a marca anterior. */
export function saveVisitas(home: string, totais: Partial<Record<Periodo, number>>, now: number): Visitas {
  const all = readVisitas(home);
  const at = new Date(now).toISOString();
  for (const p of PERIODOS) {
    const t = totais[p];
    if (typeof t === "number" && Number.isFinite(t) && t >= 0) all[p] = { total: t, at };
  }
  writeAtomic(visitaPath(home), all);
  return all;
}

/** Ontem 00:00 (hora local) em ms. */
export function yesterdayStart(now: number): number {
  const d = new Date(now);
  d.setDate(d.getDate() - 1);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function gastosReport(opts: GastosOpts): GastosReport {
  const base = computeGastos(opts);
  const ref = opts.since ?? "change";
  const round = (x: number): number => Math.round(x * 1e6) / 1e6;
  const em = new Date(opts.now).toISOString();
  let delta: GastosReport["delta"];
  if (ref === "period") {
    // O total do período já é o gasto desde o início dele.
    delta = { usd: round(base.total.usd), desde: base.desde, em, ref };
  } else if (ref === "yesterday") {
    const start = yesterdayStart(opts.now);
    const desde = computeGastos({ ...opts, startMs: start });
    delta = { usd: round(desde.total.usd), desde: new Date(start).toISOString(), em, ref };
  } else if (ref === "visit") {
    const v = readVisitas(opts.home)[opts.periodo];
    delta = v === undefined ? { usd: null, desde: null, em, ref } : { usd: round(base.total.usd - v.total), desde: v.at, em, ref };
  } else {
    delta = applyDelta(opts.home, opts.periodo, base.total.usd, opts.now);
  }
  return { ...base, delta };
}
