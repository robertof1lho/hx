// Sessões do Claude Code ligadas aos runs do hx (ADR-0040 do hx). Só leitura de três fontes que o
// hx grava: os retratos `$HX_HOME/cc-sessions/<sessionId>.json` (statusline e hooks do CC), a
// ligação `<runDir>/cc-session.json` e as linhas `cc_session` do registro central
// `$HX_HOME/runs/index.jsonl`. O observatório não importa o hx: o formato dos arquivos é o contrato.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { type OtelModelo, modelUsage, readOtel } from "../otel/store.ts";
import { readRun, type RunSummary } from "./runs.ts";

const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function hxHome(env: Record<string, string | undefined>, home: string): string {
  return env.HX_HOME || join(home, ".hx");
}

export interface CcPoint {
  at: string;
  costUsd: number;
  durationMs: number;
  apiDurationMs: number;
  inTokens: number;
  outTokens: number;
  model: string | null;
  effort: string | null;
}

export interface CcSeriesPoint {
  t: string;
  usd: number;
  inTokens: number;
  outTokens: number;
  durationMs: number;
  apiDurationMs: number;
}

/** Retrato gravado pelo `hx cc statusline` (só os campos que o observatório usa). */
export interface CcSnapshot {
  sessionId: string;
  sessionName: string | null;
  transcriptPath: string | null;
  cwd: string | null;
  projectDir: string | null;
  version: string | null;
  model: { id: string | null; displayName: string | null };
  effort: string | null;
  permissionMode: string | null;
  cost: { totalUsd: number; totalDurationMs: number; totalApiDurationMs: number; linesAdded: number; linesRemoved: number };
  tokens: {
    totalInput: number;
    totalOutput: number;
    cacheRead: number;
    cacheCreation: number;
    usedPercentage: number | null;
  };
  firstSeenAt: string;
  lastSeenAt: string;
  updatedAt: string;
  startedAt: string | null;
  endedAt: string | null;
  endReason: string | null;
  series: CcSeriesPoint[];
}

/** O bloco `ccSession` de um run (mesma conta do hx: `src/observability/cc-session.ts`). */
export interface CcSessionBlock {
  sessionId: string;
  sessionName: string | null;
  toolUseId: string | null;
  linkedAt: string;
  model: string | null;
  effort: string | null;
  version: string | null;
  permissionMode: string | null;
  sessionCostUsd: number | null;
  atLink: CcPoint | null;
  atEnd: CcPoint | null;
  live: boolean;
  deltaUsd: number | null;
  deltaDurationMs: number | null;
}

export interface CcLinkedRun {
  runId: string;
  runDir: string;
  projeto: string | null;
  linkedAt: string;
  outcome: string;
  usd: number;
  /** Custo do CC enquanto o run rodava. */
  ccDeltaUsd: number | null;
}

/** De onde vêm os tokens e o custo por modelo: o OTel do Claude Code, ou só o retrato da statusline. */
export type CcFonte = "otel" | "statusline";

export interface CcModeloUso {
  modelo: string;
  fonte: CcFonte;
  usd: number;
  tokens: { entrada: number; saida: number; cacheLeitura: number; cacheCriacao: number };
  /** null sem tokens por modelo (statusline). */
  cacheHitRate: number | null;
  /** Principal × subagentes × auxiliares (`query_source`); só com OTel. */
  porOrigem: OtelModelo["porOrigem"] | null;
}

