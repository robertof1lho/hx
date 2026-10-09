// Resumo dos gastos por um modelo barato (ADR-0040 do hx). Só números agregados vão ao modelo:
// totais, modelos, desfechos, ids curtos de run, nomes de projeto e os textos dos resumos
// anteriores — nunca prompt, código, texto de tarefa ou conteúdo de arquivo.
//
// Histórico append-only em `$HX_HOME/observatorio/resumos.jsonl` (linhas `resumo` e `memoria`).
// Cada resumo novo recebe o anterior (texto e totais) e o delta até agora; os N últimos vão na
// íntegra e os mais antigos viram uma "memória" de ≤ 80 palavras, gerada da memória anterior mais
// os resumos que saem da janela. Um orçamento de tokens corta, nesta ordem: o resumo literal mais
// antigo (para a memória), os modelos além dos 5 maiores, a série horária.
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { GastosReport, Periodo } from "./report.ts";

export const DEFAULT_RESUMO_MODELO = "claude-haiku-4-5-20251001";
export const DEFAULT_LIMIAR_USD = 1;
export const DEFAULT_ORCAMENTO_TOKENS = 3000;
export const DEFAULT_JANELA = 3;
const MEMORIA_PALAVRAS = 80;
const RESUMO_FRASES = 3;
const SUGESTOES_MAX = 3;
const TEXTO_MAX = 160;
const PORQUE_MAX = 260;
const RESUMO_MAX = 480;
const TOP_MODELOS = 5;
const TIMEOUT_MS = 45_000;

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface LlmConfig {
  baseUrl: string;
  apiKey: string | null;
  /** Modelo e reservas, em ordem. */
  modelos: string[];
}

export interface ResumoConfig {
  limiarUsd: number;
  orcamentoTokens: number;
  janela: number;
}

export interface Sugestao {
  texto: string;
  porque: string;
}

/** Totais guardados com cada resumo: a base do delta do próximo. */
export interface Totais {
  usd: number;
  ccUsd: number;
  hxUsd: number;
  desperdicioUsd: number;
  hxRuns: number;
  porDesfecho: Record<string, number>;
}

export interface ResumoEntry {
  tipo: "resumo";
  id: number;
  at: string;
  periodo: Periodo;
  dataHash: string;
  totais: Totais;
  resumo: string;
  sugestoes: Sugestao[];
  modelo: string;
  inputTokens: number;
  outputTokens: number;
  /** Cortes do orçamento de tokens feitos para este resumo. */
  cortes: string[];
}

export interface MemoriaEntry {
  tipo: "memoria";
  id: number;
  at: string;
  periodo: Periodo;
  /** Ids (inclusivos) dos resumos que a memória cobre. */
  cobre: [number, number];
  texto: string;
  modelo: string;
}

export interface ResumoResult {
  resumo: ResumoEntry | null;
  /** Motivo em pt-BR quando não há resumo novo nem guardado. */
  motivo: string | null;
  /** Veio do histórico, sem chamar o modelo. */
  cache: boolean;
  memoria: MemoriaEntry | null;
}

