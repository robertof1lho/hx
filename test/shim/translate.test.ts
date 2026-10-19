import { expect, test } from "bun:test";
import {
  anthropicToOpenAIRequest,
  mapModel,
  normalizeOpenAIEffort,
  normalizedModelDisplayName,
  openAIModelsToAnthropic,
  openAIToAnthropicResponse,
} from "../../src/shim/translate.ts";

test("normaliza nomes Claude e preserva IDs GPT", () => {
  expect(normalizedModelDisplayName("claude-opus-5")).toBe("Opus 5");
  expect(normalizedModelDisplayName("claude-sonnet-5")).toBe("Sonnet 5");
  expect(normalizedModelDisplayName("claude-fable-5-1")).toBe("Fable 5.1");
  expect(normalizedModelDisplayName("claude-opus-4-5-20251101")).toBe("Opus 4.5");
  expect(normalizedModelDisplayName("claude-opus-4-6-thinking")).toBe("Opus 4.6 Thinking");
  expect(normalizedModelDisplayName("gpt-5.6-terra")).toBe("gpt-5.6-terra");
});

test("OpenAI effort is preserved only for compatible providers", () => {
  expect(normalizeOpenAIEffort({ model: "gpt-5", reasoning_effort: "high" })).toMatchObject({
    reasoning_effort: "high",
  });
  expect(normalizeOpenAIEffort({ model: "nvidia-x", reasoning_effort: "high" })).not.toHaveProperty(
    "reasoning_effort",
  );
});

const req = (o: Record<string, unknown>) => anthropicToOpenAIRequest(o, {});

test("mapModel: alias mapeia, resto passa direto", () => {
  const m = { "claude-sonnet-4": "gpt-5.6-terra" };
  expect(mapModel("claude-sonnet-4", m)).toBe("gpt-5.6-terra");
  expect(mapModel("gemini-2.5-flash", m)).toBe("gemini-2.5-flash");
});

test("system string vira mensagem system", () => {
  const out = req({ model: "m", system: "você é útil", messages: [] });
  expect(out.messages[0]).toEqual({ role: "system", content: "você é útil" });
});

test("system array de blocos text é juntado", () => {
  const out = req({
    model: "m",
    system: [
      { type: "text", text: "linha 1" },
      { type: "text", text: "linha 2" },
    ],
    messages: [],
  });
  expect(out.messages[0]).toEqual({ role: "system", content: "linha 1\nlinha 2" });
});

test("system vazio não gera mensagem", () => {
  expect(req({ model: "m", messages: [] }).messages).toEqual([]);
});

test("user string passa direto", () => {
  const out = req({ model: "m", messages: [{ role: "user", content: "oi" }] });
  expect(out.messages[0]).toEqual({ role: "user", content: "oi" });
});

test("assistant com text + tool_use vira content + tool_calls", () => {
  const out = req({
    model: "m",
    messages: [
      {
        role: "assistant",
        content: [
          { type: "text", text: "vou ler" },
          { type: "tool_use", id: "toolu_1", name: "Read", input: { path: "/x" } },
        ],
      },
    ],
  });
  expect(out.messages[0]).toEqual({
    role: "assistant",
    content: "vou ler",
    tool_calls: [
      { id: "toolu_1", type: "function", function: { name: "Read", arguments: '{"path":"/x"}' } },
    ],
  });
});

test("assistant só com tool_use tem content null", () => {
  const out = req({
    model: "m",
    messages: [
      { role: "assistant", content: [{ type: "tool_use", id: "t", name: "X", input: {} }] },
    ],
  });
  expect(out.messages[0]?.content).toBeNull();
  expect(out.messages[0]?.tool_calls).toHaveLength(1);
});

test("blocos thinking do assistant são descartados", () => {
  const out = req({
    model: "m",
    messages: [
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "hmm", signature: "sig" },
          { type: "text", text: "resposta" },
        ],
      },
    ],
  });
  expect(out.messages[0]).toEqual({ role: "assistant", content: "resposta" });
});

test("user com tool_result vira mensagem role:tool", () => {
  const out = req({
    model: "m",
    messages: [
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "arquivo lido" }],
      },
    ],
  });
  expect(out.messages[0]).toEqual({
    role: "tool",
    tool_call_id: "toolu_1",
    content: "arquivo lido",
  });
});

test("tool_result com is_error prefixa o corpo", () => {
  const out = req({
    model: "m",
    messages: [
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "t", content: "não achou", is_error: true }],
      },
    ],
  });
  expect(out.messages[0]?.content).toBe("[erro da ferramenta]\nnão achou");
});

