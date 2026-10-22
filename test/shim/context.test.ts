import { expect, test } from "bun:test";
import { compactContext, estimateTokens, fitContextToBudget } from "../../src/shim/context.ts";

const policy = {
  maxInputTokens: 100,
  keepRecentTokens: 10,
  microcompactAt: 0.6,
  fullcompactAt: 0.8,
};

test("microcompact substitui tool outputs antigos", () => {
  const messages = [
    { role: "assistant", content: [{ type: "tool_use", id: "1", name: "Read", input: {} }] },
    {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "1", content: "x".repeat(500) }],
    },
    { role: "assistant", content: "resposta" },
  ];
  const out = compactContext(messages, policy);
  expect(out.stats.toolOutputsElided).toBe(1);
  expect(JSON.stringify(out.messages)).toContain("tool output elided");
});

test("fullcompact mantém cauda recente e reduz mensagens", () => {
  const messages = Array.from({ length: 12 }, (_, i) => ({
    role: "user",
    content: `msg-${i} ${"x".repeat(80)}`,
  }));
  const out = compactContext(messages, policy);
  expect(out.stats.compacted).toBe("full");
  expect(out.stats.messagesRemoved).toBeGreaterThan(0);
  expect(estimateTokens(out.messages)).toBeLessThan(estimateTokens(messages));
});

test("orçamento pode incluir system e schemas de tools no contador", () => {
  const messages = [
    { role: "user", content: "pergunta" },
    { role: "assistant", content: "resposta" },
  ];
  const systemAndToolsTokens = 85;
  const out = compactContext(messages, policy, (value) => {
    const messageTokens = Math.ceil(JSON.stringify(value).length / 4);
    return systemAndToolsTokens + messageTokens;
  });
  expect(out.stats.estimatedBefore).toBeGreaterThanOrEqual(100);
  expect(out.stats.compacted).not.toBe("none");
});

for (const model of [
  "claude-sonnet-5",
  "gemini-3-flash",
  "gpt-5.6-luna",
  "claude-gateway-nvidia-deepseek-ai/deepseek-v4-pro-0813",
]) {
  test(`sessão longa é compactada para ${model}`, () => {
    const messages = Array.from({ length: 240 }, (_, index) => ({
      role: index % 2 ? "assistant" : "user",
      content:
        index % 3
          ? `turno ${index} ${"contexto ".repeat(120)}`
          : [{ type: "tool_result", tool_use_id: String(index), content: "log ".repeat(900) }],
    }));
    const out = compactContext(messages, {
      maxInputTokens: 20_000,
      keepRecentTokens: 3_000,
      microcompactAt: 0.6,
      fullcompactAt: 0.8,
    });
    expect(out.stats.compacted).toBe("full");
    expect(out.stats.estimatedAfter).toBeLessThan(out.stats.estimatedBefore);
    expect(JSON.stringify(out.messages)).toContain("turno 239");
  });
}

test("compactação não deixa tool_result sem tool_use anterior", () => {
  const messages = [
    { role: "assistant", content: [{ type: "tool_use", id: "Read-1", name: "Read", input: {} }] },
    {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "Read-1", content: "resultado" }],
    },
    { role: "assistant", content: "continuação" },
  ];
  const out = compactContext(messages, { ...policy, keepRecentTokens: 1 });
  const serialized = JSON.stringify(out.messages);
  expect(serialized).toContain("Read-1");
  expect(
    out.messages.find((message) => JSON.stringify(message).includes("tool_result")),
  ).toBeDefined();
});

test("fitContextToBudget remove o par inteiro ao cortar histórico", () => {
  const messages = [
    { role: "assistant", content: [{ type: "tool_use", id: "Read-2", name: "Read", input: {} }] },
    {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "Read-2", content: "resultado" }],
    },
    { role: "user", content: "pergunta atual" },
  ];
  const out = fitContextToBudget(messages, 20, () => 100);
  expect(JSON.stringify(out.messages)).not.toContain("Read-2");
  expect(JSON.stringify(out.messages)).not.toContain("tool_result");
});

test("fitContextToBudget não re-serializa o histórico inteiro a cada mensagem removida", () => {
  // Sessão longa típica: muitas mensagens, a maioria precisa ser cortada.
  // Um countTokens ingênuo chamado a cada remoção individual (O(n) chamadas,
  // cada uma stringificando o array inteiro) degrada para O(n²). A busca
  // binária deve manter o número de chamadas em O(log n).
  const messages = Array.from({ length: 1000 }, (_, i) => ({
    role: i % 2 ? "assistant" : "user",
    content: `turno ${i} ${"x".repeat(200)}`,
  }));
  let calls = 0;
  const countTokens = (value: unknown) => {
    calls += 1;
    return Math.ceil(JSON.stringify(value).length / 4);
  };
  const out = fitContextToBudget(messages, 500, countTokens);
  expect(out.removed).toBeGreaterThan(900);
  // log2(1000) ≈ 10; margem generosa para não ser frágil.
  expect(calls).toBeLessThan(30);
});

test("tool_result isolado é descartado durante normalização", () => {
  const messages = [
    {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "missing", content: "resultado" }],
    },
    { role: "user", content: "pergunta atual" },
  ];
  const out = compactContext(messages, { ...policy, microcompactAt: 0 });
  expect(JSON.stringify(out.messages)).not.toContain("missing");
});
