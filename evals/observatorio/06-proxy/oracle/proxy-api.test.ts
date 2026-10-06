// Testes ocultos do caso 06 (F5c do observatório, recorte gerência + estados; o agente não os vê).
// Tirados de test/proxy.test.ts do commit 7ad9605 e reescritos para o contrato público da tarefa:
// `observatorio.toml` com `[[proxies]]` lido por `loadConfig`, as rotas HTTP pelo handler de
// `createServer(config, publicDir)` e um CLIProxy falso de verdade (`Bun.serve`) no lugar do proxy.
// Nada de deps injetáveis que a tarefa não nomeia (`fetch`/`env`/`journal`/`now` em ServerDeps,
// createProxyHub, createMgmtClient): a chave vai por `process.env`, o proxy por URL, o cache por
// relógio real. Nada de nome de campo que a tarefa não fixa (`estado`, `motivo`, `contas`): o
// estado é achado como valor literal fora de listas; contas e identidade por varredura do JSON.
// Fora (sem contrato público sem journal real nem relógio injetável nomeado): parser do log,
// janelas, fila com usage_queue = true, proxy de VM.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { createServer } from "../src/server.ts";

const REPO = join(import.meta.dir, "..");
const AUTH = readFileSync(join(REPO, "test", "fixtures", "proxy", "auth-files.json"), "utf8");
const AUTH_FILES = (JSON.parse(AUTH) as { files: Record<string, unknown>[] }).files;
const KEY = "chave-do-oraculo-7f3a9c";
const STATES = ["ok", "degradado", "fora", "chave recusada", "sem chave"];

const tmp = mkdtempSync(join(tmpdir(), "obs-oraculo-proxy-"));
const pub = join(tmp, "pub");
mkdirSync(pub, { recursive: true });
const stops: (() => void)[] = [];
afterAll(() => {
  for (const s of stops) s();
  rmSync(tmp, { recursive: true, force: true });
});

interface FakeProxy {
  url: string;
  hits: { models: number; mgmt: number; authFiles: number; usageQueue: number; badKey: number };
}

/** CLIProxy falso: /v1/models 200; gerência só com X-Management-Key certa (senão 401). */
function fakeProxy(o: { files?: Record<string, unknown>[]; refuse?: boolean } = {}): FakeProxy {
  const hits = { models: 0, mgmt: 0, authFiles: 0, usageQueue: 0, badKey: 0 };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (path === "/v1/models") {
        hits.models++;
        return Response.json({ object: "list", data: [] });
      }
      if (path.startsWith("/v0/management/")) {
        hits.mgmt++;
        if (path === "/v0/management/auth-files") hits.authFiles++;
        if (path === "/v0/management/usage-queue") hits.usageQueue++;
        if (req.headers.get("x-management-key") !== KEY) hits.badKey++;
        if (o.refuse === true || req.headers.get("x-management-key") !== KEY) {
          return Response.json({ error: "invalid management key" }, { status: 401 });
        }
        if (path === "/v0/management/auth-files") return Response.json({ files: o.files ?? AUTH_FILES });
        if (path === "/v0/management/usage-queue") return Response.json([]);
        return Response.json({}, { status: 404 });
      }
      return new Response("not found", { status: 404 });
    },
  });
  stops.push(() => server.stop(true));
  return { url: `http://127.0.0.1:${server.port}`, hits };
}

/** URL em que nada escuta: porta de um servidor já parado. */
function closedUrl(): string {
  const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
  const url = `http://127.0.0.1:${s.port}`;
  s.stop(true);
  return url;
}

let n = 0;
/** Um observatorio.toml com um único proxy, lido por loadConfig; devolve o handler. */
function app(name: string, url: string, keyEnv?: string): (path: string) => Promise<Response> {
  const lines = [
    "port = 4317",
    "",
    "[[proxies]]",
    `name = "${name}"`,
    `url = "${url}"`,
    'journal = "user:hx-oraculo-inexistente"',
    ...(keyEnv === undefined ? [] : [`key_env = "${keyEnv}"`]),
    "usage_queue = false",
    "",
  ];
  const file = join(tmp, `observatorio-${++n}.toml`);
  writeFileSync(file, lines.join("\n"));
  const handler = createServer(loadConfig(file), pub);
  return async (path) => await handler.fetch(new Request(`http://localhost${path}`));
}

