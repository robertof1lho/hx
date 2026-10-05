import { expect, test } from "bun:test";
import { MemoryHttpClient, resolveHookContract } from "../../src/memory/client.ts";
import { MemoryExporter } from "../../src/memory/exporter.ts";

// Trilha M2: o exportador alimenta o ai-memory pelo contrato REAL de `POST /hook` (v2.4.0,
// verificado em 2026-10-03): `/hook?event=<evento>&agent=<agente>&project=…&cwd=…` com o JSON do
// hook do Claude Code no corpo (`session_id` precisa ser UUID para a sessão ser legível via
// `memory_read_session_observations`). Responde `202 queued`. Eventos de ciclo de vida aceitos:
// session-start, user-prompt, pre-tool-use, post-tool-use, notification, stop, session-end.
// Só `user-prompt` e `notification` guardam texto; `post-tool-use` guarda só a presença.

interface HookSeen {
  event: string;
  query: Record<string, string>;
  authorization: string | null;
  body: Record<string, unknown>;
}

/** Servidor falso que imita o contrato real: `/hook` (202), `/healthz`; o resto é 404. */
function fakeHookServer(opts: { failEvent?: string } = {}) {
  const seen: HookSeen[] = [];
  const other: string[] = [];
  const fetcher = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    if (url.pathname === "/healthz") return Response.json({ status: "ok" });
    if (url.pathname !== "/hook" || init?.method !== "POST") {
      other.push(`${init?.method ?? "GET"} ${url.pathname}`);
      return new Response("not found", { status: 404 });
    }
    const event = url.searchParams.get("event") ?? "";
    if (event === opts.failEvent) return new Response("boom", { status: 500 });
    const headers = new Headers(init?.headers);
    seen.push({
      event,
      query: Object.fromEntries(url.searchParams.entries()),
      authorization: headers.get("authorization"),
      body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
    });
    return new Response("queued", { status: 202 });
  };
  return { seen, other, fetcher };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function setup(opts: { projectExplicit?: boolean; token?: string; failEvent?: string } = {}) {
  const server = fakeHookServer(opts);
  const client = new MemoryHttpClient("http://memory.local", opts.token ?? "", server.fetcher, {
    cwd: "/work/hx",
    projectExplicit: opts.projectExplicit ?? true,
  });
  return { server, client };
}

test("M2.1 run_start vira session-start + user-prompt marcador, sem o texto da tarefa", async () => {
  const { server, client } = setup();
  await client.observe({
    project: "hx-test-m2",
    session: "20261003-aaaaaa",
    kind: "run_start",
    fields: { taskChars: 42 },
  });
  expect(server.seen.map((s) => s.event)).toEqual(["session-start", "user-prompt"]);
  const [start, prompt] = server.seen;
  expect(start?.query).toMatchObject({ agent: "hx", project: "hx-test-m2", cwd: "/work/hx" });
  expect(start?.body.hook_event_name).toBe("SessionStart");
  expect(String(prompt?.body.prompt)).toBe(
    "[hx] tarefa recebida (42 caracteres; conteúdo omitido)",
  );
  expect(server.other).toEqual([]);
});

test("M2.2 o session_id é um UUID determinístico derivado do runId", async () => {
  const { server, client } = setup();
  await client.observe({ project: "p", session: "r1", kind: "run_start", fields: {} });
  await client.observe({ project: "p", session: "r1", kind: "tool_call", fields: { tool: "x" } });
  await client.observe({ project: "p", session: "r2", kind: "run_start", fields: {} });
  const ids = server.seen.map((s) => String(s.body.session_id));
  expect(ids.every((id) => UUID.test(id))).toBe(true);
  expect(ids[0]).toBe(ids[2]);
  expect(ids[0]).not.toBe(ids[3]);
});

test("M2.3 tool_call vira post-tool-use só com o nome; I/O apenas com opt-in e redigido", async () => {
  const { server, client } = setup();
  await client.observe({
    project: "p",
    session: "r1",
    kind: "tool_call",
    fields: { tool: "read_file", ok: true },
  });
  const post = server.seen.find((s) => s.event === "post-tool-use");
  expect(post?.body).toMatchObject({ hook_event_name: "PostToolUse", tool_name: "read_file" });
  expect(post?.body.tool_input).toBeUndefined();
  expect(post?.body.tool_response).toBeUndefined();

  process.env.HX_PROXY_KEY = "segredo-m2-proxy";
  try {
    await client.observe({
      project: "p",
      session: "r1",
      kind: "tool_call",
      fields: { tool: "shell", ok: true, args: "echo segredo-m2-proxy", result: "ok" },
    });
  } finally {
    // biome-ignore lint/performance/noDelete: process.env precisa de delete de verdade
    delete process.env.HX_PROXY_KEY;
  }
  const comIo = server.seen.filter((s) => s.event === "post-tool-use")[1];
  expect(JSON.stringify(comIo?.body)).not.toContain("segredo-m2-proxy");
  expect(comIo?.body.tool_input).toBeDefined();
});

