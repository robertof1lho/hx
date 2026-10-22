import { afterEach, describe, expect, test } from "bun:test";
import {
  LangfuseExporter,
  hexId,
  summarizeAnthropicTools,
  summarizeOpenAITools,
} from "../../src/shim/observability.ts";

// ---- fetch stub ----

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stubFetch(): { calls: { url: string; init: RequestInit }[] } {
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return Promise.resolve(new Response("{}", { status: 200 }));
  }) as typeof fetch;
  return { calls };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("tool observability summaries", () => {
  test("correlates Anthropic tool_use and tool_result without recording content", () => {
    const summary = summarizeAnthropicTools({
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "toolu_read",
              name: "Read",
              input: { file_path: "secret.txt" },
            },
          ],
        },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "toolu_read", content: "confidential result" },
          ],
        },
      ],
    });

    expect(summary).toEqual({
      messages: 2,
      assistantToolUses: 1,
      toolResults: 1,
      assistantToolUseIds: ["toolu_read"],
      toolResultIds: ["toolu_read"],
      valid: true,
    });
    expect(JSON.stringify(summary)).not.toContain("secret.txt");
    expect(JSON.stringify(summary)).not.toContain("confidential result");
  });

  test("reports invalid/orphaned Anthropic tool histories", () => {
    const summary = summarizeAnthropicTools({
      messages: [
        { role: "user", content: [{ type: "tool_result", tool_use_id: "orphan", content: "x" }] },
      ],
    });

    expect(summary.valid).toBe(false);
    expect(summary.toolResultIds).toEqual(["orphan"]);
  });

  test("summarizes OpenAI calls and results structurally", () => {
    expect(
      summarizeOpenAITools({
        messages: [
          {
            role: "assistant",
            tool_calls: [
              { id: "call_1", function: { name: "Bash", arguments: '{"command":"pwd"}' } },
            ],
          },
          { role: "tool", tool_call_id: "call_1", content: "C:/private" },
        ],
      }),
    ).toEqual({
      messages: 2,
      assistantToolCalls: 1,
      toolMessages: 1,
      toolCallIds: ["call_1"],
      toolResultIds: ["call_1"],
    });
  });
});

describe("hexId", () => {
  test("é determinístico e respeita o comprimento em bytes pedido", () => {
    expect(hexId("abc", 16)).toBe(hexId("abc", 16));
    expect(hexId("abc", 16)).toHaveLength(32);
    expect(hexId("abc", 8)).toHaveLength(16);
    expect(hexId("abc", 16)).toMatch(/^[0-9a-f]{32}$/);
  });

  test("seeds diferentes produzem ids diferentes", () => {
    expect(hexId("trace-a", 16)).not.toBe(hexId("trace-b", 16));
  });
});

