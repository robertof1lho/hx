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
}

export type HookCtx = Record<string, unknown>;
export type FilterFn = (payload: unknown, ctx: HookCtx) => unknown;
export type GateFn = (
  name: string,
  args: Record<string, unknown>,
  ctx: HookCtx,
) => ToolCallDecision | null | undefined;

export class HookRegistry {
  private readonly filters = new Map<string, FilterFn[]>();
  private readonly gates: GateFn[] = [];

  on(event: string, fn: FilterFn | GateFn): void {
    if (event === BEFORE_TOOL_CALL) {
      this.gates.push(fn as GateFn);
    } else {
      const list = this.filters.get(event) ?? [];
      list.push(fn as FilterFn);
      this.filters.set(event, list);
    }
  }

  hasGates(): boolean {
    return this.gates.length > 0;
  }

  runFilter<T>(event: string, payload: T, ctx: HookCtx = {}): T {
    let cur: unknown = payload;
    for (const fn of this.filters.get(event) ?? []) {
      const out = fn(cur, ctx);
      if (out !== undefined && out !== null) cur = out;
    }
    return cur as T;
  }

  // Variante assíncrona: um filtro pode devolver Promise (ex.: enricher de lint,
  // que roda um comando pelo Operations). Mesma regra de encadeamento do runFilter.
  async runFilterAsync<T>(event: string, payload: T, ctx: HookCtx = {}): Promise<T> {
    let cur: unknown = payload;
    for (const fn of this.filters.get(event) ?? []) {
      const out = await fn(cur, ctx);
      if (out !== undefined && out !== null) cur = out;
    }
    return cur as T;
  }

  notify(event: string, payload: unknown, ctx: HookCtx = {}): void {
    for (const fn of this.filters.get(event) ?? []) fn(payload, ctx);
  }

  checkToolCall(name: string, args: Record<string, unknown>, ctx: HookCtx = {}): ToolCallDecision {
    let current = args;
    for (const fn of this.gates) {
      const out = fn(name, current, ctx);
      if (out === null || out === undefined) continue;
      if (!out.allow) return out;
      // `!= null` (frouxo): um hook devolvendo `{ allow: true }` (sem `arguments`)
      // não deve zerar a reescrita de um gate anterior nem passar `undefined`
      // adiante — bate com o guard de runFilter.
      if (out.arguments != null) current = out.arguments;
    }
    return { allow: true, arguments: current, reason: "" };
  }
}
