// Coleta paralela de sessões ativas (runs do hx + sessões do Claude Code): cache de 10 s,
// histórico em memória (360 pontos, 60 min) e as duas visões da API.
import { createClaudeCollector, type ClaudeCollector } from "./claude.ts";
import { createCgroupReader } from "./cgroup.ts";
import { createHxCollector } from "./hx.ts";
import { createMachineReader } from "./machine.ts";
import { createProcReader } from "./proc.ts";
import { realFs, realRunner } from "./real.ts";
import { realGit } from "../sources/runs.ts";
import { projectsOf } from "./types.ts";
import type {
  Recursos,
  SeriesPoint,
  Sessao,
  SessaoColetada,
  SessionDeps,
  SessionProjects,
  SessionsResponse,
  SessionsSettings,
  Tokens,
  Total,
} from "./types.ts";
import { basename } from "node:path";

export const CACHE_MS = 10_000;
export const HISTORY_MAX = 360;
export const HISTORY_WINDOW_MS = 60 * 60_000;

export interface SessionHub {
  current(): Promise<SessionsResponse>;
  series(): Promise<{ pontos: SeriesPoint[] }>;
}

function sumNullable(values: (number | null)[]): number | null {
  const present = values.filter((v): v is number => v !== null);
  return present.length === 0 ? null : present.reduce((a, b) => a + b, 0);
}

