// ADR-0030: `blockedJudges` diz, antes do run, quais juízes (`avoid_family: implementer`) não têm
// nenhum modelo que a guarda de família aceite — com um modelo só para tudo, o run morria no
// REVIEW. E `endpointName`: as mensagens nomeiam o endpoint configurado, nunca a ferramenta.
import { expect, test } from "bun:test";
import { DEFAULT_LLM_BASE_URL, endpointName, isDefaultProxy } from "../../src/kernel/endpoint.ts";
import { type ChainProfile, blockedJudges, listModels } from "../../src/kernel/preflight.ts";

const judge = (model: string | null): ChainProfile => ({ model, avoidFamily: "implementer" });

test("um modelo só para tudo: juiz sem modelo próprio cai no main e fica bloqueado (prefer e strict)", () => {
  for (const familyGuard of ["prefer", "strict"] as const) {
    const r = blockedJudges({
      profiles: { reviewer: judge(null), reader: { model: null } },
      fallbackModels: {},
      mainModel: "gpt-4.1",
      familyGuard,
    });
    expect(r.map((b) => b.profile)).toEqual(["reviewer"]);
    expect(r[0]?.models).toEqual(["gpt-4.1"]);
  }
  // juiz mapeado para o próprio main: mesma coisa
  const mesmo = blockedJudges({
    profiles: { reviewer: judge("gpt-4.1") },
    fallbackModels: {},
    mainModel: "gpt-4.1",
    familyGuard: "prefer",
  });
  expect(mesmo[0]?.reason).toBe("same_model");
});

test("família do main desconhecida → todo juiz bloqueado (implementer_family_unknown)", () => {
  const r = blockedJudges({
    profiles: { reviewer: judge("gpt-4.1-mini"), oracle: judge("claude-opus-5-5") },
    fallbackModels: {},
    mainModel: "meu-modelo-local",
    familyGuard: "prefer",
  });
  expect(r.map((b) => [b.profile, b.reason])).toEqual([
    ["oracle", "implementer_family_unknown"],
    ["reviewer", "implementer_family_unknown"],
  ]);
  // [model_families] resolve
  const mapeado = blockedJudges({
    profiles: { reviewer: judge("gpt-4.1-mini") },
    fallbackModels: {},
    mainModel: "meu-modelo-local",
    familyGuard: "strict",
    modelFamilies: { "meu-*": "local" },
  });
  expect(mapeado).toEqual([]);
});

test("mesma família: prefer aceita outro modelo (degradado); strict bloqueia", () => {
  const input = {
    profiles: { reviewer: judge("gpt-4.1-mini") },
    fallbackModels: {},
    mainModel: "gpt-4.1",
  };
  expect(blockedJudges({ ...input, familyGuard: "prefer" })).toEqual([]);
  expect(blockedJudges({ ...input, familyGuard: "strict" })).toEqual([
    { profile: "reviewer", models: ["gpt-4.1-mini"], reason: "same_family" },
  ]);
});

test("a cadeia de fallback conta: um candidato permitido em qualquer posição basta", () => {
  const r = blockedJudges({
    profiles: { reviewer: judge("gpt-4.1") },
    fallbackModels: { "gpt-4.1": ["claude-opus-5-5"] },
    mainModel: "gpt-4.1",
    familyGuard: "strict",
  });
  expect(r).toEqual([]);
  // override de [models].reviewer vale como na execução
  const override = blockedJudges({
    profiles: { reviewer: judge("claude-opus-5-5") },
    fallbackModels: {},
    mainModel: "gpt-4.1",
    familyGuard: "strict",
    overrides: { reviewer: "gpt-4.1" },
  });
  expect(override.map((b) => b.profile)).toEqual(["reviewer"]);
});

test("o setup padrão do hx (main Claude, juízes no gpt-5.6-terra) não bloqueia nada", () => {
  expect(
    blockedJudges({
      profiles: { reviewer: judge("gpt-5.6-terra"), "completion-judge": judge("gpt-5.6-terra") },
      fallbackModels: {},
      mainModel: "claude-sonnet-5-5",
      familyGuard: "strict",
    }),
  ).toEqual([]);
});

test("endpoint: o padrão local é reconhecido; o nome nas mensagens é sempre o neutro", () => {
  expect(isDefaultProxy(DEFAULT_LLM_BASE_URL)).toBe(true);
  expect(isDefaultProxy("http://localhost:8317/v1/")).toBe(true);
  expect(isDefaultProxy("https://api.openai.com/v1")).toBe(false);
  expect(isDefaultProxy("http://127.0.0.1:9/v1")).toBe(false);
  expect(isDefaultProxy("não é url")).toBe(false);
  expect(endpointName(DEFAULT_LLM_BASE_URL)).toBe("o endpoint de LLM (http://127.0.0.1:8317/v1)");
  expect(endpointName("https://api.openai.com/v1/")).toBe(
    "o endpoint de LLM (https://api.openai.com/v1)",
  );
});

test("listModels: endpoint inacessível não nomeia a ferramenta do proxy, nem no padrão", async () => {
  const fora = Bun.serve({ port: 0, fetch: () => new Response("") });
  const baseUrl = `http://127.0.0.1:${fora.port}/v1`;
  fora.stop(true);
  const r = await listModels({ baseUrl, apiKey: "k", apiKeyEnv: "OPENAI_API_KEY" });
  expect(r.ok).toBe(false);
  if (r.ok) return;
  expect(r.message).not.toMatch(/cliproxy/i);
  expect(r.message).toContain("[llm].base_url");
});

test("family_guard = model: juiz na família do main passa; só o próprio main (ou desconhecido) bloqueia", () => {
  const base = {
    fallbackModels: {},
    mainModel: "claude-sonnet-5-5",
    familyGuard: "model" as const,
  };
  expect(blockedJudges({ ...base, profiles: { reviewer: judge("claude-opus-5-5") } })).toEqual([]);
  expect(blockedJudges({ ...base, profiles: { reviewer: judge(null) } })).toEqual([
    { profile: "reviewer", models: ["claude-sonnet-5-5"], reason: "same_model" },
  ]);
  // o main na cadeia é pulado; o próximo da cadeia basta
  expect(
    blockedJudges({
      ...base,
      profiles: { reviewer: judge("claude-sonnet-5-5") },
      fallbackModels: { "claude-sonnet-5-5": ["claude-haiku-4-5-20251001"] },
    }),
  ).toEqual([]);
  expect(
    blockedJudges({ ...base, profiles: { reviewer: judge("modelo-estranho") } })[0]?.reason,
  ).toBe("unknown_family");
});