test("M2.4 run_end vira notification + session-end, depois do session-start", async () => {
  const { server, client } = setup();
  await client.observe({
    project: "p",
    session: "r1",
    kind: "run_end",
    fields: { status: "done", costUsd: 0.12 },
  });
  expect(server.seen.map((s) => s.event)).toEqual(["session-start", "notification", "session-end"]);
  expect(String(server.seen[1]?.body.message)).toBe("[hx] run_end status=done costUsd=0.12");
});

test("M2.5 session-start é enviado uma única vez por sessão", async () => {
  const { server, client } = setup();
  await client.observe({ project: "p", session: "r1", kind: "run_start", fields: {} });
  await client.observe({ project: "p", session: "r1", kind: "phase_done", fields: { name: "a" } });
  await client.observe({ project: "p", session: "r1", kind: "validation", fields: { ok: true } });
  expect(server.seen.filter((s) => s.event === "session-start").length).toBe(1);
  expect(server.seen.map((s) => s.event).slice(-2)).toEqual(["notification", "notification"]);
});

test("M2.6 escopo: project sempre vai; project_src=marker só com [memory].project explícito", async () => {
  const explicito = setup({ projectExplicit: true });
  await explicito.client.observe({ project: "hx", session: "r1", kind: "run_start", fields: {} });
  expect(explicito.server.seen[0]?.query).toMatchObject({ project: "hx", project_src: "marker" });

  const derivado = setup({ projectExplicit: false });
  await derivado.client.observe({ project: "pasta", session: "r1", kind: "run_start", fields: {} });
  expect(derivado.server.seen[0]?.query.project).toBe("pasta");
  expect(derivado.server.seen[0]?.query.project_src).toBeUndefined();
});

test("M2.7 token vai como Bearer; sem token não há Authorization", async () => {
  const com = setup({ token: "t0k" });
  await com.client.observe({ project: "p", session: "r1", kind: "run_start", fields: {} });
  expect(com.server.seen[0]?.authorization).toBe("Bearer t0k");
  const sem = setup();
  await sem.client.observe({ project: "p", session: "r1", kind: "run_start", fields: {} });
  expect(sem.server.seen[0]?.authorization).toBeNull();
});

test("M2.8 falha do /hook rejeita o observe e o session-start é repetido na próxima", async () => {
  const eventos: string[] = [];
  let falhar = true;
  const client = new MemoryHttpClient("http://memory.local", "", async (input) => {
    const event = new URL(String(input)).searchParams.get("event") ?? "";
    if (falhar) {
      falhar = false;
      return new Response("boom", { status: 500 });
    }
    eventos.push(event);
    return new Response("queued", { status: 202 });
  });
  await expect(
    client.observe({ project: "p", session: "r1", kind: "run_start", fields: {} }),
  ).rejects.toThrow(/500/);
  await client.observe({ project: "p", session: "r1", kind: "tool_call", fields: { tool: "x" } });
  expect(eventos).toEqual(["session-start", "post-tool-use"]);
});

test("M2.9 eventos concorrentes da mesma run chegam em ordem (session-start primeiro)", async () => {
  const { server, client } = setup();
  const kinds = ["run_start", "phase_done", "tool_call", "run_end"];
  await Promise.all(
    kinds.map((kind) => client.observe({ project: "p", session: "r1", kind, fields: {} })),
  );
  const eventos = server.seen.map((s) => s.event);
  expect(eventos[0]).toBe("session-start");
  expect(eventos.at(-1)).toBe("session-end");
});