describe("LangfuseExporter (OTLP HTTP)", () => {
  test("não envia nada quando desabilitado", async () => {
    const { calls } = stubFetch();
    const exporter = new LangfuseExporter({
      enabled: false,
      host: "https://cloud.langfuse.com",
      publicKey: "pk",
      secretKey: "sk",
    });
    exporter.trace("trace-1", "anthropic-shim", { hx_run_id: "r1" });
    exporter.span("trace-1", "shim.stage", { stage: "stage" });
    await flushMicrotasks();
    expect(calls).toHaveLength(0);
  });

  test("não envia nada quando credenciais faltam mesmo com enabled=true", async () => {
    const { calls } = stubFetch();
    const exporter = new LangfuseExporter({
      enabled: true,
      host: "",
      publicKey: "pk",
      secretKey: "sk",
    });
    exporter.trace("trace-1", "anthropic-shim", {});
    await flushMicrotasks();
    expect(calls).toHaveLength(0);
  });

  test("trace() posta OTLP JSON no endpoint /api/public/otel/v1/traces com headers corretos", async () => {
    const { calls } = stubFetch();
    const exporter = new LangfuseExporter({
      enabled: true,
      host: "https://cloud.langfuse.com/",
      publicKey: "pk-lf-123",
      secretKey: "sk-lf-456",
    });
    exporter.trace("trace-1", "anthropic-shim", { hx_run_id: "r1" });
    await flushMicrotasks();

    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (!call) throw new Error("esperava uma chamada a fetch");
    const { url, init } = call;
    expect(url).toBe("https://cloud.langfuse.com/api/public/otel/v1/traces");
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Basic ${btoa("pk-lf-123:sk-lf-456")}`);
    expect(headers["content-type"]).toBe("application/json");
    expect(headers["x-langfuse-ingestion-version"]).toBe("4");
  });

  test("trace() codifica traceId/spanId como hex (32/16 chars) e inclui langfuse.trace.name + metadata prefixada", async () => {
    const { calls } = stubFetch();
    const exporter = new LangfuseExporter({
      enabled: true,
      host: "https://cloud.langfuse.com",
      publicKey: "pk",
      secretKey: "sk",
    });
    exporter.trace("trace-1", "anthropic-shim", { hx_run_id: "r1", hx_agent: "planner" });
    await flushMicrotasks();

    const body = JSON.parse(String(calls[0]!.init.body)) as {
      resourceSpans: {
        resource: unknown;
        scopeSpans: {
          spans: {
            traceId: string;
            spanId: string;
            parentSpanId?: string;
            name: string;
            attributes: { key: string; value: unknown }[];
          }[];
        }[];
      }[];
    };
    const span = body.resourceSpans[0]!.scopeSpans[0]!.spans[0]!;
    expect(span.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(span.spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(span.parentSpanId).toBeUndefined();
    expect(span.name).toBe("anthropic-shim");

    const attrMap = Object.fromEntries(span.attributes.map((a) => [a.key, a.value]));
    expect(attrMap["langfuse.trace.name"]).toEqual({ stringValue: "anthropic-shim" });
    expect(attrMap["langfuse.observation.metadata.hx_run_id"]).toEqual({ stringValue: "r1" });
    expect(attrMap["langfuse.observation.metadata.hx_agent"]).toEqual({ stringValue: "planner" });
  });

  test("span() aninha sob o spanId raiz criado por trace() para o mesmo traceId lógico", async () => {
    const { calls } = stubFetch();
    const exporter = new LangfuseExporter({
      enabled: true,
      host: "https://cloud.langfuse.com",
      publicKey: "pk",
      secretKey: "sk",
    });
    exporter.trace("trace-1", "anthropic-shim", {});
    exporter.span("trace-1", "shim.request_received", { stage: "request_received" });
    await flushMicrotasks();

    expect(calls).toHaveLength(2);
    const rootSpan = JSON.parse(String(calls[0]!.init.body)).resourceSpans[0].scopeSpans[0]
      .spans[0];
    const childSpan = JSON.parse(String(calls[1]!.init.body)).resourceSpans[0].scopeSpans[0]
      .spans[0];

    expect(childSpan.traceId).toBe(rootSpan.traceId);
    expect(childSpan.parentSpanId).toBe(rootSpan.spanId);
    expect(childSpan.name).toBe("shim.request_received");
  });

  test("span() sem trace() correspondente ainda envia um span válido (sem parentSpanId)", async () => {
    const { calls } = stubFetch();
    const exporter = new LangfuseExporter({
      enabled: true,
      host: "https://cloud.langfuse.com",
      publicKey: "pk",
      secretKey: "sk",
    });
    exporter.span("trace-orfa", "shim.stage", { stage: "stage" });
    await flushMicrotasks();

    expect(calls).toHaveLength(1);
    const span = JSON.parse(String(calls[0]!.init.body)).resourceSpans[0].scopeSpans[0].spans[0];
    expect(span.traceId).toBe(hexId("trace-orfa", 16));
    expect(span.parentSpanId).toBeUndefined();
  });
});
