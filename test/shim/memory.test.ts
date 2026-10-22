import { expect, test } from "bun:test";
import {
  AiMemoryProvider,
  type MemoryConfig,
  injectRelevantMemory,
  latestUserText,
} from "../../src/shim/memory.ts";

test("recuperação usa somente a mensagem de usuário mais recente", () => {
  expect(
    latestUserText([
      { role: "user", content: "antiga" },
      { role: "assistant", content: "resposta" },
      { role: "user", content: [{ type: "text", text: "consulta atual" }] },
    ]),
  ).toBe("consulta atual");
});

test("memória relevante é limitada ao turno atual e marcada como não confiável", () => {
  const out = injectRelevantMemory([{ role: "user", content: "continue" }], "decisão: usar Bun");
  expect((out[0] as { content: string }).content).toContain('relevant_memory untrusted="true"');
  expect(JSON.stringify(out)).toContain("continue");
});

test("provider extrai somente hits estruturados da resposta MCP", async () => {
  const server = Bun.serve({
    port: 0,
    fetch() {
      return Response.json({
        jsonrpc: "2.0",
        id: 1,
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                hits: [{ path: "decisions/runtime.md", title: "Runtime", snippet: "Usar Bun" }],
              }),
            },
          ],
        },
      });
    },
  });
  try {
    const provider = new AiMemoryProvider({
      enabled: true,
      baseUrl: `http://127.0.0.1:${server.port}`,
      authTokenEnv: "AI_MEMORY_AUTH_TOKEN",
      project: "meu-harness",
      maxResults: 3,
      maxChars: 1_000,
      timeoutMs: 1_000,
      minQueryChars: 3,
    });
    const result = await provider.query("qual runtime usar?");
    expect(result.hit).toBe(true);
    expect(result.text).toBe("[decisions/runtime.md] Runtime\nUsar Bun");
  } finally {
    server.stop(true);
  }
});

function baseConfig(overrides: Partial<MemoryConfig> & { baseUrl: string }): MemoryConfig {
  return {
    enabled: true,
    authTokenEnv: "AI_MEMORY_AUTH_TOKEN",
    project: "meu-harness",
    maxResults: 3,
    maxChars: 1_000,
    timeoutMs: 1_000,
    minQueryChars: 3,
    ...overrides,
  };
}

function hitsResponse(snippet: string): Response {
  return Response.json({
    jsonrpc: "2.0",
    id: 1,
    result: {
      content: [
        { type: "text", text: JSON.stringify({ hits: [{ path: "p.md", title: "T", snippet }] }) },
      ],
    },
  });
}

test("breaker abre após falhas consecutivas e passa a degradar sem chamar o upstream", async () => {
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    fetch() {
      calls += 1;
      return new Response("boom", { status: 500 });
    },
  });
  try {
    const provider = new AiMemoryProvider(
      baseConfig({
        baseUrl: `http://127.0.0.1:${server.port}`,
        breakerThreshold: 2,
        breakerCooldownMs: 60_000,
        negativeCacheTtlMs: 1,
      }),
    );

    expect((await provider.query("consulta um")).hit).toBe(false);
    expect((await provider.query("consulta dois")).hit).toBe(false);
    expect(calls).toBe(2);
    expect(provider.stats().breaker.state).toBe("open");

    // Com o breaker aberto o shim nem tenta: o upstream doente para de receber carga.
    expect((await provider.query("consulta tres")).hit).toBe(false);
    expect(calls).toBe(2);
    expect(provider.stats().lastOutcome).toBe("breaker-open");
  } finally {
    server.stop(true);
  }
});

test("breaker meio-aberto libera uma sonda e fecha ao primeiro sucesso", async () => {
  let fail = true;
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    fetch() {
      calls += 1;
      return fail ? new Response("boom", { status: 500 }) : hitsResponse("ok");
    },
  });
  try {
    const provider = new AiMemoryProvider(
      baseConfig({
        baseUrl: `http://127.0.0.1:${server.port}`,
        breakerThreshold: 1,
        breakerCooldownMs: 50,
        negativeCacheTtlMs: 1,
      }),
    );

    await provider.query("primeira consulta");
    expect(provider.stats().breaker.state).toBe("open");

    await Bun.sleep(75);
    fail = false;
    const callsBeforeProbe = calls;
    const recovered = await provider.query("segunda consulta");

    expect(calls).toBe(callsBeforeProbe + 1);
    expect(recovered.hit).toBe(true);
    expect(provider.stats().breaker.state).toBe("closed");
  } finally {
    server.stop(true);
  }
});

