import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import { join } from "node:path";
import { createReceiver, MAX_BODY } from "../src/otel/receiver.ts";
import { modelUsage, readOtel } from "../src/otel/store.ts";

const S = (key: string, v: string) => ({ key, value: { stringValue: v } });

function dp(model: string, type: string | null, value: number, over: { qs?: string; start?: string; extra?: unknown[] } = {}) {
  return {
    attributes: [
      S("session.id", "sess-1"),
      S("model", model),
      ...(type ? [S("type", type)] : []),
      S("query_source", over.qs ?? "main"),
      S("effort", "high"),
      S("user.email", "voce@example.com"),
      S("prompt", "segredo que nunca pode ir ao disco"),
      ...(over.extra ?? []),
    ],
    startTimeUnixNano: over.start ?? "1760000000000000000",
    timeUnixNano: "1760000060000000000",
    ...(type ? { asInt: String(value) } : { asDouble: value }),
  };
}

function metrics(temporality: number | string, tokens: unknown[], cost: unknown[]) {
  return {
    resourceMetrics: [
      {
        resource: { attributes: [S("service.name", "claude-code")] },
        scopeMetrics: [
          {
            scope: { name: "com.anthropic.claude_code" },
            metrics: [
              { name: "claude_code.token.usage", unit: "tokens", sum: { aggregationTemporality: temporality, isMonotonic: true, dataPoints: tokens } },
              { name: "claude_code.cost.usage", unit: "USD", sum: { aggregationTemporality: temporality, isMonotonic: true, dataPoints: cost } },
              { name: "claude_code.other", sum: { dataPoints: [dp("x", null, 9)] } },
            ],
          },
        ],
      },
    ],
  };
}

const apiRequest = (model: string, over: Record<string, unknown> = {}) => ({
  resourceLogs: [
    {
      resource: { attributes: [] },
      scopeLogs: [
        {
          logRecords: [
            {
              timeUnixNano: "1760000000000000000",
              body: { stringValue: "claude_code.api_request" },
              attributes: [
                S("event.name", "api_request"),
                S("session.id", "sess-1"),
                S("model", model),
                S("query_source", "repl_main_thread"),
                { key: "cost_usd", value: { doubleValue: 0.25 } },
                { key: "input_tokens", value: { intValue: "100" } },
                { key: "output_tokens", value: { intValue: "10" } },
                { key: "cache_read_tokens", value: { intValue: "400" } },
                { key: "cache_creation_tokens", value: { intValue: "50" } },
                S("prompt", "texto livre"),
                ...((over.attrs as unknown[]) ?? []),
              ],
            },
          ],
        },
      ],
    },
  ],
});

function setup() {
  const home = mkdtempSync(join(tmpdir(), "obs-otel-"));
  const handle = createReceiver({ home, now: () => new Date("2026-10-09T12:00:00Z") });
  const post = (path: string, body: unknown, opts: { peer?: string | null; headers?: Record<string, string>; raw?: BodyInit; method?: string } = {}) =>
    handle(
      new Request(`http://127.0.0.1:4318${path}`, {
        method: opts.method ?? "POST",
        headers: { "content-type": "application/json", ...(opts.headers ?? {}) },
        body: opts.raw ?? JSON.stringify(body),
      }),
      opts.peer === undefined ? "127.0.0.1" : opts.peer,
    );
  return { home, post };
}

