import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Contador adaptativo por modelo.
 *
 * Cada provider usa um tokenizer diferente e nem todos expõem count_tokens.
 * Começamos com uma razão conservadora e calibramos com o usage real devolvido
 * pelo próprio provider. Após a primeira resposta, as estimativas seguintes usam
 * a razão observada para aquele modelo.
 */
export class AdaptiveTokenCounter {
  readonly #charsPerToken = new Map<string, number>();
  #persistTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(readonly persistencePath?: string) {
    if (!persistencePath || !existsSync(persistencePath)) return;
    try {
      const parsed: unknown = JSON.parse(readFileSync(persistencePath, "utf8"));
      if (isRecord(parsed)) {
        for (const [model, ratio] of Object.entries(parsed)) {
          const value = Number(ratio);
          if (Number.isFinite(value) && value >= 1.5 && value <= 8)
            this.#charsPerToken.set(model, value);
        }
      }
    } catch {
      // Calibração é otimização; arquivo inválido não impede o shim.
    }
  }

  estimate(value: unknown, model: string): number {
    const chars = JSON.stringify(value)?.length ?? 0;
    return Math.ceil(chars / (this.#charsPerToken.get(model) ?? initialRatio(model)));
  }

  calibrate(model: string, input: unknown, actualTokens: number): void {
    if (!Number.isFinite(actualTokens) || actualTokens <= 0) return;
    const chars = JSON.stringify(input)?.length ?? 0;
    if (chars <= 0) return;
    const observed = clamp(chars / actualTokens, 1.5, 8);
    const previous = this.#charsPerToken.get(model);
    this.#charsPerToken.set(model, previous ? previous * 0.7 + observed * 0.3 : observed);
    this.schedulePersist();
  }

  ratio(model: string): number {
    return this.#charsPerToken.get(model) ?? initialRatio(model);
  }

  private schedulePersist(): void {
    if (!this.persistencePath || this.#persistTimer) return;
    this.#persistTimer = setTimeout(() => {
      this.#persistTimer = null;
      try {
        mkdirSync(dirname(this.persistencePath!), { recursive: true });
        writeFileSync(
          this.persistencePath!,
          `${JSON.stringify(Object.fromEntries(this.#charsPerToken), null, 2)}\n`,
          "utf8",
        );
      } catch {
        // Persistência nunca pode afetar a chamada ao provider.
      }
    }, 250);
  }
}

export interface ExactTokenCounterOptions {
  upstreamBaseUrl: string;
  upstreamKey: string;
  nvidiaBaseUrl?: string;
  nvidiaKey?: string;
  openrouterBaseUrl?: string;
  openrouterKey?: string;
  modelMap?: Record<string, string>;
  timeoutMs?: number;
}

/**
 * Usa o tokenizer hospedado pelo próprio provider. Como isso implica I/O, o
 * servidor só o chama perto do limite de contexto e usa o contador adaptativo
 * como fallback quando o gateway/provider não oferece o endpoint.
 */
export class ExactTokenCounter {
  constructor(readonly options: ExactTokenCounterOptions) {}

  async count(
    request: Record<string, unknown>,
    requestedModel: string,
  ): Promise<number | undefined> {
    const mapped = mapConfiguredModel(requestedModel, this.options.modelMap ?? {});
    const isNvidia = mapped.startsWith("nvidia-");
    const isOpenRouter = mapped === "openrouter/free" || mapped.startsWith("openrouter-");
    const model = isNvidia
      ? mapped.slice("nvidia-".length)
      : isOpenRouter && mapped.startsWith("openrouter-")
        ? mapped.slice("openrouter-".length)
        : mapped;
    const baseUrl = isNvidia
      ? this.options.nvidiaBaseUrl
      : isOpenRouter
        ? this.options.openrouterBaseUrl
        : this.options.upstreamBaseUrl;
    const key = isNvidia
      ? this.options.nvidiaKey
      : isOpenRouter
        ? this.options.openrouterKey
        : this.options.upstreamKey;
    if (!baseUrl || !key) return undefined;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 3_000);
    try {
      const response = await fetch(`${baseUrl.replace(/\/+$/, "")}/messages/count_tokens`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${key}`,
          "x-api-key": key,
          "content-type": "application/json",
        },
        signal: controller.signal,
        body: JSON.stringify(countPayload(request, model)),
      });
      if (!response.ok) return undefined;
      const value: unknown = await response.json();
      if (!isRecord(value)) return undefined;
      const count = Number(value.input_tokens ?? value.total_tokens);
      return Number.isFinite(count) && count > 0 ? count : undefined;
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }
}

function countPayload(request: Record<string, unknown>, model: string): Record<string, unknown> {
  const payload: Record<string, unknown> = { model };
  for (const field of ["system", "messages", "tools", "tool_choice", "thinking"] as const) {
    if (request[field] !== undefined) payload[field] = request[field];
  }
  if (!Array.isArray(payload.messages)) payload.messages = [];
  return payload;
}

export function providerFamily(
  model: string,
): "anthropic" | "openai" | "gemini" | "nvidia" | "openrouter" | "other" {
  const normalized = model.replace(/^claude-gateway-/, "").toLowerCase();
  if (normalized.startsWith("nvidia-")) return "nvidia";
  if (normalized === "openrouter/free" || normalized.startsWith("openrouter-")) return "openrouter";
  if (normalized.startsWith("claude") || normalized.startsWith("anthropic")) return "anthropic";
  if (
    normalized.startsWith("gpt") ||
    normalized.startsWith("o1") ||
    normalized.startsWith("o3") ||
    normalized.startsWith("codex")
  )
    return "openai";
  if (normalized.startsWith("gemini")) return "gemini";
  return "other";
}

function initialRatio(model: string): number {
  switch (providerFamily(model)) {
    case "anthropic":
      return 3.5;
    case "openai":
      return 4;
    case "gemini":
      return 4;
    case "nvidia":
      return 3.8;
    case "openrouter":
      return 4;
    default:
      return 4;
  }
}

function mapConfiguredModel(model: string, aliases: Record<string, string>): string {
  if (model.startsWith("claude-gateway-")) return model.slice("claude-gateway-".length);
  return aliases[model] ?? model;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