export interface ResumoDeps {
  home: string;
  fetch: FetchFn;
  llm: LlmConfig;
  config: ResumoConfig;
  now: () => number;
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const r2 = (x: number): number => Math.round(x * 100) / 100;
const r4 = (x: number): number => Math.round(x * 10_000) / 10_000;

/** Estimativa de tokens (o hx não exporta um estimador leve): ~4 caracteres por token. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function historicoPath(home: string): string {
  return join(home, "observatorio", "resumos.jsonl");
}

export function readHistorico(home: string): (ResumoEntry | MemoriaEntry)[] {
  let text: string;
  try {
    text = readFileSync(historicoPath(home), "utf8");
  } catch {
    return [];
  }
  const out: (ResumoEntry | MemoriaEntry)[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const v: unknown = JSON.parse(line);
      if (isRec(v) && (v.tipo === "resumo" || v.tipo === "memoria") && typeof v.id === "number")
        out.push(v as unknown as ResumoEntry | MemoriaEntry);
    } catch {
      // linha cortada: ignora
    }
  }
  return out;
}

function append(home: string, e: ResumoEntry | MemoriaEntry): void {
  mkdirSync(join(home, "observatorio"), { recursive: true });
  appendFileSync(historicoPath(home), `${JSON.stringify(e)}\n`, "utf8");
}

export function resumosDe(hist: (ResumoEntry | MemoriaEntry)[], periodo: Periodo): ResumoEntry[] {
  return hist.filter((e): e is ResumoEntry => e.tipo === "resumo" && e.periodo === periodo);
}

export function memoriaDe(hist: (ResumoEntry | MemoriaEntry)[], periodo: Periodo): MemoriaEntry | null {
  return hist.filter((e): e is MemoriaEntry => e.tipo === "memoria" && e.periodo === periodo).at(-1) ?? null;
}

function nextId(hist: (ResumoEntry | MemoriaEntry)[], tipo: "resumo" | "memoria"): number {
  return hist.filter((e) => e.tipo === tipo).reduce((m, e) => Math.max(m, e.id), 0) + 1;
}

// ---------- dados (só números agregados) ----------

/** Id curto do run (o sufixo depois do último `-`). */
export function shortRunId(runId: string): string {
  const i = runId.lastIndexOf("-");
  return i >= 0 && i < runId.length - 1 ? runId.slice(i + 1) : runId.slice(-8);
}

export interface DadosModelo {
  modelo: string;
  origem: "hx" | "cc";
  usd: number;
  tokens: number | null;
  cacheHitRate: number | null;
  serieHoras?: number[];
}

/** O que vai ao modelo: só números, ids curtos, desfechos e nomes de projeto. */
export interface Dados {
  periodo: Periodo;
  total: { usd: number; ccUsd: number; hxUsd: number };
  cc: { sessoes: number; modelos: string[]; efforts: string[]; apiMin: number };
  hx: { runs: number; porDesfecho: Record<string, number>; usd: number; tokens: number };
  porModelo: DadosModelo[];
  maisCaros: { run: string; projeto: string; outcome: string; usd: number }[];
  desperdicio: { usd: number; runs: number; pctHx: number };
}

export function dadosDe(g: GastosReport): Dados {
  return {
    periodo: g.periodo,
    total: { usd: r4(g.total.usd), ccUsd: r4(g.total.ccUsd), hxUsd: r4(g.total.hxUsd) },
    cc: { sessoes: g.cc.sessoes, modelos: g.cc.modelos, efforts: g.cc.efforts, apiMin: r2(g.cc.apiMs / 60_000) },
    hx: { runs: g.hx.runs, porDesfecho: g.hx.porDesfecho, usd: r4(g.hx.usd), tokens: g.hx.tokens },
    porModelo: g.porModelo.map((m) => ({
      modelo: m.modelo,
      origem: m.origem,
      usd: r4(m.usd),
      tokens: m.tokens,
      cacheHitRate: m.cacheHitRate === null ? null : r2(m.cacheHitRate),
      serieHoras: m.serieHoras.map(r4),
    })),
    maisCaros: g.maisCaros.map((r) => ({ run: shortRunId(r.runId), projeto: r.projeto, outcome: r.outcome, usd: r4(r.usd) })),
    desperdicio: { usd: r4(g.desperdicio.usd), runs: g.desperdicio.runs, pctHx: r2(g.desperdicio.pctHx) },
  };
}

export function totaisDe(g: GastosReport): Totais {
  return {
    usd: r4(g.total.usd),
    ccUsd: r4(g.total.ccUsd),
    hxUsd: r4(g.total.hxUsd),
    desperdicioUsd: r4(g.desperdicio.usd),
    hxRuns: g.hx.runs,
    porDesfecho: g.hx.porDesfecho,
  };
}

/** Hash dos dados sem o que muda só com o relógio (série horária). */
export function dataHash(d: Dados): string {
  const estavel = { ...d, porModelo: d.porModelo.map(({ serieHoras: _s, ...m }) => m) };
  return createHash("sha256").update(JSON.stringify(estavel)).digest("hex").slice(0, 16);
}

function deltaTotais(antes: Totais, agora: Totais): Rec {
  const desfechos = new Set([...Object.keys(antes.porDesfecho), ...Object.keys(agora.porDesfecho)]);
  const porDesfecho: Rec = {};
  for (const k of desfechos) porDesfecho[k] = (agora.porDesfecho[k] ?? 0) - (antes.porDesfecho[k] ?? 0);
  return {
    usd: r4(agora.usd - antes.usd),
    ccUsd: r4(agora.ccUsd - antes.ccUsd),
    hxUsd: r4(agora.hxUsd - antes.hxUsd),
    desperdicioUsd: { de: antes.desperdicioUsd, para: agora.desperdicioUsd },
    hxRuns: agora.hxRuns - antes.hxRuns,
    porDesfecho,
  };
}

// ---------- prompt ----------

const SYSTEM = [
  "You review the spending of an AI coding setup: Claude Code sessions plus hx runs (an agent harness).",
  "You receive ONLY aggregated numbers as JSON. Answer in Brazilian Portuguese, as one JSON object and nothing else:",
  '{"resumo": "<at most 3 sentences>", "sugestoes": [{"texto": "<one-line action>", "porque": "<one sentence citing the number it is based on>"}]}',
  "Rules:",
  "- resumo: at most 3 short sentences on what changed since the previous summary (use the deltas as evidence, e.g. \"o desperdício caiu de US$ 1,09 para US$ 0,20\"). Without a previous summary, describe the current numbers.",
  "- sugestoes: at most 3, only when a number clearly stands out; each porque must quote the number (e.g. \"38% do custo vem dos juízes…\").",
  "- Say whether earlier suggestions were followed or still apply, when the numbers show it.",
  '- If nothing stands out, return "sugestoes": [] and end resumo with "Sem sugestões."',
  "- Use US$ with a comma as decimal separator. Do not invent numbers.",
].join("\n");

export interface Contexto {
  memoria: { texto: string; cobre: [number, number] } | null;
  anteriores: { id: number; at: string; resumo: string; sugestoes: Sugestao[]; totais: Totais }[];
  deltaDesdeAnterior: Rec | null;
  dados: Dados;
}

export function userMessage(c: Contexto): string {
  return JSON.stringify(c);
}

/** Tokens estimados da requisição inteira. */
export function custoContexto(c: Contexto): number {
  return estimateTokens(SYSTEM) + estimateTokens(userMessage(c));
}

export interface Composicao {
  contexto: Contexto;
  /** Resumos que saem da janela e entram na memória nesta rodada. */
  dobrar: ResumoEntry[];
  cortes: string[];
}

/** Memória provisória (só para estimar o orçamento antes de gerá-la). */
const MEMORIA_ESTIMADA = "x".repeat(MEMORIA_PALAVRAS * 6);

/**
 * Monta o contexto do resumo novo: memória, os N anteriores na íntegra, o delta desde o último e
 * os dados; aplica o orçamento. Pura (não chama o modelo nem grava).
 */
export function compor(
  g: GastosReport,
  hist: (ResumoEntry | MemoriaEntry)[],
  cfg: ResumoConfig,
): Composicao {
  const periodo = g.periodo;
  const resumos = resumosDe(hist, periodo);
  const memoria = memoriaDe(hist, periodo);
  const cobertoAte = memoria?.cobre[1] ?? 0;
  const agora = totaisDe(g);
  const ultimo = resumos.at(-1) ?? null;
  const dados = dadosDe(g);
  const cortes: string[] = [];
  let janela = Math.max(0, cfg.janela);

  const build = (): { contexto: Contexto; dobrar: ResumoEntry[] } => {
    const literais = janela > 0 ? resumos.slice(-janela) : [];
    const fora = resumos.slice(0, resumos.length - literais.length).filter((r) => r.id > cobertoAte);
    const temMemoria = memoria !== null || fora.length > 0;
    return {
      dobrar: fora,
      contexto: {
        memoria: temMemoria
          ? {
              texto: fora.length > 0 ? MEMORIA_ESTIMADA : (memoria?.texto ?? ""),
              cobre: [memoria?.cobre[0] ?? fora[0]?.id ?? 0, fora.at(-1)?.id ?? cobertoAte],
            }
          : null,
        anteriores: literais.map((r) => ({ id: r.id, at: r.at, resumo: r.resumo, sugestoes: r.sugestoes, totais: r.totais })),
        deltaDesdeAnterior: ultimo ? deltaTotais(ultimo.totais, agora) : null,
        dados,
      },
    };
  };

  let atual = build();
  // 1) o resumo literal mais antigo vai para a memória
  while (custoContexto(atual.contexto) > cfg.orcamentoTokens && janela > 0 && atual.contexto.anteriores.length > 0) {
    janela--;
    cortes.push("resumo-antigo→memória");
    atual = build();
  }
  // 2) modelos além dos 5 maiores
  if (custoContexto(atual.contexto) > cfg.orcamentoTokens && dados.porModelo.length > TOP_MODELOS) {
    dados.porModelo = dados.porModelo.slice(0, TOP_MODELOS);
    cortes.push("modelos>5");
    atual = build();
  }
  // 3) a série horária
  if (custoContexto(atual.contexto) > cfg.orcamentoTokens && dados.porModelo.some((m) => m.serieHoras)) {
    dados.porModelo = dados.porModelo.map(({ serieHoras: _s, ...m }) => m);
    cortes.push("série-horária");
    atual = build();
  }
  return { ...atual, cortes };
}

// ---------- modelo ----------

interface LlmReply {
  text: string;
  modelo: string;
  inputTokens: number;
  outputTokens: number;
}

async function chat(deps: ResumoDeps, system: string, user: string): Promise<LlmReply | { erro: string }> {
  let ultimoErro = "nenhum modelo configurado";
  for (const modelo of deps.llm.modelos) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await deps.fetch(`${deps.llm.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(deps.llm.apiKey ? { authorization: `Bearer ${deps.llm.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: modelo,
          max_tokens: 600,
          temperature: 0.2,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        }),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        ultimoErro = res.status === 429 ? `sem cota (${modelo}, 429)` : `${modelo} respondeu ${res.status}`;
        continue; // reserva seguinte
      }
      const body: unknown = await res.json();
      const choice = isRec(body) && Array.isArray(body.choices) ? body.choices[0] : undefined;
      const content = isRec(choice) && isRec(choice.message) ? choice.message.content : undefined;
      const usage = isRec(body) && isRec(body.usage) ? body.usage : {};
      if (typeof content !== "string") {
        ultimoErro = `${modelo}: resposta sem texto`;
        continue;
      }
      return {
        text: content,
        modelo: typeof (body as Rec).model === "string" ? String((body as Rec).model) : modelo,
        inputTokens: typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : 0,
        outputTokens: typeof usage.completion_tokens === "number" ? usage.completion_tokens : 0,
      };
    } catch (e) {
      ultimoErro = ctrl.signal.aborted ? `${modelo}: tempo esgotado` : `${modelo}: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      clearTimeout(timer);
    }
  }
  return { erro: ultimoErro };
}

function primeiroObjeto(text: string): Rec | null {
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const v: unknown = JSON.parse(text.slice(a, b + 1));
    return isRec(v) ? v : null;
  } catch {
    return null;
  }
}

function frases(s: string): string[] {
  return s.match(/[^.!?]+(?:[.!?]+|$)/g)?.map((x) => x.trim()).filter(Boolean) ?? [];
}

const umaLinha = (s: string): string => s.replace(/\s+/g, " ").trim();

function corta(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`;
}

