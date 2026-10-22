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
/** Linhas das listas "mais" (skills, motivos de bloqueio, portões). */
export const TOP_N = 10;
/** Ferramentas e agentes: o painel rola, então a lista vai quase inteira. */
export const TOP_FERRAMENTAS = 40;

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
  /** inTokens + outTokens. */
  tokens: number;
  /** Tokens de entrada do `llm_call.inTokens` (o cache lido está DENTRO deste número). */
  inTokens: number;
  /** Entrada servida do cache (`llm_call.cachedTokens`), parte de `inTokens`. */
  cachedTokens: number;
  /** Tokens de saída (`llm_call.outTokens`). */
  outTokens: number;
  /** A parcela de cache: cachedTokens / inTokens (0 sem entrada). */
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
  /** Runs encerrados na janela e, deles, os que falharam (`desfechoFalho`). */
  runsEncerrados: number;
  runsFalhos: number;
  /** runsFalhos / runsEncerrados; null sem run encerrado. */
  taxaFalha: number | null;
}

/** Um agente (perfil) na janela: quanto foi usado e como terminaram os runs que o usaram. */
export interface PorAgente {
  agente: string;
  /** `agent_start` do agente. */
  inicios: number;
  /** Delegações a ele (`delegate_done`) e, delas, as que voltaram com falha. */
  delegacoes: number;
  delegacoesFalhas: number;
  /** Chamadas ao modelo e custo dele. */
  chamadas: number;
  usd: number;
  /** Chamadas de ferramenta dele e, delas, com `ERROR:`/`BLOCKED:`. */
  ferramentas: number;
  ferramentasFalhas: number;
  /** Runs distintos em que apareceu; encerrados e falhos entre eles. */
  runs: number;
  runsEncerrados: number;
  runsFalhos: number;
  /** runsFalhos / runsEncerrados; null sem run encerrado. */
  taxaFalha: number | null;
}

export interface ErroFrequente {
  chave: string;
  n: number;
  exemplo: string;
}

/** Uma ferramenta na janela, contada pelos eventos `tool_call` (inclusive os bloqueados). */
export interface PorFerramenta {
  ferramenta: string;
  chamadas: number;
  /** Resultado começando com `ERROR:`. */
  erros: number;
  /** Resultado começando com `BLOCKED:` (o `tool_call_blocked` do mesmo veto não conta de novo). */
  bloqueados: number;
  /** erros / chamadas. */
  taxaErro: number;
  /** chamadas / todas as chamadas de ferramenta da janela (todas as ferramentas, não só o top). */
  parcela: number;
}

/** Uma skill na janela. */
export interface PorSkill {
  skill: string;
  /** `skill_open` com sucesso e sem `file` (abrir um arquivo de apoio não conta). */
  explicitas: number;
  /** Blocos eager no prompt de sistema (`agent_start.eagerSkills`, um por agente iniciado). */
  eager: number;
  /** Runs distintos com ao menos uma carga (de qualquer modo) na janela. */
  runs: number;
  /** Desses runs, os encerrados e os que falharam. */
  runsEncerrados: number;
  runsFalhos: number;
  /** runsFalhos / runsEncerrados; null sem run encerrado. */
  taxaFalha: number | null;
}

/**
 * Taxas de erro de um dia (ou da janela inteira, sem `dia`). Cada taxa é null quando o
 * denominador é 0 (sem dado não é 0%).
 */
export interface TaxasErro {
  /** Eventos `tool_call` no dia. */
  chamadasFerramenta: number;
  errosFerramenta: number;
  bloqueadosFerramenta: number;
  /** errosFerramenta / chamadasFerramenta (`ERROR:`). */
  taxaErroFerramenta: number | null;
  /** bloqueadosFerramenta / chamadasFerramenta (`BLOCKED:`). */
  taxaBloqueio: number | null;
  /** Tentativas ao modelo: `llm_call` (resposta) + `llm_error` (falha). */
  chamadasLlm: number;
  errosLlm: number;
  /** errosLlm / chamadasLlm (a falha não gera `llm_call`, por isso entra no denominador). */
  taxaErroLlm: number | null;
  /** Runs iniciados no dia e já encerrados (desfecho conhecido ou `run_end`). */
  runsEncerrados: number;
  /** Desses, os com desfecho `failed_*` ou `halted_*`, menos `halted_user` (parada do operador). */
  runsFalhos: number;
  /** runsFalhos / runsEncerrados. */
  taxaFalhaRuns: number | null;
}

