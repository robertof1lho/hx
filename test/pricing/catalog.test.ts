// ADR-0048: normalização do catálogo do LiteLLM e casamento id do proxy → chave (P1).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { matchModel, normalizeLitellm, priceOf } from "../../src/pricing/catalog.ts";

// Recorte do JSON real (2026-10-21): sem `gpt-5.6-terra` nem `gpt-oss-120b` puros, como medido
// no catálogo em uso pelo proxy.
const RAW = JSON.parse(readFileSync(join(import.meta.dir, "litellm-fixture.json"), "utf8"));
const MODELS = normalizeLitellm(RAW);

describe("normalizeLitellm", () => {
  test("converte USD/token em USD/1M tokens, sem ruído de ponto flutuante", () => {
    expect(MODELS["claude-sonnet-5-5"]).toEqual({
      input: 2,
      output: 10,
      cachedInput: 0.1,
      cacheCreationInput: 2.5,
      contextWindow: 1_000_000,
      provider: "anthropic",
    });
    expect(priceOf(MODELS["claude-sonnet-5-5"] ?? { input: 0, output: 0 })).toEqual({
      input: 2,
      output: 10,
      cachedInput: 0.1,
      cacheCreationInput: 2.5,
    });
  });

  test("descarta sample_spec, entradas sem preço numérico e formatos inesperados", () => {
    expect(MODELS.sample_spec).toBeUndefined();
    expect(MODELS["chatgpt/gpt-5.6-terra"]).toBeUndefined();
    expect(normalizeLitellm(null)).toEqual({});
    expect(normalizeLitellm([1, 2])).toEqual({});
    expect(normalizeLitellm({ x: { input_cost_per_token: "1" } })).toEqual({});
  });
});

describe("matchModel (P1)", () => {
  const cases: [id: string, key: string | null][] = [
    ["claude-sonnet-5-5", "claude-sonnet-5-5"],
    ["claude-haiku-4-5-20251001", "claude-haiku-4-5-20251001"],
    // só sob provedor: azure/ vence github_copilot/ e a regional azure/us/
    ["gpt-5.6-terra", "azure/gpt-5.6-terra"],
    // sufixo de esforço tirado; sem azure/, a chave de menos segmentos e depois a alfabética
    ["gpt-oss-120b-medium", "azure_ai/gpt-oss-120b"],
    // primeira parte (gemini/) com -preview, antes de vertex_ai/
    ["gemini-3-flash", "gemini/gemini-3-flash-preview"],
    // esforço + -preview + primeira parte
    ["gemini-3.1-pro-low", "gemini/gemini-3.1-pro-preview"],
    // claude-opus-5-5 só existe como chave bedrock com ponto ("anthropic.claude-…"), não "/<id>"
    ["claude-opus-5-5", null],
    ["gemini-pro-agent", null],
    ["", null],
  ];
  test.each(cases)("%s → %s", (id, key) => {
    expect(matchModel(id, MODELS)).toBe(key);
  });

  test("alias explícito vence tudo; alias para chave inexistente = null", () => {
    const aliases = {
      "claude-sonnet-5-5": "anthropic.claude-opus-5-5",
      "gpt-oss-120b-medium": "cerebras/gpt-oss-120b",
      fantasma: "nao/existe",
    };
    expect(matchModel("claude-sonnet-5-5", MODELS, aliases)).toBe("anthropic.claude-opus-5-5");
    expect(matchModel("gpt-oss-120b-medium", MODELS, aliases)).toBe("cerebras/gpt-oss-120b");
    expect(matchModel("fantasma", MODELS, aliases)).toBeNull();
  });

  test("chave de primeira parte exige o provedor do fabricante", () => {
    const models = { "gemini/x": { input: 1, output: 2, provider: "openrouter" } };
    // sem provedor de primeira parte o prefixo conhecido não conta como primeira parte, mas a
    // regra final (qualquer `<provedor>/<id>`) ainda casa
    expect(matchModel("x", models)).toBe("gemini/x");
    expect(
      matchModel("x", {
        "vertex_ai/x": { input: 1, output: 2, provider: "vertex_ai" },
        "a/x": { input: 0, output: 0 },
      }),
    ).toBe("vertex_ai/x");
  });
});