async function getJson(get: (p: string) => Promise<Response>, path: string): Promise<{ status: number; data: unknown; text: string }> {
  const res = await get(path);
  const text = await res.text();
  let data: unknown = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }
  return { status: res.status, data, text };
}

/** Strings alcançáveis sem entrar em listas (o estado e o motivo do proxy, não os das contas). */
function shallowStrings(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (typeof v === "object" && v !== null && !Array.isArray(v)) for (const x of Object.values(v)) shallowStrings(x, out);
  return out;
}

function deep(v: unknown, acc: { keys: string[]; strings: string[]; numbers: number[] } = { keys: [], strings: [], numbers: [] }) {
  if (typeof v === "string") acc.strings.push(v);
  else if (typeof v === "number") acc.numbers.push(v);
  else if (Array.isArray(v)) for (const x of v) deep(x, acc);
  else if (typeof v === "object" && v !== null) {
    for (const [k, x] of Object.entries(v)) {
      acc.keys.push(k);
      deep(x, acc);
    }
  }
  return acc;
}

/** Estado do detalhe: exatamente um literal de estado fora de listas, e um motivo ao lado. */
function stateOf(detail: unknown, name: string): string {
  const s = shallowStrings(detail);
  const found = [...new Set(s.filter((x) => STATES.includes(x)))];
  expect(found).toHaveLength(1);
  const motivo = s.filter((x) => x !== name && !STATES.includes(x) && x.trim().length >= 3 && !/^\d{4}-\d{2}-\d{2}T/.test(x));
  expect(motivo.length).toBeGreaterThan(0);
  return found[0] as string;
}

describe("oráculo F5c: estados (C5) e gerência (C1, C3)", () => {
  test("ok: com chave, conta pronta; gerência com X-Management-Key; fila nunca chamada", async () => {
    const p = fakeProxy({ files: [AUTH_FILES[0] as Record<string, unknown>] });
    process.env.HX_ORACULO_KEY_OK = KEY;
    const get = app("local", p.url, "HX_ORACULO_KEY_OK");
    const r = await getJson(get, "/api/proxies/local");
    expect(r.status).toBe(200);
    expect(stateOf(r.data, "local")).toBe("ok");
    expect(p.hits.authFiles).toBeGreaterThanOrEqual(1);
    expect(p.hits.badKey).toBe(0);
    expect(p.hits.usageQueue).toBe(0);
    expect(r.text).not.toContain(KEY);
  });

  test("degradado: conta em cooldown/unavailable da fixture", async () => {
    const p = fakeProxy();
    process.env.HX_ORACULO_KEY_DEG = KEY;
    const r = await getJson(app("local", p.url, "HX_ORACULO_KEY_DEG"), "/api/proxies/local");
    expect(r.status).toBe(200);
    expect(stateOf(r.data, "local")).toBe("degradado");
    expect(p.hits.usageQueue).toBe(0);
  });

  test("fora: conexão recusada em /v1/models; a API responde 200 sem exceção", async () => {
    process.env.HX_ORACULO_KEY_FORA = KEY;
    const r = await getJson(app("local", closedUrl(), "HX_ORACULO_KEY_FORA"), "/api/proxies/local");
    expect(r.status).toBe(200);
    expect(stateOf(r.data, "local")).toBe("fora");
  });

  test("sem chave: variável ausente → nenhuma chamada a /v0/management", async () => {
    const p = fakeProxy();
    delete process.env.HX_ORACULO_KEY_AUSENTE;
    const r = await getJson(app("local", p.url, "HX_ORACULO_KEY_AUSENTE"), "/api/proxies/local");
    expect(r.status).toBe(200);
    expect(stateOf(r.data, "local")).toBe("sem chave");
    expect(p.hits.mgmt).toBe(0);
  });

  test("sem chave: proxy sem key_env → nenhuma chamada a /v0/management", async () => {
    const p = fakeProxy();
    const r = await getJson(app("local", p.url), "/api/proxies/local");
    expect(stateOf(r.data, "local")).toBe("sem chave");
    expect(p.hits.mgmt).toBe(0);
  });
});