export function createSessionHub(
  projects: SessionProjects,
  settings: SessionsSettings,
  deps: SessionDeps,
  now: () => number,
): SessionHub {
  const fs = deps.fs ?? realFs;
  const exec = deps.exec ?? realRunner;
  const git = deps.git ?? realGit;
  const hx = createHxCollector(fs, projects, git);
  const claude: ClaudeCollector | null = settings.includeClaude
    ? createClaudeCollector(fs, settings.claudeProjectsDir, settings.activeWindowS)
    : null;
  const cgroups = createCgroupReader(fs, exec);
  const procs = createProcReader(fs);
  const machine = createMachineReader(fs);

  const history: SeriesPoint[] = [];
  let cache: { at: number; promise: Promise<SessionsResponse> } | null = null;

  function collect(t: number): SessionsResponse {
    const maquina = machine.read();
    const coletadas: SessaoColetada[] = [];
    const wallProcs = procs.scan();
    const known = projectsOf(projects);

    for (const run of hx.collect(t)) {
      const rec = cgroups.read(run.unit, run.cgroup, t);
      const sessao: Sessao = {
        tipo: "hx",
        id: run.runId,
        projeto: run.projeto,
        worktree: run.worktree,
        branch: run.branch,
        tarefa: run.tarefa,
        name: run.name,
        modelos: [...run.usage.models].sort(),
        inicio: run.usage.firstMs === null ? null : new Date(run.usage.firstMs).toISOString(),
        ultimaAtividade: run.usage.lastMs === null ? null : new Date(run.usage.lastMs).toISOString(),
        duracaoS: run.usage.firstMs === null ? 0 : Math.max(0, Math.round((t - run.usage.firstMs) / 1000)),
        tokens: { ...run.usage.tokens },
        tokensPorMin: run.tokensPorMin,
        usd: run.usd,
        stage: run.stage,
        phases: run.phases,
        phaseOk: run.phaseOk,
        paused: run.paused,
        recursos: rec.recursos,
      };
      if (rec.recursos === null) sessao.recursosMotivo = rec.motivo ?? "sem recursos";
      coletadas.push({ sessao, usdPorMin: run.usdPorMin, ultimaMs: run.usage.lastMs ?? 0 });
    }

    for (const c of claude?.collect(t) ?? []) {
      const rec = procs.resources(wallProcs, c.id, c.cwd, t);
      const proj = known.find((p) => c.cwd !== null && (c.cwd === p.root || c.cwd.startsWith(`${p.root}/`)));
      const sessao: Sessao = {
        tipo: "claude",
        id: c.id,
        projeto: proj?.name ?? null,
        worktree: c.cwd === null ? null : basename(c.cwd),
        branch: c.gitBranch,
        titulo: c.cwd === null ? c.slug : basename(c.cwd),
        modelos: [...c.usage.models].sort(),
        inicio: c.usage.firstMs === null ? null : new Date(c.usage.firstMs).toISOString(),
        ultimaAtividade: c.usage.lastMs === null ? null : new Date(c.usage.lastMs).toISOString(),
        duracaoS: c.inicioAtivoMs === null ? 0 : Math.max(0, Math.round((t - c.inicioAtivoMs) / 1000)),
        inicioSessao: c.usage.firstMs === null ? null : new Date(c.usage.firstMs).toISOString(),
        tokens: { ...c.usage.tokens },
        tokensPorMin: c.tokensPorMin,
        usdEquivalente: c.usdEquivalente,
        modelosSemPreco: c.modelosSemPreco,
        recursos: rec.recursos,
      };
      if (rec.recursos === null) sessao.recursosMotivo = rec.motivo ?? "sem recursos";
      coletadas.push({ sessao, usdPorMin: c.usdPorMin, ultimaMs: c.usage.lastMs ?? 0 });
    }

    coletadas.sort((a, b) => b.ultimaMs - a.ultimaMs);
    const sessoes = coletadas.map((c) => c.sessao);
    const total = totalOf(sessoes);
    record(t, coletadas, total);
    return { coletadoEm: new Date(t).toISOString(), maquina, total, sessoes };
  }

  function totalOf(sessoes: Sessao[]): Total {
    const tokens: Tokens = { entrada: 0, saida: 0, cacheLeitura: 0, cacheCriacao: 0 };
    let usd = 0;
    let nHx = 0;
    let nClaude = 0;
    let tpm = 0;
    let processos = 0;
    const recs: Recursos[] = [];
    for (const s of sessoes) {
      tokens.entrada += s.tokens.entrada;
      tokens.saida += s.tokens.saida;
      tokens.cacheLeitura += s.tokens.cacheLeitura;
      tokens.cacheCriacao += s.tokens.cacheCriacao;
      tpm += s.tokensPorMin;
      if (s.tipo === "hx") {
        nHx++;
        usd += s.usd;
      } else {
        nClaude++;
        usd += s.usdEquivalente ?? 0;
      }
      if (s.recursos !== null) {
        recs.push(s.recursos);
        processos += s.recursos.processos ?? 0;
      }
    }
    return {
      ativas: sessoes.length,
      hx: nHx,
      claude: nClaude,
      tokensPorMin: tpm,
      tokens,
      usd,
      cpuPct: sumNullable(recs.map((r) => r.cpuPct)),
      memMb: sumNullable(recs.map((r) => r.memMb)),
      processos,
    };
  }

  function record(t: number, coletadas: SessaoColetada[], total: Total): void {
    const porSessao: SeriesPoint["porSessao"] = {};
    for (const c of coletadas) {
      porSessao[c.sessao.id] = {
        tokensPorMin: c.sessao.tokensPorMin,
        cpuPct: c.sessao.recursos?.cpuPct ?? null,
        memMb: c.sessao.recursos?.memMb ?? null,
      };
    }
    history.push({
      t,
      ativas: total.ativas,
      tokensPorMin: total.tokensPorMin,
      usdPorMin: coletadas.reduce((a, c) => a + c.usdPorMin, 0),
      cpuPct: total.cpuPct,
      memMb: total.memMb,
      porSessao,
    });
    while (history.length > 0 && t - (history[0]?.t ?? t) > HISTORY_WINDOW_MS) history.shift();
    if (history.length > HISTORY_MAX) history.splice(0, history.length - HISTORY_MAX);
  }

  // Cache de 10 s; requisições concorrentes compartilham a mesma coleta.
  function current(): Promise<SessionsResponse> {
    const t = now();
    if (cache !== null && t - cache.at < CACHE_MS) return cache.promise;
    const promise = (async () => collect(t))();
    cache = { at: t, promise };
    return promise;
  }

  return {
    current,
    series: async () => {
      await current();
      return { pontos: history.map((p) => ({ ...p })) };
    },
  };
}