export interface CcSessionItem {
  id: string;
  nome: string | null;
  projectDir: string | null;
  cwd: string | null;
  modelo: string | null;
  modeloNome: string | null;
  effort: string | null;
  version: string | null;
  permissionMode: string | null;
  custoUsd: number;
  duracaoMs: number;
  duracaoApiMs: number;
  tokens: { entrada: number; saida: number; cacheLeitura: number; cacheCriacao: number; contextoPct: number | null };
  linhas: { adicionadas: number; removidas: number };
  inicio: string | null;
  fim: string | null;
  motivoFim: string | null;
  atualizadoEm: string;
  runs: CcLinkedRun[];
  /** Fonte das linhas de `modelos`: `otel` quando o OTel da sessão chegou, senão `statusline`. */
  fonte: CcFonte;
  /** Uso por modelo (reais com OTel; uma linha com o modelo da sessão e os totais sem ele). */
  modelos: CcModeloUso[];
  /** Soma do custo dos runs do hx ligados. */
  hxUsd: number;
  /** Custo do CC + custo dos runs do hx. */
  totalUsd: number;
}

export interface CcSessionDetail extends CcSessionItem {
  primeiraVez: string;
  transcriptPath: string | null;
  serie: CcSeriesPoint[];
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function readJson(path: string): Rec | null {
  try {
    const v: unknown = JSON.parse(readFileSync(path, "utf8"));
    return isRec(v) ? v : null;
  } catch {
    return null;
  }
}

export function readSnapshot(home: string, id: string): CcSnapshot | null {
  if (!SESSION_ID_RE.test(id)) return null;
  const r = readJson(join(home, "cc-sessions", `${id}.json`));
  if (r === null || r.sessionId !== id || !isRec(r.cost) || !isRec(r.model)) return null;
  const s = r as unknown as CcSnapshot;
  return { ...s, series: Array.isArray(s.series) ? s.series : [], tokens: isRec(r.tokens) ? s.tokens : { totalInput: 0, totalOutput: 0, cacheRead: 0, cacheCreation: 0, usedPercentage: null } };
}

export function listSnapshots(home: string): CcSnapshot[] {
  let names: string[];
  try {
    names = readdirSync(join(home, "cc-sessions")).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
  const out: CcSnapshot[] = [];
  for (const n of names) {
    const s = readSnapshot(home, n.slice(0, -5));
    if (s !== null) out.push(s);
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Linhas `cc_session` do registro central (sem os runs apagados): sessão → runs. */
export function ccLinksFromIndex(text: string): Map<string, { runId: string; runDir: string; linkedAt: string }[]> {
  const bySession = new Map<string, { runId: string; runDir: string; linkedAt: string }[]>();
  const deleted = new Set<string>();
  const links: { sessionId: string; runId: string; runDir: string; linkedAt: string }[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let r: unknown;
    try {
      r = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRec(r) || typeof r.runId !== "string") continue;
    if (r.event === "deleted") deleted.add(r.runId);
    else if (r.event === "cc_session" && typeof r.sessionId === "string" && typeof r.runDir === "string") {
      links.push({ sessionId: r.sessionId, runId: r.runId, runDir: r.runDir, linkedAt: String(r.linkedAt ?? "") });
    }
  }
  for (const l of links) {
    if (deleted.has(l.runId)) continue;
    const list = bySession.get(l.sessionId) ?? [];
    if (!list.some((x) => x.runId === l.runId)) list.push({ runId: l.runId, runDir: l.runDir, linkedAt: l.linkedAt });
    bySession.set(l.sessionId, list);
  }
  return bySession;
}

function pointOf(s: CcSnapshot): CcPoint {
  return {
    at: s.updatedAt,
    costUsd: s.cost.totalUsd,
    durationMs: s.cost.totalDurationMs,
    apiDurationMs: s.cost.totalApiDurationMs,
    inTokens: s.tokens.totalInput,
    outTokens: s.tokens.totalOutput,
    model: s.model.id,
    effort: s.effort,
  };
}

function pointAt(s: CcSnapshot, atMs: number): CcPoint | null {
  let hit: CcSeriesPoint | undefined;
  for (const p of s.series) if (Date.parse(p.t) <= atMs) hit = p;
  if (hit === undefined) return null;
  return {
    at: hit.t,
    costUsd: hit.usd,
    durationMs: hit.durationMs,
    apiDurationMs: hit.apiDurationMs,
    inTokens: hit.inTokens,
    outTokens: hit.outTokens,
    model: s.model.id,
    effort: s.effort,
  };
}

/** `cc-session.json` do run: só o id da sessão (para a lista de runs). */
export function ccSessionIdOf(runDir: string): string | null {
  const r = readJson(join(runDir, "cc-session.json"));
  return r !== null && typeof r.sessionId === "string" && SESSION_ID_RE.test(r.sessionId) ? r.sessionId : null;
}

/** O mesmo de `ccSessionIdOf`, a partir do texto já lido de `cc-session.json` (cache de runs). */
export function ccSessionIdFromText(text: string): string | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  return isRec(v) && typeof v.sessionId === "string" && SESSION_ID_RE.test(v.sessionId) ? v.sessionId : null;
}

/** O bloco `ccSession` do run, ou null sem ligação. Nunca lança. */
export function readCcSessionBlock(runDir: string, home: string): CcSessionBlock | null {
  try {
    const link = readJson(join(runDir, "cc-session.json"));
    if (link === null || typeof link.sessionId !== "string" || !SESSION_ID_RE.test(link.sessionId)) return null;
    const snap = readSnapshot(home, link.sessionId);
    let endMs: number | null = null;
    try {
      endMs = statSync(join(runDir, "report.json")).mtimeMs;
    } catch {
      endMs = null;
    }
    const stored = "atEnd" in link ? ((link.atEnd as CcPoint | null) ?? null) : undefined;
    let atEnd: CcPoint | null = stored ?? null;
    let live = false;
    if (stored === undefined && snap !== null) {
      if (endMs === null) {
        atEnd = pointOf(snap);
        live = true;
      } else atEnd = pointAt(snap, endMs);
    }
    const atLink = isRec(link.atLink) ? (link.atLink as unknown as CcPoint) : null;
    return {
      sessionId: link.sessionId,
      sessionName: snap?.sessionName ?? null,
      toolUseId: typeof link.toolUseId === "string" ? link.toolUseId : null,
      linkedAt: String(link.linkedAt ?? ""),
      model: snap?.model.id ?? atLink?.model ?? null,
      effort: snap?.effort ?? atLink?.effort ?? null,
      version: snap?.version ?? null,
      permissionMode: snap?.permissionMode ?? null,
      sessionCostUsd: snap === null ? null : snap.cost.totalUsd,
      atLink,
      atEnd,
      live,
      deltaUsd: atLink !== null && atEnd !== null ? Math.round(Math.max(0, atEnd.costUsd - atLink.costUsd) * 1e6) / 1e6 : null,
      deltaDurationMs: atLink !== null && atEnd !== null ? Math.max(0, atEnd.durationMs - atLink.durationMs) : null,
    };
  } catch {
    return null;
  }
}

function projectOf(runDir: string, projects: { name: string; root: string }[]): string | null {
  // `<raiz ou worktree>/.ai/runs/<id>`: o projeto cuja raiz contém a pasta.
  const hit = projects.find((p) => runDir === p.root || runDir.startsWith(`${p.root}/`));
  return hit?.name ?? null;
}

/** Uso por modelo da sessão: do OTel quando há, senão uma linha do retrato da statusline. */
export function sessionModels(home: string, s: CcSnapshot): { fonte: CcFonte; modelos: CcModeloUso[] } {
  const otel = modelUsage(readOtel(home, s.sessionId));
  if (otel !== null) {
    return {
      fonte: "otel",
      modelos: otel.map((m) => ({
        modelo: m.modelo,
        fonte: "otel" as const,
        usd: m.usd,
        tokens: { entrada: m.entrada, saida: m.saida, cacheLeitura: m.cacheLeitura, cacheCriacao: m.cacheCriacao },
        cacheHitRate: m.cacheHitRate,
        porOrigem: m.porOrigem,
      })),
    };
  }
  return {
    fonte: "statusline",
    modelos: [
      {
        modelo: s.model.id ?? "?",
        fonte: "statusline",
        usd: num(s.cost.totalUsd),
        tokens: {
          entrada: num(s.tokens.totalInput),
          saida: num(s.tokens.totalOutput),
          cacheLeitura: num(s.tokens.cacheRead),
          cacheCriacao: num(s.tokens.cacheCreation),
        },
        cacheHitRate: null,
        porOrigem: null,
      },
    ],
  };
}

function itemOf(s: CcSnapshot, runs: CcLinkedRun[], home: string): CcSessionItem {
  const uso = sessionModels(home, s);
  const hxUsd = runs.reduce((a, r) => a + r.usd, 0);
  return {
    id: s.sessionId,
    nome: s.sessionName,
    projectDir: s.projectDir,
    cwd: s.cwd,
    modelo: s.model.id,
    modeloNome: s.model.displayName,
    effort: s.effort,
    version: s.version,
    permissionMode: s.permissionMode,
    custoUsd: num(s.cost.totalUsd),
    duracaoMs: num(s.cost.totalDurationMs),
    duracaoApiMs: num(s.cost.totalApiDurationMs),
    tokens: {
      entrada: num(s.tokens.totalInput),
      saida: num(s.tokens.totalOutput),
      cacheLeitura: num(s.tokens.cacheRead),
      cacheCriacao: num(s.tokens.cacheCreation),
      contextoPct: typeof s.tokens.usedPercentage === "number" ? s.tokens.usedPercentage : null,
    },
    linhas: { adicionadas: num(s.cost.linesAdded), removidas: num(s.cost.linesRemoved) },
    inicio: s.startedAt ?? s.firstSeenAt,
    fim: s.endedAt,
    motivoFim: s.endReason,
    atualizadoEm: s.updatedAt,
    runs,
    fonte: uso.fonte,
    modelos: uso.modelos,
    hxUsd,
    totalUsd: num(s.cost.totalUsd) + hxUsd,
  };
}

export interface CcSources {
  home: string;
  indexText: string;
  projects: { name: string; root: string }[];
  /** Resumo de um run; o servidor passa o do cache de runs. Padrão: `readRun` (sem cache). */
  runSummary?: (runDir: string) => RunSummary;
}

function linkedRuns(sessionId: string, links: Map<string, { runId: string; runDir: string; linkedAt: string }[]>, src: CcSources): CcLinkedRun[] {
  const out: CcLinkedRun[] = [];
  for (const l of links.get(sessionId) ?? []) {
    if (basename(l.runDir) !== l.runId || !existsSync(l.runDir)) continue;
    const r = (src.runSummary ?? readRun)(l.runDir);
    out.push({
      runId: l.runId,
      runDir: l.runDir,
      projeto: projectOf(l.runDir, src.projects),
      linkedAt: l.linkedAt,
      outcome: r.paused ? "paused" : r.outcome,
      usd: r.usdEquivalent,
      ccDeltaUsd: readCcSessionBlock(l.runDir, src.home)?.deltaUsd ?? null,
    });
  }
  return out.sort((a, b) => b.linkedAt.localeCompare(a.linkedAt));
}

export function listCcSessions(src: CcSources): CcSessionItem[] {
  const links = ccLinksFromIndex(src.indexText);
  return listSnapshots(src.home).map((s) => itemOf(s, linkedRuns(s.sessionId, links, src), src.home));
}

export function ccSessionDetail(src: CcSources, id: string): CcSessionDetail | null {
  const s = readSnapshot(src.home, id);
  if (s === null) return null;
  const links = ccLinksFromIndex(src.indexText);
  return { ...itemOf(s, linkedRuns(id, links, src), src.home), primeiraVez: s.firstSeenAt, transcriptPath: s.transcriptPath, serie: s.series };
}
