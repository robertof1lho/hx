import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, type Config } from "../src/config.ts";
import { defaultStateDir, type JournalReader } from "../src/proxy/hub.ts";
import { parseDurationMs, parseIso, parseLine, parseLog } from "../src/proxy/log.ts";
import { windowStats } from "../src/proxy/stats.ts";
import type { GinEntry } from "../src/proxy/types.ts";
import { createServer } from "../src/server.ts";
import { buildScript } from "../src/vms/script.ts";
import type { SshRunner } from "../src/vms/types.ts";

const FIX = join(import.meta.dir, "fixtures", "proxy");
const JOURNAL = readFileSync(join(FIX, "cliproxy-local-journal.txt"), "utf8");
const AUTH = readFileSync(join(FIX, "auth-files.json"), "utf8");
const QUEUE = readFileSync(join(FIX, "usage-queue.json"), "utf8");

const tmp = mkdtempSync(join(tmpdir(), "obs-proxy-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

// 16:53:00-03:00 = 19:53:00Z, logo após a última linha da fixture (16:52:43-03:00).
const NOW = Date.parse("2026-10-05T16:53:00-03:00");
const KEY = "chave-secreta-de-teste-123";

const fixtureJournal: JournalReader = async () => JOURNAL;
const json = (body: string, status = 200): Response =>
  new Response(body, { status, headers: { "content-type": "application/json" } });

interface Spy {
  urls: string[];
  keys: (string | null)[];
}

// fetch falso: /v1/models responde 200; gerência responde as fixtures (ou 401).
function makeFetch(spy: Spy, opts: { refuse?: boolean; down?: boolean } = {}) {
  return async (input: string, init?: RequestInit): Promise<Response> => {
    spy.urls.push(input);
    spy.keys.push(new Headers(init?.headers).get("X-Management-Key"));
    if (opts.down) throw new Error("connect ECONNREFUSED 127.0.0.1:8317");
    if (input.includes("/v0/management/")) {
      if (opts.refuse) return json('{"error":"invalid"}', 401);
      if (input.includes("/auth-files")) return json(AUTH);
      if (input.includes("/usage-queue")) return json(QUEUE);
    }
    return json('{"data":[]}');
  };
}
const newSpy = (): Spy => ({ urls: [], keys: [] });
const mgmtCalls = (spy: Spy): string[] => spy.urls.filter((u) => u.includes("/v0/management/"));

function config(extra: Partial<{ usage_queue: boolean; key_env: boolean }> = {}): Config {
  return {
    port: 0,
    projects: [],
    vms: [{ name: "planner", ssh: "planner", projects: [] }],
    proxies: [
      {
        name: "local",
        url: "http://127.0.0.1:8317",
        journal: { scope: "user", unit: "cliproxy" },
        ...(extra.key_env === false ? {} : { keyEnv: "CLIPROXY_MANAGEMENT_KEY" }),
        usageQueue: extra.usage_queue === true,
      },
      { name: "planner", vm: "planner", journal: { scope: "system", unit: "cliproxy" }, usageQueue: false },
    ],
  };
}

async function body(app: ReturnType<typeof createServer>, path: string): Promise<{ status: number; data: unknown; text: string }> {
  const res = await app.fetch(new Request(`http://localhost${path}`));
  const text = await res.text();
  return { status: res.status, text, data: JSON.parse(text) as unknown };
}

// Corpo JSON de resposta, lido de forma dinâmica nos testes (o mesmo tipo que `JSON.parse` devolve).
type Obj = ReturnType<typeof JSON.parse>;

function server(cfg: Config, spy: Spy, o: { env?: Record<string, string>; refuse?: boolean; down?: boolean; stateDir?: string; now?: () => number; ssh?: SshRunner; journal?: JournalReader } = {}) {
  return createServer(cfg, join(tmp, "pub"), {
    fetch: makeFetch(spy, o),
    env: o.env ?? { CLIPROXY_MANAGEMENT_KEY: KEY },
    stateDir: o.stateDir ?? join(tmp, "state-default"),
    journal: o.journal ?? fixtureJournal,
    now: o.now ?? (() => NOW),
    ...(o.ssh !== undefined ? { ssh: o.ssh } : {}),
  });
}

describe("config [[proxies]] (critério 1)", () => {
  test("lê proxies local e de VM; entradas malformadas viram aviso", () => {
    const file = join(tmp, "p.toml");
    writeFileSync(
      file,
      [
        '[[proxies]]\nname = "local"\nurl = "http://127.0.0.1:8317"\njournal = "user:cliproxy"\nkey_env = "K"\nusage_queue = true',
        '[[proxies]]\nname = "planner"\nvm = "planner"\njournal = "system:cliproxy"',
        '[[proxies]]\nname = "sem-journal"\nurl = "http://x"',
      ].join("\n"),
    );
    const cfg = loadConfig(file);
    expect(cfg.proxies).toEqual([
      { name: "local", url: "http://127.0.0.1:8317", journal: { scope: "user", unit: "cliproxy" }, keyEnv: "K", usageQueue: true },
      { name: "planner", vm: "planner", journal: { scope: "system", unit: "cliproxy" }, usageQueue: false },
    ]);
    expect(cfg.warnings?.length).toBe(1);
  });

  test("observatorio.toml do repositório declara os dois proxies do contrato", () => {
    const cfg = loadConfig(join(import.meta.dir, "..", "observatorio.toml"));
    expect(cfg.proxies?.map((p) => p.name)).toEqual(["local", "vitrine"]);
    expect(cfg.proxies?.[0]).toMatchObject({ keyEnv: "CLIPROXY_MANAGEMENT_KEY", usageQueue: false, journal: { scope: "user", unit: "cliproxy" } });
    expect(cfg.proxies?.[1]).toMatchObject({ vm: "vitrine", journal: { scope: "system", unit: "cliproxy" } });
  });

  test("sem a variável de ambiente: sem chave e nenhuma chamada a /v0/management", async () => {
    const spy = newSpy();
    const app = server(config(), spy, { env: {}, journal: async () => "" });
    const { data } = await body(app, "/api/proxies/local");
    expect(data).toMatchObject({ estado: "sem chave" });
    expect((data as Obj).motivo).toContain("CLIPROXY_MANAGEMENT_KEY");
    expect(mgmtCalls(spy)).toEqual([]);
  });

  test("com a variável: chama a gerência com X-Management-Key e a chave não vaza", async () => {
    const spy = newSpy();
    const app = server(config(), spy);
    const r = await body(app, "/api/proxies/local");
    expect(mgmtCalls(spy).length).toBe(1);
    expect(spy.keys.filter((k) => k !== null)).toEqual([KEY]);
    expect(r.text).not.toContain(KEY);
  });

  test("diretório de estado padrão usa os.homedir(), sem caminho fixo", () => {
    expect(defaultStateDir().endsWith(join(".local", "state", "observatorio"))).toBe(true);
  });
});

describe("parser do log (critério 2)", () => {
  const events = parseLog(JOURNAL);
  const gin = events.flatMap((e) => (e.kind === "gin" ? [e.entry] : []));
  const fails = events.flatMap((e) => (e.kind === "upstream" ? [e.failure] : []));

  test("765 linhas gin: 602×200, 123×400, 39×401, 1×499", () => {
    expect(gin.length).toBe(765);
    const count = (s: number): number => gin.filter((e) => e.status === s).length;
    expect([count(200), count(400), count(401), count(499)]).toEqual([602, 123, 39, 1]);
  });

  test("latências: 2m57s = 177000 ms, 3.346s = 3346 ms, 0s, 2ms", () => {
    expect(parseDurationMs("2m57s")).toBe(177000);
    expect(parseDurationMs("3.346s")).toBe(3346);
    expect(parseDurationMs("0s")).toBe(0);
    expect(parseDurationMs("2ms")).toBe(2);
    expect(parseDurationMs("lixo")).toBeNull();
    expect(gin.some((e) => e.latencyMs === 177000)).toBe(true);
    expect(gin.some((e) => e.latencyMs === 3346)).toBe(true);
  });

  test("rota sem query string, método e horário", () => {
    const e = parseLine(
      '2026-10-05T13:56:35-03:00 omarchy cli-proxy-api[1051]: [2026-10-05 13:56:35] [00000001] [info ] [gin_logger.go:103] 200 |            0s |       127.0.0.1 | GET     "/v1/models?limit=1"',
    );
    expect(e).toEqual({ kind: "gin", entry: { t: Date.parse("2026-10-05T16:56:35Z"), status: 200, latencyMs: 0, route: "/v1/models", method: "GET" } });
  });

  test("2 falhas upstream claude/claude-sonnet-5 com duração e erro redigido", () => {
    expect(fails.length).toBe(2);
    expect(fails.every((f) => f.provider === "claude" && f.model === "claude-sonnet-5")).toBe(true);
    expect(fails.map((f) => f.durationMs)).toEqual([121437, 275201]);
    expect(fails[0]?.erro).toContain("EOF");
    expect(fails[1]?.erro).toContain("connection timed out");
    expect(fails[1]?.erro).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
  });

  test("erro redige IPs, e-mails e caminhos de credencial", () => {
    const f = parseLine(
      '2026-10-05T16:19:54-03:00 h p[1]: [x] [id] [warn ] [conductor_execution.go:1957] upstream execution failed: provider=claude model=m auth=provider=claude auth_file=a@b.com duration=1s err=dial 10.1.2.3:443 for joao@corp.com via /home/u/cliproxy/auth/claude-joao.json',
    );
    expect(f?.kind).toBe("upstream");
    const erro = f?.kind === "upstream" ? f.failure.erro : "";
    expect(erro).not.toMatch(/10\.1\.2\.3|joao|corp\.com|claude-joao|a@b/);
  });

  test("linhas que não são gin nem falha são ignoradas", () => {
    expect(parseLine("lixo")).toBeNull();
    expect(parseLine("2026-10-05T13:54:52-03:00 omarchy systemd[1037]: Started CLIProxy API (local).")).toBeNull();
  });
});

describe("janelas 1/5/60 min (critério 3)", () => {
  const events = parseLog(JOURNAL);
  const gin = events.flatMap((e) => (e.kind === "gin" ? [e.entry] : []));
  const fails = events.flatMap((e) => (e.kind === "upstream" ? [e.failure] : []));
  const t0 = Date.parse("2026-10-05T16:00:00Z");
  const mk = (route: string, status: number, latencyMs: number, dtMin: number): GinEntry => ({ t: t0 - dtMin * 60_000, status, latencyMs, route, method: "POST" });

  test("p50/p95/máx só das rotas de geração; /v1/models à parte; classes de status", () => {
    const entries = [
      mk("/v1/chat/completions", 200, 1000, 0.5),
      mk("/v1/messages", 200, 2000, 0.5),
      mk("/v1/responses", 200, 3000, 0.5),
      mk("/v1/chat/completions", 400, 4000, 0.5),
      mk("/v1/models", 200, 0, 0.5),
      mk("/v1/models", 401, 0, 0.5),
      mk("/v1/messages", 499, 5000, 4),
      mk("/v1/messages", 500, 9000, 30),
    ];
    const w1 = windowStats(entries, [], t0, 1);
    expect(w1.total).toBe(6);
    expect(w1.geracao).toEqual({ n: 4, p50: 2000, p95: 4000, max: 4000 });
    expect(w1.rapidas).toEqual({ n: 2, p50: 0, p95: 0, max: 0 });
    expect(w1.status).toEqual({ "2xx": 4, "4xx": 2, "5xx": 0, "499": 0, outros: 0 });
    expect(w1.reqPorMin).toBe(6);
    expect(w1.geracao4xxPct).toBe(25);
    const w5 = windowStats(entries, [], t0, 5);
    expect(w5.status["499"]).toBe(1);
    expect(w5.geracao.max).toBe(5000);
    const w60 = windowStats(entries, [], t0, 60);
    expect(w60.status["5xx"]).toBe(1);
    expect(w60.geracao.max).toBe(9000);
    expect(w60.porRota["/v1/models"]?.total).toBe(2);
  });

  test("fixture: contagens batem com a janela e /v1/models fica fora da latência de geração", () => {
    const end = Date.parse("2026-10-05T16:52:43-03:00") + 1000;
    for (const m of [1, 5, 60]) {
      const w = windowStats(gin, fails, end, m);
      const inWin = gin.filter((e) => e.t > end - m * 60_000);
      expect(w.total).toBe(inWin.length);
      expect(w.geracao.n).toBe(inWin.filter((e) => ["/v1/messages", "/v1/chat/completions", "/v1/responses"].includes(e.route)).length);
      expect(w.rapidas.n).toBe(inWin.filter((e) => e.route === "/v1/models").length);
      expect(w.status["2xx"] + w.status["4xx"] + w.status["5xx"] + w.status["499"] + w.status.outros).toBe(w.total);
      if (w.geracao.n > 0) {
        expect(w.geracao.p50 ?? -1).toBeLessThanOrEqual(w.geracao.p95 ?? -1);
        expect(w.geracao.p95 ?? -1).toBeLessThanOrEqual(w.geracao.max ?? -1);
      }
    }
    const w60 = windowStats(gin, fails, end, 60);
    expect(w60.total).toBeGreaterThan(0);
    expect(w60.rapidas.n).toBeGreaterThan(0);
  });

  test("erroPct conta só gerações; sonda /v1/models e /v0/management/* não entram; sem geração → null", () => {
    const gin = (ts: string, status: number, method: string, path: string): string =>
      `${ts} h p[1]: [x] [id] [${status >= 400 ? "warn " : "info "}] [gin_logger.go:103] ${status} |  1s | 127.0.0.1 | ${method.padEnd(7)} "${path}"`;
    const ev = parseLog(
      [
        gin("2026-10-05T16:52:10-03:00", 401, "GET", "/v1/models"),
        gin("2026-10-05T16:52:11-03:00", 401, "GET", "/v1/models"),
        gin("2026-10-05T16:52:12-03:00", 200, "GET", "/v0/management/auth-files"),
        gin("2026-10-05T16:52:13-03:00", 401, "GET", "/v0/management/usage-queue?count=100"),
      ].join("\n"),
    );
    const entries = ev.flatMap((e) => (e.kind === "gin" ? [e.entry] : []));
    expect(entries.length).toBe(4);
    for (const m of [1, 5, 60]) expect(windowStats(entries, [], NOW, m).erroPct).toBeNull();
    expect(windowStats(entries, [], NOW, 5).status["4xx"]).toBe(3);

    const withGen = parseLog(
      [
        gin("2026-10-05T16:52:10-03:00", 401, "GET", "/v1/models"),
        gin("2026-10-05T16:52:20-03:00", 200, "POST", "/v1/messages?beta=true"),
        gin("2026-10-05T16:52:21-03:00", 200, "POST", "/v1/responses"),
        gin("2026-10-05T16:52:22-03:00", 200, "POST", "/v1/chat/completions"),
        gin("2026-10-05T16:52:23-03:00", 500, "POST", "/v1/messages"),
      ].join("\n"),
    ).flatMap((e) => (e.kind === "gin" ? [e.entry] : []));
    expect(windowStats(withGen, [], NOW, 5).erroPct).toBe(25);
  });

  test("API: só sonda 401 e gerência não degradam nem dão erroPct; conta unavailable continua degradando", async () => {
    const gin = (s: number, p: string): string =>
      `2026-10-05T16:52:30-03:00 h p[1]: [x] [id] [warn ] [gin_logger.go:103] ${s} |  1s | 127.0.0.1 | GET     "${p}"`;
    const lines = [gin(401, "/v1/models"), gin(401, "/v1/models"), gin(200, "/v0/management/auth-files")].join("\n");
    const okAuth = JSON.stringify({ files: [JSON.parse(AUTH).files[0]] });
    const mk = (auth: string, dir: string) =>
      createServer(config(), join(tmp, "pub"), {
        fetch: async (u) => json(u.includes("auth-files") ? auth : "{}"),
        env: { CLIPROXY_MANAGEMENT_KEY: KEY },
        stateDir: join(tmp, dir),
        journal: async () => lines,
        now: () => NOW,
      });
    const ok = (await body(mk(okAuth, "se1"), "/api/proxies/local")).data as Obj;
    expect(ok.estado).toBe("ok");
    expect(ok.janelas[1].erroPct).toBeNull();
    const list = (await body(mk(okAuth, "se1b"), "/api/proxies")).data as Obj;
    expect(list[0].erroPct).toBeNull();
    const bad = (await body(mk(AUTH, "se2"), "/api/proxies/local")).data as Obj;
    expect(bad.estado).toBe("degradado");
    expect(bad.motivo).toContain("codex#0f9e8d7c6b5a4321");
  });

  test("relógio injetável: janela vazia no futuro", () => {
    expect(windowStats(gin, fails, Date.parse("2027-01-01T00:00:00Z"), 60).total).toBe(0);
  });
});

describe("provedores e contas (critério 4)", () => {
  test("contas claude#… com status e série; nenhuma identidade na resposta", async () => {
    const spy = newSpy();
    const app = server(config(), spy);
    const { data, text } = await body(app, "/api/proxies/local");
    const contas = (data as Obj).contas as Obj[];
    expect(contas.map((c) => c.conta)).toEqual(["claude#a1b2c3d4e5f67890", "codex#0f9e8d7c6b5a4321"]);
    expect(contas[0]).toMatchObject({ provedor: "claude", status: "ready", success: 612, failed: 3, indisponivel: false });
    expect(contas[0]?.serie.length).toBe(5);
    expect(contas[1]).toMatchObject({ status: "cooldown", indisponivel: true });
    expect(text).not.toMatch(/pessoa@|outra@|exemplo\.invalid|conta-a|conta-b|workspace-1|pessoal|sk-exemplo/);
    for (const k of ["email", "api_key", "source", '"id"', '"name":"conta', "auth_file"]) expect(text).not.toContain(k);
  });
});

describe("fila de uso (critério 5)", () => {
  test("usage_queue = true: tokens/s por provedor e modelo; registros gravados sem identidade", async () => {
    const dir = join(tmp, "state-q");
    const spy = newSpy();
    // o timestamp da fila (19:49–19:50Z) fica dentro da última hora de NOW (19:53Z)
    const app = server(config({ usage_queue: true }), spy, { stateDir: dir });
    const { data } = await body(app, "/api/proxies/local");
    const modelos = (data as Obj).modelos as Obj[];
    const sonnet = modelos.find((m) => m.modelo === "claude-sonnet-5");
    expect(sonnet).toMatchObject({ provedor: "claude", chamadas: 1, falhas: 0, tokensEntrada: 93498, tokensSaida: 16531, tokensCache: 90000 });
    expect(sonnet?.tokensPorSegundo.p50).toBeCloseTo(16531 / 62, 5);
    const opus = modelos.find((m) => m.modelo === "claude-opus-5-5");
    expect(opus?.tokensPorSegundo.p50).toBeCloseTo(198 / 3.346, 5);
    expect(modelos.find((m) => m.modelo === "gpt-5.6-terra")).toMatchObject({ provedor: "codex", falhas: 1 });
    expect(modelos.find((m) => m.modelo === "gpt-5.6-terra")?.tokensPorSegundo.n).toBe(0);

    const stored = readFileSync(join(dir, "proxy-local.jsonl"), "utf8");
    expect(stored.trim().split("\n").length).toBe(3);
    expect(stored).not.toMatch(/pessoa@|outra@|exemplo\.invalid|sk-exemplo|api_key|"source"|request_id|req_1/);
    expect(stored).toContain("claude#a1b2c3d4e5f67890");

    const series = (await body(app, "/api/proxies/local/series")).data as Obj;
    expect(Object.keys(series.tokensPorSegundo)).toContain("claude");
  });

  test("usage_queue = false: a fila nunca é chamada", async () => {
    const spy = newSpy();
    const app = server(config({ usage_queue: false }), spy);
    await body(app, "/api/proxies/local");
    expect(mgmtCalls(spy).some((u) => u.includes("usage-queue"))).toBe(false);
    expect(mgmtCalls(spy).some((u) => u.includes("auth-files"))).toBe(true);
  });
});

describe("chave recusada (critério 6)", () => {
  test("primeiro 401 → chave recusada e nenhuma chamada seguinte à gerência", async () => {
    const spy = newSpy();
    let t = NOW;
    const app = server(config({ usage_queue: true }), spy, { refuse: true, now: () => t });
    const first = (await body(app, "/api/proxies/local")).data as Obj;
    expect(first.estado).toBe("chave recusada");
    expect(mgmtCalls(spy).length).toBe(1);
    t += 60_000; // cache expirado: nova coleta
    const second = (await body(app, "/api/proxies/local")).data as Obj;
    expect(second.estado).toBe("chave recusada");
    expect(mgmtCalls(spy).length).toBe(1);
  });
});

describe("estados (critério 7)", () => {
  test("ok: com chave, sem falhas recentes", async () => {
    const quiet: JournalReader = async () => "";
    const spy = newSpy();
    const app = createServer(config(), join(tmp, "pub"), {
      fetch: async (u) => json(u.includes("auth-files") ? JSON.stringify({ files: [JSON.parse(AUTH).files[0]] }) : "{}"),
      env: { CLIPROXY_MANAGEMENT_KEY: KEY },
      stateDir: join(tmp, "s"),
      journal: quiet,
      now: () => NOW,
    });
    void spy;
    const d = (await body(app, "/api/proxies/local")).data as Obj;
    expect(d).toMatchObject({ estado: "ok" });
    expect(d.motivo.length).toBeGreaterThan(0);
  });

  test("degradado: falha upstream, 5xx e conta em cooldown nos últimos 5 min", async () => {
    // a fixture termina às 19:52:43Z; as falhas upstream são de 19:19–19:20Z → só a conta em cooldown conta em NOW
    const d = (await body(server(config(), newSpy()), "/api/proxies/local")).data as Obj;
    expect(d.estado).toBe("degradado");
    expect(d.motivo).toContain("codex#0f9e8d7c6b5a4321");
    // relógio logo após a falha upstream das 19:20:02Z, sem gerência
    const at = Date.parse("2026-10-05T16:21:00-03:00");
    const up = (await body(server(config(), newSpy(), { env: {}, now: () => at }), "/api/proxies/local")).data as Obj;
    expect(up.estado).toBe("degradado");
    expect(up.motivo).toContain("falha(s) upstream");
    const five: JournalReader = async () =>
      '2026-10-05T16:52:50-03:00 h p[1]: [x] [id] [warn ] [gin_logger.go:101] 502 |  1s | 127.0.0.1 | POST    "/v1/messages"\n';
    const app5 = createServer(config(), join(tmp, "pub"), { fetch: makeFetch(newSpy()), env: {}, stateDir: join(tmp, "s5"), journal: five, now: () => NOW });
    const d5 = (await body(app5, "/api/proxies/local")).data as Obj;
    expect(d5.estado).toBe("degradado");
    expect(d5.motivo).toContain("5xx");
  });

  test("degradado: 4xx acima de 20% das gerações", async () => {
    const lines = Array.from({ length: 10 }, (_, i) => {
      const status = i < 3 ? 400 : 200;
      return `2026-10-05T16:52:${String(10 + i)}-03:00 h p[1]: [x] [id] [info ] [gin_logger.go:103] ${status} |  1s | 127.0.0.1 | POST    "/v1/messages?beta=true"`;
    }).join("\n");
    const app = createServer(config(), join(tmp, "pub"), { fetch: makeFetch(newSpy()), env: {}, stateDir: join(tmp, "s4"), journal: async () => lines, now: () => NOW });
    const d = (await body(app, "/api/proxies/local")).data as Obj;
    expect(d.estado).toBe("degradado");
    expect(d.motivo).toContain("4xx");
  });

  test("fora: conexão recusada em /v1/models", async () => {
    const spy = newSpy();
    const d = (await body(server(config(), spy, { down: true }), "/api/proxies/local")).data as Obj;
    expect(d.estado).toBe("fora");
    expect(d.motivo).toContain("/v1/models");
    expect(mgmtCalls(spy)).toEqual([]);
  });

  test("chave recusada e sem chave têm motivo", async () => {
    const r = (await body(server(config(), newSpy(), { refuse: true }), "/api/proxies/local")).data as Obj;
    expect(r.estado).toBe("chave recusada");
    expect(r.motivo.length).toBeGreaterThan(0);
    const n = (await body(server(config({ key_env: false }), newSpy(), { journal: async () => "" }), "/api/proxies/local")).data as Obj;
    expect(n.estado).toBe("sem chave");
  });

  test("falha do leitor de journal e exceções nunca derrubam a API", async () => {
    const app = createServer(config(), join(tmp, "pub"), {
      fetch: async () => {
        throw new Error("boom");
      },
      env: {},
      stateDir: join(tmp, "s6"),
      journal: async () => {
        throw new Error("sem journalctl");
      },
      now: () => NOW,
    });
    const res = await app.fetch(new Request("http://localhost/api/proxies"));
    expect(res.status).toBe(200);
    expect(Array.isArray(await res.json())).toBe(true);
  });
});

describe("proxy de VM", () => {
  test("lê o journal pelo SshRunner injetável e pede só o trecho desde a última coleta", async () => {
    const scripts: string[] = [];
    const ssh: SshRunner = async (host, script) => {
      scripts.push(`${host}\n${script}`);
      const calm = [1, 2]
        .map((i) => `2026-10-05T16:52:0${i}-03:00 h p[1]: [x] [id] [info ] [gin_logger.go:103] 200 |  1s | 127.0.0.1 | POST    "/v1/messages"`)
        .join("\n");
      return { code: 0, stdout: `### proxy-journal cliproxy\n${calm}\n`, stderr: "" };
    };
    const spy = newSpy();
    const app = server(config(), spy, { ssh });
    const d = (await body(app, "/api/proxies/planner")).data as Obj;
    expect(scripts.length).toBe(1);
    expect(scripts[0]).toContain("planner\n");
    expect(scripts[0]).toMatch(/journalctl -u 'cliproxy' -o short-iso --since '[^']+' --no-pager/);
    expect(scripts[0]).not.toContain("--user");
    expect(d.estado).toBe("sem chave");
    expect(mgmtCalls(spy)).toEqual([]);
    expect(d.janelas.find((w: Obj) => w.janelaMin === 60).total).toBe(2);
  });

  test("ssh inacessível vira estado fora, sem exceção", async () => {
    const ssh: SshRunner = async () => ({ code: 255, stdout: "", stderr: "x" });
    const d = (await body(server(config(), newSpy(), { ssh }), "/api/proxies/planner")).data as Obj;
    expect(d.estado).toBe("fora");
  });

  test("buildScript inclui a seção do journal do cliproxy desde a última coleta", () => {
    const s = buildScript([], [{ unit: "cliproxy", scope: "system", sinceMs: Date.parse("2026-10-05T19:00:00Z") }]);
    expect(s).toContain("### proxy-journal cliproxy");
    expect(s).toContain("journalctl -u 'cliproxy' -o short-iso --since '2026-10-05 19:00:00 UTC' --no-pager");
    expect(buildScript([])).not.toContain("proxy-journal");
  });
});

describe("rotas /api/proxies (critério 8)", () => {
  test("resumo, detalhe e séries; 404 para desconhecido e subrota inválida", async () => {
    const app = server(config(), newSpy());
    const list = (await body(app, "/api/proxies")).data as Obj[];
    expect(list.map((p) => p.name)).toEqual(["local", "planner"]);
    expect(Object.keys(list[0] ?? {})).toEqual(expect.arrayContaining(["estado", "motivo", "reqPorMin", "p95Ms", "erroPct", "provedores"]));
    const detail = (await body(app, "/api/proxies/local")).data as Obj;
    expect(detail.janelas.map((w: Obj) => w.janelaMin)).toEqual([1, 5, 60]);
    expect(detail.falhasUpstream.length).toBeLessThanOrEqual(20);
    const series = (await body(app, "/api/proxies/local/series")).data as Obj;
    expect(series.t.length).toBe(60);
    expect(series.reqPorMin.length).toBe(60);
    expect(series.p95Ms.length).toBe(60);
    expect(series.erros.length).toBe(60);
    expect((await body(app, "/api/proxies/nao-existe")).status).toBe(404);
    expect((await body(app, "/api/proxies/local/outra")).status).toBe(404);
  });

  test("cache de 10 s: segunda chamada não relê; após 10 s relê", async () => {
    const spy = newSpy();
    let t = NOW;
    let reads = 0;
    const app = createServer(config(), join(tmp, "pub"), {
      fetch: makeFetch(spy),
      env: {},
      stateDir: join(tmp, "s7"),
      journal: async () => (reads++, JOURNAL),
      now: () => t,
    });
    await body(app, "/api/proxies/local");
    t += 9_000;
    await body(app, "/api/proxies/local");
    await body(app, "/api/proxies");
    expect(reads).toBe(1);
    t += 2_000;
    await body(app, "/api/proxies/local");
    expect(reads).toBe(2);
  });

  test("releitura incremental não duplica linhas do mesmo segundo", async () => {
    let t = NOW;
    // leitor fiel ao journalctl: só devolve linhas a partir de `since`
    const sinceReader: JournalReader = async (_j, since) =>
      JOURNAL.split("\n").filter((l) => (parseIso(l.split(" ")[0] ?? "") ?? 0) >= since).join("\n");
    const app = createServer(config(), join(tmp, "pub"), { fetch: makeFetch(newSpy()), env: {}, stateDir: join(tmp, "s8"), journal: sinceReader, now: () => t });
    const a = (await body(app, "/api/proxies/local")).data as Obj;
    t += 11_000;
    const b = (await body(app, "/api/proxies/local")).data as Obj;
    const total = (d: Obj): number => d.janelas.find((w: Obj) => w.janelaMin === 60).total;
    expect(total(a)).toBeGreaterThan(0);
    expect(total(b)).toBe(total(a));
  });
});
