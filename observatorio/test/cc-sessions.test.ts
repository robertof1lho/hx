// ADR-0040 do hx: sessões do Claude Code ligadas aos runs (retratos + cc-session.json + índice).
import { describe, expect, test } from "bun:test";
import { basename } from "node:path";
import { createServer } from "../src/server.ts";
import { ccFixture } from "./cc-fixture.ts";

describe("API de sessões do Claude Code (C5)", () => {
  test("lista com modelo, effort, custo, tokens, linhas, runs do hx e total com o hx", async () => {
    const f = ccFixture();
    const app = createServer({ port: 0, projects: [] }, undefined, { env: { HX_HOME: f.home } });
    const list = (await (await app.fetch(new Request("http://x/api/cc-sessions"))).json()) as Record<string, unknown>[];
    expect(list.length).toBe(1);
    const s = list[0] ?? {};
    expect(s).toMatchObject({
      id: "sess-1",
      nome: "refatora o login",
      modelo: "claude-opus-4-1",
      effort: "high",
      custoUsd: 2.5,
      duracaoMs: 600_000,
      duracaoApiMs: 120_000,
      linhas: { adicionadas: 40, removidas: 3 },
      hxUsd: 0.75,
      totalUsd: 3.25,
    });
    expect(s.runs).toEqual([
      {
        runId: f.runId,
        runDir: f.runDir,
        projeto: basename(f.proj),
        linkedAt: "2026-10-08T09:30:00.000Z",
        outcome: "completed",
        usd: 0.75,
        ccDeltaUsd: 0.4,
      },
    ]);
  });

  test("detalhe traz a série; sessão desconhecida é 404", async () => {
    const f = ccFixture();
    const app = createServer({ port: 0, projects: [] }, undefined, { env: { HX_HOME: f.home } });
    const d = (await (await app.fetch(new Request("http://x/api/cc-sessions/sess-1"))).json()) as { serie: unknown[] };
    expect(d.serie.length).toBe(2);
    expect((await app.fetch(new Request("http://x/api/cc-sessions/nao-tem"))).status).toBe(404);
  });

  test("detalhe do run traz o bloco ccSession; a lista de runs traz o id da sessão", async () => {
    const f = ccFixture();
    const app = createServer({ port: 0, projects: [] }, undefined, { env: { HX_HOME: f.home } });
    const nome = basename(f.proj);
    const d = (await (await app.fetch(new Request(`http://x/api/projects/${nome}/runs/${f.runId}`))).json()) as {
      ccSession: Record<string, unknown>;
    };
    expect(d.ccSession).toMatchObject({ sessionId: "sess-1", deltaUsd: 0.4, live: false, sessionCostUsd: 2.5 });
    const runs = (await (await app.fetch(new Request(`http://x/api/projects/${nome}/runs`))).json()) as { ccSessionId?: string }[];
    expect(runs[0]?.ccSessionId).toBe("sess-1");
  });
});
