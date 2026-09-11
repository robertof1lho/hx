import { expect, test } from "bun:test";
import { MemoryHttpClient } from "../../src/memory/client.ts";

test("cliente envia bearer opcional e decodifica operações de memória", async () => {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const client = new MemoryHttpClient("http://memory.local/", "secret", async (url, init) => {
    requests.push({ url: String(url), init });
    const path = new URL(String(url)).pathname;
    const body =
      path === "/search"
        ? { hits: [{ title: "Nota", excerpt: "trecho", path: "notes/a.md", score: 0.9 }] }
        : path === "/handoffs/claim"
          ? { handoff: { id: "h1", title: "Passagem", body: "estado", createdBy: "hx" } }
          : { id: "h1" };
    return new Response(JSON.stringify(body), { status: 200 });
  });

  await client.observe({ project: "hx", session: "r1", kind: "run_start", fields: { task: "x" } });
  await expect(client.search({ project: "hx", query: "estado" })).resolves.toEqual([
    { title: "Nota", excerpt: "trecho", path: "notes/a.md", score: 0.9 },
  ]);
  await expect(
    client.handoffCreate({ project: "hx", title: "Passagem", body: "estado" }),
  ).resolves.toEqual({
    id: "h1",
  });
  await expect(client.handoffClaim({ project: "hx" })).resolves.toEqual({
    id: "h1",
    title: "Passagem",
    body: "estado",
    createdBy: "hx",
  });

  expect(requests.map((r) => new URL(r.url).pathname)).toEqual([
    "/observe",
    "/search",
    "/handoffs",
    "/handoffs/claim",
  ]);
  expect(requests[0]?.init?.headers).toEqual({
    "content-type": "application/json",
    authorization: "Bearer secret",
  });
  expect(JSON.parse(String(requests[0]?.init?.body))).toEqual({
    project: "hx",
    session: "r1",
    kind: "run_start",
    fields: { task: "x" },
  });
});

test("cliente torna resposta HTTP inválida um erro explícito", async () => {
  const client = new MemoryHttpClient(
    "http://memory.local",
    "",
    async () => new Response("indisponível", { status: 503 }),
  );
  await expect(client.search({ project: "hx", query: "x" })).rejects.toThrow(
    "ai-memory respondeu 503",
  );
});
