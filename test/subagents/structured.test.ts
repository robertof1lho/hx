import { expect, test } from "bun:test";
import { checkStructuredOutput, validateAgainstSchema } from "../../src/subagents/structured.ts";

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
