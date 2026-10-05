import { expect, test } from "bun:test";
import { MemoryHttpClient } from "../../src/memory/client.ts";

// SPEC-0013 L16: o contrato REAL do servidor ai-memory (v2.4.0, verificado em 2026-10-03 contra
// 127.0.0.1:49374): MCP Streamable HTTP em `POST /mcp` (JSON-RPC 2.0; o resultado de
// `tools/call` traz o JSON da ferramenta como texto em `content[0].text`) e `POST /hook`
// só para eventos de ciclo de vida de harness (cobertos em hook-contract.test.ts). Não existem `/observe`, `/search` nem `/handoffs`.

interface RpcRequest {
  jsonrpc: string;
  id?: number;
  method: string;
  params?: { name?: string; arguments?: Record<string, unknown> };
}

interface Seen {
  path: string;
  headers: Record<string, string>;
  rpc: RpcRequest;
}

function toolResult(payload: unknown, isError = false): unknown {
  return { content: [{ type: "text", text: JSON.stringify(payload) }], isError };
}

/** Servidor falso que imita o contrato real: só responde em `/mcp`; o resto é 404. */
function fakeServer(
  tools: Record<string, (args: Record<string, unknown>) => unknown>,
  opts: { sse?: boolean; sessionId?: string } = {},
) {
  const seen: Seen[] = [];
  const fetcher = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const path = new URL(String(url)).pathname;
    if (path !== "/mcp") return new Response("not found", { status: 404 });
    const rpc = JSON.parse(String(init?.body)) as RpcRequest;
    seen.push({ path, headers: init?.headers as Record<string, string>, rpc });
    if (rpc.id === undefined) return new Response(null, { status: 202 });
    let result: unknown;
    if (rpc.method === "initialize") {
      result = {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "ai-memory", version: "2.4.0" },
      };
    } else if (rpc.method === "tools/call") {
      const handler = tools[rpc.params?.name ?? ""];
      if (!handler) {
        return Response.json({
          jsonrpc: "2.0",
          id: rpc.id,
          error: { code: -32602, message: "tool not found" },
        });
      }
      result = handler(rpc.params?.arguments ?? {});
    }
    const envelope = JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result });
    const headers: Record<string, string> = opts.sessionId
      ? { "mcp-session-id": opts.sessionId }
      : {};
    return opts.sse
      ? new Response(`event: message\ndata: ${envelope}\n\n`, {
          headers: { ...headers, "content-type": "text/event-stream" },
        })
      : new Response(envelope, { headers: { ...headers, "content-type": "application/json" } });
  };
  return { fetcher, seen };
}

const toolCalls = (seen: Seen[]) => seen.filter((s) => s.rpc.method === "tools/call");

test("L16.1 search usa memory_query via MCP em /mcp e decodifica os hits reais", async () => {
  const server = fakeServer({
    memory_query: () =>
      toolResult({
        hits: [
          {
            id: "01a090f8",
            path: "notes/a.md",
            title: "Nota",
            snippet: "um <mark>trecho</mark>",
            rank: -0.5,
          },
        ],
      }),
  });
  const client = new MemoryHttpClient("http://memory.local/", "secret", server.fetcher);
  const hits = await client.search({ project: "hx", query: "estado", limit: 3 });
  expect(hits).toEqual([
    { title: "Nota", excerpt: "um <mark>trecho</mark>", path: "notes/a.md", score: 0.5 },
  ]);
  const call = toolCalls(server.seen)[0];
  expect(call?.path).toBe("/mcp");
  expect(call?.rpc.params).toEqual({
    name: "memory_query",
    arguments: { query: "estado", project: "hx", limit: 3 },
  });
});

test("L16.1 a requisição leva bearer opcional, accept do Streamable HTTP e initialize antes", async () => {
  const server = fakeServer({ memory_query: () => toolResult({ hits: [] }) });
  const client = new MemoryHttpClient("http://memory.local", "secret", server.fetcher);
  await client.search({ project: "hx", query: "x" });
  await client.search({ project: "hx", query: "y" });
  expect(server.seen.map((s) => s.rpc.method)).toEqual([
    "initialize",
    "notifications/initialized",
    "tools/call",
    "tools/call",
  ]);
  expect(server.seen[0]?.headers).toMatchObject({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    authorization: "Bearer secret",
  });
  const anon = fakeServer({ memory_query: () => toolResult({ hits: [] }) });
  await new MemoryHttpClient("http://memory.local", "", anon.fetcher).search({
    project: "hx",
    query: "x",
  });
  expect(anon.seen[0]?.headers.authorization).toBeUndefined();
});

test("L16.1 aceita resposta SSE e repassa o mcp-session-id", async () => {
  const server = fakeServer(
    { memory_query: () => toolResult({ hits: [] }) },
    { sse: true, sessionId: "sess-1" },
  );
  const client = new MemoryHttpClient("http://memory.local", "", server.fetcher);
  await expect(client.search({ project: "hx", query: "x" })).resolves.toEqual([]);
  expect(toolCalls(server.seen)[0]?.headers["mcp-session-id"]).toBe("sess-1");
});

