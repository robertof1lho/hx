import { expect, test } from "bun:test";
import { normalizeOpenAIToolSchemas } from "../../src/shim/schema-normalizer.ts";

test("normaliza o schema Artifact de Claude Code antes do upstream GPT", () => {
  const request = {
    tools: [
      {
        function: {
          parameters: {
            type: "object",
            properties: {
              path: {
                type: "string",
                pattern: '^(?!__.*__$)[^\\\\p{Cc}\\\\p{Cf}\\\\p{Zl}\\\\p{Zp}"\\\\./[\\]]{1,200}$',
              },
            },
          },
        },
      },
    ],
  };

  normalizeOpenAIToolSchemas(request);
  const path = request.tools[0]?.function.parameters.properties as Record<
    string,
    Record<string, unknown>
  >;
  expect(path.path?.pattern).toBe('^(?!__.*__$)[^\\x00-\\x1F\\x7F"\\\\./[\\]]{1,200}$');
});

test("remove pattern com propriedade Unicode sem equivalente seguro", () => {
  const request = {
    tools: [{ function: { parameters: { type: "string", pattern: "\\p{L}+" } } }],
  };
  normalizeOpenAIToolSchemas(request);
  expect(request.tools[0]?.function.parameters.pattern).toBeUndefined();
});