export interface TaxasErroDia extends TaxasErro {
  dia: string;
}

/** Aprovação de primeira na REVIEW, por dia de início do run. */
export interface AprovacaoPrimeira {
  /** Runs encerrados que tiveram ao menos um veredito de REVIEW (`review` ou `review_inconclusive`). */
  revisados: number;
  /** Desses, os cujo PRIMEIRO veredito foi `review` aprovado sem rodada de CORRECT antes dele. */
  dePrimeira: number;
  /** dePrimeira / revisados (null sem revisados). */
  taxa: number | null;
}

export interface AprovacaoPrimeiraDia extends AprovacaoPrimeira {
  dia: string;
}

/** Custo por run concluído: o US$ de TODOS os runs iniciados na janela / runs `completed`. */
export interface CustoPorConcluido {
  /** Runs iniciados na janela. */
  runs: number;
  concluidos: number;
  /** Soma dos `llm_call.usd` desses runs (inteiros, inclusive os que falharam). */
  usdTotal: number;
  /** usdTotal / concluidos; null sem concluídos. Com `custoConhecido` false é um piso. */
  usdPorConcluido: number | null;
  /** false quando algum desses runs teve `cost_unknown` (modelo sem preço). */
  custoConhecido: boolean;
}

/**
 * Bloqueios de uma classe de motivo (`classeDeBloqueio`). A unidade é o `tool_call` com resultado
 * `BLOCKED:`: cobre o veto do loop (que também emite `tool_call_blocked`/`auto_blocked`, não contados
 * de novo) e o da própria ferramenta (escopo de fase, allowlist), que não emite esses eventos.
 */
export interface BloqueioPorMotivo {
  classe: string;
  n: number;
  /** O alvo (comando ou caminho) mais repetido da classe, e quantas vezes. */
  exemplo: string;
  exemploN: number;
}

/** Um portão de validação (itens `nome=ok|FALHOU` do evento `validation`). */
export interface PorPortao {
  portao: string;
  /** Vezes que rodou (skip não conta). */
  execucoes: number;
  falhas: number;
  /** falhas / execucoes. */
  taxaFalha: number;
  /** Runs distintos em que rodou, e em que falhou ao menos uma vez. */
  runs: number;
  runsComFalha: number;
}