export type Validacao =
  | { ok: true; resumo: string; sugestoes: Sugestao[]; longo: boolean }
  | { ok: false; motivo: string };

/** Valida `{resumo, sugestoes:[{texto, porque}]}`; marca `longo` quando passou dos limites. */
export function validar(text: string): Validacao {
  const o = primeiroObjeto(text);
  if (o === null) return { ok: false, motivo: "o modelo não devolveu JSON" };
  if (typeof o.resumo !== "string" || !o.resumo.trim()) return { ok: false, motivo: "JSON sem `resumo`" };
  const sug = o.sugestoes ?? [];
  if (!Array.isArray(sug)) return { ok: false, motivo: "`sugestoes` não é lista" };
  const sugestoes: Sugestao[] = [];
  for (const s of sug) {
    if (!isRec(s) || typeof s.texto !== "string" || !s.texto.trim()) return { ok: false, motivo: "sugestão sem `texto`" };
    const porque = typeof s.porque === "string" ? s.porque : typeof s.base === "string" ? s.base : "";
    sugestoes.push({ texto: umaLinha(s.texto), porque: umaLinha(porque) });
  }
  const resumo = umaLinha(o.resumo);
  const longo =
    frases(resumo).length > RESUMO_FRASES ||
    resumo.length > RESUMO_MAX ||
    sugestoes.length > SUGESTOES_MAX ||
    sugestoes.some((s) => s.texto.length > TEXTO_MAX || s.porque.length > PORQUE_MAX || frases(s.porque).length > 1);
  return { ok: true, resumo, sugestoes, longo };
}

