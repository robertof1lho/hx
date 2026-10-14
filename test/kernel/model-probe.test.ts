// `hx doctor` sonda cada modelo em uso com uma chamada mínima e diz qual está utilizável agora:
// ok, sem cota (429 de cota/cooldown, com a hora em que volta), não servido (model_not_found) ou
// erro. As respostas do proxy falso copiam as do CLIProxy de 2026-10-08.
import { afterAll, expect, test } from "bun:test";
import {
  type ModelProbe,
  chainAdvice,
  formatReset,
  parseResetTime,
  probeModels,
} from "../../src/kernel/model-probe.ts";

const KEY = "k";
const bodies: Record<string, unknown>[] = [];
const proxy = Bun.serve({
  port: 0,
  async fetch(req) {
    const body = (await req.json()) as { model: string };
    bodies.push(body);
    if (req.headers.get("authorization") !== `Bearer ${KEY}`) {
      return Response.json({ error: "Invalid API key" }, { status: 401 });
    }
    switch (body.model) {
      case "bom":
        return Response.json({ choices: [{ message: { content: "o" } }] });
      case "esgotado":
        return Response.json(
          {
            error: {
              code: "model_cooldown",
              last_upstream_error: "usage_limit_reached: The usage limit has been reached",
              message: "All credentials for model esgotado are cooling down via provider codex",
              model: "esgotado",
              provider: "codex",
              reset_seconds: 3600,
              reset_time: "1h0m0s",
            },
          },
          { status: 429 },
        );
      case "sumido":
        return Response.json(
          {
            error: {
              message: "unknown provider for model sumido",
              type: "invalid_request_error",
              code: "model_not_found",
            },
          },
          { status: 400 },
        );
      case "gemini-esgotado":
        // CLIProxy 2026-10-09: o erro do Gemini vem aninhado em texto, sem reset_seconds
        return Response.json(
          {
            error: {
              code: "model_cooldown",
              last_upstream_error: JSON.stringify({
                error: {
                  code: 429,
                  message: "Individual quota reached. Resets in 157h36m43s.",
                  status: "RESOURCE_EXHAUSTED",
                },
              }),
              model: "gemini-esgotado",
            },
          },
          { status: 429 },
        );
      case "lento":
        await Bun.sleep(500);
        return Response.json({ choices: [{ message: { content: "o" } }] });
      default:
        return Response.json({ error: { message: "boom" } }, { status: 500 });
    }
  },
});
afterAll(() => proxy.stop(true));
const BASE = `http://127.0.0.1:${proxy.port}/v1`;
const NOW = Date.parse("2026-10-08T12:00:00Z");

test("C3: classifica ok / sem cota / não servido / erro, em paralelo e sem repetir modelo", async () => {
  const t0 = performance.now();
  const r = await probeModels({ baseUrl: BASE, apiKey: KEY, timeoutMs: 200, now: () => NOW }, [
    "bom",
    "esgotado",
    "sumido",
    "quebrado",
    "lento",
    "bom",
  ]);
  expect(performance.now() - t0).toBeLessThan(450); // paralelo: o lento só estoura o timeout
  expect(r.map((p) => [p.model, p.status])).toEqual([
    ["bom", "ok"],
    ["esgotado", "sem cota"],
    ["sumido", "não servido"],
    ["quebrado", "erro"],
    ["lento", "erro"],
  ]);
  const esgotado = r[1];
  expect(esgotado?.resetAt).toBe(NOW + 3_600_000);
  expect(esgotado?.detail).toContain("usage_limit_reached");
  expect(r[3]?.detail).toContain("HTTP 500");
  expect(r[4]?.detail).toContain("sem resposta em 0,2 s");
  // a chamada é mínima: poucos tokens de saída, sem streaming
  const enviado = bodies.find((b) => b.model === "bom");
  expect(enviado?.max_tokens).toBeLessThanOrEqual(5);
  expect(enviado?.stream).toBe(false);
});

test("C3: chave recusada é erro com a dica, nunca 'ok'", async () => {
  const [p] = await probeModels({ baseUrl: BASE, apiKey: "errada" }, ["bom"]);
  expect(p?.status).toBe("erro");
  expect(p?.detail).toContain("HTTP 401");
});

