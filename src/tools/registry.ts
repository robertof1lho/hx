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
  /**
   * SPEC-0013 Q55: a chamada passou pela política do modo auto (piso, classe de risco,
   * autoridade ou autorização do gerente). Só o loop marca; sem a marca o `run_command` aplica a
   * allowlist do modo strict — falha fechada para qualquer outro caminho até a tool.
   */
  permitted?: boolean;
  /** O agente (perfil) que fez a chamada; as ferramentas que emitem eventos o registram (`web_access`). */
  agent?: string;
}

/** Prefixo do resultado de uma chamada cancelada; o loop emite `tool_aborted`. */
export const ABORTED_PREFIX = "ABORTED:";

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
  /**
   * Escreve arquivo do projeto por caminho (`write_file`/`edit_file`). Só quem tem uma destas
   * entra no limite de exploração: `run_command` é `mutates` (permissão), mas um revisor ou um
   * test-runner que só tem o shell não tem "a edição" para fazer.
   */
  readonly writesFiles?: boolean;
  /**
   * Caminhos exatos a que a escrita está confinada nesta fase (SPEC-0013 Q36, `confineWrites`).
   * Ausente = sem confinamento. O aviso de exploração pede o arquivo de plano em vez da edição.
   */
  readonly writeScope?: readonly string[];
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
 * escrita; `ERROR`/`BLOCKED` ou qualquer outro resultado conta como leitura.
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

/**
 * SPEC-0013 Q54.4: ferramentas registradas de que `name` pode ser alias do CLIProxy —
 * `name` = `<palavra>_<ferramenta>`, com a palavra em `^[a-z]+$` (`wagon_run_command`).
 */
export function aliasCandidates(name: string, names: readonly string[]): string[] {
  return names.filter(
    (t) => name.endsWith(`_${t}`) && /^[a-z]+$/.test(name.slice(0, -(t.length + 1))),
  );
}

/** Linha anexada ao resultado de uma chamada por alias: o modelo aprende o nome real. */
export function aliasNote(alias: string, tool: string): string {
  return `\n\n(called as \`${alias}\`; ran \`${tool}\`)`;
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

  /** Sem as ferramentas `names`: cópia quando alguma existe; senão o próprio registry. */
  without(names: readonly string[]): ToolRegistry {
    if (!names.some((n) => this.tools.has(n))) return this;
    return new ToolRegistry([...this.tools.values()].filter((t) => !names.includes(t.name)));
  }

  /**
   * SPEC-0013 Q54.4: o CLIProxy reescreve nomes de ferramenta em aliases (`meadow_read_file`,
   * `mcp__economy_require__…`) para o OAuth do Claude e às vezes não os desfaz na resposta.
   * 2026-10-12: alias com candidato único é executado (decisão do operador). Nome não
   * registrado → a ferramenta real quando `aliasCandidates` dá exatamente uma; senão
   * `undefined` e a chamada segue recusada com a dica. `extra`: nomes que o chamador atende
   * fora do registry (o `complete_task` do loop).
   */
  resolveAlias(name: string, extra: readonly string[] = []): string | undefined {
    if (this.tools.has(name)) return undefined;
    const known = [...new Set([...this.tools.keys(), ...extra])];
    const found = aliasCandidates(name, known);
    return found.length === 1 ? found[0] : undefined;
  }

  /** Nome sem candidato único: recusa, dizendo ao modelo qual nome usar. */
  #aliasHint(name: string): string {
    const real = this.names().find((n) => name.endsWith(`_${n}`));
    if (real) {
      return ` This name looks like a proxy-rewritten alias of \`${real}\`; call the tool by its exact name \`${real}\`.`;
    }
    if (name.startsWith("mcp__")) {
      return " This name looks like a proxy-rewritten alias; call one of the tools above by its exact name.";
    }
    return "";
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
      const real = this.resolveAlias(name);
      if (real !== undefined) return (await this.call(real, args, ctx)) + aliasNote(name, real);
      return `ERROR: unknown tool '${name}'. Available: ${JSON.stringify(this.names())}${this.#aliasHint(name)}`;
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = typeof args === "string" ? JSON.parse(args) : args;
    } catch (e) {
      return `ERROR: arguments are not valid JSON (${String(e)})`;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return `ERROR: invalid arguments for '${name}': expected a JSON object`;
    }
    // valida o mínimo do schema: chaves obrigatórias presentes (equivale ao
    // TypeError de `fn(**args)` no Python quando falta um parâmetro).
    const req = (tool.parameters as { required?: unknown }).required;
    if (Array.isArray(req)) {
      const missing = req.filter((k) => typeof k === "string" && !Object.hasOwn(parsed, k));
      if (missing.length) {
        return `ERROR: invalid arguments for '${name}': missing ${JSON.stringify(missing)}`;
      }
    }
    if (ctx?.signal?.aborted) return `${ABORTED_PREFIX} '${name}' cancelled before running`;
    try {
      const out = String(await tool.fn(parsed, ctx));
      if (ctx?.signal?.aborted && !isAborted(out)) return `${ABORTED_PREFIX} '${name}' cancelled`;
      return out;
    } catch (e) {
      const kind = e instanceof Error ? e.name : "Error";
      return `ERROR: running '${name}' failed: ${kind}: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
}