test("L16.2 handoffCreate usa memory_handoff_begin e handoffClaim usa memory_handoff_accept", async () => {
  const server = fakeServer({
    memory_handoff_begin: () => toolResult({ handoff_id: "h1" }),
    memory_handoff_accept: (args) =>
      args.handoff_id === "h1"
        ? toolResult({
            handoff: {
              id: "h1",
              from_agent: "hx",
              summary: "Passagem",
              open_questions: ["q1"],
              next_steps: ["estado", "p2"],
              files_touched: [],
            },
          })
        : toolResult({ handoff: null }),
  });
  const client = new MemoryHttpClient("http://memory.local", "", server.fetcher);
  await expect(
    client.handoffCreate({ project: "hx", title: "Passagem", body: "estado" }),
  ).resolves.toEqual({ id: "h1" });
  const claimed = await client.handoffClaim({ project: "hx", id: "h1" });
  expect(claimed).toMatchObject({ id: "h1", title: "Passagem", createdBy: "hx" });
  expect(claimed?.body).toContain("estado");
  expect(claimed?.body).toContain("q1");
  await expect(client.handoffClaim({ project: "hx", id: "outro" })).resolves.toBeNull();
  const calls = toolCalls(server.seen).map((c) => c.rpc.params);
  expect(calls[0]).toEqual({
    name: "memory_handoff_begin",
    arguments: { summary: "Passagem", next_steps: ["estado"], project: "hx" },
  });
  expect(calls[1]).toEqual({
    name: "memory_handoff_accept",
    arguments: { project: "hx", handoff_id: "h1" },
  });
});

test("L16.2 handoffClaim sem id reivindica o último elegível (sem handoff_id)", async () => {
  const server = fakeServer({ memory_handoff_accept: () => toolResult({ handoff: null }) });
  const client = new MemoryHttpClient("http://memory.local", "", server.fetcher);
  await expect(client.handoffClaim({ project: "hx" })).resolves.toBeNull();
  expect(toolCalls(server.seen)[0]?.rpc.params?.arguments).toEqual({ project: "hx" });
});

test("L16.4 erros viram exceções explícitas (HTTP, JSON-RPC, isError)", async () => {
  const http503 = new MemoryHttpClient(
    "http://memory.local",
    "",
    async () => new Response("indisponível", { status: 503 }),
  );
  await expect(http503.search({ project: "hx", query: "x" })).rejects.toThrow(
    "ai-memory respondeu 503",
  );

  const semFerramenta = new MemoryHttpClient("http://memory.local", "", fakeServer({}).fetcher);
  await expect(semFerramenta.search({ project: "hx", query: "x" })).rejects.toThrow(
    /tool not found/,
  );

  const comErro = fakeServer({ memory_query: () => toolResult("boom", true) });
  await expect(
    new MemoryHttpClient("http://memory.local", "", comErro.fetcher).search({
      project: "hx",
      query: "x",
    }),
  ).rejects.toThrow(/memory_query.*boom/);
});

test("L16.4 um initialize que falha não fica em cache: a próxima chamada tenta de novo", async () => {
  let falhas = 1;
  const server = fakeServer({ memory_query: () => toolResult({ hits: [] }) });
  const client = new MemoryHttpClient("http://memory.local", "", async (url, init) => {
    if (falhas > 0) {
      falhas -= 1;
      return new Response("fora", { status: 502 });
    }
    return server.fetcher(url, init);
  });
  await expect(client.search({ project: "hx", query: "x" })).rejects.toThrow("502");
  await expect(client.search({ project: "hx", query: "x" })).resolves.toEqual([]);
});

// SPEC-0013 Q49: formato verificado em 2026-10-05 contra o ai-memory 2.4.0 local (tools/list e
// memory_handoff_list somente leitura): a linha traz `from_session_id` e `state`.
test("Q49 handoffList, writePage e forgetSweep usam as ferramentas MCP reais", async () => {
  const server = fakeServer({
    memory_handoff_list: () =>
      toolResult({
        handoffs: [{ id: "h1", from_session_id: "s-1", state: "open", summary: "x" }],
      }),
    memory_write_page: (args) => toolResult({ path: args.path }),
    memory_forget_sweep: (args) => toolResult({ dry_run: args.dry_run, evicted: [] }),
  });
  const client = new MemoryHttpClient("http://memory.local", "", server.fetcher);
  await expect(client.handoffList({ project: "hx" })).resolves.toEqual([
    { id: "h1", fromSessionId: "s-1", state: "open" },
  ]);
  await client.writePage({
    project: "hx",
    path: "hx-sessions/r1.md",
    body: "# hx run r1",
    tags: ["hx-session"],
    pinned: true,
  });
  await expect(client.forgetSweep({ project: "hx", dryRun: true })).resolves.toEqual({
    dry_run: true,
    evicted: [],
  });
  const calls = toolCalls(server.seen).map((c) => c.rpc.params);
  expect(calls).toEqual([
    { name: "memory_handoff_list", arguments: { project: "hx", limit: 200 } },
    {
      name: "memory_write_page",
      arguments: {
        project: "hx",
        path: "hx-sessions/r1.md",
        body: "# hx run r1",
        tags: ["hx-session"],
        pinned: true,
      },
    },
    { name: "memory_forget_sweep", arguments: { project: "hx", dry_run: true } },
  ]);
});
