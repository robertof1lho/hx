// paridade: reference/harness/tools/__init__.py
import type { ToolSchema } from "../kernel/llm.ts";

/**
 * Contexto de uma chamada (SPEC-0013 Q20): `signal` cancela o trabalho em curso
 * (o comando morre com o grupo) e `deadline` (epoch ms) é o fim do wall-clock do
 * run — ferramentas limitam seus timeouts ao restante e o repassam aos filhos.
 */
export interface ToolContext {
  signal?: AbortSignal;
  deadline?: number;
}

/** Prefixo do resultado de uma chamada cancelada; o loop emite `tool_aborted`. */
export const ABORTED_PREFIX = "ABORTADO:";

export function isAborted(result: string): boolean {
  return result.startsWith(ABORTED_PREFIX);
}

/** Segundos até o deadline (pode ser ≤ 0); `undefined` sem deadline. */
export function secondsLeft(ctx: ToolContext | undefined, now = Date.now()): number | undefined {
  return ctx?.deadline === undefined ? undefined : (ctx.deadline - now) / 1000;
}

export interface Tool {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly fn: (args: Record<string, unknown>, ctx?: ToolContext) => string | Promise<string>;
  readonly mutates?: boolean;
  readonly dangerous?: boolean;
  /**
   * Efeito de uma chamada que executou, para o limite de exploração (SPEC-0013
   * Q03). Ausente → `defaultEffect`.
   */
  readonly effect?: (args: Record<string, unknown>, result: string) => ToolEffect;
}

export type ToolEffect = "read" | "write" | "neutral";

/**
 * Padrão do efeito (SPEC-0013 D3/Q03): só `mutates` com resultado `ok:` é
 * escrita; `ERRO`/`BLOQUEADO` ou qualquer outro resultado conta como leitura.
 */
export function defaultEffect(tool: Tool | undefined, result: string): ToolEffect {
  return tool?.mutates === true && result.startsWith("ok:") ? "write" : "read";
}

/**
 * Permissão (SPEC-0013 Q28): `mutates` ausente conta como mutante — só
 * `mutates: false` declara leitura. O efeito de exploração segue `defaultEffect`
 * (Q03), que exige `mutates === true`.
 */
export function isMutating(tool: Tool | undefined): boolean {
  return tool !== undefined && tool.mutates !== false;
}

export function effectOf(
  tool: Tool | undefined,
  args: Record<string, unknown>,
  result: string,
): ToolEffect {
  return tool?.effect ? tool.effect(args, result) : defaultEffect(tool, result);
}

function schemaOf(t: Tool): ToolSchema {
  return {
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.parameters },
  };
}

export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  constructor(tools: Tool[] = []) {
    for (const t of tools) this.tools.set(t.name, t);
  }

  add(tool: Tool): void {
    this.tools.set(tool.name, tool);
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  subset(names: string[]): ToolRegistry {
    const missing = names.filter((n) => !this.tools.has(n));
    if (missing.length) {
      throw new Error(`ferramentas inexistentes: ${JSON.stringify(missing)}`);
    }
    return new ToolRegistry(names.map((n) => this.tools.get(n) as Tool));
  }

  names(): string[] {
    return [...this.tools.keys()].sort();
  }

  /** Nomes das ferramentas tratadas como mutantes para permissão (Q28). */
  mutating(): string[] {
    return this.names().filter((n) => isMutating(this.tools.get(n)));
  }

  schemas(): ToolSchema[] {
    return this.names().map((n) => schemaOf(this.tools.get(n) as Tool));
  }

  async call(
    name: string,
    args: string | Record<string, unknown>,
    ctx?: ToolContext,
  ): Promise<string> {
    const tool = this.tools.get(name);
    if (!tool) {
      return `ERRO: ferramenta desconhecida '${name}'. Disponíveis: ${JSON.stringify(this.names())}`;
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = typeof args === "string" ? JSON.parse(args) : args;
    } catch (e) {
      return `ERRO: argumentos não são JSON válido (${String(e)})`;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return `ERRO: argumentos inválidos para '${name}': esperava um objeto JSON`;
    }
    // valida o mínimo do schema: chaves obrigatórias presentes (equivale ao
    // TypeError de `fn(**args)` no Python quando falta um parâmetro).
    const req = (tool.parameters as { required?: unknown }).required;
    if (Array.isArray(req)) {
      const missing = req.filter((k) => typeof k === "string" && !Object.hasOwn(parsed, k));
      if (missing.length) {
        return `ERRO: argumentos inválidos para '${name}': faltam ${JSON.stringify(missing)}`;
      }
    }
    if (ctx?.signal?.aborted) return `${ABORTED_PREFIX} '${name}' cancelada antes de executar`;
    try {
      const out = String(await tool.fn(parsed, ctx));
      if (ctx?.signal?.aborted && !isAborted(out)) return `${ABORTED_PREFIX} '${name}' cancelada`;
      return out;
    } catch (e) {
      const kind = e instanceof Error ? e.name : "Error";
      return `ERRO ao executar '${name}': ${kind}: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
}
