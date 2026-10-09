// Coletor + hub dos CLIProxy: lê o log (journal local injetável ou ssh), consulta a gerência
// (fetch injetável), classifica o estado e guarda cache de 10 s. Nunca lança.
//
// LIMITAÇÕES das fontes: (1) o gin só loga a requisição no fim, então gerações longas em curso
// não aparecem; (2) eventos `llm_call` do hx não são lidos (fora do escopo desta fase);
// (3) a fila de uso é destrutiva: só é lida com `usage_queue = true`.
import { nomeConta, situacaoConta } from "./nome.ts";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { splitSections } from "../vms/parse.ts";
import { redact } from "../vms/redact.ts";
import { buildProxyScript } from "../vms/script.ts";
import type { SshRunner, VmConfig } from "../vms/types.ts";
import { parseLog, parseLine } from "./log.ts";
import { createMgmtClient, type FetchFn } from "./mgmt.ts";
import {
  modelStats,
  MINUTE,
  providerSummary,
  seriesStats,
  windowStats,
  type ProxySeries,
} from "./stats.ts";
import type {
  Account,
  GinEntry,
  ModelStats,
  ProxyConfig,
  ProxyEstado,
  ProxyJournal,
  UpstreamFailure,
  UsageRecord,
  WindowStats,
} from "./types.ts";

export const PROXY_CACHE_MS = 10_000;
export const KEEP_MIN = 60;
export const FAILURE_LIMIT = 20;
export const WINDOWS = [1, 5, 60] as const;
const RECORDS_MAX = 5000;
const MIN_GEN_FOR_4XX = 5;

// Lê o journal desde `sinceMs`; devolve o texto short-iso. Lança se não conseguir.
export type JournalReader = (journal: ProxyJournal, sinceMs: number) => Promise<string>;

export function defaultStateDir(): string {
  return join(homedir(), ".local", "state", "observatorio");
}

