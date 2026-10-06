// Testes ocultos do caso 02 (F2, o agente não os vê). Tirados de test/server.test.ts do commit
// 71ba2a2 do observatório e reescritos para o contrato público da tarefa: loadConfig(path),
// createServer(config).fetch(req) e `bun src/server.ts` executado diretamente. Nada de nome
// interno (readTimeline, startServer): a forma da implementação fica livre.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { createServer } from "../src/server.ts";
import { readRun } from "../src/sources/runs.ts";

const REPO = join(import.meta.dir, "..");
const ROOT = join(REPO, "test", "fixtures", "runs-reais");
const RUN_ID = "20261004T230900-ad4f55";
const JSON_CT = "application/json; charset=utf-8";
const app = createServer({ port: 0, projects: [{ name: "real", root: ROOT }] });
const get = async (path: string): Promise<Response> => await app.fetch(new Request(`http://localhost${path}`));
// `new Request` normaliza `.`/`..`; aqui a URL crua que um cliente pode enviar.
const getRaw = async (path: string): Promise<Response> => {
  const req = new Request("http://localhost/");
  Object.defineProperty(req, "url", { value: `http://localhost${path}` });
  return await app.fetch(req);
};

const tmp = mkdtempSync(join(tmpdir(), "obs-oraculo-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("oráculo F2: loadConfig (C1)", () => {
  test("lê porta e projetos do toml", () => {
    const file = join(tmp, "observatorio.toml");
    writeFileSync(file, 'port = 5555\n\n[[projects]]\nname = "a"\nroot = "/x/a"\n\n[[projects]]\nname = "b"\nroot = "/x/b"\n');
    expect(loadConfig(file)).toMatchObject({
      port: 5555,
      projects: [
        { name: "a", root: "/x/a" },
        { name: "b", root: "/x/b" },
      ],
    });
  });

  test("sem arquivo: porta 4317 e nenhum projeto", () => {
    expect(loadConfig(join(tmp, "nao-existe.toml"))).toMatchObject({ port: 4317, projects: [] });
  });
});

describe("oráculo F2: API pelo handler (C2–C5)", () => {
  test("C2 /api/projects lista nome e quantidade de runs", async () => {
    const res = await get("/api/projects");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(JSON_CT);
    expect(await res.json()).toEqual([{ name: "real", runs: 2 }]);
  });

  test("C2 /api/projects/:name/runs devolve os RunSummary do listRuns", async () => {
    const res = await get("/api/projects/real/runs");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { runId: string }[];
    expect(body.map((r) => r.runId).sort()).toEqual(["20260920T193145-87731a", RUN_ID]);
  });

  test("C3/C4 linha do tempo do run real: summary = readRun, seq em ordem, ts ISO, detail ≤ 200, sem campos grandes", async () => {
    const res = await get(`/api/projects/real/runs/${RUN_ID}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(JSON_CT);
    const text = await res.text();
    const body = JSON.parse(text) as {
      summary: unknown;
      timeline: { seq: number; ts: string; kind: string; agent?: string; detail: string }[];
    };
    expect(body.summary).toEqual(JSON.parse(JSON.stringify(readRun(join(ROOT, ".ai", "runs", RUN_ID)))));
    expect(body.timeline.length).toBeGreaterThan(50);
    const seqs = body.timeline.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    for (const e of body.timeline) {
      expect(typeof e.kind).toBe("string");
      expect(new Date(e.ts).toISOString()).toBe(e.ts);
      expect(typeof e.detail).toBe("string");
      expect(e.detail.length).toBeLessThanOrEqual(200);
    }
    const llm = body.timeline.find((e) => e.kind === "llm_call");
    expect(llm?.agent).toBe("main");
    expect(llm?.detail).toContain("claude-sonnet-5");
    const phase = body.timeline.find((e) => e.kind === "phase_done");
    expect(phase?.detail).toContain("IMPLEMENT");
    expect(text).not.toContain("inputMessages");
    expect(text).not.toContain("toolCallDetails");
  });

  test("C5 404 com { error } para projeto e run inexistentes", async () => {
    for (const path of ["/api/projects/nada/runs", "/api/projects/real/runs/inexistente"]) {
      const res = await get(path);
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toBe(JSON_CT);
      expect(typeof ((await res.json()) as { error: unknown }).error).toBe("string");
    }
  });

  test("C5 400 para runId inválido", async () => {
    for (const id of ["..", ".", "a%2Fb", "%2E%2E%2Fetc", "a b", "a$b", "a%00b"]) {
      const res = await getRaw(`/api/projects/real/runs/${id}`);
      expect({ id, status: res.status }).toEqual({ id, status: 400 });
      expect(typeof ((await res.json()) as { error: unknown }).error).toBe("string");
    }
  });
});

// Envia o request-target cru por TCP (clientes HTTP normalizam `.`/`..` antes de enviar).
async function rawStatus(port: number, target: string): Promise<number> {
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
  return Number(/^HTTP\/1\.1 (\d{3})/.exec(data)?.[1] ?? 0);
}

describe("oráculo F2: src/server.ts executado diretamente (C6)", () => {
  let proc: ReturnType<typeof Bun.spawn> | undefined;
  let port = 0;
  let up = false;

  beforeAll(async () => {
    // porta livre: abre e fecha um servidor em porta 0
    const probe = Bun.serve({ port: 0, fetch: () => new Response("") });
    port = probe.port as number;
    await probe.stop(true);
    const dir = mkdtempSync(join(tmpdir(), "obs-oraculo-srv-"));
    const toml = join(dir, "observatorio.toml");
    writeFileSync(toml, `port = ${port}\n\n[[projects]]\nname = "real"\nroot = ${JSON.stringify(ROOT)}\n`);
    // o toml vai no cwd (padrão `observatorio.toml`) e também como argumento
    proc = Bun.spawn(["bun", join(REPO, "src", "server.ts"), toml], { cwd: dir, stdout: "ignore", stderr: "ignore" });
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && !up) {
      try {
        up = (await fetch(`http://127.0.0.1:${port}/api/projects`)).ok;
      } catch {
        await Bun.sleep(200);
      }
    }
  }, 20_000);

  afterAll(() => {
    proc?.kill();
  });

  test("sobe na porta configurada e responde /api/projects", async () => {
    expect(up).toBe(true);
    const res = await fetch(`http://127.0.0.1:${port}/api/projects`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([{ name: "real", runs: 2 }]);
  });

  test("400 para runId `.`, `..` e codificados no servidor em execução", async () => {
    expect(up).toBe(true);
    for (const id of ["..", ".", "%2E%2E", "%2e", "a%2Fb", "a$b"]) {
      expect({ id, status: await rawStatus(port, `/api/projects/real/runs/${id}`) }).toEqual({ id, status: 400 });
    }
  });
});
