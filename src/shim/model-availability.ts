import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ResolvedProvider } from "./provider.ts";

export type ModelAvailabilityStatus = "available" | "cooldown" | "permanent_unavailable";

export interface ModelProbeResult {
  status: ModelAvailabilityStatus;
  httpStatus?: number;
  reason?: string;
  retryAfterMs?: number;
}

export type ModelFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface ModelAvailabilityOptions {
  cooldownMs?: number;
  probeTimeoutMs?: number;
  now?: () => number;
  permanentUnavailablePath?: string;
}

interface ModelState extends ModelProbeResult {
  checkedAt: number;
  cooldownUntil?: number;
}

/** Estado por processo: reiniciar o shim inicia uma nova sessão de validação. */
export class ModelAvailability {
  private readonly states = new Map<string, ModelState>();
  private readonly cooldownMs: number;
  private readonly probeTimeoutMs: number;
  private readonly now: () => number;
  private readonly permanentUnavailablePath?: string;

  constructor(options: ModelAvailabilityOptions = {}) {
    this.cooldownMs = Math.max(1, options.cooldownMs ?? 5 * 60_000);
    this.probeTimeoutMs = Math.max(1, options.probeTimeoutMs ?? 8_000);
    this.now = options.now ?? Date.now;
    this.permanentUnavailablePath = options.permanentUnavailablePath;
    this.loadPermanentUnavailable();
  }

  key(target: Pick<ResolvedProvider, "name" | "model">): string {
    return `${target.name}:${target.model}`;
  }

  get(target: Pick<ResolvedProvider, "name" | "model">): ModelProbeResult | undefined {
    return this.getByKey(this.key(target));
  }

  canUse(target: Pick<ResolvedProvider, "name" | "model">): boolean {
    const state = this.get(target);
    return state === undefined || state.status === "available";
  }

  /** Modelos em cooldown continuam anunciados; somente falhas definitivas somem do catálogo. */
  canList(target: Pick<ResolvedProvider, "name" | "model">): boolean {
    return this.get(target)?.status !== "permanent_unavailable";
  }

  markAvailable(target: Pick<ResolvedProvider, "name" | "model">): void {
    this.states.set(this.key(target), { status: "available", checkedAt: this.now() });
  }

  markFailure(
    target: Pick<ResolvedProvider, "name" | "model">,
    status: number | undefined,
    reason: string,
  ): ModelProbeResult {
    const result = classifyModelFailure(status, reason, this.cooldownMs);
    const state: ModelState = { ...result, checkedAt: this.now() };
    if (result.status === "cooldown")
      state.cooldownUntil = this.now() + (result.retryAfterMs ?? this.cooldownMs);
    const key = this.key(target);
    this.states.set(key, state);
    if (result.status === "permanent_unavailable") this.persistPermanentUnavailable();
    return result;
  }

  async probe(target: ResolvedProvider, fetchImpl: ModelFetch = fetch): Promise<ModelProbeResult> {
    const current = this.get(target);
    if (current) return current;

    try {
      const response = await fetchImpl(`${target.baseUrl}/chat/completions`, {
        method: "POST",
        headers: target.headers,
        signal: AbortSignal.timeout(this.probeTimeoutMs),
        body: JSON.stringify({
          model: target.model,
          messages: [{ role: "user", content: "Reply with exactly: pong" }],
          max_tokens: 4,
          stream: false,
        }),
      });
      if (response.ok) {
        this.markAvailable(target);
        return { status: "available", httpStatus: response.status };
      }
      const detail = (await response.text()).slice(0, 500);
      return { ...this.markFailure(target, response.status, detail), httpStatus: response.status };
    } catch (error) {
      return this.markFailure(
        target,
        undefined,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  snapshot(): Record<string, ModelProbeResult> {
    const result: Record<string, ModelProbeResult> = {};
    for (const key of this.states.keys()) {
      const state = this.getByKey(key);
      if (state) result[key] = state;
    }
    return result;
  }

  private getByKey(key: string): ModelProbeResult | undefined {
    const state = this.states.get(key);
    if (!state) return undefined;
    if (state.status === "cooldown" && (state.cooldownUntil ?? 0) <= this.now()) {
      this.states.delete(key);
      return undefined;
    }
    return { ...state };
  }

  private loadPermanentUnavailable(): void {
    if (!this.permanentUnavailablePath || !existsSync(this.permanentUnavailablePath)) return;
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.permanentUnavailablePath, "utf8"));
      const models = Array.isArray(parsed)
        ? parsed
        : parsed &&
            typeof parsed === "object" &&
            Array.isArray((parsed as { models?: unknown }).models)
          ? (parsed as { models: unknown[] }).models
          : [];
      for (const key of models) {
        if (typeof key === "string" && key.length > 0) {
          this.states.set(key, { status: "permanent_unavailable", checkedAt: this.now() });
        }
      }
    } catch {
      // Um arquivo corrompido não pode impedir o shim de iniciar.
    }
  }

  private persistPermanentUnavailable(): void {
    if (!this.permanentUnavailablePath) return;
    const models = [...this.states.entries()]
      .filter(([, state]) => state.status === "permanent_unavailable")
      .map(([key]) => key)
      .sort();
    try {
      const tempPath = `${this.permanentUnavailablePath}.tmp`;
      mkdirSync(dirname(this.permanentUnavailablePath), { recursive: true });
      writeFileSync(tempPath, `${JSON.stringify({ models }, null, 2)}\n`, "utf8");
      renameSync(tempPath, this.permanentUnavailablePath);
    } catch {
      // Persistência é best-effort; saúde em memória continua funcionando.
    }
  }
}

/**
 * O catálogo preserva somente modelos que confirmaram sucesso ou que estão
 * temporariamente limitados pelo upstream (429). Qualquer outro erro remove o
 * modelo até a próxima configuração explícita, evitando anunciar um ID que não
 * pode ser usado na conta ou no formato de request atual.
 */
export function classifyModelFailure(
  status: number | undefined,
  reason: string,
  cooldownMs = 5 * 60_000,
): ModelProbeResult {
  if (status === 429) {
    return { status: "cooldown", httpStatus: status, reason, retryAfterMs: cooldownMs };
  }
  return { status: "permanent_unavailable", httpStatus: status, reason };
}