test("M2.10 o exportador sanitiza: sem task/input/saídas, só escalares curtos e redigidos", async () => {
  const { server, client } = setup();
  const exporter = new MemoryExporter(client, {
    project: "p",
    captureToolIo: false,
    excludeKinds: [],
  });
  process.env.HX_PROXY_KEY = "segredo-m2-proxy";
  try {
    exporter.subscriber({
      kind: "run_start",
      runId: "r1",
      task: "TAREFA SECRETA segredo-m2-proxy",
      budget: { usd: 1 },
    });
    exporter.subscriber({
      kind: "phase_done",
      runId: "r1",
      phase: "IMPLEMENT",
      output: "SAÍDA LONGA",
      note: "x".repeat(500),
    });
    await new Promise((r) => setTimeout(r, 30));
  } finally {
    // biome-ignore lint/performance/noDelete: process.env precisa de delete de verdade
    delete process.env.HX_PROXY_KEY;
  }
  const texto = JSON.stringify(server.seen);
  expect(texto).not.toContain("TAREFA SECRETA");
  expect(texto).not.toContain("segredo-m2-proxy");
  expect(texto).not.toContain("SAÍDA LONGA");
  expect(texto).not.toContain("x".repeat(200));
  expect(texto).toContain("IMPLEMENT");
  const prompt = server.seen.find((s) => s.event === "user-prompt");
  expect(String(prompt?.body.prompt)).toMatch(/\(\d+ caracteres/);
});

test("M2.11 run_start e agentic_run_start entram na allowlist; exclude_kinds ainda vence", async () => {
  const { server, client } = setup();
  const exporter = new MemoryExporter(client, {
    project: "p",
    captureToolIo: false,
    excludeKinds: ["agentic_run_start"],
  });
  exporter.subscriber({ kind: "run_start", runId: "r1", task: "t" });
  exporter.subscriber({ kind: "agentic_run_start", runId: "r2", task: "t" });
  await new Promise((r) => setTimeout(r, 30));
  expect(server.seen.some((s) => s.event === "session-start")).toBe(true);
  expect(server.seen.length).toBe(2); // só r1: session-start + user-prompt
});

test("M2.12 memory_export_failed uma vez por run com o /hook fora do ar", async () => {
  const client = new MemoryHttpClient(
    "http://memory.local",
    "",
    async () => new Response("down", { status: 503 }),
  );
  const exporter = new MemoryExporter(client, {
    project: "p",
    captureToolIo: false,
    excludeKinds: [],
  });
  const emitted: [string, Record<string, unknown>][] = [];
  exporter.onFailure((kind, fields) => emitted.push([kind, fields]));
  exporter.subscriber({ kind: "run_start", runId: "r1", task: "t" });
  exporter.subscriber({ kind: "phase_done", runId: "r1" });
  exporter.subscriber({ kind: "run_end", runId: "r1" });
  await new Promise((r) => setTimeout(r, 30));
  expect(emitted.length).toBe(1);
  expect(emitted[0]?.[0]).toBe("memory_export_failed");
  expect(String(emitted[0]?.[1].error)).toMatch(/503/);
});

test("M2.13 resolveHookContract informa a rota usada e a alcançabilidade via /healthz", async () => {
  const server = fakeHookServer();
  const ok = await resolveHookContract("http://memory.local/", server.fetcher);
  expect(ok.reachable).toBe(true);
  expect(ok.route).toBe("POST /hook?event=<evento>&agent=hx&project=<projeto>");
  expect(ok.events).toContain("session-start");
  expect(ok.events).toContain("post-tool-use");

  const fora = await resolveHookContract("http://memory.local", async () => {
    throw new Error("ECONNREFUSED");
  });
  expect(fora.reachable).toBe(false);
  expect(fora.error).toContain("ECONNREFUSED");
  expect(fora.route).toBe(ok.route);
});

test("Q49.1 run completa pelo exportador: um único session-end no /hook", async () => {
  const { server, client } = setup();
  const exporter = new MemoryExporter(client, {
    project: "p",
    captureToolIo: false,
    excludeKinds: [],
    closeRetry: { attempts: 1, delayMs: 0 },
  });
  exporter.subscriber({ kind: "run_start", runId: "r1", task: "t" });
  exporter.subscriber({ kind: "phase_done", runId: "r1" });
  exporter.subscriber({ kind: "validation", runId: "r1", passed: true });
  exporter.subscriber({ kind: "run_end", runId: "r1", outcome: "completed" });
  await exporter.waitForPending();
  expect(server.seen.filter((s) => s.event === "session-end").length).toBe(1);
  expect(server.seen.at(-1)?.event).toBe("session-end");
});