export interface Aggregates {
  /** Tamanho da janela, em dias (o último é hoje, UTC). */
  janelaDias: number;
  porDia: PorDia[];
  porModelo: PorModelo[];
  porPapel: PorPapel[];
  porProjeto: PorProjeto[];
  desfechos: Record<string, number>;
  classesDeFalha: Record<string, number>;
  errosFrequentes: ErroFrequente[];
  /** Top N ferramentas por chamadas. */
  ferramentas: PorFerramenta[];
  /** Top N skills por cargas (explícitas + eager). */
  skills: PorSkill[];
  /** Agentes por uso (inícios + delegações), com a taxa de falha dos runs que os usaram. */
  agentes: PorAgente[];
  taxasErro: { porDia: TaxasErroDia[]; total: TaxasErro };
  aprovacaoPrimeira: { porDia: AprovacaoPrimeiraDia[]; total: AprovacaoPrimeira };
  custoPorConcluido: CustoPorConcluido;
  /** Top N classes de motivo por bloqueios. */
  bloqueiosPorMotivo: BloqueioPorMotivo[];
  /** Top N portões por falhas. */
  portoes: PorPortao[];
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

function ratio(n: number, d: number): number | null {
  return d > 0 ? n / d : null;
}

function taxasVazias(): TaxasErro {
  return {
    chamadasFerramenta: 0,
    errosFerramenta: 0,
    bloqueadosFerramenta: 0,
    taxaErroFerramenta: null,
    taxaBloqueio: null,
    chamadasLlm: 0,
    errosLlm: 0,
    taxaErroLlm: null,
    runsEncerrados: 0,
    runsFalhos: 0,
    taxaFalhaRuns: null,
  };
}

function fechaTaxas(t: TaxasErro): void {
  t.taxaErroFerramenta = ratio(t.errosFerramenta, t.chamadasFerramenta);
  t.taxaBloqueio = ratio(t.bloqueadosFerramenta, t.chamadasFerramenta);
  t.taxaErroLlm = ratio(t.errosLlm, t.chamadasLlm);
  t.taxaFalhaRuns = ratio(t.runsFalhos, t.runsEncerrados);
}

function somaTaxas(into: TaxasErro, t: TaxasErro): void {
  into.chamadasFerramenta += t.chamadasFerramenta;
  into.errosFerramenta += t.errosFerramenta;
  into.bloqueadosFerramenta += t.bloqueadosFerramenta;
  into.chamadasLlm += t.chamadasLlm;
  into.errosLlm += t.errosLlm;
  into.runsEncerrados += t.runsEncerrados;
  into.runsFalhos += t.runsFalhos;
}

/** Desfecho que conta como falha do run: `failed_*` ou `halted_*`, menos a parada do operador. */
export function desfechoFalho(outcome: string): boolean {
  return (outcome.startsWith("halted_") || outcome.startsWith("failed_")) && outcome !== "halted_user";
}

interface ModelAcc {
  chamadas: number;
  usd: number;
  tokens: number;
  inTokens: number;
  outTokens: number;
  cached: number;
  durSum: number;
  durN: number;
  fallbacks: number;
}

function modelAcc(map: Map<string, ModelAcc>, modelo: string): ModelAcc {
  let acc = map.get(modelo);
  if (acc === undefined) {
    acc = { chamadas: 0, usd: 0, tokens: 0, inTokens: 0, outTokens: 0, cached: 0, durSum: 0, durN: 0, fallbacks: 0 };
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
  const taxasDia = new Map<string, TaxasErroDia>();
  const aprovDia = new Map<string, AprovacaoPrimeiraDia>();
  for (let i = 0; i < dias; i++) {
    const row: PorDia = { dia: dayKey(startDay + i * DAY_MS), usd: 0, tokens: 0, runs: 0, concluidos: 0, falhos: 0 };
    porDia.push(row);
    dayIdx.set(row.dia, row);
    taxasDia.set(row.dia, { dia: row.dia, ...taxasVazias() });
    aprovDia.set(row.dia, { dia: row.dia, revisados: 0, dePrimeira: 0, taxa: null });
  }
  const taxaDe = (ms: number): TaxasErroDia | undefined => taxasDia.get(dayKey(ms));

  const models = new Map<string, ModelAcc>();
  const roles = new Map<string, PorPapel>();
  const projs = new Map<string, PorProjeto>();
  const desfechos: Record<string, number> = {};
  const classesDeFalha: Record<string, number> = {};
  const errs = new Map<string, ErroFrequente>();
  const tools = new Map<string, { chamadas: number; erros: number; bloqueados: number }>();
  const skills = new Map<string, { explicitas: number; eager: number; runs: Set<string>; encerrados: Set<string>; falhos: Set<string> }>();
  type AgenteAcc = Omit<PorAgente, "agente" | "runs" | "runsEncerrados" | "runsFalhos" | "taxaFalha"> & {
    runs: Set<string>;
    encerrados: Set<string>;
    falhos: Set<string>;
  };
  const agentes = new Map<string, AgenteAcc>();
  const agenteAcc = (nome: string): AgenteAcc => {
    let a = agentes.get(nome);
    if (a === undefined) {
      a = {
        inicios: 0,
        delegacoes: 0,
        delegacoesFalhas: 0,
        chamadas: 0,
        usd: 0,
        ferramentas: 0,
        ferramentasFalhas: 0,
        runs: new Set(),
        encerrados: new Set(),
        falhos: new Set(),
      };
      agentes.set(nome, a);
    }
    return a;
  };
  const bloqueios = new Map<string, { n: number; alvos: Map<string, number> }>();
  const portoes = new Map<string, { execucoes: number; falhas: number; runs: Set<string>; runsComFalha: Set<string> }>();
  const custo: CustoPorConcluido = { runs: 0, concluidos: 0, usdTotal: 0, usdPorConcluido: null, custoConhecido: true };

  for (const run of runs) {
    const st = run.state;
    const proj = projs.get(run.projeto) ?? {
      projeto: run.projeto,
      runs: 0,
      usd: 0,
      runsEncerrados: 0,
      runsFalhos: 0,
      taxaFalha: null,
    };
    // Desfecho do run para a taxa de falha por skill, agente e projeto (só run da janela e encerrado).
    const runOutcome = run.outcome ?? (run.ended ? "unknown" : "running");
    const runConta = inWindow(st.firstTs) && run.ended;
    const runFalhou = runConta && desfechoFalho(runOutcome);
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
        if (runConta) {
          proj.runsEncerrados++;
          if (runFalhou) proj.runsFalhos++;
        }
        const taxa = taxasDia.get(row.dia);
        if (taxa !== undefined && run.ended) {
          taxa.runsEncerrados++;
          if (desfechoFalho(outcome)) taxa.runsFalhos++;
        }
        const aprov = aprovDia.get(row.dia);
        const v = st.primeiroVeredito;
        if (aprov !== undefined && run.ended && v !== null) {
          aprov.revisados++;
          if (v.aprovado && !v.depoisDeCorrigir) aprov.dePrimeira++;
        }
        custo.runs++;
        if (outcome === "completed") custo.concluidos++;
        // O run inteiro: as chamadas que caem fora da janela também entram no custo dele.
        custo.usdTotal += st.calls.reduce((sum, c) => sum + c.usd, 0);
        if (st.custoDesconhecido) custo.custoConhecido = false;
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
      const taxa = taxaDe(ts);
      if (taxa !== undefined) taxa.chamadasLlm++;
      const m = modelAcc(models, c.model);
      m.chamadas++;
      m.usd += c.usd;
      m.tokens += tokens;
      m.inTokens += c.inTokens;
      m.outTokens += c.outTokens;
      m.cached += c.cachedTokens;
      if (c.durationMs !== null) {
        m.durSum += c.durationMs;
        m.durN++;
      }
      const role = roles.get(c.agent) ?? { agente: c.agent, chamadas: 0, usd: 0 };
      role.chamadas++;
      role.usd += c.usd;
      roles.set(c.agent, role);
      const ag = agenteAcc(c.agent);
      ag.chamadas++;
      ag.usd += c.usd;
      proj.usd += c.usd;
    }

    for (const f of st.fallbacks) {
      if (inWindow(f.ts ?? st.firstTs)) modelAcc(models, f.model).fallbacks++;
    }

    for (const e of st.errors) {
      const ets = e.ts ?? st.firstTs;
      if (!inWindow(ets)) continue;
      if (e.tipo === "llm_error") {
        const taxa = taxaDe(ets);
        if (taxa !== undefined) {
          taxa.chamadasLlm++;
          taxa.errosLlm++;
        }
      }
      const chave = errorKey(e.tipo, e.tool, e.message);
      const hit = errs.get(chave);
      if (hit === undefined) errs.set(chave, { chave, n: 1, exemplo: e.message });
      else hit.n++;
    }

    // Ferramentas: já somadas por dia no cache; só os dias da janela entram.
    for (const [dia, porTool] of Object.entries(st.toolsPorDia)) {
      const taxa = taxasDia.get(dia);
      if (taxa === undefined) continue;
      for (const [tool, t] of Object.entries(porTool)) {
        const acc = tools.get(tool) ?? { chamadas: 0, erros: 0, bloqueados: 0 };
        acc.chamadas += t.n;
        acc.erros += t.erros;
        acc.bloqueados += t.bloqueados;
        tools.set(tool, acc);
        taxa.chamadasFerramenta += t.n;
        taxa.errosFerramenta += t.erros;
        taxa.bloqueadosFerramenta += t.bloqueados;
      }
    }

    const runKey = `${run.projeto}/${run.runId}`;
    for (const sk of st.skills) {
      if (!inWindow(sk.ts ?? st.firstTs)) continue;
      const acc = skills.get(sk.nome) ?? {
        explicitas: 0,
        eager: 0,
        runs: new Set<string>(),
        encerrados: new Set<string>(),
        falhos: new Set<string>(),
      };
      if (sk.modo === "eager") acc.eager++;
      else acc.explicitas++;
      acc.runs.add(runKey);
      if (runConta) acc.encerrados.add(runKey);
      if (runFalhou) acc.falhos.add(runKey);
      skills.set(sk.nome, acc);
    }

    const usouAgente = (nome: string) => {
      const a = agenteAcc(nome);
      a.runs.add(runKey);
      if (runConta) a.encerrados.add(runKey);
      if (runFalhou) a.falhos.add(runKey);
      return a;
    };
    for (const a of st.agentes) if (inWindow(a.ts ?? st.firstTs)) usouAgente(a.agente).inicios++;
    for (const d of st.delegacoes) {
      if (!inWindow(d.ts ?? st.firstTs)) continue;
      const a = usouAgente(d.agente);
      a.delegacoes++;
      if (!d.ok) a.delegacoesFalhas++;
    }
    if (inWindow(st.firstTs)) {
      for (const [nome, t] of Object.entries(st.toolsPorAgente)) {
        const a = agenteAcc(nome);
        a.ferramentas += t.n;
        a.ferramentasFalhas += t.erros + t.bloqueados;
      }
    }

    for (const b of st.bloqueios) {
      if (!inWindow(b.ts ?? st.firstTs)) continue;
      const acc = bloqueios.get(b.classe) ?? { n: 0, alvos: new Map<string, number>() };
      acc.n++;
      acc.alvos.set(b.alvo, (acc.alvos.get(b.alvo) ?? 0) + 1);
      bloqueios.set(b.classe, acc);
    }

    for (const g of st.portoes) {
      if (!inWindow(g.ts ?? st.firstTs)) continue;
      const acc = portoes.get(g.nome) ?? { execucoes: 0, falhas: 0, runs: new Set<string>(), runsComFalha: new Set<string>() };
      acc.execucoes++;
      acc.runs.add(runKey);
      if (g.falhou) {
        acc.falhas++;
        acc.runsComFalha.add(runKey);
      }
      portoes.set(g.nome, acc);
    }
  }

  const totalTaxas = taxasVazias();
  for (const t of taxasDia.values()) {
    fechaTaxas(t);
    somaTaxas(totalTaxas, t);
  }
  fechaTaxas(totalTaxas);
  const totalAprov: AprovacaoPrimeira = { revisados: 0, dePrimeira: 0, taxa: null };
  for (const a of aprovDia.values()) {
    a.taxa = ratio(a.dePrimeira, a.revisados);
    totalAprov.revisados += a.revisados;
    totalAprov.dePrimeira += a.dePrimeira;
  }
  totalAprov.taxa = ratio(totalAprov.dePrimeira, totalAprov.revisados);
  custo.usdPorConcluido = ratio(custo.usdTotal, custo.concluidos);

  const totalChamadas = [...tools.values()].reduce((sum, t) => sum + t.chamadas, 0);
  const ferramentas: PorFerramenta[] = [...tools.entries()]
    .map(([ferramenta, t]) => ({
      ferramenta,
      chamadas: t.chamadas,
      erros: t.erros,
      bloqueados: t.bloqueados,
      taxaErro: t.chamadas > 0 ? t.erros / t.chamadas : 0,
      parcela: totalChamadas > 0 ? t.chamadas / totalChamadas : 0,
    }))
    .sort((a, b) => b.chamadas - a.chamadas || a.ferramenta.localeCompare(b.ferramenta))
    .slice(0, TOP_FERRAMENTAS);

  const porSkill: PorSkill[] = [...skills.entries()]
    .map(([skill, a]) => ({
      skill,
      explicitas: a.explicitas,
      eager: a.eager,
      runs: a.runs.size,
      runsEncerrados: a.encerrados.size,
      runsFalhos: a.falhos.size,
      taxaFalha: ratio(a.falhos.size, a.encerrados.size),
    }))
    .sort((a, b) => b.explicitas + b.eager - (a.explicitas + a.eager) || a.skill.localeCompare(b.skill))
    .slice(0, TOP_N);

  const bloqueiosPorMotivo: BloqueioPorMotivo[] = [...bloqueios.entries()]
    .map(([classe, a]) => {
      let exemplo = "";
      let exemploN = 0;
      for (const [alvo, n] of a.alvos) {
        if (n > exemploN) {
          exemplo = alvo;
          exemploN = n;
        }
      }
      return { classe, n: a.n, exemplo, exemploN };
    })
    .sort((a, b) => b.n - a.n || a.classe.localeCompare(b.classe))
    .slice(0, TOP_N);

  const porPortao: PorPortao[] = [...portoes.entries()]
    .map(([portao, a]) => ({
      portao,
      execucoes: a.execucoes,
      falhas: a.falhas,
      taxaFalha: a.execucoes > 0 ? a.falhas / a.execucoes : 0,
      runs: a.runs.size,
      runsComFalha: a.runsComFalha.size,
    }))
    .sort((a, b) => b.falhas - a.falhas || b.execucoes - a.execucoes || a.portao.localeCompare(b.portao))
    .slice(0, TOP_N);

  const porModelo: PorModelo[] = [...models.entries()]
    .map(([modelo, a]) => ({
      modelo,
      chamadas: a.chamadas,
      usd: a.usd,
      tokens: a.tokens,
      inTokens: a.inTokens,
      cachedTokens: a.cached,
      outTokens: a.outTokens,
      cacheHitRate: a.inTokens > 0 ? Math.min(1, a.cached / a.inTokens) : 0,
      duracaoMediaMs: a.durN > 0 ? a.durSum / a.durN : null,
      fallbacks: a.fallbacks,
    }))
    .sort((a, b) => b.usd - a.usd || a.modelo.localeCompare(b.modelo));

  return {
    janelaDias: dias,
    porDia,
    porModelo,
    porPapel: [...roles.values()].sort((a, b) => b.usd - a.usd || a.agente.localeCompare(b.agente)),
    porProjeto: [...projs.values()]
      .map((p) => ({ ...p, taxaFalha: ratio(p.runsFalhos, p.runsEncerrados) }))
      .sort((a, b) => b.usd - a.usd || a.projeto.localeCompare(b.projeto)),
    desfechos,
    classesDeFalha,
    errosFrequentes: [...errs.values()].sort((a, b) => b.n - a.n || a.chave.localeCompare(b.chave)),
    ferramentas,
    skills: porSkill,
    agentes: [...agentes.entries()]
      .filter(([, a]) => a.inicios + a.delegacoes + a.chamadas > 0)
      .map(([agente, a]) => ({
        agente,
        inicios: a.inicios,
        delegacoes: a.delegacoes,
        delegacoesFalhas: a.delegacoesFalhas,
        chamadas: a.chamadas,
        usd: a.usd,
        ferramentas: a.ferramentas,
        ferramentasFalhas: a.ferramentasFalhas,
        runs: a.runs.size,
        runsEncerrados: a.encerrados.size,
        runsFalhos: a.falhos.size,
        taxaFalha: ratio(a.falhos.size, a.encerrados.size),
      }))
      .sort(
        (a, b) => b.inicios + b.delegacoes - (a.inicios + a.delegacoes) || b.chamadas - a.chamadas || a.agente.localeCompare(b.agente),
      )
      .slice(0, TOP_FERRAMENTAS),
    taxasErro: { porDia: [...taxasDia.values()], total: totalTaxas },
    aprovacaoPrimeira: { porDia: [...aprovDia.values()], total: totalAprov },
    custoPorConcluido: custo,
    bloqueiosPorMotivo,
    portoes: porPortao,
  };
}
