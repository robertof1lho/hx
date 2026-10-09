// OTel no relatório (ADR-0040 do hx, emenda de 2026-10-09): tokens e custo reais por modelo do
// Claude Code com a fonte rotulada, reserva pela statusline, e a referência do delta (`since`).
import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { MetricSample } from "../src/otel/parse.ts";
import { applyOtel } from "../src/otel/store.ts";
import { type GastosReport, computeGastos, gastosReport, visitaPath, yesterdayStart } from "../src/gastos/report.ts";
import { createServer } from "../src/server.ts";
import { ccFixture, snapshot } from "./cc-fixture.ts";

const NO_GIT = (): null => null;
const NOW = Date.parse("2026-10-08T12:00:00Z");

function sample(
  model: string,
  type: MetricSample["type"],
  value: number,
  qs: MetricSample["querySource"] = "main",
  metric: MetricSample["metric"] = "tokens",
): MetricSample {
  return { sessionId: "sess-1", metric, model, querySource: qs, effort: "high", type, value, temporality: "delta", start: "1" };
}

function withOtel(): { home: string } {
  const f = ccFixture();
  applyOtel(
    f.home,
    [
      sample("claude-opus-4-1", "input", 1000),
      sample("claude-opus-4-1", "output", 500),
      sample("claude-opus-4-1", "cacheRead", 9000),
      sample("claude-opus-4-1", null, 2, "main", "cost"),
      sample("claude-haiku-4-5", "input", 200, "subagent"),
      sample("claude-haiku-4-5", "output", 100, "subagent"),
      sample("claude-haiku-4-5", null, 0.4, "subagent", "cost"),
    ],
    [],
  );
  return { home: f.home };
}

type Json = Record<string, any>;

describe("Gastos com OTel", () => {
  test("a tabela por modelo mostra os modelos reais do CC com tokens, cache e fonte", () => {
    const { home } = withOtel();
    const g = computeGastos({ periodo: "24h", now: NOW, home, projects: [], git: NO_GIT });
    const cc = g.porModelo.filter((m) => m.origem === "cc");
    expect(cc.map((m) => [m.modelo, m.fonte])).toEqual([
      ["claude-opus-4-1", "otel"],
      ["claude-haiku-4-5", "otel"],
    ]);
    const opus = cc[0];
    expect(opus?.usd).toBeCloseTo(2, 9);
    expect(opus?.tokens).toBe(1500);
    expect(opus?.cacheHitRate).toBeCloseTo(9000 / 10000, 9);
    expect(opus?.porOrigem?.main.usd).toBeCloseTo(2, 9);
    expect(cc[1]?.porOrigem?.subagent.tokens).toBe(300);
    expect(g.cc.modelos).toEqual(["claude-haiku-4-5", "claude-opus-4-1"]);
    // o total continua o da statusline (a fonte do custo da sessão)
    expect(g.total.ccUsd).toBe(2.5);
  });

  test("sessão sem OTel cai na statusline, rotulada, sem tokens", () => {
    const f = ccFixture();
    const g = computeGastos({ periodo: "24h", now: NOW, home: f.home, projects: [], git: NO_GIT });
    expect(g.porModelo).toHaveLength(1);
    expect(g.porModelo[0]).toMatchObject({ modelo: "claude-opus-4-1", origem: "cc", fonte: "statusline", tokens: null, cacheHitRate: null, usd: 2.5 });
  });

  test("mistura: uma sessão com OTel e outra sem aparecem cada uma com a sua fonte", () => {
    const { home } = withOtel();
    writeFileSync(join(home, "cc-sessions", "sess-2.json"), JSON.stringify(snapshot("sess-2", 1)));
    const g = computeGastos({ periodo: "24h", now: NOW, home, projects: [], git: NO_GIT });
    expect(g.porModelo.filter((m) => m.origem === "cc").map((m) => `${m.modelo}:${m.fonte}`).sort()).toEqual([
      "claude-haiku-4-5:otel",
      "claude-opus-4-1:otel",
      "claude-opus-4-1:statusline",
    ]);
  });

  test("/api/cc-sessions traz fonte e modelos, com a divisão principal × subagente", async () => {
    const { home } = withOtel();
    const app = createServer({ port: 0, projects: [] }, undefined, { env: { HX_HOME: home } });
    const list = (await (await app.fetch(new Request("http://x/api/cc-sessions"))).json()) as Json[];
    expect(list[0]?.fonte).toBe("otel");
    expect(list[0]?.modelos).toHaveLength(2);
    expect(list[0]?.modelos[1]).toMatchObject({ modelo: "claude-haiku-4-5", fonte: "otel", porOrigem: { subagent: { tokens: 300 }, main: { tokens: 0 } } });
    const one = (await (await app.fetch(new Request("http://x/api/cc-sessions/sess-1"))).json()) as Json;
    expect(one.fonte).toBe("otel");
  });

  test("/api/cc-sessions sem OTel: fonte statusline e uma linha com os totais da sessão", async () => {
    const f = ccFixture();
    const app = createServer({ port: 0, projects: [] }, undefined, { env: { HX_HOME: f.home } });
    const list = (await (await app.fetch(new Request("http://x/api/cc-sessions"))).json()) as Json[];
    expect(list[0]?.fonte).toBe("statusline");
    expect(list[0]?.modelos).toEqual([
      {
        modelo: "claude-opus-4-1",
        fonte: "statusline",
        usd: 2.5,
        tokens: { entrada: 50000, saida: 4000, cacheLeitura: 30000, cacheCriacao: 500 },
        cacheHitRate: null,
        porOrigem: null,
      },
    ]);
  });
});