describe("receptor OTLP", () => {
  test("delta: soma tokens e custo por modelo, com a divisão por query_source", async () => {
    const { home, post } = setup();
    const body = (n: number) =>
      metrics(
        1,
        [dp("claude-opus-4-1", "input", 100 * n), dp("claude-opus-4-1", "output", 10 * n), dp("claude-opus-4-1", "cacheRead", 900 * n), dp("claude-haiku-4-5", "input", 5, { qs: "subagent" })],
        [dp("claude-opus-4-1", null, 0.5 * n), dp("claude-haiku-4-5", null, 0.01, { qs: "subagent" })],
      );
    const r1 = await post("/v1/metrics", body(1));
    expect(r1.status).toBe(200);
    expect(await r1.json()).toEqual({});
    await post("/v1/metrics", body(2));
    const f = readOtel(home, "sess-1");
    const m = modelUsage(f);
    const opus = m?.find((x) => x.modelo === "claude-opus-4-1");
    expect(opus).toMatchObject({ entrada: 300, saida: 30, cacheLeitura: 2700 });
    expect(opus?.usd).toBeCloseTo(1.5, 9);
    expect(opus?.cacheHitRate).toBeCloseTo(2700 / 3000, 9);
    const haiku = m?.find((x) => x.modelo === "claude-haiku-4-5");
    expect(haiku?.porOrigem.subagent.tokens).toBe(10);
    expect(haiku?.porOrigem.main.tokens).toBe(0);
  });

  test("cumulativo: só o que passou do último valor; reinício da série soma de novo", async () => {
    const { home, post } = setup();
    const send = (v: number, start: string) =>
      post("/v1/metrics", metrics(2, [dp("claude-opus-4-1", "input", v, { start })], [dp("claude-opus-4-1", null, v / 100, { start })]));
    await send(100, "1");
    await send(100, "1"); // reenvio idêntico: nada novo
    await send(250, "1");
    const a = modelUsage(readOtel(home, "sess-1"))?.[0];
    expect(a?.entrada).toBe(250);
    expect(a?.usd).toBeCloseTo(2.5, 9);
    await send(40, "2"); // o processo reiniciou: série nova
    expect(modelUsage(readOtel(home, "sess-1"))?.[0]?.entrada).toBe(290);
    await send(10, "2"); // valor menor na mesma série = reinício
    expect(modelUsage(readOtel(home, "sess-1"))?.[0]?.entrada).toBe(300);
  });

  test("temporalidade como nome do enum também vale", async () => {
    const { home, post } = setup();
    await post("/v1/metrics", metrics("AGGREGATION_TEMPORALITY_DELTA", [dp("m", "input", 7)], []));
    await post("/v1/metrics", metrics("AGGREGATION_TEMPORALITY_DELTA", [dp("m", "input", 7)], []));
    expect(modelUsage(readOtel(home, "sess-1"))?.[0]?.entrada).toBe(14);
  });

  test("api_request: grava como reserva e só usa quando não há métricas", async () => {
    const { home, post } = setup();
    expect((await post("/v1/logs", apiRequest("claude-opus-4-1"))).status).toBe(200);
    await post("/v1/logs", apiRequest("claude-opus-4-1"));
    let m = modelUsage(readOtel(home, "sess-1"));
    expect(m?.[0]).toMatchObject({ modelo: "claude-opus-4-1", entrada: 200, saida: 20, cacheLeitura: 800, cacheCriacao: 100, requests: 2 });
    expect(m?.[0]?.usd).toBeCloseTo(0.5, 9);
    expect(m?.[0]?.porOrigem.main.tokens).toBe(1120);
    // chegam as métricas: elas passam a valer (sem somar duas vezes)
    await post("/v1/metrics", metrics(1, [dp("claude-opus-4-1", "input", 1)], [dp("claude-opus-4-1", null, 0.1)]));
    m = modelUsage(readOtel(home, "sess-1"));
    expect(m?.[0]?.entrada).toBe(1);
    expect(m?.[0]?.requests).toBeNull();
  });

  test("guarda só a lista de permissão: nenhum atributo livre vai ao disco", async () => {
    const { home, post } = setup();
    await post("/v1/metrics", metrics(1, [dp("claude-opus-4-1", "input", 1)], [dp("claude-opus-4-1", null, 0.1)]));
    await post("/v1/logs", apiRequest("claude-opus-4-1"));
    const files = readdirSync(join(home, "cc-otel"));
    expect(files).toEqual(["sess-1.json"]);
    const text = readFileSync(join(home, "cc-otel", "sess-1.json"), "utf8");
    expect(text).not.toContain("segredo");
    expect(text).not.toContain("example.com");
    expect(text).not.toContain("texto livre");
  });

  test("recusa quem não é do próprio computador, corpo grande, tipo e rota errados", async () => {
    const { home, post } = setup();
    const ok = metrics(1, [dp("m", "input", 1)], []);
    expect((await post("/v1/metrics", ok, { peer: "192.168.0.7" })).status).toBe(403);
    expect((await post("/v1/metrics", ok, { peer: null })).status).toBe(403);
    expect((await post("/v1/metrics", ok, { peer: "::1" })).status).toBe(200);
    expect(existsSync(join(home, "cc-otel", "sess-1.json"))).toBe(true);
    expect((await post("/v1/traces", ok)).status).toBe(404);
    expect((await post("/v1/metrics", ok, { method: "GET", raw: undefined as unknown as BodyInit })).status).toBe(405);
    expect((await post("/v1/metrics", ok, { headers: { "content-type": "application/x-protobuf" } })).status).toBe(415);
    expect((await post("/v1/metrics", null, { raw: "{não é json" })).status).toBe(400);
    expect((await post("/v1/metrics", null, { raw: "x".repeat(MAX_BODY + 1) })).status).toBe(413);
    expect((await post("/v1/metrics", null, { raw: "{}", headers: { "content-length": String(MAX_BODY + 1) } })).status).toBe(413);
  });

  test("aceita gzip dentro do teto e recusa a bomba", async () => {
    const { home, post } = setup();
    const gz = gzipSync(JSON.stringify(metrics(1, [dp("m", "input", 3)], [])));
    expect((await post("/v1/metrics", null, { raw: gz, headers: { "content-encoding": "gzip" } })).status).toBe(200);
    expect(modelUsage(readOtel(home, "sess-1"))?.[0]?.entrada).toBe(3);
    const bomb = gzipSync("a".repeat(MAX_BODY * 3));
    expect((await post("/v1/metrics", null, { raw: bomb, headers: { "content-encoding": "gzip" } })).status).toBe(413);
  });

  test("ignora id de sessão inválido, modelo estranho, tipo desconhecido e limita as linhas", async () => {
    const { home, post } = setup();
    const bad = { attributes: [S("session.id", "../../etc"), S("model", "m"), S("type", "input")], asInt: "5" };
    const badModel = dp("modelo com espaço e <tags>", "input", 5);
    const badType = dp("m", "weird", 5);
    await post("/v1/metrics", metrics(1, [bad, badModel, badType], []));
    expect(existsSync(join(home, "cc-otel"))).toBe(false);
    const many = Array.from({ length: 260 }, (_, i) => dp(`model-${i}`, "input", 1));
    await post("/v1/metrics", metrics(1, many, []));
    const f = readOtel(home, "sess-1");
    expect(Object.keys(f?.rows ?? {}).length).toBe(200);
  });
});