test("tool_result com content array de text é juntado", () => {
  const out = req({
    model: "m",
    messages: [
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "t",
            content: [
              { type: "text", text: "a" },
              { type: "text", text: "b" },
            ],
          },
        ],
      },
    ],
  });
  expect(out.messages[0]?.content).toBe("a\nb");
});

test("user com image vira image_url data URI", () => {
  const out = req({
    model: "m",
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: "o que é isso?" },
          {
            type: "image",
            source: { type: "base64", media_type: "image/png", data: "AAAA" },
          },
        ],
      },
    ],
  });
  expect(out.messages[0]).toEqual({
    role: "user",
    content: [
      { type: "text", text: "o que é isso?" },
      { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
    ],
  });
});

test("tools: input_schema vira function.parameters", () => {
  const out = req({
    model: "m",
    messages: [],
    tools: [
      {
        name: "Read",
        description: "lê um arquivo",
        input_schema: { type: "object", properties: { path: { type: "string" } } },
      },
    ],
  });
  expect(out.tools).toEqual([
    {
      type: "function",
      function: {
        name: "Read",
        description: "lê um arquivo",
        parameters: { type: "object", properties: { path: { type: "string" } } },
      },
    },
  ]);
});

test("tool_choice: auto/any/none/tool", () => {
  expect(req({ model: "m", messages: [], tool_choice: { type: "auto" } }).tool_choice).toBe("auto");
  expect(req({ model: "m", messages: [], tool_choice: { type: "any" } }).tool_choice).toBe(
    "required",
  );
  expect(req({ model: "m", messages: [], tool_choice: { type: "none" } }).tool_choice).toBe("none");
  expect(
    req({ model: "m", messages: [], tool_choice: { type: "tool", name: "Read" } }).tool_choice,
  ).toEqual({ type: "function", function: { name: "Read" } });
});

test("stop_sequences -> stop; stream -> stream_options", () => {
  const out = req({ model: "m", messages: [], stop_sequences: ["STOP"], stream: true });
  expect(out.stop).toEqual(["STOP"]);
  expect(out.stream).toBe(true);
  expect(out.stream_options).toEqual({ include_usage: true });
});

test("metadata.user_id -> user", () => {
  expect(req({ model: "m", messages: [], metadata: { user_id: "u1" } }).user).toBe("u1");
});

test("output_config.effort vira reasoning_effort no OpenAI", () => {
  const out = req({ model: "gpt-5.6-luna", output_config: { effort: "high" }, messages: [] });
  expect(out.reasoning_effort).toBe("high");
  expect(out.thinking_level).toBeUndefined();
});

test("thinking effort legado vira reasoning_effort e xhigh reduz para high no Gemini", () => {
  expect(
    req({ model: "gpt-5.6-luna", thinking: { effort: "xhigh" }, messages: [] }).reasoning_effort,
  ).toBe("xhigh");
  expect(
    req({ model: "gemini-3-flash", output_config: { effort: "xhigh" }, messages: [] })
      .thinking_level,
  ).toBe("high");
});

test("esforço não vaza campo incompatível para providers sem suporte", () => {
  const out = req({ model: "nvidia-nemotron", output_config: { effort: "high" }, messages: [] });
  expect(out.reasoning_effort).toBeUndefined();
  expect(out.thinking_level).toBeUndefined();
});

test("GPT recebe prompt_cache_key estável; outros providers não recebem campo incompatível", () => {
  const base = {
    model: "gpt-5.6-luna",
    system: "fixo",
    messages: [{ role: "user", content: "oi" }],
  };
  const first = anthropicToOpenAIRequest(base, {});
  const second = anthropicToOpenAIRequest(
    { ...base, messages: [{ role: "user", content: "outra" }] },
    {},
  );
  expect(first.prompt_cache_key).toBe(second.prompt_cache_key);
  expect(
    anthropicToOpenAIRequest({ ...base, model: "gemini-3-flash" }, {}).prompt_cache_key,
  ).toBeUndefined();
});