describe("referência do delta (since)", () => {
  const base = (home: string, since?: "change" | "period" | "yesterday" | "visit") =>
    gastosReport({ periodo: "24h", since, now: NOW, home, projects: [], git: NO_GIT });

  test("period: o total do período, desde o início dele", () => {
    const { home } = withOtel();
    expect(base(home, "period").delta).toMatchObject({ usd: 2.5, ref: "period", desde: new Date(NOW - 24 * 3_600_000).toISOString() });
  });

  test("yesterday: o gasto desde ontem 00:00 (hora local), mesmo com o período menor", () => {
    const { home } = withOtel();
    const ontem = yesterdayStart(NOW);
    expect(new Date(ontem).getHours()).toBe(0);
    const g = gastosReport({ periodo: "today", since: "yesterday", now: NOW, home, projects: [], git: NO_GIT });
    expect(g.delta.ref).toBe("yesterday");
    expect(g.delta.desde).toBe(new Date(ontem).toISOString());
    expect(g.delta.usd).toBeCloseTo(2.5, 6);
  });

  test("visit: total menos o gravado na saída anterior; sem visita, nulo", async () => {
    const { home } = withOtel();
    expect(base(home, "visit").delta).toMatchObject({ usd: null, desde: null, ref: "visit" });
    const app = createServer({ port: 0, projects: [] }, undefined, { env: { HX_HOME: home }, now: () => NOW, sessions: { git: NO_GIT } });
    const post = (body: unknown, headers: Record<string, string> = { "x-observatorio-acao": "1" }) =>
      app.fetch(new Request("http://x/api/gastos/visita", { method: "POST", headers, body: JSON.stringify(body) }));
    expect((await post({ totais: { "24h": 1 } }, {})).status).toBe(403);
    expect((await post({ totais: { "24h": 1, today: "x", ontem: 5 } })).status).toBe(200);
    expect(JSON.parse(readFileSync(visitaPath(home), "utf8"))).toEqual({ "24h": { total: 1, at: new Date(NOW).toISOString() } });
    const g = (await (await app.fetch(new Request("http://x/api/gastos?period=24h&since=visit"))).json()) as GastosReport;
    expect(g.delta).toMatchObject({ usd: 2.25, ref: "visit", desde: new Date(NOW).toISOString() });
  });

  test("change continua o padrão e o ?since= inválido é 400", async () => {
    const { home } = withOtel();
    expect(base(home).delta.ref).toBe("change");
    const app = createServer({ port: 0, projects: [] }, undefined, { env: { HX_HOME: home }, now: () => NOW, sessions: { git: NO_GIT } });
    expect((await app.fetch(new Request("http://x/api/gastos?period=24h&since=ontem"))).status).toBe(400);
    const g = (await (await app.fetch(new Request("http://x/api/gastos?period=24h&since=period"))).json()) as GastosReport;
    expect(g.delta.ref).toBe("period");
  });
});
