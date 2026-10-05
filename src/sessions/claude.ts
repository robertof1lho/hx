// Sessões do Claude Code: transcritos `<claude_projects_dir>/<slug>/<sessionId>.jsonl`, lidos de forma
// incremental. SÓ os campos permitidos são extraídos (timestamp, sessionId, cwd, gitBranch,
// message.model, message.usage.*); nenhum conteúdo de mensagem é copiado.
import { basename } from "node:path";
import { createTailer } from "./tail.ts";
import { usdDe } from "./precos.ts";
import { addUsage, newUsage, rates, touch, type Usage } from "./usage.ts";
import type { SessionFs, Tokens } from "./types.ts";

export interface ClaudeSessionData {
  id: string;
  slug: string;
  cwd: string | null;
  gitBranch: string | null;
  usage: Usage;
  usdEquivalente: number | null;
  tokensPorMin: number;
  usdPorMin: number;
}

interface FileState {
  id: string;
  slug: string;
  cwd: string | null;
  gitBranch: string | null;
  usage: Usage;
  seen: Set<string>;
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

function obj(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function applyLine(st: FileState, line: string): void {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return;
  }
  const o = obj(raw);
  if (o === null) return;
  const ts = str(o.timestamp);
  const ms = ts === null ? Number.NaN : Date.parse(ts);
  const msOrNull = Number.isFinite(ms) ? ms : null;
  if (msOrNull !== null) touch(st.usage, msOrNull);
  const sid = str(o.sessionId);
  if (sid !== null) st.id = sid;
  const cwd = str(o.cwd);
  if (cwd !== null) st.cwd = cwd;
  const branch = str(o.gitBranch);
  if (branch !== null) st.gitBranch = branch;
  const message = obj(o.message);
  const usage = obj(message?.usage);
  if (message === null || usage === null) return;
  const mid = str(message.id);
  const rid = str(o.requestId);
  if (mid !== null && rid !== null) {
    const key = `${mid}:${rid}`;
    if (st.seen.has(key)) return;
    st.seen.add(key);
  }
  const tokens: Tokens = {
    entrada: num(usage.input_tokens),
    saida: num(usage.output_tokens),
    cacheLeitura: num(usage.cache_read_input_tokens),
    cacheCriacao: num(usage.cache_creation_input_tokens),
  };
  const model = str(message.model);
  addUsage(st.usage, msOrNull, model, tokens, model === null ? null : usdDe(model, tokens));
}

function equivalente(u: Usage): number | null {
  let total = 0;
  let any = false;
  for (const [model, t] of u.porModelo) {
    const usd = model === "" ? null : usdDe(model, t);
    if (usd === null) return null;
    total += usd;
    any = true;
  }
  return any ? total : null;
}

export interface ClaudeCollector {
  /** Sessões com atividade na janela, em `nowMs`. */
  collect(nowMs: number): ClaudeSessionData[];
}

export function createClaudeCollector(fs: SessionFs, dir: string, activeWindowS: number): ClaudeCollector {
  const tailer = createTailer(fs);
  const states = new Map<string, FileState>();

  return {
    collect(nowMs) {
      const out: ClaudeSessionData[] = [];
      const windowMs = activeWindowS * 1000;
      const slugs = fs.listDir(dir) ?? [];
      const live = new Set<string>();
      for (const slug of slugs) {
        const files = fs.listDir(`${dir}/${slug}`) ?? [];
        for (const f of files) {
          if (!f.endsWith(".jsonl")) continue;
          const path = `${dir}/${slug}/${f}`;
          const st = fs.stat(path);
          if (st === null || st.isDir) continue;
          // Arquivo parado há muito mais que a janela: nem abre.
          if (nowMs - st.mtimeMs > windowMs * 2) continue;
          live.add(path);
          let state = states.get(path);
          if (state === undefined) {
            state = { id: basename(f, ".jsonl"), slug, cwd: null, gitBranch: null, usage: newUsage(), seen: new Set() };
            states.set(path, state);
          }
          const res = tailer.read(path);
          if (res === null) continue;
          if (res.reset) {
            state = { id: state.id, slug, cwd: null, gitBranch: null, usage: newUsage(), seen: new Set() };
            states.set(path, state);
          }
          for (const line of res.lines) applyLine(state, line);
          if (state.usage.lastMs === null || nowMs - state.usage.lastMs >= windowMs) continue;
          const r = rates(state.usage, nowMs);
          out.push({
            id: state.id,
            slug: state.slug,
            cwd: state.cwd,
            gitBranch: state.gitBranch,
            usage: state.usage,
            usdEquivalente: equivalente(state.usage),
            tokensPorMin: r.tokensPorMin,
            usdPorMin: r.usdPorMin,
          });
        }
      }
      for (const p of [...states.keys()]) {
        if (!live.has(p)) {
          states.delete(p);
          tailer.forget(p);
        }
      }
      return out;
    },
  };
}
