// Sonda de disponibilidade dos modelos para o `hx doctor`: uma chamada mínima por modelo
// (`max_tokens` 5, sem streaming), em paralelo e com timeout curto. O `GET /models` diz o que o
// proxy publica; só a chamada diz se a cota do provedor acabou (o CLIProxy publica o modelo e
// responde 429 `model_cooldown`/`usage_limit_reached`/`RESOURCE_EXHAUSTED` com o reset). A regra
// de cota e do reset é a do LLMClient (`cooldown.ts`): o que o doctor diz "sem cota até" é o que
// o run deixa fora da cadeia até lá. Mesma autenticação das
// chamadas reais (`authHeaders`).
import { loginExpired, parseResetTime, quotaExhausted, resetSeconds } from "./cooldown.ts";
import { authHeaders, modelUnavailable } from "./llm.ts";

export type ProbeStatus = "ok" | "sem cota" | "sem login" | "não servido" | "erro";

export interface ModelProbe {
  model: string;
  status: ProbeStatus;
  /** Trecho técnico da resposta (status HTTP, código do erro), para `--json`/`--verbose`. */
  detail: string;
  /** Instante (ms epoch) em que a cota volta, quando o proxy diz (`reset_seconds`/`reset_time`). */
  resetAt?: number;
}

export interface ProbeOptions {
  baseUrl: string;
  apiKey: string;
  authHeader?: string;
  extraHeaders?: Record<string, string>;
  /** Teto por modelo; estourou → `erro` (o doctor não espera um provedor lento). */
  timeoutMs?: number;
  now?: () => number;
}

const DEFAULT_TIMEOUT_MS = 8_000;

/** `reset_time` do CLIProxy em segundos — a regra mora em `cooldown.ts` (mesma do LLMClient). */
export { parseResetTime };

/** `dd/mm/aaaa hh:mm` no fuso local — a data em que a cota volta, para o operador. */
export function formatReset(at: number): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function resetFrom(body: string, now: number): number | undefined {
  const secs = resetSeconds(body, now);
  return secs === null ? undefined : now + secs * 1000;
}

/** Resumo técnico curto: código e mensagem do erro do proxy, sem o corpo inteiro. */
function shortDetail(status: number, text: string): string {
  try {
    const err = (JSON.parse(text) as { error?: Record<string, unknown> | string }).error;
    if (typeof err === "string") return `HTTP ${status}: ${err.slice(0, 160)}`;
    if (err) {
      const parts = [err.code, err.last_upstream_error ?? err.message].filter(
        (x): x is string => typeof x === "string" && x !== "",
      );
      return `HTTP ${status}: ${parts.join(" — ").slice(0, 200)}`;
    }
  } catch {
    // corpo não-JSON
  }
  return `HTTP ${status}: ${text.slice(0, 160)}`;
}

/** Uma chamada mínima ao modelo e o veredito. Nunca lança: falha de rede vira `erro`. */
export async function probeModel(opts: ProbeOptions, model: string): Promise<ModelProbe> {
  const base = opts.baseUrl.replace(/\/+$/, "");
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = opts.now ?? Date.now;
  let response: Response;
  let text: string;
  try {
    response = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: {
        ...authHeaders(opts.apiKey, opts.authHeader, opts.extraHeaders),
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 5,
        stream: false,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await response.text();
  } catch (e) {
    const timedOut = e instanceof Error && /timeout|abort/i.test(`${e.name} ${e.message}`);
    const secs = (timeoutMs / 1000).toLocaleString("pt-BR");
    return {
      model,
      status: "erro",
      detail: timedOut ? `sem resposta em ${secs} s` : `falha de conexão: ${String(e)}`,
    };
  }
  const status = response.status;
  if (response.ok) return { model, status: "ok", detail: `HTTP ${status}` };
  const detail = shortDetail(status, text);
  if (quotaExhausted(status, text)) {
    const resetAt = resetFrom(text, now());
    return { model, status: "sem cota", detail, ...(resetAt !== undefined ? { resetAt } : {}) };
  }
  if (loginExpired(status, text)) return { model, status: "sem login", detail };
  if (status === 404 || modelUnavailable(status, text)) {
    return { model, status: "não servido", detail };
  }
  return { model, status: "erro", detail };
}

/** Sonda os modelos (sem repetir) em paralelo; a ordem do resultado é a da primeira aparição. */
export async function probeModels(
  opts: ProbeOptions,
  models: readonly string[],
): Promise<ModelProbe[]> {
  const unique = [...new Set(models.filter(Boolean))];
  return Promise.all(unique.map((m) => probeModel(opts, m)));
}

/** Uma cadeia vista pelo doctor: dono, modelos na ordem do `fallbackOrder`, guarda de família. */
export interface ProbedChain {
  owner: string;
  models: readonly string[];
  /** Perfil com `avoid_family: implementer`: só valem as reservas que `allowed` aceita. */
  guarded?: boolean;
}

/** Primário inutilizável agora e a reserva que vai responder (null = nenhuma). */
export interface ChainAdvice {
  model: string;
  owners: string[];
  probe: ModelProbe;
  fallback: string | null;
  /** ADR-0030 `prefer`/`model`: a reserva é da família do implementador (juiz sem independência). */
  degraded?: boolean;
}

/**
 * Para cada cadeia cujo primário não está `ok`, a primeira reserva `ok` (respeitando a guarda de
 * família nas cadeias guardadas). Agrupa os donos com o mesmo primário e a mesma reserva — os
 * juízes todos no `gpt-5.6-terra` viram uma linha só.
 */
export function chainAdvice(
  chains: readonly ProbedChain[],
  probes: ReadonlyMap<string, ModelProbe>,
  allowed: (model: string) => boolean = () => true,
  /** `family_guard = "prefer"`: reserva aceita só quando nenhuma de outra família responde. */
  degradedOk?: (model: string) => boolean,
  /** `family_guard = "model"`: reserva aceita por `allowed`, mas sem independência de família. */
  sameFamily?: (model: string) => boolean,
): ChainAdvice[] {
  const out: ChainAdvice[] = [];
  for (const chain of chains) {
    const [primary, ...rest] = chain.models;
    const probe = primary === undefined ? undefined : probes.get(primary);
    if (primary === undefined || probe === undefined || probe.status === "ok") continue;
    const up = (m: string) => probes.get(m)?.status === "ok";
    let fallback = rest.find((m) => up(m) && (!chain.guarded || allowed(m))) ?? null;
    let degraded = fallback !== null && chain.guarded === true && sameFamily?.(fallback) === true;
    if (fallback === null && chain.guarded && degradedOk) {
      fallback = rest.find((m) => up(m) && degradedOk(m)) ?? null;
      degraded = fallback !== null;
    }
    const same = out.find((a) => a.model === primary && a.fallback === fallback);
    if (same) same.owners.push(chain.owner);
    else {
      out.push({
        model: primary,
        owners: [chain.owner],
        probe,
        fallback,
        ...(degraded ? { degraded } : {}),
      });
    }
  }
  return out;
}
