// paridade: reference/harness/hooks/registry.py
// Hooks INTERCEPTAM e modificam comportamento (o EventLog só observa). Dois
// primitivos pequenos: filtro encadeável e portão de tool call.

export const BEFORE_LLM_CALL = "before_llm_call";
export const AFTER_LLM_REPLY = "after_llm_reply";
export const BEFORE_TOOL_CALL = "before_tool_call";
export const AFTER_TOOL_CALL = "after_tool_call";
export const AGENT_DONE = "agent_done";
export const AGENT_SETTLED = "agent_settled";

export interface ToolCallDecision {
  allow: boolean;
  arguments?: Record<string, unknown> | null;
  reason?: string;
  /** Q19: o gate lançou e a tool foi negada por falha fechada. */
  failedClosed?: boolean;
  /**
   * Q55: com `allow: false`, a negação é "ação destrutiva": no modo strict vira BLOCKED
   * com `reason`; no modo auto, só um agente com autoridade (ou autorizado pelo gerente)
   * passa — a política do auto decide.
   */
  ask?: boolean;
}

export const HOOK_FAILED_CLOSED = "hook_failed_closed";

/** Opções de registro de um hook. `failOpen` só vale para gates (Q19). */
export interface HookOptions {
  failOpen?: boolean;
}

export interface FailedClosedInfo {
  event: typeof HOOK_FAILED_CLOSED;
  tool: string;
  error: string;
}

export type HookCtx = Record<string, unknown>;
export type FilterFn = (payload: unknown, ctx: HookCtx) => unknown;
export type GateFn = (
  name: string,
  args: Record<string, unknown>,
  ctx: HookCtx,
) => ToolCallDecision | null | undefined;

const hex = (bytes: number): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");

/** W3C `traceparent` (versão 00, sampled): `00-<trace 32 hex>-<span 16 hex>-01`. */
export function makeTraceparent(traceId: string = hex(16), spanId: string = hex(8)): string {
  return `00-${traceId}-${spanId}-01`;
}

export class HookRegistry {
  private readonly filters = new Map<string, FilterFn[]>();
  private readonly gates: { fn: GateFn; failOpen: boolean }[] = [];
  /** Q19: observador da falha fechada (o loop emite `hook_failed_closed`). */
  onFailedClosed: ((info: FailedClosedInfo) => void) | null = null;
  /** Vai no `ctx` de todo hook (Q15.4); `ctx.traceparent` explícito vence. */
  traceparent: string | null;

  constructor(opts: { traceparent?: string | null } = {}) {
    this.traceparent = opts.traceparent ?? null;
  }

  private withTrace(ctx: HookCtx): HookCtx {
    if (this.traceparent === null || "traceparent" in ctx) return ctx;
    return { traceparent: this.traceparent, ...ctx };
  }

  on(event: string, fn: FilterFn | GateFn, opts: HookOptions = {}): void {
    if (event === BEFORE_TOOL_CALL) {
      this.gates.push({ fn: fn as GateFn, failOpen: opts.failOpen === true });
    } else {
      const list = this.filters.get(event) ?? [];
      list.push(fn as FilterFn);
      this.filters.set(event, list);
    }
  }

  hasGates(): boolean {
    return this.gates.length > 0;
  }

  runFilter<T>(event: string, payload: T, rawCtx: HookCtx = {}): T {
    const ctx = this.withTrace(rawCtx);
    let cur: unknown = payload;
    for (const fn of this.filters.get(event) ?? []) {
      const out = fn(cur, ctx);
      if (out !== undefined && out !== null) cur = out;
    }
    return cur as T;
  }

  // Variante assíncrona: um filtro pode devolver Promise (ex.: enricher de lint,
  // que roda um comando pelo Operations). Mesma regra de encadeamento do runFilter.
  async runFilterAsync<T>(event: string, payload: T, rawCtx: HookCtx = {}): Promise<T> {
    const ctx = this.withTrace(rawCtx);
    let cur: unknown = payload;
    for (const fn of this.filters.get(event) ?? []) {
      const out = await fn(cur, ctx);
      if (out !== undefined && out !== null) cur = out;
    }
    return cur as T;
  }

  notify(event: string, payload: unknown, rawCtx: HookCtx = {}): void {
    const ctx = this.withTrace(rawCtx);
    for (const fn of this.filters.get(event) ?? []) fn(payload, ctx);
  }

  /**
   * O primeiro `allow: false` decide. Com `collectAsk` (modo auto, Q55), um `ask` é
   * lembrado (o primeiro motivo) e os portões seguintes ainda rodam: uma negação dura
   * posterior vence, e o resultado `ask` traz os argumentos já reescritos.
   */
  checkToolCall(
    name: string,
    args: Record<string, unknown>,
    rawCtx: HookCtx = {},
    opts: { collectAsk?: boolean } = {},
  ): ToolCallDecision {
    const ctx = this.withTrace(rawCtx);
    let current = args;
    let asked: ToolCallDecision | null = null;
    for (const { fn, failOpen } of this.gates) {
      let out: ToolCallDecision | null | undefined;
      try {
        out = fn(name, current, ctx);
      } catch (e) {
        // Q19: gate que abre ao falhar não é gate — exceção nega a tool, salvo
        // `failOpen` declarado pelo próprio hook.
        if (failOpen) continue;
        const error = e instanceof Error ? e.message : String(e);
        this.onFailedClosed?.({ event: HOOK_FAILED_CLOSED, tool: name, error });
        return { allow: false, failedClosed: true, reason: `${HOOK_FAILED_CLOSED}: ${error}` };
      }
      if (out === null || out === undefined) continue;
      if (!out.allow) {
        if (!(opts.collectAsk === true && out.ask === true)) return out;
        asked ??= out;
        continue;
      }
      // `!= null` (frouxo): um hook devolvendo `{ allow: true }` (sem `arguments`)
      // não deve zerar a reescrita de um gate anterior nem passar `undefined`
      // adiante — bate com o guard de runFilter.
      if (out.arguments != null) current = out.arguments;
    }
    if (asked !== null) return { ...asked, arguments: current };
    return { allow: true, arguments: current, reason: "" };
  }
}
