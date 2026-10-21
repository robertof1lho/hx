import { readdirSync } from "node:fs";
import { join } from "node:path";
import { type GitRunner, listWorktrees, pausedFromText, realGit } from "../sources/runs";
import { type FileReader, fsReader } from "./reader";

const MAX_TEXT = 200;

export interface CallRec {
  ts: number | null;
  agent: string;
  model: string;
  inTokens: number;
  outTokens: number;
  cachedTokens: number;
  usd: number;
  durationMs: number | null;
}

export interface ErrRec {
  ts: number | null;
  /** `ERROR`, `BLOCKED` ou `llm_error`. */
  tipo: string;
  tool: string;
  message: string;
}

export interface FallbackRec {
  ts: number | null;
  model: string;
}

/** Chamadas de ferramenta de um dia (UTC) de uma ferramenta: total, `ERROR:` e `BLOCKED:`. */
export interface ToolDiaRec {
  n: number;
  erros: number;
  bloqueados: number;
}

/** Uma carga de skill: `skill_open` com sucesso (explícita) ou bloco eager no `agent_start`. */
/** `agent_start`: um agente (perfil) iniciado no run; `depth` 0 = o principal. */
export interface AgenteRec {
  ts: number | null;
  agente: string;
  depth: number;
}

/** `delegate_done`: uma delegação a um agente, com o resultado. */
export interface DelegacaoRec {
  ts: number | null;
  agente: string;
  ok: boolean;
  motivo: string | null;
}

export interface SkillRec {
  ts: number | null;
  nome: string;
  modo: "explicita" | "eager";
}

/**
 * Um bloqueio: `tool_call` com resultado `BLOCKED:` (todo veto passa por ele: portão do loop, piso do
 * modo auto, escopo de fase da própria ferramenta), já classificado e com o alvo curto.
 */
export interface BloqueioRec {
  ts: number | null;
  classe: string;
  alvo: string;
}

/** Um portão de um evento `validation` (`nome=ok|FALHOU`; `skip` não entra). */
export interface PortaoRec {
  ts: number | null;
  nome: string;
  falhou: boolean;
}

/** Primeiro veredito de REVIEW do run. */
export interface VereditoRec {
  ts: number | null;
  /** `review` com `approved: true`; `review_inconclusive` e reprovação contam como false. */
  aprovado: boolean;
  /** Já houvera uma rodada de CORRECT antes deste veredito. */
  depoisDeCorrigir: boolean;
}

/** Juiz sem independência de família (`model_family_degraded`), resumido por run. */
export interface DegradacaoRec {
  /** Primeiro evento (início da condição). */
  ts: number | null;
  /** Modelo pedido e modelo usado no evento mais recente. */
  requested: string;
  model: string;
  /** União dos `unusable` vistos, na ordem em que apareceram. */
  unusable: string[];
}

/** Sinal de correção sem progresso: primeira ocorrência de cada um. */
export interface SemProgressoRec {
  ts: number | null;
  detalhe: string;
}

/** Estado reduzido de um events.jsonl: só campos curtos, nunca payloads. */
export interface FileState {
  size: number;
  mtimeMs: number;
  /** Bytes já consumidos (sempre numa fronteira de linha). */
  offset: number;
  firstTs: number | null;
  lastTs: number | null;
  ended: boolean;
  outcome: string | null;
  failureClass: string | null;
  /** Título da tarefa (1ª linha do `task` do run_start), para saber se uma falha foi refeita. */
  tarefa: string | null;
  calls: CallRec[];
  errors: ErrRec[];
  fallbacks: FallbackRec[];
  degradacao: DegradacaoRec | null;
  /** Último `until` (ISO) de `model_cooldown_skip` por modelo. */
  cooldownAte: Record<string, string>;
  /** `checkpoint` de CORRECT com `changed` = 0. */
  correctSemMudanca: SemProgressoRec | null;
  /** `escalation_skipped` (detalhe = modelo que não tinha um mais forte). */
  escalonamentoPulado: SemProgressoRec | null;
  /** Duas `review` reprovadas seguidas. */
  reprovacoesSeguidas: SemProgressoRec | null;
  /** A última `review` vista reprovou. */
  ultimaReviewReprovada: boolean;
  /** Chamadas de ferramenta por dia (UTC, `AAAA-MM-DD`) e por ferramenta. */
  toolsPorDia: Record<string, Record<string, ToolDiaRec>>;
  skills: SkillRec[];
  agentes: AgenteRec[];
  delegacoes: DelegacaoRec[];
  /** Chamadas de ferramenta por agente (o run inteiro), com os erros e bloqueios. */
  toolsPorAgente: Record<string, ToolDiaRec>;
  bloqueios: BloqueioRec[];
  portoes: PortaoRec[];
  primeiroVeredito: VereditoRec | null;
  /** Houve rodada de CORRECT (`correction_loop` ou fase CORRECT). */
  corrigiu: boolean;
  /** Algum `cost_unknown`: o US$ do run é um piso, não o custo. */
  custoDesconhecido: boolean;
}

