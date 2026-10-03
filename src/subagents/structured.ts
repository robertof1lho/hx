// SPEC-0013 Q34: saída estruturada de subagente.
// Um perfil com `output_schema` só encerra com `complete_task{summary}` cujo
// `summary` é um JSON conforme o schema. O loop (`kernel/loop.ts`) continua
// dono do `complete_task`; a validação mora aqui, na borda do `delegate` /
// `spawn_team`, com no máximo UM nudge na mesma conversa.
import type { EventLog } from "../kernel/events.ts";
import type { Message } from "../kernel/llm.ts";
import type { AgentResult } from "../kernel/loop.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import type { AgentProfile } from "./profiles.ts";

export type JsonSchema = Record<string, unknown>;

function typeOf(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  return typeof v;
}

function matchesType(v: unknown, t: string): boolean {
  if (t === "integer") return typeof v === "number" && Number.isInteger(v);
  return typeOf(v) === t;
}

/**
 * Validador do subconjunto de JSON Schema que um perfil de agente usa: `type`
 * (string ou lista), `enum`, `properties`, `required`, `additionalProperties:false`
 * e `items`. Palavras-chave desconhecidas são ignoradas. Devolve uma lista de
 * violações com o caminho (`$.campo[0]`); vazia = conforme.
 */
export function validateAgainstSchema(value: unknown, schema: JsonSchema, path = "$"): string[] {
  const errors: string[] = [];
  const type = schema.type;
  if (type !== undefined) {
    const types = Array.isArray(type) ? (type as string[]) : [String(type)];
    if (!types.some((t) => matchesType(value, t))) {
      errors.push(`${path}: esperado ${types.join("|")}, veio ${typeOf(value)}`);
      return errors;
    }
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((e) => Bun.deepEquals(e, value))) {
    errors.push(`${path}: fora do enum ${JSON.stringify(schema.enum)}`);
  }
  if (typeOf(value) === "object") {
    const obj = value as Record<string, unknown>;
    const props = (schema.properties ?? {}) as Record<string, JsonSchema>;
    for (const key of Array.isArray(schema.required) ? (schema.required as string[]) : []) {
      if (!(key in obj)) errors.push(`${path}.${key}: campo obrigatório ausente`);
    }
    for (const [key, v] of Object.entries(obj)) {
      const sub = props[key];
      if (sub) errors.push(...validateAgainstSchema(v, sub, `${path}.${key}`));
      else if (schema.additionalProperties === false) {
        errors.push(`${path}.${key}: campo não previsto no schema`);
      }
    }
  }
  if (Array.isArray(value) && schema.items && typeof schema.items === "object") {
    for (const [i, v] of value.entries()) {
      errors.push(...validateAgainstSchema(v, schema.items as JsonSchema, `${path}[${i}]`));
    }
  }
  return errors;
}

function stripFence(text: string): string {
  const m = /^```[a-zA-Z]*\s*\n([\s\S]*?)\n```$/.exec(text.trim());
  return m?.[1] !== undefined ? m[1] : text.trim();
}

export type StructuredCheck = { ok: true; output: string } | { ok: false; error: string };

/** Valida a saída textual do agente: JSON (cerca ``` tolerada) conforme o schema. */
export function checkStructuredOutput(schema: JsonSchema, text: string): StructuredCheck {
  let value: unknown;
  try {
    value = JSON.parse(stripFence(text));
  } catch (e) {
    return { ok: false, error: `a saída não é JSON válido (${String(e)})` };
  }
  const errors = validateAgainstSchema(value, schema);
  if (errors.length) return { ok: false, error: errors.join("; ") };
  return { ok: true, output: JSON.stringify(value) };
}

/** Perfil efetivo: exige `complete_task` e diz ao modelo qual JSON entregar. */
export function withOutputSchema(profile: AgentProfile): AgentProfile {
  const schema = profile.outputSchema;
  if (!schema) return profile;
  const how =
    profile.runtime === "model"
      ? "Termine chamando complete_task com `summary` = SOMENTE um objeto JSON (texto, sem cercas) "
      : "Responda SOMENTE com um JSON ";
  return {
    ...profile,
    requireCompletion: true,
    systemPrompt: `${profile.systemPrompt}\n\n[saída estruturada] ${how}conforme este JSON Schema:\n${JSON.stringify(schema)}`,
  };
}

/** Runner mínimo; `AgentLoop` o satisfaz (expõe `messages` e aceita `continueFrom`). */
export interface StructuredRunner {
  readonly messages?: Message[];
  run(
    profile: AgentProfile,
    tools: ToolRegistry,
    task: string,
    opts?: { extraContext?: string; continueFrom?: Message[] },
  ): Promise<AgentResult>;
}

/**
 * Roda o filho; se o perfil tem `outputSchema`, valida a saída. Violação gera
 * no máximo 1 nudge (mesma conversa quando o runner a expõe, senão uma nova
 * rodada com o erro na tarefa); se ainda violar, falha explícita
 * (`reason: "output_schema"`). Perfil sem schema passa direto.
 */
export async function runStructured(
  runner: StructuredRunner,
  profile: AgentProfile,
  tools: ToolRegistry,
  task: string,
  log?: EventLog,
): Promise<AgentResult> {
  const schema = profile.outputSchema;
  if (!schema) return runner.run(profile, tools, task);
  const effective = withOutputSchema(profile);
  const first = await runner.run(effective, tools, task);
  if (!first.ok) return first;
  const c1 = checkStructuredOutput(schema, first.output);
  if (c1.ok) return { ...first, output: c1.output };

  log?.emit("structured_nudge", { agent: profile.name, error: c1.error.slice(0, 300) });
  const nudge = `[schema] Sua saída não obedece ao output_schema: ${c1.error}. Chame complete_task novamente com summary = apenas o JSON corrigido.`;
  const prior = runner.messages;
  const second = prior
    ? await runner.run(effective, tools, task, {
        continueFrom: [...prior, { role: "user", content: nudge }],
      })
    : await runner.run(
        effective,
        tools,
        `${task}\n\n[saída anterior]\n${first.output}\n\n${nudge}`,
      );
  const iterations = first.iterations + second.iterations;
  if (!second.ok) return { ...second, iterations };
  const c2 = checkStructuredOutput(schema, second.output);
  if (c2.ok) return { ...second, output: c2.output, iterations };
  log?.emit("structured_invalid", { agent: profile.name, error: c2.error.slice(0, 300) });
  return {
    ok: false,
    output: `ERRO: saída não obedece ao output_schema após 1 nudge: ${c2.error}\n${second.output}`,
    iterations,
    reason: "output_schema",
  };
}
