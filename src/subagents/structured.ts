// SPEC-0013 Q34: saída estruturada de subagente.
// Um perfil com `output_schema` só encerra com `complete_task{summary}` cujo
// `summary` é um JSON conforme o schema. O loop (`kernel/loop.ts`) continua
// dono do `complete_task`; a validação mora aqui, na borda de todo caminho que roda
// um perfil (`delegate`, `spawn_team`, `ctx.agent` dos workflows e `runWorker`), com
// no máximo UM nudge na mesma conversa.
import type { EventLog } from "../kernel/events.ts";
import type { ImageAttachment } from "../kernel/images.ts";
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
      errors.push(`${path}: expected ${types.join("|")}, got ${typeOf(value)}`);
      return errors;
    }
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((e) => Bun.deepEquals(e, value))) {
    errors.push(`${path}: not one of the enum values ${JSON.stringify(schema.enum)}`);
  }
  if (typeOf(value) === "object") {
    const obj = value as Record<string, unknown>;
    const props = (schema.properties ?? {}) as Record<string, JsonSchema>;
    for (const key of Array.isArray(schema.required) ? (schema.required as string[]) : []) {
      if (!(key in obj)) errors.push(`${path}.${key}: required field missing`);
    }
    for (const [key, v] of Object.entries(obj)) {
      const sub = props[key];
      if (sub) errors.push(...validateAgainstSchema(v, sub, `${path}.${key}`));
      else if (schema.additionalProperties === false) {
        errors.push(`${path}.${key}: field not allowed by the schema`);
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
    return { ok: false, error: `the output is not valid JSON (${String(e)})` };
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
      ? "Finish by calling complete_task with `summary` = ONLY a JSON object (plain text, no code fences) "
      : "Reply with ONLY a JSON value ";
  return {
    ...profile,
    requireCompletion: true,
    systemPrompt: `${profile.systemPrompt}\n\n[structured_output] ${how}that conforms to this JSON Schema; the caller parses it and rejects anything else:\n${JSON.stringify(schema)}`,
  };
}

/** Opções repassadas a cada `run` do filho (contexto do projeto, imagens da tarefa). */
export interface StructuredRunOpts {
  extraContext?: string;
  images?: ImageAttachment[];
  /** D1 (auditoria de desfechos): última chamada no limite de exploração; só o `AgentLoop` usa. */
  explorationLastCall?: boolean;
}

/** Runner mínimo; `AgentLoop` o satisfaz (expõe `messages` e aceita `continueFrom`). */
export interface StructuredRunner {
  readonly messages?: Message[];
  run(
    profile: AgentProfile,
    tools: ToolRegistry,
    task: string,
    opts?: StructuredRunOpts & { continueFrom?: Message[] },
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
  opts?: StructuredRunOpts,
): Promise<AgentResult> {
  const schema = profile.outputSchema;
  if (!schema) return runner.run(profile, tools, task, opts);
  const effective = withOutputSchema(profile);
  const first = await runner.run(effective, tools, task, opts);
  if (!first.ok) return first;
  const c1 = checkStructuredOutput(schema, first.output);
  if (c1.ok) return { ...first, output: c1.output };

  log?.emit("structured_nudge", { agent: profile.name, error: c1.error.slice(0, 300) });
  const nudge = `[schema] Your output does not conform to the output_schema: ${c1.error}. Call complete_task again now with summary = only the corrected JSON. This is your last chance: a second invalid output fails this run with output_schema.`;
  const prior = runner.messages;
  const second = prior
    ? await runner.run(effective, tools, task, {
        ...opts,
        continueFrom: [...prior, { role: "user", content: nudge }],
      })
    : await runner.run(
        effective,
        tools,
        `${task}\n\n[previous_output]\n${first.output}\n\n${nudge}`,
        opts,
      );
  const iterations = first.iterations + second.iterations;
  if (!second.ok) return { ...second, iterations };
  const c2 = checkStructuredOutput(schema, second.output);
  if (c2.ok) return { ...second, output: c2.output, iterations };
  log?.emit("structured_invalid", { agent: profile.name, error: c2.error.slice(0, 300) });
  return {
    ok: false,
    output: `ERROR: output still does not conform to the output_schema after 1 nudge: ${c2.error}\n${second.output}`,
    iterations,
    reason: "output_schema",
  };
}