test("reset_time do CLIProxy vira segundos; formatReset dá data e hora locais", () => {
  expect(parseResetTime("543h31m27s")).toBe(543 * 3600 + 31 * 60 + 27);
  expect(parseResetTime("12m")).toBe(720);
  expect(parseResetTime("amanhã")).toBeNull();
  expect(formatReset(NOW)).toMatch(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);
});

test("chainAdvice: primário inutilizável diz qual reserva responde, ou que não há nenhuma", () => {
  const terra: ModelProbe = { model: "terra", status: "sem cota", detail: "", resetAt: NOW };
  const gpt: ModelProbe = { model: "gpt", status: "sem cota", detail: "" };
  const outros: ModelProbe[] = ["gemini", "claude", "sonnet"].map((model) => ({
    model,
    status: "ok",
    detail: "",
  }));
  const probes = new Map<string, ModelProbe>([terra, gpt, ...outros].map((p) => [p.model, p]));
  const advice = chainAdvice(
    [
      { owner: "perfil reviewer", models: ["terra", "claude", "gemini"], guarded: true },
      { owner: "perfil oracle", models: ["terra", "claude", "gemini"], guarded: true },
      { owner: "[models].main", models: ["gpt"] },
      { owner: "perfil planner", models: ["sonnet"] },
    ],
    probes,
    (m) => m !== "claude", // a guarda de família recusa o claude para os juízes
  );
  expect(advice).toEqual([
    {
      model: "terra",
      owners: ["perfil reviewer", "perfil oracle"],
      probe: terra,
      fallback: "gemini",
    },
    { model: "gpt", owners: ["[models].main"], probe: gpt, fallback: null },
  ]);
});

test("chainAdvice: model — a reserva segue a cadeia e sai marcada se for da família do main", () => {
  const down = (model: string): ModelProbe => ({ model, status: "sem cota", detail: "" });
  const up = (model: string): ModelProbe => ({ model, status: "ok", detail: "" });
  const probes = new Map<string, ModelProbe>(
    [down("opus"), up("sonnet"), up("opus-5"), up("terra")].map((p) => [p.model, p]),
  );
  const advice = chainAdvice(
    [{ owner: "perfil reviewer", models: ["opus", "sonnet", "opus-5", "terra"], guarded: true }],
    probes,
    (m) => m !== "sonnet", // o main
    undefined,
    (m) => m !== "terra", // família do main
  );
  expect(advice).toEqual([
    {
      model: "opus",
      owners: ["perfil reviewer"],
      probe: down("opus"),
      fallback: "opus-5",
      degraded: true,
    },
  ]);
});

test("sonda: RESOURCE_EXHAUSTED aninhado é sem cota, com a volta pelo 'Resets in' (mesma regra do LLMClient)", async () => {
  const [p] = await probeModels(
    { baseUrl: `http://127.0.0.1:${proxy.port}/v1`, apiKey: KEY, now: () => NOW },
    ["gemini-esgotado"],
  );
  expect(p?.status).toBe("sem cota");
  expect(p?.resetAt).toBe(NOW + (157 * 3600 + 36 * 60 + 43) * 1000);
});

test("chainAdvice: prefer — sem outra família ok, a reserva degradada (outro modelo) sai marcada", () => {
  const down = (model: string): ModelProbe => ({ model, status: "sem cota", detail: "" });
  const up = (model: string): ModelProbe => ({ model, status: "ok", detail: "" });
  const probes = new Map<string, ModelProbe>(
    [down("terra"), down("gemini"), up("opus"), up("sonnet")].map((p) => [p.model, p]),
  );
  const chains = [
    { owner: "perfil reviewer", models: ["terra", "gemini", "sonnet", "opus"], guarded: true },
  ];
  const otherFamily = (m: string) => m === "terra" || m === "gemini";
  // strict: nenhuma reserva
  expect(chainAdvice(chains, probes, otherFamily)[0]?.fallback).toBeNull();
  // prefer: o sonnet (modelo do main) nunca; o opus, marcado como degradado
  const advice = chainAdvice(chains, probes, otherFamily, (m) => m !== "sonnet");
  expect(advice[0]).toMatchObject({ fallback: "opus", degraded: true });
});
