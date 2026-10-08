import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend, defaultBudget } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { AgentLoop } from "../../src/kernel/loop.ts";
import {
  checkStructuredOutput,
  runStructured,
  validateAgainstSchema,
} from "../../src/subagents/structured.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";

const schema = {
  type: "object",
  properties: {
    name: { type: "string" },
    tags: { type: "array", items: { type: "string" } },
    level: { enum: [1, 2] },
    maybe: { type: ["number", "null"] },
  },
  required: ["name"],
  additionalProperties: false,
};

test("Q34.1: validador aceita valor conforme", () => {
  expect(validateAgainstSchema({ name: "a", tags: ["x"], level: 2, maybe: null }, schema)).toEqual(
    [],
  );
});

test("Q34.1: validador aponta caminho de cada violação", () => {
  const errs = validateAgainstSchema({ tags: [1], level: 3, extra: true }, schema).join("\n");
  expect(errs).toContain("$.name");
  expect(errs).toContain("$.tags[0]");
  expect(errs).toContain("$.level");
  expect(errs).toContain("$.extra");
});

test("Q34.1: integer rejeita fracionário; number aceita", () => {
  expect(validateAgainstSchema(1.5, { type: "integer" })).not.toEqual([]);
  expect(validateAgainstSchema(1.5, { type: "number" })).toEqual([]);
});

test("Q34.1: checkStructuredOutput normaliza JSON e rejeita não-JSON", () => {
  expect(checkStructuredOutput(schema, ' {"name": "a"} ')).toEqual({
    ok: true,
    output: '{"name":"a"}',
  });
  expect(checkStructuredOutput(schema, "texto livre").ok).toBe(false);
});

test("C4: juiz com output_schema que esgota as iterações não vira sucesso, mesmo com JSON válido", async () => {
  const reg = new ToolRegistry();
  reg.add({
    name: "read_file",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => "conteúdo",
  });
  let n = 0;
  const llm = {
    async complete(_m: Message[], tools: unknown): Promise<LLMReply> {
      n += 1;
      return {
        content: tools === null ? '{"name": "parcial"}' : null,
        toolCalls:
          tools === null ? [] : [{ id: `r${n}`, name: "read_file", arguments: `{"n":${n}}` }],
        raw: null,
        usage: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
        provider: null,
      };
    },
  };
  const loop = new AgentLoop(
    llm,
    new EventLog(mkdtempSync(join(tmpdir(), "hx-st-")), { echo: false }),
    new Spend(),
    defaultBudget(),
  );
  const profile = {
    name: "judge",
    description: "d",
    model: null,
    tools: [],
    systemPrompt: "s",
    maxIterations: 2,
    runtime: "model",
    eagerSkills: [],
    finalReport: true,
    outputSchema: schema,
  };
  const r = await runStructured(loop, profile, reg, "julgue");
  expect(r.ok).toBe(false);
  expect(r.reason).toBe("max_iterations");
  expect(r.output).toBe('{"name": "parcial"}');
});
