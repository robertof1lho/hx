import { expect, test } from "bun:test";
import {
  AdaptiveTokenCounter,
  ExactTokenCounter,
  providerFamily,
} from "../../src/shim/tokenizer.ts";

test("identifica famílias inclusive aliases do gateway", () => {
  expect(providerFamily("claude-gateway-gpt-5.6-luna")).toBe("openai");
  expect(providerFamily("claude-gateway-nvidia-deepseek-ai/x")).toBe("nvidia");
  expect(providerFamily("openrouter-meta-llama/llama")).toBe("openrouter");
  expect(providerFamily("openrouter/free")).toBe("openrouter");
  expect(providerFamily("gemini-3-flash")).toBe("gemini");
});

test("calibra estimativa com usage real do modelo", () => {
  const counter = new AdaptiveTokenCounter();
  const input = { text: "x".repeat(400) };
  const before = counter.estimate(input, "gpt-test");
  counter.calibrate("gpt-test", input, 200);
  expect(counter.estimate(input, "gpt-test")).toBeGreaterThan(before);
  expect(counter.ratio("gpt-test")).toBeLessThan(3);
});

test("contador exato usa o endpoint do provider e resolve alias", async () => {
  let received: Record<string, unknown> = {};
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      received = (await request.json()) as Record<string, unknown>;
      return Response.json({ input_tokens: 37 });
    },
  });
  try {
    const counter = new ExactTokenCounter({
      upstreamBaseUrl: `http://127.0.0.1:${server.port}`,
      upstreamKey: "test",
      modelMap: { friendly: "gpt-real" },
    });
    expect(
      await counter.count(
        {
          system: "instruções",
          messages: [{ role: "user", content: "oi" }],
          tools: [{ name: "read" }],
        },
        "friendly",
      ),
    ).toBe(37);
    expect(received.model).toBe("gpt-real");
    expect(received.system).toBe("instruções");
    expect(received.tools).toEqual([{ name: "read" }]);
  } finally {
    server.stop(true);
  }
});