interface ReportEntry {
  size: number;
  mtimeMs: number;
  outcome: string | null;
  failureClass: string | null;
  /** `spend.usdEquivalent` (ou `spend.usd`) do report.json; null sem spend. */
  usd: number | null;
  /** `needsAuthority.targets` do report.json (`halted_needs_authority`): os caminhos bloqueados. */
  bloqueados: string[];
}

export interface AggCache {
  files: Map<string, FileState>;
  reports: Map<string, ReportEntry>;
}

export function createAggCache(): AggCache {
  return { files: new Map(), reports: new Map() };
}

function freshState(): FileState {
  return {
    size: -1,
    mtimeMs: -1,
    offset: 0,
    firstTs: null,
    lastTs: null,
    ended: false,
    outcome: null,
    failureClass: null,
    tarefa: null,
    calls: [],
    errors: [],
    fallbacks: [],
    degradacao: null,
    cooldownAte: {},
    correctSemMudanca: null,
    escalonamentoPulado: null,
    reprovacoesSeguidas: null,
    ultimaReviewReprovada: false,
    toolsPorDia: {},
    skills: [],
    agentes: [],
    delegacoes: [],
    toolsPorAgente: {},
    bloqueios: [],
    portoes: [],
    primeiroVeredito: null,
    corrigiu: false,
    custoDesconhecido: false,
  };
}

/** `ts` do hx é número em segundos (com fração); aceita ms e texto ISO. Devolve ms ou null. */
export function tsToMs(v: unknown): number | null {
  let ms: number;
  if (typeof v === "number") ms = v < 1e11 ? v * 1000 : v;
  else if (typeof v === "string") ms = Date.parse(v);
  else return null;
  return Number.isFinite(ms) ? Math.round(ms) : null;
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

function short(s: string): string {
  return s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) : s;
}