/** Corta ao limite: 3 frases, 3 sugestões, uma linha e uma frase cada; "Sem sugestões." quando vazio. */
export function aparar(v: { resumo: string; sugestoes: Sugestao[] }): { resumo: string; sugestoes: Sugestao[] } {
  let resumo = corta(frases(v.resumo).slice(0, RESUMO_FRASES).join(" "), RESUMO_MAX);
  const sugestoes = v.sugestoes.slice(0, SUGESTOES_MAX).map((s) => ({
    texto: corta(s.texto, TEXTO_MAX),
    porque: corta(frases(s.porque)[0] ?? "", PORQUE_MAX),
  }));
  if (sugestoes.length === 0 && !/sem sugest/i.test(resumo)) resumo = `${resumo} Sem sugestões.`.trim();
  return { resumo, sugestoes };
}

async function gerarMemoria(
  deps: ResumoDeps,
  periodo: Periodo,
  anterior: MemoriaEntry | null,
  dobrar: ResumoEntry[],
  hist: (ResumoEntry | MemoriaEntry)[],
): Promise<MemoriaEntry | null> {
  const first = dobrar[0];
  const last = dobrar.at(-1);
  if (first === undefined || last === undefined) return anterior;
  const system = [
    "You keep a rolling memory of earlier spending summaries. Answer in Brazilian Portuguese with one",
    `plain paragraph of at most ${MEMORIA_PALAVRAS} words (no JSON, no lists): the trend of the totals, the waste, and which suggestions were made and whether they were followed.`,
  ].join(" ");
  const user = JSON.stringify({
    memoriaAnterior: anterior?.texto ?? null,
    resumosQueSaem: dobrar.map((r) => ({ id: r.id, at: r.at, resumo: r.resumo, sugestoes: r.sugestoes, totais: r.totais })),
  });
  const r = await chat(deps, system, user);
  if ("erro" in r) return null;
  const palavras = umaLinha(r.text).split(" ");
  const texto = palavras.slice(0, MEMORIA_PALAVRAS).join(" ") + (palavras.length > MEMORIA_PALAVRAS ? "…" : "");
  const m: MemoriaEntry = {
    tipo: "memoria",
    id: nextId(hist, "memoria"),
    at: new Date(deps.now()).toISOString(),
    periodo,
    cobre: [anterior?.cobre[0] ?? first.id, last.id],
    texto,
    modelo: r.modelo,
  };
  append(deps.home, m);
  hist.push(m);
  return m;
}