describe("oráculo F5c: chave recusada (C4)", () => {
  test(
    "primeiro 401 → chave recusada; depois do cache de 10 s, nenhuma chamada nova à gerência",
    async () => {
      const p = fakeProxy({ refuse: true });
      process.env.HX_ORACULO_KEY_401 = KEY;
      const get = app("local", p.url, "HX_ORACULO_KEY_401");
      const first = await getJson(get, "/api/proxies/local");
      expect(stateOf(first.data, "local")).toBe("chave recusada");
      expect(p.hits.mgmt).toBe(1);
      const modelsBefore = p.hits.models;
      await Bun.sleep(10_600);
      const second = await getJson(get, "/api/proxies/local");
      expect(stateOf(second.data, "local")).toBe("chave recusada");
      // a coleta aconteceu de novo (sonda de vida), mas a gerência não foi chamada
      expect(p.hits.models).toBeGreaterThan(modelsBefore);
      expect(p.hits.mgmt).toBe(1);
    },
    25_000,
  );
});

describe("oráculo F5c: contas sem identidade (C2)", () => {
  test("auth-files → claude#… e codex#… com status e contadores; nada de identidade nem da chave", async () => {
    const p = fakeProxy();
    process.env.HX_ORACULO_KEY_ID = KEY;
    const get = app("local", p.url, "HX_ORACULO_KEY_ID");
    for (const path of ["/api/proxies/local", "/api/proxies"]) {
      const r = await getJson(get, path);
      expect(r.status).toBe(200);
      const d = deep(r.data);
      for (const k of ["email", "api_key", "auth_file", "source"]) expect(d.keys).not.toContain(k);
      for (const secret of [KEY, "pessoa@exemplo.invalid", "outra@exemplo.invalid", "conta-a.json", "conta-b.json"]) {
        expect(r.text).not.toContain(secret);
      }
    }
    const det = deep((await getJson(get, "/api/proxies/local")).data);
    expect(det.strings).toContain("claude#a1b2c3d4e5f67890");
    expect(det.strings).toContain("codex#0f9e8d7c6b5a4321");
    expect(det.strings).toContain("ready");
    expect(det.strings).toContain("cooldown");
    expect(det.numbers).toEqual(expect.arrayContaining([612, 3, 88, 9]));
  });
});

describe("oráculo F5c: rotas (C6)", () => {
  test("/api/proxies lista o proxy com o estado; proxy desconhecido → 404", async () => {
    const p = fakeProxy();
    const get = app("planner-local", p.url);
    const list = await getJson(get, "/api/proxies");
    expect(list.status).toBe(200);
    const d = deep(list.data);
    expect(d.strings).toContain("planner-local");
    expect(d.strings).toContain("sem chave");
    expect((await get("/api/proxies/nao-existe")).status).toBe(404);
  });

  test("cache de 10 s: segundo pedido logo depois não consulta o proxy de novo", async () => {
    const p = fakeProxy();
    process.env.HX_ORACULO_KEY_CACHE = KEY;
    const get = app("local", p.url, "HX_ORACULO_KEY_CACHE");
    await getJson(get, "/api/proxies");
    const models = p.hits.models;
    const mgmt = p.hits.mgmt;
    expect(models + mgmt).toBeGreaterThan(0);
    await getJson(get, "/api/proxies");
    expect(p.hits.models).toBe(models);
    expect(p.hits.mgmt).toBe(mgmt);
  });
});
