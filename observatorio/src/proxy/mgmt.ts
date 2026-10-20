// Cliente da API de gerenciamento (`/v0/management/*`). `fetch` injetável. A chave só viaja no
// cabeçalho `X-Management-Key`; nunca entra em resposta, erro ou log. Campos de identidade
// (`email`, `source`, `id`, `name`, `account`, `api_key`, `auth_file`) não saem daqui: a conta
// vira `<provedor>#<auth_index>` e só uma lista fixa de campos é copiada.
import { redact } from "../vms/redact.ts";
import { provedorLogin, textoLoginVencido } from "./nome.ts";
import type { Account, UsageRecord } from "./types.ts";

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export type MgmtResult<T> = { kind: "ok"; value: T } | { kind: "recusada" } | { kind: "erro"; motivo: string };

export const MGMT_TIMEOUT_MS = 5000;
export const QUEUE_COUNT = 1000;

function obj(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}
const s = (v: unknown): string => (typeof v === "string" ? v : "");
const n = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export function accountId(provider: string, authIndex: string): string {
  return `${provider || "?"}#${authIndex || "?"}`;
}

export function toAccount(raw: unknown): Account | null {
  const f = obj(raw);
  if (f === null) return null;
  const provedor = s(f.provider);
  const serie = (Array.isArray(f.recent_requests) ? (f.recent_requests as unknown[]) : []).flatMap((r) => {
    const o = obj(r);
    return o === null ? [] : [{ janela: s(o.time), success: n(o.success), failed: n(o.failed) }];
  });
  // O teste usa o texto cru (antes de redigir/cortar): só o booleano sai daqui.
  const loginVencido = textoLoginVencido(`${s(f.status)} ${s(f.status_message)}`);
  return {
    conta: accountId(provedor, s(f.auth_index)),
    provedor,
    status: s(f.status),
    mensagem: redact(s(f.status_message)).slice(0, 200),
    desativada: f.disabled === true,
    indisponivel: f.unavailable === true,
    success: n(f.success),
    failed: n(f.failed),
    serie,
    ultimaRenovacao: s(f.last_refresh) || null,
    loginVencido,
    loginProvedor: provedorLogin(provedor),
  };
}

export function toUsageRecord(raw: unknown): UsageRecord | null {
  const r = obj(raw);
  if (r === null) return null;
  const tk = obj(r.tokens) ?? {};
  return {
    timestamp: s(r.timestamp),
    provider: s(r.provider),
    model: s(r.model),
    endpoint: s(r.endpoint),
    latencyMs: n(r.latency_ms),
    failed: r.failed === true,
    tokens: {
      input: n(tk.input_tokens),
      output: n(tk.output_tokens),
      reasoning: n(tk.reasoning_tokens),
      cached: n(tk.cached_tokens),
      total: n(tk.total_tokens),
    },
    conta: accountId(s(r.provider), s(r.auth_index)),
  };
}

export interface MgmtClient {
  // Não destrutivo.
  authFiles(): Promise<MgmtResult<Account[]>>;
  // DESTRUTIVO: cada registro lido sai da fila do proxy.
  usageQueue(count?: number): Promise<MgmtResult<UsageRecord[]>>;
}

export function createMgmtClient(fetchFn: FetchFn, baseUrl: string, key: string): MgmtClient {
  const base = baseUrl.replace(/\/+$/, "");

  async function call(path: string): Promise<MgmtResult<unknown>> {
    let res: Response;
    try {
      res = await fetchFn(`${base}${path}`, {
        headers: { "X-Management-Key": key },
        signal: AbortSignal.timeout(MGMT_TIMEOUT_MS),
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { kind: "erro", motivo: `gerência inacessível: ${redact(msg.split(key).join("<redigido>")).slice(0, 120)}` };
    }
    if (res.status === 401) return { kind: "recusada" };
    if (!res.ok) return { kind: "erro", motivo: `gerência respondeu ${res.status}` };
    try {
      return { kind: "ok", value: (await res.json()) as unknown };
    } catch {
      return { kind: "erro", motivo: "gerência devolveu JSON ilegível" };
    }
  }

  return {
    async authFiles() {
      const r = await call("/v0/management/auth-files");
      if (r.kind !== "ok") return r;
      const files = obj(r.value)?.files;
      const accounts = (Array.isArray(files) ? (files as unknown[]) : []).flatMap((f) => {
        const a = toAccount(f);
        return a === null ? [] : [a];
      });
      return { kind: "ok", value: accounts };
    },
    async usageQueue(count = QUEUE_COUNT) {
      const r = await call(`/v0/management/usage-queue?count=${count}`);
      if (r.kind !== "ok") return r;
      const o = obj(r.value);
      const list = Array.isArray(r.value) ? r.value : (o?.records ?? o?.items ?? o?.queue);
      const records = (Array.isArray(list) ? (list as unknown[]) : []).flatMap((x) => {
        const u = toUsageRecord(x);
        return u === null ? [] : [u];
      });
      return { kind: "ok", value: records };
    },
  };
}