function parseObject(line: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(line);
    return typeof v === "object" && v !== null && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const DAY_MS = 86_400_000;

function dayKeyOf(ms: number): string {
  return new Date(Math.floor(ms / DAY_MS) * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Classe do motivo de um bloqueio (o texto `BLOCKED:` que o modelo viu). Trechos entre aspas simples
 * (o comando ou caminho citado) saem antes, para um `grep secret` não virar `segredo`. A ordem
 * importa: a causa mais específica vence (um piso por segredo é `segredo`; um "needs authorization:
 * the command cannot be checked" é `nao_verificavel`).
 */
export function classeDeBloqueio(reason: string): string {
  const r = reason.replace(/'[^']*'/g, "''").toLowerCase();
  if (/secret|\.env\b|credential|private key|\.ssh\b|the cliproxy config/.test(r)) return "segredo";
  if (/outside the project root|outside the root/.test(r)) return "fora_da_raiz";
  if (/cannot be checked|redirection|unparsable/.test(r)) return "nao_verificavel";
  if (/protected (path|pattern)/.test(r)) return "caminho_protegido";
  if (/this phase|is outside it|outside that/.test(r)) return "fora_da_fase";
  if (/destructive/.test(r)) return "destrutivo";
  if (/hard floor/.test(r)) return "piso";
  if (/hook_failed_closed/.test(r)) return "hook_falhou";
  if (/needs authorization/.test(r)) return "precisa_autorizacao";
  if (/allowlist|not allowed/.test(r)) return "fora_da_allowlist";
  return "outro";
}

/** Alvo de uma chamada bloqueada: `command` ou `path` dos args (JSON, às vezes cortado), senão a ferramenta. */
function alvoDe(tool: string, args: unknown): string {
  if (typeof args === "string") {
    const o = parseObject(args);
    const v =
      o === null ? null : (str(o.command) ?? str(o.path) ?? str(o.file_path) ?? str(o.pattern));
    if (v !== null) return short(v);
    const m = /"(?:command|path|file_path)"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(args);
    if (m?.[1] !== undefined && m[1] !== "") return short(m[1].replace(/\\(.)/g, "$1"));
  }
  return tool;
}

/** Nome da skill aberta por um `skill_open` (args JSON, às vezes cortado em 300 caracteres). */
function skillOpened(args: unknown): { nome: string; arquivo: boolean } | null {
  if (typeof args !== "string") return null;
  const o = parseObject(args);
  if (o !== null) {
    const nome = str(o.name);
    return nome === null ? null : { nome, arquivo: str(o.file) !== null };
  }
  const m = /"name"\s*:\s*"([^"]+)"/.exec(args);
  return m?.[1] === undefined ? null : { nome: m[1], arquivo: /"file"\s*:/.test(args) };
}

function registraVeredito(st: FileState, ts: number | null, aprovado: boolean): void {
  if (st.primeiroVeredito === null)
    st.primeiroVeredito = { ts, aprovado, depoisDeCorrigir: st.corrigiu };
}

/** Aplica uma linha ao estado; devolve false quando a linha não é um objeto JSON válido. */
function applyLine(st: FileState, line: string): boolean {
  const o = parseObject(line);
  if (o === null) return false;
  const kind = str(o.kind);
  if (kind === null) return true;
  const ts = tsToMs(o.ts);
  if (ts !== null) {
    if (st.firstTs === null) st.firstTs = ts;
    if (st.lastTs === null || ts > st.lastTs) st.lastTs = ts;
  }
  switch (kind) {
    case "run_start":
    case "agentic_run_start": {
      const task = typeof o.task === "string" ? o.task : "";
      const head = task.split("\n").find((l) => l.trim() !== "") ?? "";
      st.tarefa = short(head.replace(/^#+\s*/, "").trim()) || null;
      break;
    }
    case "llm_call":
      st.calls.push({
        ts,
        agent: str(o.agent) ?? "?",
        model: str(o.model) ?? str(o.requestedModel) ?? "?",
        inTokens: num(o.inTokens),
        outTokens: num(o.outTokens),
        cachedTokens: num(o.cachedTokens),
        usd: num(o.usd),
        durationMs:
          typeof o.durationMs === "number" && Number.isFinite(o.durationMs) ? o.durationMs : null,
      });
      break;
    case "tool_call": {
      const result = typeof o.result === "string" ? o.result : "";
      const tipo = result.startsWith("ERROR:")
        ? "ERROR"
        : result.startsWith("BLOCKED:")
          ? "BLOCKED"
          : null;
      const tool = str(o.tool) ?? "-";
      if (tipo !== null) {
        st.errors.push({ ts, tipo, tool, message: short(result.slice(tipo.length + 1).trim()) });
      }
      const quando = ts ?? st.firstTs;
      if (quando !== null) {
        const dia = (st.toolsPorDia[dayKeyOf(quando)] ??= {});
        const acc = (dia[tool] ??= { n: 0, erros: 0, bloqueados: 0 });
        acc.n++;
        if (tipo === "ERROR") acc.erros++;
        else if (tipo === "BLOCKED") acc.bloqueados++;
      }
      const quem = str(o.agent) ?? "?";
      const porAgente = (st.toolsPorAgente[quem] ??= { n: 0, erros: 0, bloqueados: 0 });
      porAgente.n++;
      if (tipo === "ERROR") porAgente.erros++;
      else if (tipo === "BLOCKED") porAgente.bloqueados++;
      if (tipo === "BLOCKED")
        st.bloqueios.push({ ts, classe: classeDeBloqueio(result), alvo: alvoDe(tool, o.args) });
      if (tool === "skill_open" && tipo === null) {
        const sk = skillOpened(o.args);
        // Ler um arquivo de apoio da skill (`file`) não é abrir a skill de novo.
        if (sk !== null && !sk.arquivo)
          st.skills.push({ ts, nome: short(sk.nome), modo: "explicita" });
      }
      break;
    }
    case "agent_start": {
      // `eagerSkills`: blocos <skill name> do prompt (hx `eagerSkillsIn`, kernel/loop.ts); runs antigos não têm.
      const eager = Array.isArray(o.eagerSkills)
        ? o.eagerSkills.filter((x): x is string => typeof x === "string")
        : [];
      for (const nome of eager) st.skills.push({ ts, nome: short(nome), modo: "eager" });
      const agente = str(o.agent);
      if (agente !== null) st.agentes.push({ ts, agente: short(agente), depth: num(o.depth) });
      break;
    }
    case "delegate_done": {
      const agente = str(o.agent);
      if (agente !== null)
        st.delegacoes.push({
          ts,
          agente: short(agente),
          ok: o.ok !== false,
          motivo: str(o.reason),
        });
      break;
    }
    case "validation": {
      const summary = typeof o.summary === "string" ? o.summary : "";
      for (const parte of summary.split(" | ")) {
        const m = /^([A-Za-z0-9_.:-]+)=(ok|FALHOU)$/.exec(parte.trim());
        if (m?.[1] !== undefined)
          st.portoes.push({ ts, nome: short(m[1]), falhou: m[2] === "FALHOU" });
      }
      break;
    }
    case "cost_unknown":
      st.custoDesconhecido = true;
      break;
    case "correction_loop":
      st.corrigiu = true;
      break;
    case "phase_done":
      if (o.phase === "CORRECT") st.corrigiu = true;
      break;
    case "review_inconclusive":
      registraVeredito(st, ts, false);
      break;
    case "llm_error": {
      const msg = str(o.message) ?? str(o.error) ?? str(o.detail) ?? "";
      st.errors.push({ ts, tipo: "llm_error", tool: str(o.agent) ?? "-", message: short(msg) });
      break;
    }
    case "model_fallback":
      st.fallbacks.push({ ts, model: str(o.to) ?? str(o.model) ?? str(o.requestedModel) ?? "?" });
      break;
    case "model_family_degraded": {
      // `family_guard = "model"`: o projeto aceitou juiz da família do implementador (o operador
      // assina uma família só); não é degradação. Só o fallback forçado (`no_other_family_available`) é.
      if (o.reason === "family_guard_model") break;
      const unusable = Array.isArray(o.unusable)
        ? o.unusable.filter((x): x is string => typeof x === "string")
        : [];
      const prev = st.degradacao;
      st.degradacao = {
        ts: prev?.ts ?? ts,
        requested: str(o.requested) ?? prev?.requested ?? "?",
        model: str(o.model) ?? prev?.model ?? "?",
        unusable: [...new Set([...(prev?.unusable ?? []), ...unusable])],
      };
      break;
    }
    case "model_cooldown_skip": {
      const model = str(o.model);
      const until = str(o.until);
      if (model !== null && until !== null) st.cooldownAte[model] = until;
      break;
    }
    case "checkpoint":
      if (o.phase === "CORRECT") st.corrigiu = true;
      if (o.phase === "CORRECT" && o.changed === 0 && st.correctSemMudanca === null) {
        st.correctSemMudanca = { ts, detalhe: typeof o.n === "number" ? String(o.n) : "?" };
      }
      break;
    case "escalation_skipped":
      if (st.escalonamentoPulado === null)
        st.escalonamentoPulado = { ts, detalhe: str(o.model) ?? "?" };
      break;
    case "review": {
      registraVeredito(st, ts, o.approved === true);
      const reprovada = o.approved === false;
      if (reprovada && st.ultimaReviewReprovada && st.reprovacoesSeguidas === null) {
        st.reprovacoesSeguidas = { ts, detalhe: "" };
      }
      st.ultimaReviewReprovada = reprovada;
      break;
    }
    case "run_end":
    case "agentic_run_end":
      st.ended = true;
      st.outcome = str(o.outcome) ?? st.outcome;
      st.failureClass = str(o.failureClass) ?? st.failureClass;
      break;
    default:
      break;
  }
  return true;
}

/** Lê (incrementalmente) um events.jsonl. Sem mudança → sem leitura; cresceu → lê do offset anterior. */
export function readEvents(path: string, reader: FileReader, cache: AggCache): FileState | null {
  const stat = reader.stat(path);
  if (stat === null) {
    cache.files.delete(path);
    return null;
  }
  let st = cache.files.get(path);
  if (st !== undefined && st.size === stat.size && st.mtimeMs === stat.mtimeMs) return st;
  // Arquivo novo, menor que o já lido, ou reescrito com o mesmo tamanho: relê do começo.
  if (st === undefined || stat.size < st.offset || stat.size === st.size) st = freshState();
  const chunk = reader.readFrom(path, st.offset);
  const lastNl = chunk.lastIndexOf("\n");
  const complete = lastNl >= 0 ? chunk.slice(0, lastNl + 1) : "";
  for (const line of complete.split("\n")) {
    if (line.trim() !== "") applyLine(st, line);
  }
  let consumed = Buffer.byteLength(complete);
  // Linha final sem "\n" mas já JSON completo é consumida; incompleta fica para a próxima leitura.
  const tail = chunk.slice(lastNl + 1);
  if (tail.trim() !== "" && applyLine(st, tail)) consumed += Buffer.byteLength(tail);
  st.offset += consumed;
  st.size = stat.size;
  st.mtimeMs = stat.mtimeMs;
  cache.files.set(path, st);
  return st;
}

/** Emenda ADR-0024 do hx: `needsAuthority.targets` (caminhos ou comandos), só os textos. */
function targetsOf(o: Record<string, unknown> | null): string[] {
  const na =
    o !== null && typeof o.needsAuthority === "object" && o.needsAuthority !== null
      ? (o.needsAuthority as Record<string, unknown>)
      : null;
  const t = na === null ? null : na.targets;
  return Array.isArray(t) ? t.filter((x): x is string => typeof x === "string" && x !== "") : [];
}

function readReport(path: string, reader: FileReader, cache: AggCache): ReportEntry | null {
  const stat = reader.stat(path);
  if (stat === null) {
    cache.reports.delete(path);
    return null;
  }
  const hit = cache.reports.get(path);
  if (hit !== undefined && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs) return hit;
  const o = parseObject(reader.readFrom(path, 0));
  const spend =
    o !== null && typeof o.spend === "object" && o.spend !== null
      ? (o.spend as Record<string, unknown>)
      : null;
  const usdRaw = spend === null ? null : (spend.usdEquivalent ?? spend.usd);
  const entry: ReportEntry = {
    usd: typeof usdRaw === "number" && Number.isFinite(usdRaw) ? usdRaw : null,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    outcome: o === null ? null : str(o.outcome),
    failureClass: o === null ? null : str(o.failureClass),
    bloqueados: targetsOf(o),
  };
  cache.reports.set(path, entry);
  return entry;
}

export interface RunData {
  projeto: string;
  runId: string;
  state: FileState;
  outcome: string | null;
  failureClass: string | null;
  ended: boolean;
  /** `hx pause`: congelado agora (`pause.json`), sem fim gravado. */
  paused: boolean;
  /** Custo do report.json (`spend`); null enquanto roda ou sem spend. */
  reportUsd: number | null;
  /** Caminhos bloqueados do report.json (`needsAuthority.targets`); vazio sem eles. */
  bloqueados: string[];
}

export interface ScanOpts {
  git?: GitRunner;
  reader?: FileReader;
  cache?: AggCache;
}

export interface Project {
  name: string;
  root: string;
}

/** Todos os runs (com events.jsonl) de todos os worktrees de cada projeto. */
export function scanRuns(projects: Project[], opts: ScanOpts): RunData[] {
  const git = opts.git ?? realGit;
  const reader = opts.reader ?? fsReader;
  const cache = opts.cache ?? createAggCache();
  const out: RunData[] = [];
  for (const project of projects) {
    const seen = new Set<string>();
    for (const wt of listWorktrees(project.root, git)) {
      const runsDir = join(wt.path, ".ai", "runs");
      let names: string[];
      try {
        names = readdirSync(runsDir).sort();
      } catch {
        continue;
      }
      for (const runId of names) {
        if (seen.has(runId)) continue;
        const dir = join(runsDir, runId);
        const state = readEvents(join(dir, "events.jsonl"), reader, cache);
        if (state === null) continue;
        seen.add(runId);
        const report = readReport(join(dir, "report.json"), reader, cache);
        const outcome = report?.outcome ?? state.outcome;
        const ended = state.ended || (report?.outcome ?? null) !== null;
        const pausePath = join(dir, "pause.json");
        const paused =
          !ended &&
          reader.stat(pausePath) !== null &&
          pausedFromText(reader.readFrom(pausePath, 0));
        out.push({
          projeto: project.name,
          runId,
          state,
          outcome,
          failureClass: report?.failureClass ?? state.failureClass,
          ended,
          paused,
          reportUsd: report?.usd ?? null,
          bloqueados: report?.bloqueados ?? [],
        });
      }
    }
  }
  return out;
}