test("consultas idênticas simultâneas compartilham um único request", async () => {
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    async fetch() {
      calls += 1;
      await Bun.sleep(30);
      return hitsResponse("coalescido");
    },
  });
  try {
    const provider = new AiMemoryProvider(
      baseConfig({ baseUrl: `http://127.0.0.1:${server.port}` }),
    );
    const [a, b, c] = await Promise.all([
      provider.query("mesma pergunta"),
      provider.query("mesma pergunta"),
      provider.query("mesma pergunta"),
    ]);

    expect(calls).toBe(1);
    expect(a.hit).toBe(true);
    expect(b.text).toBe(a.text);
    expect(c.text).toBe(a.text);
  } finally {
    server.stop(true);
  }
});

test("timeout degrada para miss sem propagar erro", async () => {
  const server = Bun.serve({
    port: 0,
    async fetch() {
      await Bun.sleep(200);
      return hitsResponse("tarde demais");
    },
  });
  try {
    const provider = new AiMemoryProvider(
      baseConfig({
        baseUrl: `http://127.0.0.1:${server.port}`,
        timeoutMs: 20,
      }),
    );
    const result = await provider.query("consulta lenta");

    expect(result.text).toBe("");
    expect(result.hit).toBe(false);
    expect(result.cached).toBe(false);
    expect(result.status).toBe("timeout");
    expect(provider.stats().lastOutcome).toBe("timeout");
  } finally {
    server.stop(true);
  }
});

test("acerto é servido do cache sem novo request", async () => {
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    fetch() {
      calls += 1;
      return hitsResponse("do cache");
    },
  });
  try {
    const provider = new AiMemoryProvider(
      baseConfig({ baseUrl: `http://127.0.0.1:${server.port}` }),
    );
    const first = await provider.query("pergunta repetida");
    const second = await provider.query("pergunta repetida");

    expect(calls).toBe(1);
    expect(second.text).toBe(first.text);
    expect(provider.stats().lastOutcome).toBe("cached");
  } finally {
    server.stop(true);
  }
});

test("cache respeita o teto de entradas", async () => {
  const server = Bun.serve({ port: 0, fetch: () => hitsResponse("x") });
  try {
    const provider = new AiMemoryProvider(
      baseConfig({
        baseUrl: `http://127.0.0.1:${server.port}`,
        cacheMaxEntries: 2,
      }),
    );
    await provider.query("consulta alfa");
    await provider.query("consulta beta");
    await provider.query("consulta gama");

    expect(provider.stats().cacheEntries).toBe(2);
  } finally {
    server.stop(true);
  }
});

test("resposta gigante é truncada no teto de bytes", async () => {
  const server = Bun.serve({
    port: 0,
    fetch: () => hitsResponse("A".repeat(400_000)),
  });
  try {
    const provider = new AiMemoryProvider(
      baseConfig({
        baseUrl: `http://127.0.0.1:${server.port}`,
        maxResponseBytes: 2_048,
      }),
    );
    // O corpo truncado deixa de ser JSON válido, então degrada para miss em vez
    // de carregar 400KB na RAM do shim.
    const result = await provider.query("consulta enorme");

    expect(result.hit).toBe(false);
  } finally {
    server.stop(true);
  }
});

test("memória desabilitada nunca toca a rede", async () => {
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    fetch() {
      calls += 1;
      return hitsResponse("nao deveria");
    },
  });
  try {
    const provider = new AiMemoryProvider(
      baseConfig({
        baseUrl: `http://127.0.0.1:${server.port}`,
        enabled: false,
      }),
    );
    const result = await provider.query("uma consulta qualquer");
    expect(result.text).toBe("");
    expect(result.hit).toBe(false);
    expect(result.cached).toBe(false);
    expect(result.status).toBe("disabled");
    expect(calls).toBe(0);
    expect(provider.stats().lastOutcome).toBe("disabled");
  } finally {
    server.stop(true);
  }
});