export function sinceArg(sinceMs: number): string {
  return `${new Date(sinceMs).toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

export const realJournal: JournalReader = async (journal, sinceMs) => {
  const args = ["journalctl", ...(journal.scope === "user" ? ["--user"] : []), "-u", journal.unit, "-o", "short-iso", "--since", sinceArg(sinceMs), "--no-pager"];
  const proc = Bun.spawn(args, { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => proc.kill(), 10_000);
  try {
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    if (code !== 0) throw new Error(`journalctl saiu com código ${code}`);
    return out;
  } finally {
    clearTimeout(timer);
  }
};

export interface ProxyDeps {
  ssh: SshRunner;
  fetch: FetchFn;
  env: Record<string, string | undefined>;
  stateDir: string;
  journal: JournalReader;
  now: () => number;
}

export interface ProxySnapshot {
  name: string;
  estado: ProxyEstado;
  motivo: string;
  t: number;
  coletadoEm: string;
  janelas: WindowStats[];
  contas: Account[];
  modelos: ModelStats[];
  falhasUpstream: UpstreamFailure[];
  series: ProxySeries;
  usageQueue: boolean;
}

interface Mem {
  entries: GinEntry[];
  failures: UpstreamFailure[];
  records: UsageRecord[];
  lastSince: number | null;
  refused: boolean;
  loaded: boolean;
}

function fileName(name: string): string {
  return `proxy-${name.replace(/[^A-Za-z0-9._-]/g, "_")}.jsonl`;
}

function readStored(path: string): UsageRecord[] {
  if (!existsSync(path)) return [];
  const out: UsageRecord[] = [];
  for (const l of readFileSync(path, "utf8").split("\n")) {
    if (l.trim() === "") continue;
    try {
      out.push(JSON.parse(l) as UsageRecord);
    } catch {
      // linha ilegível: ignorada
    }
  }
  return out.slice(-RECORDS_MAX);
}

export interface ProxyHub {
  has(name: string): boolean;
  list(): Promise<unknown[]>;
  detail(name: string): Promise<unknown>;
  series(name: string): Promise<unknown>;
}

export function createProxyHub(proxies: ProxyConfig[], vms: VmConfig[], deps: ProxyDeps): ProxyHub {
  const byName = new Map(proxies.map((p) => [p.name, p]));
  const mem = new Map<string, Mem>();
  const cache = new Map<string, { at: number; promise: Promise<ProxySnapshot> }>();

  function memOf(name: string): Mem {
    let m = mem.get(name);
    if (m === undefined) {
      m = { entries: [], failures: [], records: [], lastSince: null, refused: false, loaded: false };
      mem.set(name, m);
    }
    return m;
  }

  // Lê o log desde a última coleta. Linhas do mesmo segundo da última leitura são relidas e
  // substituem as guardadas (sem duplicar).
  async function readLog(p: ProxyConfig, t: number, m: Mem): Promise<{ text: string | null; aviso?: string; foraMotivo?: string }> {
    const since = m.lastSince ?? t - KEEP_MIN * MINUTE;
    const sinceSec = Math.floor(since / 1000) * 1000;
    if (p.vm !== undefined) {
      const vm = vms.find((v) => v.name === p.vm);
      if (vm === undefined) return { text: null, foraMotivo: `vm desconhecida: ${p.vm}` };
      const res = await deps.ssh(vm.ssh, buildProxyScript({ unit: p.journal.unit, scope: p.journal.scope, sinceMs: sinceSec }));
      if (res.timedOut === true) return { text: null, foraMotivo: "VM inacessível: timeout no ssh" };
      if (res.code !== 0) return { text: null, foraMotivo: `VM inacessível: ssh saiu com código ${res.code}` };
      const sec = splitSections(res.stdout).get(`proxy-journal ${p.journal.unit}`);
      return { text: (sec ?? []).join("\n") };
    }
    try {
      return { text: await deps.journal(p.journal, sinceSec) };
    } catch (e) {
      return { text: null, aviso: `journal ilegível: ${e instanceof Error ? e.message : String(e)}`.slice(0, 120) };
    }
  }

  async function collect(p: ProxyConfig): Promise<ProxySnapshot> {
    const t = deps.now();
    const m = memOf(p.name);
    const avisos: string[] = [];
    let fora: string | null = null;
    const statePath = join(deps.stateDir, fileName(p.name));

    if (p.usageQueue && !m.loaded) {
      try {
        m.records = readStored(statePath);
      } catch {
        // sem histórico: segue vazio
      }
    }
    m.loaded = true;

    // 1) log
    const since = m.lastSince;
    const log = await readLog(p, t, m);
    if (log.text !== null) {
      const sinceSec = since === null ? Number.NEGATIVE_INFINITY : Math.floor(since / 1000) * 1000;
      const events = parseLog(log.text);
      m.entries = m.entries.filter((e) => e.t < sinceSec);
      m.failures = m.failures.filter((f) => f.t < sinceSec);
      for (const ev of events) {
        if (ev.kind === "gin") m.entries.push(ev.entry);
        else m.failures.push(ev.failure);
      }
      m.lastSince = t;
    }
    if (log.aviso !== undefined) avisos.push(log.aviso);
    if (log.foraMotivo !== undefined) fora = log.foraMotivo;
    const cutoff = t - KEEP_MIN * MINUTE;
    m.entries = m.entries.filter((e) => e.t > cutoff);
    m.failures = m.failures.filter((f) => f.t > cutoff);

    // 2) sonda de vida (só proxy local): qualquer resposta HTTP em /v1/models = no ar
    if (p.vm === undefined && p.url !== undefined) {
      try {
        await deps.fetch(`${p.url.replace(/\/+$/, "")}/v1/models`, { signal: AbortSignal.timeout(3000) });
      } catch {
        fora = "conexão recusada em /v1/models";
      }
    }

    // 3) gerência
    const keyValue = p.keyEnv !== undefined ? (deps.env[p.keyEnv] ?? "").trim() : "";
    const hasKey = keyValue !== "" && p.url !== undefined;
    let contas: Account[] = [];
    if (hasKey && !m.refused && fora === null) {
      const client = createMgmtClient(deps.fetch, p.url ?? "", keyValue);
      const af = await client.authFiles();
      if (af.kind === "ok") contas = af.value;
      else if (af.kind === "recusada") m.refused = true;
      else avisos.push(af.motivo);
      if (p.usageQueue && !m.refused && af.kind === "ok") {
        const uq = await client.usageQueue();
        if (uq.kind === "ok") {
          if (uq.value.length > 0) {
            try {
              mkdirSync(deps.stateDir, { recursive: true });
              appendFileSync(statePath, uq.value.map((r) => JSON.stringify(r)).join("\n") + "\n");
            } catch (e) {
              avisos.push(`falha ao gravar histórico: ${e instanceof Error ? e.message : String(e)}`.slice(0, 120));
            }
            m.records = [...m.records, ...uq.value].slice(-RECORDS_MAX);
          }
        } else if (uq.kind === "recusada") m.refused = true;
        else avisos.push(uq.motivo);
      }
    }

    // 4) agregados e estado
    const janelas = WINDOWS.map((w) => windowStats(m.entries, m.failures, t, w));
    const w5 = janelas[1] as WindowStats;
    const degr: string[] = [];
    if (w5.status["5xx"] > 0) degr.push(`${w5.status["5xx"]} resposta(s) 5xx nos últimos 5 min`);
    if (w5.falhasUpstream > 0) degr.push(`${w5.falhasUpstream} falha(s) upstream nos últimos 5 min`);
    const bad = contas.filter((c) => c.indisponivel || c.desativada);
    if (bad.length > 0)
      degr.push(`conta(s) indisponível(is): ${bad.map((c) => `${nomeConta(c.conta, contas)} (${situacaoConta(c)})`).join(", ")}`);
    const genN = w5.geracao.n;
    if (genN >= MIN_GEN_FOR_4XX && w5.geracao4xxPct > 20) degr.push(`4xx em ${w5.geracao4xxPct.toFixed(0)}% das gerações (5 min)`);

    let estado: ProxyEstado;
    let motivo: string;
    if (fora !== null) {
      estado = "fora";
      motivo = fora;
    } else if (m.refused) {
      estado = "chave recusada";
      motivo = "gerência recusou a chave (401); coleta da gerência suspensa até reiniciar";
      if (degr.length > 0) motivo += `; ${degr.join("; ")}`;
    } else if (degr.length > 0) {
      // Degradação vista no log tem precedência sobre `sem chave` (mesmo só com o log).
      estado = "degradado";
      motivo = degr.join("; ");
      if (!hasKey) motivo += "; gerência não consultada (sem chave)";
    } else if (!hasKey) {
      estado = "sem chave";
      motivo = p.keyEnv === undefined ? "key_env não configurado: só o log é lido" : `variável ${p.keyEnv} ausente ou vazia: só o log é lido`;
    } else {
      estado = "ok";
      motivo = "tudo em ordem";
    }
    if (avisos.length > 0) motivo += ` (${avisos.join("; ")})`;

    const recent = m.records.filter((r) => Date.parse(r.timestamp) > t - KEEP_MIN * MINUTE);
    return {
      name: p.name,
      estado,
      motivo: redact(motivo).split(keyValue === "" ? "\u0000" : keyValue).join("<redigido>").slice(0, 400),
      t,
      coletadoEm: new Date(t).toISOString(),
      janelas,
      contas,
      modelos: p.usageQueue ? modelStats(recent) : [],
      falhasUpstream: m.failures.slice(-FAILURE_LIMIT).reverse(),
      series: seriesStats(m.entries, p.usageQueue ? recent : [], t),
      usageQueue: p.usageQueue,
    };
  }

  function get(p: ProxyConfig): Promise<ProxySnapshot> {
    const hit = cache.get(p.name);
    const t = deps.now();
    if (hit !== undefined && t - hit.at < PROXY_CACHE_MS) return hit.promise;
    const promise = collect(p).catch(
      (e: unknown): ProxySnapshot => {
        const msg = e instanceof Error ? e.message : String(e);
        const empty = WINDOWS.map((w) => windowStats([], [], t, w));
        return {
          name: p.name,
          estado: "fora",
          motivo: redact(`falha ao coletar: ${msg}`).slice(0, 250),
          t,
          coletadoEm: new Date(t).toISOString(),
          janelas: empty,
          contas: [],
          modelos: [],
          falhasUpstream: [],
          series: seriesStats([], [], t),
          usageQueue: p.usageQueue,
        };
      },
    );
    cache.set(p.name, { at: t, promise });
    return promise;
  }

  function summary(s: ProxySnapshot): Record<string, unknown> {
    const w5 = s.janelas[1] as WindowStats;
    return {
      name: s.name,
      estado: s.estado,
      motivo: s.motivo,
      reqPorMin: w5.reqPorMin,
      p95Ms: w5.geracao.p95,
      erroPct: w5.erroPct,
      provedores: providerSummary(s.contas),
      coletadoEm: s.coletadoEm,
    };
  }

  return {
    has: (name) => byName.has(name),
    list: async () => (await Promise.all(proxies.map((p) => get(p)))).map(summary),
    detail: async (name) => {
      const p = byName.get(name);
      if (p === undefined) return null;
      const s = await get(p);
      return {
        ...summary(s),
        janelas: s.janelas,
        contas: s.contas,
        modelos: s.modelos,
        falhasUpstream: s.falhasUpstream,
      };
    },
    series: async (name) => {
      const p = byName.get(name);
      if (p === undefined) return null;
      const s = await get(p);
      return s.series;
    },
  };
}

// Reexportado para quem só precisa interpretar uma linha.
export { parseLine };
