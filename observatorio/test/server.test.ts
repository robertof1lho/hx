import { afterAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, type Config } from "../src/config.ts";
import { createServer, startServer, type Handler } from "../src/server.ts";
import { readRun } from "../src/sources/runs.ts";
import { readTimeline } from "../src/sources/timeline.ts";

const ROOT = join(import.meta.dir, "fixtures", "runs-reais");
const RUN_ID = "20261004T230900-ad4f55";
const config: Config = { port: 0, projects: [{ name: "real", root: ROOT }] };
const app = createServer(config);
// Rotas fora de `/events/:seq` respondem síncronas (o cast só estreita o tipo `Response | Promise`).
const get = (path: string): Response => app.fetch(new Request(`http://localhost${path}`)) as Response;
const getAsync = async (path: string, handler: Handler = app): Promise<Response> =>
  await handler.fetch(new Request(`http://localhost${path}`));
// `new Request` normaliza `.`/`..`; aqui simulamos a URL crua que um cliente pode enviar.
const getRaw = (path: string): Response => {
  const req = new Request("http://localhost/");
  Object.defineProperty(req, "url", { value: `http://localhost${path}` });
  return app.fetch(req) as Response;
};

const tmp = mkdtempSync(join(tmpdir(), "obs-cfg-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("loadConfig", () => {
  test("lê porta e projetos do toml", () => {
    const file = join(tmp, "observatorio.toml");
    writeFileSync(file, 'port = 5555\n\n[[projects]]\nname = "a"\nroot = "/x/a"\n\n[[projects]]\nname = "b"\nroot = "/x/b"\n');
    expect(loadConfig(file)).toEqual({
      port: 5555,
      projects: [
        { name: "a", root: "/x/a" },
        { name: "b", root: "/x/b" },
      ],
    });
  });

  test("toml malformado não lança: padrão com aviso", () => {
    const file = join(tmp, "quebrado.toml");
    writeFileSync(file, 'port = \n[[projects\nname = "a');
    const cfg = loadConfig(file);
    expect(cfg.port).toBe(4317);
    expect(cfg.projects).toEqual([]);
    expect(cfg.warnings?.length).toBe(1);
  });

  test("sem arquivo: porta 4317 e nenhum projeto", () => {
    expect(loadConfig(join(tmp, "nao-existe.toml"))).toEqual({ port: 4317, projects: [] });
  });
});