test("resposta não-stream: content string -> bloco text", () => {
  const out = openAIToAnthropicResponse(
    {
      id: "cmpl_1",
      choices: [{ message: { role: "assistant", content: "olá" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 3 },
    },
    "claude-sonnet-4-20250514",
  );
  expect(out.type).toBe("message");
  expect(out.role).toBe("assistant");
  expect(out.model).toBe("claude-sonnet-4-20250514");
  expect(out.content).toEqual([{ type: "text", text: "olá" }]);
  expect(out.stop_reason).toBe("end_turn");
  expect(out.usage).toEqual({ input_tokens: 10, output_tokens: 3 });
  expect(String(out.id).startsWith("msg_")).toBe(true);
});

test("resposta não-stream: id que já vem como msg_ não ganha prefixo dobrado", () => {
  const out = openAIToAnthropicResponse(
    {
      id: "msg_011CenPjpHfJqsLLiNm5xSiK",
      choices: [{ message: { content: "oi" }, finish_reason: "stop" }],
    },
    "m",
  );
  expect(out.id).toBe("msg_011CenPjpHfJqsLLiNm5xSiK");
});

test("resposta não-stream: tool_calls -> blocos tool_use, finish_reason tool_calls -> tool_use", () => {
  const out = openAIToAnthropicResponse(
    {
      id: "cmpl_2",
      choices: [
        {
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: { name: "Read", arguments: '{"path":"/x"}' },
              },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
    },
    "m",
  );
  expect(out.content).toEqual([
    { type: "tool_use", id: "call_1", name: "Read", input: { path: "/x" } },
  ]);
  expect(out.stop_reason).toBe("tool_use");
});

test("resposta não-stream: arguments inválido -> input {}", () => {
  const out = openAIToAnthropicResponse(
    {
      choices: [
        {
          message: {
            tool_calls: [
              { id: "c", type: "function", function: { name: "X", arguments: "{lixo" } },
            ],
          },
          finish_reason: "tool_calls",
        },
      ],
    },
    "m",
  );
  expect((out.content as unknown[])[0]).toMatchObject({ type: "tool_use", input: {} });
});

test("/v1/models: lista OpenAI -> lista Anthropic (sem aliases)", () => {
  const out = openAIModelsToAnthropic({
    object: "list",
    data: [
      { id: "claude-sonnet-4", object: "model", created: 1_700_000_000 },
      { id: "gpt-5.6-terra", object: "model" },
    ],
  });
  expect(out.has_more).toBe(false);
  expect(out.first_id).toBe("claude-sonnet-4");
  expect(out.last_id).toBe("gpt-5.6-terra");
  const models = out.data as Array<Record<string, unknown>>;
  expect(models[0]).toMatchObject({
    type: "model",
    id: "claude-sonnet-4",
    display_name: "Sonnet 4",
  });
  expect(typeof models[0]?.created_at).toBe("string");
});

test("/v1/models: aliases aparecem no topo com display_name 'alias → target'", () => {
  const out = openAIModelsToAnthropic(
    { data: [{ id: "gpt-5.6-luna", object: "model" }] },
    { "gpt-4o": "gpt-5.6-luna" },
  );
  const models = out.data as Array<Record<string, unknown>>;
  // alias fica primeiro
  expect(models[0]).toMatchObject({ id: "gpt-4o", display_name: "gpt-4o → gpt-5.6-luna" });
  // nativo continua presente
  expect(models[1]).toMatchObject({ id: "gpt-5.6-luna", display_name: "gpt-5.6-luna" });
  expect(out.first_id).toBe("gpt-4o");
});

test("/v1/models: alias com mesmo id de nativo não duplica", () => {
  const out = openAIModelsToAnthropic(
    { data: [{ id: "gpt-5.6-luna", object: "model" }] },
    { "gpt-5.6-luna": "gpt-5.6-luna" }, // alias == nativo
  );
  const models = out.data as Array<Record<string, unknown>>;
  // só aparece uma vez (o nativo)
  expect(models.filter((m) => m.id === "gpt-5.6-luna")).toHaveLength(1);
});

test("/v1/models: IDs nativos repetidos aparecem uma única vez", () => {
  const out = openAIModelsToAnthropic({
    data: [{ id: "claude-opus-5" }, { id: "claude-opus-5" }, { id: "gpt-5.6-terra" }],
  });
  const models = out.data as Array<Record<string, unknown>>;
  expect(models.filter((model) => model.id === "claude-opus-5")).toHaveLength(1);
  expect(models[0]).toMatchObject({ id: "claude-opus-5", display_name: "Opus 5" });
});

test("/v1/models: gateway alias torna GPT/Gemini selecionáveis no Claude Code", () => {
  const out = openAIModelsToAnthropic(
    { data: [{ id: "gpt-5.5" }, { id: "gemini-2.5-pro" }, { id: "claude-sonnet-4-6" }] },
    {},
    true,
  );
  const models = out.data as Array<Record<string, unknown>>;
  expect(models[0]).toMatchObject({ id: "claude-gateway-gpt-5.5", display_name: "gpt-5.5" });
  expect(models[1]).toMatchObject({
    id: "claude-gateway-gemini-2.5-pro",
    display_name: "gemini-2.5-pro",
  });
  expect(models.some((model) => model.id === "claude-gateway-claude-sonnet-4-6")).toBe(false);
  expect(mapModel("claude-gateway-gpt-5.5", {})).toBe("gpt-5.5");
});
