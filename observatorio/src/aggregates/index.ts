import type { GitRunner } from "../sources/runs";
import { type AggCache, type Project, type RunData, createAggCache, scanRuns } from "./scan";
import type { FileReader } from "./reader";

export type { FileReader } from "./reader";
export { fsReader } from "./reader";
export { createAggCache } from "./scan";
export type { AggCache } from "./scan";
export { computeAlerts } from "./alerts";
export type { Alerta, AlertInput, AlertConta, NivelAlerta } from "./alerts";

const DAY_MS = 86_400_000;
const KEY_MAX = 60;

export interface AggregatesOpts {
  dias: number;
  now: number;
  git?: GitRunner;
  reader?: FileReader;
  cache?: AggCache;
}

export interface PorDia {
  dia: string;
  usd: number;
  tokens: number;
  runs: number;
  concluidos: number;
  falhos: number;
}

export interface PorModelo {
  modelo: string;
  chamadas: number;
  usd: number;
  tokens: number;
  cacheHitRate: number;
  duracaoMediaMs: number | null;
  fallbacks: number;
}

export interface PorPapel {
  agente: string;
  chamadas: number;
  usd: number;
}

export interface PorProjeto {
  projeto: string;
  runs: number;
  usd: number;
}

export interface ErroFrequente {
  chave: string;
  n: number;
  exemplo: string;
}

export interface Aggregates {
  porDia: PorDia[];
  porModelo: PorModelo[];
  porPapel: PorPapel[];
  porProjeto: PorProjeto[];
  desfechos: Record<string, number>;
  classesDeFalha: Record<string, number>;
  errosFrequentes: ErroFrequente[];
}

export interface RunStat {
  projeto: string;
  runId: string;
  startedAt: number | null;
  lastEventAt: number | null;
  ended: boolean;
  outcome: string | null;
  failureClass: string | null;
  usd: number;
  /** Título da tarefa ("" quando o run não gravou run_start). */
  tarefa: string;
  /** `hx pause`: congelado de propósito; não vira `run_parado` nem `run_abandonado`. */
  paused?: boolean;
  /** `halted_needs_authority`: os caminhos bloqueados (`needsAuthority.targets` do report.json). */
  bloqueados?: string[];
  /** Revisão sem independência de família (`model_family_degraded`); ausente quando não houve. */
  degradacao?: {
    desde: number | null;
    requested: string;
    model: string;
    /** Cada modelo de `unusable` com o último `model_cooldown_skip.until` visto (null sem nenhum). */
    unusable: { model: string; ate: string | null }[];
  };
  /** Sinais de correção sem progresso, na ordem: CORRECT sem mudança, escalonamento pulado, reprovações seguidas. */
  semProgresso?: { sinal: "correct_sem_mudanca" | "escalonamento_pulado" | "reprovacoes_seguidas"; ts: number | null; detalhe: string }[];
}

function dayStart(ms: number): number {
  return Math.floor(ms / DAY_MS) * DAY_MS;
}

function dayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Chave estável de agrupamento: números → `#`, caminhos (tokens com `/`) → `…`, ~60 caracteres. */
export function normalizeMessage(message: string): string {
  const tokens = message
    .replace(/'/g, "")
    .split(/\s+/)
    .filter((t) => t !== "")
    .map((t) => (t.includes("/") ? "…" : t.replace(/[0-9]+/g, "#")));
  return tokens.join(" ").slice(0, KEY_MAX).trim();
}

export function errorKey(tipo: string, tool: string, message: string): string {
  return `${tipo}|${tool}|${normalizeMessage(message)}`;
}

/** Resumo por run (usd = soma dos `llm_call`), com o mesmo cache de `computeAggregates`. */
export function listRunStats(projects: Project[], opts: Omit<AggregatesOpts, "dias" | "now"> = {}): RunStat[] {
  const cache = opts.cache ?? createAggCache();
  return scanRuns(projects, { ...opts, cache }).map((r) => {
    const st = r.state;
    const stat: RunStat = {
      projeto: r.projeto,
      runId: r.runId,
      startedAt: st.firstTs,
      lastEventAt: st.lastTs,
      ended: r.ended,
      outcome: r.outcome,
      failureClass: r.failureClass,
      usd: st.calls.reduce((s, c) => s + c.usd, 0),
      tarefa: st.tarefa ?? "",
      paused: r.paused,
    };
    if (r.bloqueados.length > 0) stat.bloqueados = r.bloqueados;
    if (st.degradacao !== null) {
      stat.degradacao = {
        desde: st.degradacao.ts,
        requested: st.degradacao.requested,
        model: st.degradacao.model,
        unusable: st.degradacao.unusable.map((model) => ({ model, ate: st.cooldownAte[model] ?? null })),
      };
    }
    const sinais: NonNullable<RunStat["semProgresso"]> = [];
    if (st.correctSemMudanca !== null) sinais.push({ sinal: "correct_sem_mudanca", ...st.correctSemMudanca });
    if (st.escalonamentoPulado !== null) sinais.push({ sinal: "escalonamento_pulado", ...st.escalonamentoPulado });
    if (st.reprovacoesSeguidas !== null) sinais.push({ sinal: "reprovacoes_seguidas", ...st.reprovacoesSeguidas });
    if (sinais.length > 0) stat.semProgresso = sinais;
    return stat;
  });
}

function bump(rec: Record<string, number>, key: string): void {
  rec[key] = (rec[key] ?? 0) + 1;
}

interface ModelAcc {
  chamadas: number;
  usd: number;
  tokens: number;
  inTokens: number;
  cached: number;
  durSum: number;
  durN: number;
  fallbacks: number;
}

function modelAcc(map: Map<string, ModelAcc>, modelo: string): ModelAcc {
  let acc = map.get(modelo);
  if (acc === undefined) {
    acc = { chamadas: 0, usd: 0, tokens: 0, inTokens: 0, cached: 0, durSum: 0, durN: 0, fallbacks: 0 };
    map.set(modelo, acc);
  }
  return acc;
}

export function computeAggregates(projects: Project[], opts: AggregatesOpts): Aggregates {
  const cache = opts.cache ?? createAggCache();
  const runs: RunData[] = scanRuns(projects, { git: opts.git, reader: opts.reader, cache });

  const dias = Math.max(1, Math.floor(opts.dias));
  const endDay = dayStart(opts.now);
  const startDay = endDay - (dias - 1) * DAY_MS;
  const inWindow = (ms: number | null): ms is number => ms !== null && ms >= startDay && ms < endDay + DAY_MS;

  const porDia: PorDia[] = [];
  const dayIdx = new Map<string, PorDia>();
  for (let i = 0; i < dias; i++) {
    const row: PorDia = { dia: dayKey(startDay + i * DAY_MS), usd: 0, tokens: 0, runs: 0, concluidos: 0, falhos: 0 };
    porDia.push(row);
    dayIdx.set(row.dia, row);
  }

  const models = new Map<string, ModelAcc>();
  const roles = new Map<string, PorPapel>();
  const projs = new Map<string, PorProjeto>();
  const desfechos: Record<string, number> = {};
  const classesDeFalha: Record<string, number> = {};
  const errs = new Map<string, ErroFrequente>();

  for (const run of runs) {
    const st = run.state;
    const proj = projs.get(run.projeto) ?? { projeto: run.projeto, runs: 0, usd: 0 };
    projs.set(run.projeto, proj);

    if (inWindow(st.firstTs)) {
      const row = dayIdx.get(dayKey(st.firstTs));
      if (row !== undefined) {
        row.runs++;
        const outcome = run.outcome ?? (run.ended ? "unknown" : "running");
        if (outcome === "completed") row.concluidos++;
        else if (outcome.startsWith("halted_") || outcome.startsWith("failed_")) row.falhos++;
        bump(desfechos, outcome);
        if (run.failureClass !== null) bump(classesDeFalha, run.failureClass);
        proj.runs++;
      }
    }

    for (const c of st.calls) {
      const ts = c.ts ?? st.firstTs;
      if (!inWindow(ts)) continue;
      const tokens = c.inTokens + c.outTokens;
      const row = dayIdx.get(dayKey(ts));
      if (row !== undefined) {
        row.usd += c.usd;
        row.tokens += tokens;
      }
      const m = modelAcc(models, c.model);
      m.chamadas++;
      m.usd += c.usd;
      m.tokens += tokens;
      m.inTokens += c.inTokens;
      m.cached += c.cachedTokens;
      if (c.durationMs !== null) {
        m.durSum += c.durationMs;
        m.durN++;
      }
      const role = roles.get(c.agent) ?? { agente: c.agent, chamadas: 0, usd: 0 };
      role.chamadas++;
      role.usd += c.usd;
      roles.set(c.agent, role);
      proj.usd += c.usd;
    }

    for (const f of st.fallbacks) {
      if (inWindow(f.ts ?? st.firstTs)) modelAcc(models, f.model).fallbacks++;
    }

    for (const e of st.errors) {
      if (!inWindow(e.ts ?? st.firstTs)) continue;
      const chave = errorKey(e.tipo, e.tool, e.message);
      const hit = errs.get(chave);
      if (hit === undefined) errs.set(chave, { chave, n: 1, exemplo: e.message });
      else hit.n++;
    }
  }

  const porModelo: PorModelo[] = [...models.entries()]
    .map(([modelo, a]) => ({
      modelo,
      chamadas: a.chamadas,
      usd: a.usd,
      tokens: a.tokens,
      cacheHitRate: a.inTokens > 0 ? Math.min(1, a.cached / a.inTokens) : 0,
      duracaoMediaMs: a.durN > 0 ? a.durSum / a.durN : null,
      fallbacks: a.fallbacks,
    }))
    .sort((a, b) => b.usd - a.usd || a.modelo.localeCompare(b.modelo));

  return {
    porDia,
    porModelo,
    porPapel: [...roles.values()].sort((a, b) => b.usd - a.usd || a.agente.localeCompare(b.agente)),
    porProjeto: [...projs.values()].sort((a, b) => b.usd - a.usd || a.projeto.localeCompare(b.projeto)),
    desfechos,
    classesDeFalha,
    errosFrequentes: [...errs.values()].sort((a, b) => b.n - a.n || a.chave.localeCompare(b.chave)),
  };
}