describe("API", () => {
  test("/api/projects lista nome e quantidade de runs", async () => {
    const res = get("/api/projects");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await res.json()).toEqual([{ name: "real", runs: 2 }]);
  });

  test("/api/projects/:name/runs devolve os resumos", async () => {
    const res = get("/api/projects/real/runs");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { runId: string }[];
    expect(body.map((r) => r.runId).sort()).toEqual(["20260920T193145-87731a", RUN_ID]);
  });

  test("linha do tempo: summary igual ao readRun, eventos em ordem de seq, ts ISO, detail <= 200", async () => {
    const res = get(`/api/projects/real/runs/${RUN_ID}`);
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text) as {
      summary: unknown;
      timeline: { seq: number; ts: string; kind: string; agent?: string; detail: string }[];
    };
    expect(body.summary).toEqual(readRun(join(ROOT, ".ai", "runs", RUN_ID)));
    expect(body.timeline.length).toBeGreaterThan(50);
    const seqs = body.timeline.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    for (const e of body.timeline) {
      expect(new Date(e.ts).toISOString()).toBe(e.ts);
      expect(e.detail.length).toBeLessThanOrEqual(200);
    }
    const llm = body.timeline.find((e) => e.kind === "llm_call");
    expect(llm?.agent).toBe("main");
    expect(llm?.detail).toContain("claude-sonnet-5");
    expect(llm?.detail).toContain("usd=");
    const phase = body.timeline.find((e) => e.kind === "phase_done");
    expect(phase?.detail).toMatch(/ok=(true|false)/);
    // critério 4: campos grandes não vazam
    expect(text).not.toContain("inputMessages");
    expect(text).not.toContain("toolCallDetails");
  });

  test("linha do tempo: llm_call expõe compactAtTokens e contextWindow do hx", async () => {
    const root = join(tmp, "proj-contexto");
    const runId = "20261020T100000-c0ffee";
    const runDir = join(root, ".ai", "runs", runId);
    mkdirSync(runDir, { recursive: true });
    const ts = "2026-10-20T10:00:00Z";
    const lines = [
      { seq: 1, ts, kind: "run_start", task: "t" },
      { seq: 2, ts, kind: "llm_call", agent: "main", model: "m", inTokens: 120000, outTokens: 5, usd: 0, compactAtTokens: 200000, contextWindow: 400000 },
      { seq: 3, ts, kind: "llm_call", agent: "main", model: "m", inTokens: 1000, outTokens: 5, usd: 0 },
    ];
    writeFileSync(join(runDir, "events.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    const local = createServer({ port: 0, projects: [{ name: "ctx", root }] });
    const res = await getAsync(`/api/projects/ctx/runs/${runId}`, local);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { timeline: { kind: string; compactAtTokens?: number; contextWindow?: number }[] };
    const [a, b] = body.timeline.filter((e) => e.kind === "llm_call");
    expect(a).toMatchObject({ compactAtTokens: 200000, contextWindow: 400000 });
    expect("compactAtTokens" in (b ?? {})).toBe(false);
    expect("contextWindow" in (b ?? {})).toBe(false);
  });

  test("inFlight: null no run terminado; chamada aberta no run em andamento", async () => {
    const terminado = (await get(`/api/projects/real/runs/${RUN_ID}`).json()) as { inFlight: unknown };
    expect(terminado.inFlight).toBeNull();

    const root = join(tmp, "proj-voo");
    const runId = "20261012T100000-abcdef";
    const runDir = join(root, ".ai", "runs", runId);
    mkdirSync(runDir, { recursive: true });
    const lines = [
      { seq: 1, ts: "2026-10-12T10:00:00.000Z", kind: "run_start", task: "t" },
      { seq: 2, ts: "2026-10-12T10:00:01.000Z", kind: "llm_start", agent: "main", iteration: 1, model: "gpt-x" },
    ];
    writeFileSync(join(runDir, "events.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    const voo = createServer({ port: 0, projects: [{ name: "voo", root }] });
    const res = (await (await getAsync(`/api/projects/voo/runs/${runId}`, voo)).json()) as { inFlight: unknown };
    expect(res.inFlight).toEqual({ agent: "main", model: "gpt-x", since: "2026-10-12T10:00:01.000Z" });
  });

  test("404 para projeto e run inexistentes", async () => {
    const p = get("/api/projects/nada/runs");
    expect(p.status).toBe(404);
    expect(typeof ((await p.json()) as { error: string }).error).toBe("string");
    const r = get("/api/projects/real/runs/inexistente");
    expect(r.status).toBe(404);
    expect(r.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(((await r.json()) as { error: string }).error).toContain("run não encontrado");
  });

  describe("GET /events/:seq", () => {
    const runId = "20261005T000000-payload";
    const root = join(tmp, "proj-payload");
    mkdirSync(join(root, ".ai", "runs", runId), { recursive: true });
    copyFileSync(join(ROOT, "payload", "events.jsonl"), join(root, ".ai", "runs", runId, "events.jsonl"));
    const pApp = createServer({ port: 0, projects: [{ name: "pl", root }] });
    const base = `/api/projects/pl/runs/${runId}/events`;

    test("#107: 5 newMessages, previousSeq 103, ts ISO", async () => {
      const res = await getAsync(`${base}/107`, pApp);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { newMessages: unknown[]; previousSeq: number; messages?: unknown; event: { seq: number; ts: string } };
      expect(body.newMessages).toHaveLength(5);
      expect(body.previousSeq).toBe(103);
      expect(body.messages).toBeUndefined();
      expect(body.event.seq).toBe(107);
      expect(body.event.ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);
    });

    test("?full=1 devolve as 108 mensagens", async () => {
      const body = (await (await getAsync(`${base}/107?full=1`, pApp)).json()) as { messages: unknown[] };
      expect(body.messages).toHaveLength(108);
    });

    test("seq inexistente ou não numérico → 404 JSON", async () => {
      for (const seq of ["9999", "abc", "-1", "1.5"]) {
        const res = await getAsync(`${base}/${seq}`, pApp);
        expect(res.status).toBe(404);
        expect(typeof ((await res.json()) as { error: string }).error).toBe("string");
      }
    });

    test("run inexistente → 404 e runId inválido → 400", async () => {
      expect((await getAsync("/api/projects/pl/runs/nada/events/1", pApp)).status).toBe(404);
      expect((await getAsync("/api/projects/pl/runs/a$b/events/1", pApp)).status).toBe(400);
    });
  });

  test("400 para runId inválido", async () => {
    for (const id of ["..", ".", "a%2Fb", "%2E%2E%2Fetc", "a b", "a$b", "a%00b"]) {
      const res = getRaw(`/api/projects/real/runs/${id}`);
      expect(res.status).toBe(400);
      expect(typeof ((await res.json()) as { error: string }).error).toBe("string");
    }
  });
});

describe("readTimeline", () => {
  test("ignora eventos sem ts ISO válido", () => {
    const dir = join(tmp, "run-ts");
    mkdirSync(dir, { recursive: true });
    const lines = [
      { seq: 1, ts: 1790000000.5, kind: "run_start", task: "a" },
      { seq: 2, kind: "phase_done", phase: "X", ok: true },
      { seq: 3, ts: "não é data", kind: "phase_done", phase: "Y", ok: true },
      { seq: 4, ts: "2026-10-04T10:00:00Z", kind: "run_end", outcome: "ok" },
    ];
    writeFileSync(join(dir, "events.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    const tl = readTimeline(dir);
    expect(tl.map((e) => e.seq)).toEqual([1, 4]);
    for (const e of tl) expect(new Date(e.ts).toISOString()).toBe(e.ts);
  });
});

// Envia o request-target cru por TCP (clientes HTTP normalizam `.`/`..` antes de enviar).
async function rawStatus(port: number, target: string): Promise<{ status: number; body: string }> {
  let data = "";
  const done = Promise.withResolvers<void>();
  const socket = await Bun.connect({
    hostname: "127.0.0.1",
    port,
    socket: {
      open(s) {
        s.write(`GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`);
      },
      data(_s, chunk) {
        data += chunk.toString();
      },
      close() {
        done.resolve();
      },
      error() {
        done.resolve();
      },
    },
  });
  await done.promise;
  socket.end();
  return { status: Number(/^HTTP\/1\.1 (\d{3})/.exec(data)?.[1] ?? 0), body: data.split("\r\n\r\n").slice(1).join("\r\n\r\n") };
}

describe("sem interface web", () => {
  test("rotas fora de /api respondem 404 JSON {error}", async () => {
    for (const p of ["/", "/index.html", "/format.js", "/app.js", "/styles.css", "/qualquer/coisa", "/../package.json", "/%2e%2e/package.json", "/%zz"]) {
      const res = getRaw(p);
      expect({ p, status: res.status }).toEqual({ p, status: 404 });
      expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(await res.json()).toEqual({ error: "rota não encontrada" });
    }
  });

  test("rotas /api seguem iguais", async () => {
    expect(get("/api/projects").status).toBe(200);
    const res = get("/api/nada");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "rota não encontrada" });
  });
});

describe("servidor (HTTP real, request-target cru)", () => {
  test("400 para runId `.`, `..` e codificados no servidor em execução", async () => {
    const server = startServer({ ...config, otel: { port: 0 } });
    try {
      for (const id of ["..", ".", "%2E%2E", "%2e", "a%2Fb", "a%00b", "a$b"]) {
        const res = await rawStatus(server.port as number, `/api/projects/real/runs/${id}`);
        expect({ id, status: res.status }).toEqual({ id, status: 400 });
        expect(res.body).toContain("error");
      }
    } finally {
      await server.stop(true);
    }
  });
});

describe("servidor", () => {
  test("startServer sobe numa porta livre e responde /api/projects", async () => {
    const server = startServer({ ...config, otel: { port: 0 } });
    try {
      const res = await fetch(`http://localhost:${server.port}/api/projects`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual([{ name: "real", runs: 2 }]);
    } finally {
      await server.stop(true);
    }
  });
});