/** Último resumo guardado do período, sem chamar o modelo. */
export function resumoGuardado(home: string, periodo: Periodo): ResumoResult {
  const hist = readHistorico(home);
  const ultimo = resumosDe(hist, periodo).at(-1) ?? null;
  return { resumo: ultimo, motivo: ultimo ? null : "nenhum resumo ainda", cache: true, memoria: memoriaDe(hist, periodo) };
}

/**
 * Resumo dos gastos. Sem `force`: o último do período volta sem chamar o modelo se o hash dos
 * dados é o mesmo, ou se `auto` e o total andou menos que o limiar. Falha (sem cota, JSON
 * inválido) devolve `resumo` guardado ou null com o motivo; nunca lança.
 */
export async function gerarResumo(
  g: GastosReport,
  deps: ResumoDeps,
  opts: { force?: boolean; auto?: boolean } = {},
): Promise<ResumoResult> {
  try {
    const hist = readHistorico(deps.home);
    const dados = dadosDe(g);
    const hash = dataHash(dados);
    const ultimo = resumosDe(hist, g.periodo).at(-1) ?? null;
    const memoriaAtual = memoriaDe(hist, g.periodo);
    if (!opts.force && ultimo !== null) {
      const mesmo = ultimo.dataHash === hash;
      const parado = opts.auto === true && Math.abs(g.total.usd - ultimo.totais.usd) <= deps.config.limiarUsd;
      if (mesmo || parado) return { resumo: ultimo, motivo: null, cache: true, memoria: memoriaAtual };
    }
    const comp = compor(g, hist, deps.config);
    let memoria = memoriaAtual;
    if (comp.dobrar.length > 0) {
      memoria = (await gerarMemoria(deps, g.periodo, memoriaAtual, comp.dobrar, hist)) ?? memoriaAtual;
    }
    const contexto: Contexto = {
      ...comp.contexto,
      memoria: memoria ? { texto: memoria.texto, cobre: memoria.cobre } : null,
    };
    const user = userMessage(contexto);
    let r = await chat(deps, SYSTEM, user);
    if ("erro" in r) return { resumo: ultimo, motivo: `resumo indisponível: ${r.erro}`, cache: ultimo !== null, memoria };
    let v = validar(r.text);
    let inT = r.inputTokens;
    let outT = r.outputTokens;
    if (!v.ok || v.longo) {
      // Uma segunda tentativa, dizendo o que passou do formato.
      const aviso = v.ok
        ? "Your previous answer was too long. Keep resumo to at most 3 sentences and at most 3 suggestions, one line each."
        : "Your previous answer was not the requested JSON object. Answer with the JSON object only.";
      const r2 = await chat(deps, SYSTEM, `${user}\n\n${aviso}`);
      if (!("erro" in r2)) {
        const v2 = validar(r2.text);
        inT += r2.inputTokens;
        outT += r2.outputTokens;
        if (v2.ok || !v.ok) {
          v = v2;
          r = r2;
        }
      }
    }
    if (!v.ok) return { resumo: ultimo, motivo: `resumo indisponível: ${v.motivo}`, cache: ultimo !== null, memoria };
    const final = aparar(v);
    const entry: ResumoEntry = {
      tipo: "resumo",
      id: nextId(hist, "resumo"),
      at: new Date(deps.now()).toISOString(),
      periodo: g.periodo,
      dataHash: hash,
      totais: totaisDe(g),
      resumo: final.resumo,
      sugestoes: final.sugestoes,
      modelo: r.modelo,
      inputTokens: inT,
      outputTokens: outT,
      cortes: comp.cortes,
    };
    append(deps.home, entry);
    return { resumo: entry, motivo: null, cache: false, memoria };
  } catch (e) {
    return { resumo: null, motivo: `resumo indisponível: ${e instanceof Error ? e.message : String(e)}`, cache: false, memoria: null };
  }
}
