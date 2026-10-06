// Testes ocultos do caso 05 (F6 do observatório, parte da API; o agente não os vê). Tirados de
// test/aggregates.test.ts do commit 02a1371 do observatório e reescritos para o contrato público:
// as rotas GET /api/aggregates?dias=N e GET /api/alerts pelo handler de createServer, a config pelo
// loadConfig de um TOML (`[alertas] usd_dia`) e só os campos que a tarefa nomeia. Nada de nome
// interno de src/aggregates/ (computeAggregates, computeAlerts, createAggCache, FileReader) nem
// relógio injetado: a tarefa não fixa esses nomes. As fixtures de run são geradas aqui com
// timestamps relativos ao agora, e cada run tem um único `ts` (o dia dele não depende da hora).
// O que a tarefa deixa livre (formato de `dia`, valores de `tipo`, nível de cada regra, a chave de
// `errosFrequentes`, a ordem das listas) não é cobrado; o critério 3 (leitura sem payload, cache
// por arquivo) só se vê por dentro e fica com os testes do agente.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { createServer } from "../src/server.ts";

const tmp = mkdtempSync(join(tmpdir(), "obs-oraculo-f6-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const DAY_S = 86_400;
const MARCA = "PAYLOAD-NAO-DEVE-SAIR-NA-API";
type Ev = Record<string, unknown>;

/** Grava um run (`.ai/runs/<id>/events.jsonl`) sob a raiz do projeto. */
function run(root: string, id: string, events: Ev[]): void {
  const dir = join(root, ".ai", "runs", id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "events.jsonl"), `${events.map((e) => JSON.stringify(e)).join("\n")}\n`);
}

/** Config real (TOML + loadConfig): o projeto `name` em `root`, mais o trecho extra. */
function configFile(name: string, root: string, extra = ""): string {
  const path = join(tmp, `${name}.toml`);
  writeFileSync(path, `port = 0\n\n[[projects]]\nname = "${name}"\nroot = "${root}"\n${extra}`);
  return path;
}

type Deps = Parameters<typeof createServer>[2];
function server(name: string, root: string, extra = "", deps?: Deps): (path: string) => Promise<Response> {
  const app = createServer(loadConfig(configFile(name, root, extra)), undefined, deps);
  return async (path) => await app.fetch(new Request(`http://localhost${path}`));
}

function llm(ts: number, agent: string, model: string, inTokens: number, outTokens: number, usd: number, extra: Ev = {}): Ev {
  return { ts, kind: "llm_call", agent, model, iteration: 1, inTokens, outTokens, usd, ...extra };
}

// ---------------------------------------------------------------- agregados

interface PorDia {
  dia: string;
  usd: number;
  tokens: number;
  runs: number;
  concluidos: number;
  falhos: number;
}
interface PorModelo {
  modelo: string;
  chamadas: number;
  usd: number;
  tokens: number;
  cacheHitRate: number;
  duracaoMediaMs: number | null;
  fallbacks: number;
}
interface Agregados {
  porDia: PorDia[];
  porModelo: PorModelo[];
  porPapel: { agente: string; chamadas: number; usd: number }[];
  porProjeto: { projeto: string; runs: number; usd: number }[];
  desfechos: Record<string, number>;
  classesDeFalha: Record<string, number>;
  errosFrequentes: { chave: string; n: number; exemplo: string }[];
}

// Runs do projeto "agg" (um `ts` por run): B há 1 h (failed_), A há 2 dias (completed), D há 3 dias
// (agêntico, halted_), E há 5 dias (completed), C há 10 dias (fora de qualquer janela pedida).
const N = Math.floor(Date.now() / 1000);
const aggRoot = join(tmp, "agg");
{
  const a = N - 2 * DAY_S;
  run(aggRoot, "r-a", [
    { ts: a, kind: "run_start", task: "# Tarefa A" },
    llm(a, "main", "m-a", 1000, 100, 0.5, { cachedTokens: 400, durationMs: 2000, input: [{ role: "user", content: MARCA }], output: MARCA }),
    llm(a, "reviewer", "m-b", 500, 50, 0.25),
    { ts: a, kind: "run_end", outcome: "completed" },
  ]);
  const b = N - 3600;
  run(aggRoot, "r-b", [
    { ts: b, kind: "run_start", task: "# Tarefa B" },
    llm(b, "implementer", "m-a", 2000, 200, 1, { cachedTokens: 0, durationMs: 4000 }),
    { ts: b, kind: "model_fallback", from: "m-a", to: "m-b", status: 429, detail: "quota" },
    llm(b, "implementer", "m-b", 300, 30, 0.125),
    { ts: b, kind: "tool_call", agent: "implementer", tool: "run_command", args: "{}", result: "ERROR: arquivo src/a.ts linha 12 não existe" },
    { ts: b, kind: "tool_call", agent: "implementer", tool: "run_command", args: "{}", result: "ERROR: arquivo test/b.ts linha 345 não existe" },
    { ts: b, kind: "tool_call", agent: "implementer", tool: "run_command", args: "{}", result: "ERROR: arquivo x/c.ts linha 7 não existe" },
    { ts: b, kind: "tool_call", agent: "implementer", tool: "read_file", args: "{}", result: "ERROR: arquivo src/d.ts linha 9 não existe" },
    { ts: b, kind: "tool_call", agent: "implementer", tool: "write_file", args: "{}", result: "BLOCKED: fora do escopo" },
    { ts: b, kind: "tool_call", agent: "implementer", tool: "write_file", args: "{}", result: "ok" },
    { ts: b, kind: "run_end", outcome: "failed_validation", failureClass: "validation" },
  ]);
  const d = N - 3 * DAY_S;
  run(aggRoot, "r-d", [
    { ts: d, kind: "agentic_run_start", task: "# Tarefa D" },
    llm(d, "main", "m-c", 100, 10, 0.0625),
    { ts: d, kind: "agentic_run_end", outcome: "halted_budget", failureClass: "budget", spend: { usdEquivalent: 0.0625, tokens: 110 } },
  ]);
  const e = N - 5 * DAY_S;
  run(aggRoot, "r-e", [
    { ts: e, kind: "run_start", task: "# Tarefa E" },
    llm(e, "main", "m-c", 200, 20, 0.25),
    { ts: e, kind: "run_end", outcome: "completed" },
  ]);
  const c = N - 10 * DAY_S;
  run(aggRoot, "r-c", [
    { ts: c, kind: "run_start", task: "# Tarefa C" },
    llm(c, "main", "m-a", 9000, 900, 100),
    { ts: c, kind: "tool_call", agent: "main", tool: "run_command", args: "{}", result: "ERROR: antigo 1" },
    { ts: c, kind: "run_end", outcome: "completed" },
  ]);
}
const aggGet = server("agg", aggRoot);

async function agregados(dias: number): Promise<Agregados> {
  const res = await aggGet(`/api/aggregates?dias=${dias}`);
  expect(res.status).toBe(200);
  return (await res.json()) as Agregados;
}
const sum = <T>(xs: T[], f: (x: T) => number): number => xs.reduce((s, x) => s + f(x), 0);

describe("oráculo F6: GET /api/aggregates?dias=7", () => {
  test("C1 forma: os sete campos do contrato", async () => {
    const g = await agregados(7);
    for (const k of ["porDia", "porModelo", "porPapel", "porProjeto", "errosFrequentes"] as const) expect(Array.isArray(g[k])).toBe(true);
    for (const k of ["desfechos", "classesDeFalha"] as const) {
      expect(typeof g[k]).toBe("object");
      expect(Array.isArray(g[k])).toBe(false);
    }
  });

  test("C1 porModelo: chamadas, usd, tokens, cacheHitRate, duracaoMediaMs (null sem durationMs) e fallbacks", async () => {
    const g = await agregados(7);
    const m = (nome: string): PorModelo => {
      const row = g.porModelo.find((x) => x.modelo === nome);
      if (row === undefined) throw new Error(`modelo ${nome} ausente em porModelo`);
      return row;
    };
    expect(g.porModelo.some((x) => x.modelo === "m-a" && x.usd > 99)).toBe(false);
    expect(m("m-a")).toMatchObject({ chamadas: 2, tokens: 3300, duracaoMediaMs: 3000 });
    expect(m("m-a").usd).toBeCloseTo(1.5, 9);
    // 400 em cache de 3000 de entrada (fração ou porcentagem)
    const rate = m("m-a").cacheHitRate;
    expect(Math.abs(rate - 400 / 3000) < 1e-6 || Math.abs(rate - 40000 / 3000) < 1e-4).toBe(true);
    expect(m("m-b")).toMatchObject({ chamadas: 2, tokens: 880, duracaoMediaMs: null });
    expect(m("m-b").usd).toBeCloseTo(0.375, 9);
    expect(m("m-c")).toMatchObject({ chamadas: 2, tokens: 330 });
    expect(m("m-c").usd).toBeCloseTo(0.3125, 9);
    // um model_fallback na janela (o modelo creditado, de origem ou destino, a tarefa não fixa)
    expect(sum(g.porModelo, (x) => x.fallbacks)).toBe(1);
  });

  test("C1 porPapel e porProjeto somam os llm_call da janela", async () => {
    const g = await agregados(7);
    const papel = (a: string) => g.porPapel.find((x) => x.agente === a);
    expect(papel("main")?.chamadas).toBe(3);
    expect(papel("main")?.usd).toBeCloseTo(0.8125, 9);
    expect(papel("implementer")?.chamadas).toBe(2);
    expect(papel("implementer")?.usd).toBeCloseTo(1.125, 9);
    expect(papel("reviewer")?.chamadas).toBe(1);
    expect(papel("reviewer")?.usd).toBeCloseTo(0.25, 9);
    expect(g.porProjeto).toHaveLength(1);
    expect(g.porProjeto[0]?.projeto).toBe("agg");
    expect(g.porProjeto[0]?.runs).toBe(4);
    expect(g.porProjeto[0]?.usd).toBeCloseTo(2.1875, 9);
  });

  test("C1 porDia: soma da janela (fora dela, nada) e um dia por run", async () => {
    const g = await agregados(7);
    expect(g.porDia.length).toBeGreaterThanOrEqual(4);
    expect(g.porDia.length).toBeLessThanOrEqual(8);
    for (const d of g.porDia) expect(typeof d.dia).toBe("string");
    expect(sum(g.porDia, (d) => d.usd)).toBeCloseTo(2.1875, 9);
    expect(sum(g.porDia, (d) => d.tokens)).toBe(3300 + 880 + 330);
    expect(sum(g.porDia, (d) => d.runs)).toBe(4);
    expect(sum(g.porDia, (d) => d.concluidos)).toBe(2);
    expect(sum(g.porDia, (d) => d.falhos)).toBe(2);
    const dia = (usd: number) => g.porDia.find((d) => Math.abs(d.usd - usd) < 1e-9);
    expect(dia(1.125)).toMatchObject({ runs: 1, falhos: 1, concluidos: 0 });
    expect(dia(0.75)).toMatchObject({ runs: 1, concluidos: 1, falhos: 0 });
    expect(dia(0.0625)).toMatchObject({ runs: 1, falhos: 1, concluidos: 0 });
    expect(dia(0.25)).toMatchObject({ runs: 1, concluidos: 1, falhos: 0 });
  });

  test("C1 desfechos e classesDeFalha da janela", async () => {
    const g = await agregados(7);
    expect(g.desfechos).toEqual({ completed: 2, failed_validation: 1, halted_budget: 1 });
    expect(g.classesDeFalha).toEqual({ validation: 1, budget: 1 });
  });

  test("C1 ?dias=4 encolhe a janela (o run de 5 dias sai)", async () => {
    const g = await agregados(4);
    expect(sum(g.porDia, (d) => d.usd)).toBeCloseTo(1.9375, 9);
    expect(sum(g.porDia, (d) => d.runs)).toBe(3);
    expect(g.desfechos).toEqual({ completed: 1, failed_validation: 1, halted_budget: 1 });
    expect(g.porDia.length).toBeLessThan((await agregados(7)).porDia.length);
  });

  test("C2 errosFrequentes: ERROR/BLOCKED agrupados por tipo + ferramenta + mensagem sem números e caminhos", async () => {
    const g = await agregados(7);
    const erros = g.errosFrequentes;
    // run_command ×3 (mesma mensagem a menos de caminho e número), read_file ×1, write_file BLOCKED ×1
    expect(erros.map((e) => e.n).sort((x, y) => y - x)).toEqual([3, 1, 1]);
    const tres = erros.find((e) => e.n === 3);
    expect(tres?.exemplo).toContain("não existe");
    expect(tres?.chave).toContain("run_command");
    expect(erros.some((e) => e.chave.includes("write_file") && e.exemplo.includes("fora do escopo"))).toBe(true);
    expect(erros.some((e) => e.chave.includes("read_file"))).toBe(true);
    expect(new Set(erros.map((e) => e.chave)).size).toBe(3);
    for (const e of erros) expect(e.exemplo).not.toContain("antigo");
  });

  test("C3 (parte visível) a resposta não carrega o texto dos payloads (input/output)", async () => {
    const res = await aggGet("/api/aggregates?dias=7");
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain(MARCA);
  });
});

// ---------------------------------------------------------------- alertas

interface Alerta {
  nivel: string;
  tipo: string;
  alvo: string;
  motivo: string;
  desde: string;
}

async function alertas(get: (p: string) => Promise<Response>): Promise<Alerta[]> {
  const res = await get("/api/alerts");
  expect(res.status).toBe(200);
  const body: unknown = await res.json();
  expect(Array.isArray(body)).toBe(true);
  const list = body as Alerta[];
  for (const a of list) {
    expect(["critico", "atencao"]).toContain(a.nivel);
    expect(typeof a.tipo).toBe("string");
    expect(a.tipo.length).toBeGreaterThan(0);
    expect(typeof a.alvo).toBe("string");
    expect(typeof a.motivo).toBe("string");
    expect(Number.isNaN(Date.parse(a.desde))).toBe(false);
  }
  // ordenada por gravidade: nenhum "atencao" antes de um "critico"
  const niveis = list.map((a) => a.nivel);
  const ultimoCritico = niveis.lastIndexOf("critico");
  const primeiroAtencao = niveis.indexOf("atencao");
  if (ultimoCritico >= 0 && primeiroAtencao >= 0) expect(primeiroAtencao).toBeGreaterThan(ultimoCritico);
  return list;
}

const fala = (a: Alerta, alvo: string): boolean => a.alvo.includes(alvo) || a.motivo.includes(alvo);
const sobre = (list: Alerta[], alvo: string): Alerta[] => list.filter((a) => fala(a, alvo));

/** Espera passar a meia-noite (UTC e local) quando ela está a menos de 30 s: "gasto do dia" fica estável. */
async function longeDaMeiaNoite(): Promise<void> {
  for (;;) {
    const t = Date.now();
    const d = new Date(t);
    const utc = DAY_S * 1000 - (t % (DAY_S * 1000));
    const local = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime() - t;
    const falta = Math.min(utc, local);
    if (falta > 30_000) return;
    await Bun.sleep(falta + 1000);
  }
}

describe("oráculo F6: GET /api/alerts — runs", () => {
  const root = join(tmp, "al");
  const m = (min: number): number => N - min * 60;
  run(root, "r-parado", [{ ts: m(60), kind: "run_start", task: "# P" }, llm(m(40), "main", "m-a", 10, 1, 0.01)]);
  run(root, "r-ativo", [{ ts: m(10), kind: "run_start", task: "# A" }, llm(m(5), "main", "m-a", 10, 1, 0.01)]);
  run(root, "r-falhou", [
    { ts: m(70), kind: "run_start", task: "# F" },
    { ts: m(60), kind: "run_end", outcome: "failed_tests", failureClass: "tests" },
  ]);
  run(root, "r-halted", [
    { ts: m(180), kind: "agentic_run_start", task: "# H" },
    { ts: m(120), kind: "agentic_run_end", outcome: "halted_budget", failureClass: "budget" },
  ]);
  run(root, "r-falhou-antigo", [
    { ts: m(31 * 60), kind: "run_start", task: "# FA" },
    { ts: m(30 * 60), kind: "run_end", outcome: "failed_tests", failureClass: "tests" },
  ]);
  run(root, "r-ok", [
    { ts: m(120), kind: "run_start", task: "# OK" },
    { ts: m(40), kind: "run_end", outcome: "completed" },
  ]);
  const get = server("al", root);

  test("C4 run sem fim e sem evento há > 30 min alerta; run com evento recente não", async () => {
    const list = await alertas(get);
    expect(sobre(list, "r-parado").length).toBeGreaterThanOrEqual(1);
    expect(sobre(list, "r-ativo")).toEqual([]);
  });

  test("C4 run failed_*/halted_* nas últimas 24 h alerta; mais antigo ou completed não", async () => {
    const list = await alertas(get);
    expect(sobre(list, "r-falhou").filter((a) => !fala(a, "r-falhou-antigo")).length).toBeGreaterThanOrEqual(1);
    expect(sobre(list, "r-halted").length).toBeGreaterThanOrEqual(1);
    expect(sobre(list, "r-falhou-antigo")).toEqual([]);
    expect(sobre(list, "r-ok")).toEqual([]);
  });

  test("C4 só esses três runs alertam (sem VM, proxy nem gasto alto)", async () => {
    const list = await alertas(get);
    expect(list).toHaveLength(3);
  });

  test("C4 sem projetos nem fontes: lista vazia", async () => {
    const vazio = join(tmp, "vazio");
    mkdirSync(vazio, { recursive: true });
    expect(await alertas(server("vazio", vazio))).toEqual([]);
  });
});

describe("oráculo F6: GET /api/alerts — gasto do dia ([alertas] usd_dia, padrão 20)", () => {
  async function comGasto(nome: string, usd: number, extra = ""): Promise<Alerta[]> {
    await longeDaMeiaNoite();
    const root = join(tmp, nome);
    const t = Date.now() / 1000;
    run(root, `r-${nome}`, [
      { ts: t, kind: "run_start", task: "# G" },
      llm(t, "main", "m-a", 1000, 100, usd),
      { ts: t, kind: "run_end", outcome: "completed" },
    ]);
    return await alertas(server(nome, root, extra));
  }

  test("C4 gasto de hoje acima do padrão 20 alerta; abaixo não", async () => {
    expect(await comGasto("g25", 25)).toHaveLength(1);
    expect(await comGasto("g15", 15)).toEqual([]);
  }, 70_000);

  test("C4 o limite vem de [alertas] usd_dia", async () => {
    expect(await comGasto("g25-lim50", 25, "\n[alertas]\nusd_dia = 50\n")).toEqual([]);
    expect(await comGasto("g15-lim10", 15, "\n[alertas]\nusd_dia = 10\n")).toHaveLength(1);
  }, 70_000);
});

describe("oráculo F6: GET /api/alerts — VM e proxy (sondas injetadas do servidor, sem rede)", () => {
  test("C4 VM inacessível alerta", async () => {
    const root = join(tmp, "vm");
    mkdirSync(root, { recursive: true });
    const get = server("vm", root, '\n[[vms]]\nname = "vm-x"\nssh = "host-x"\n', {
      ssh: async () => ({ code: 255, stdout: "", stderr: "ssh: connect to host host-x port 22: Connection refused" }),
    });
    const list = await alertas(get);
    expect(sobre(list, "vm-x").length).toBeGreaterThanOrEqual(1);
  });

  test("C4 proxy fora e proxy com conta usage_limit_reached alertam; proxy sem chave não", async () => {
    const root = join(tmp, "px");
    mkdirSync(root, { recursive: true });
    const auth = JSON.stringify({
      files: [
        { auth_index: "a1", provider: "codex", status: "error", status_message: "usage_limit_reached", unavailable: true },
        { auth_index: "b2", provider: "claude", status: "ready", status_message: "ok", unavailable: false },
      ],
    });
    const extra = [
      "",
      "[[proxies]]",
      'name = "px-fora"',
      'url = "http://127.0.0.1:9"',
      'journal = "user:cliproxy"',
      "",
      "[[proxies]]",
      'name = "px-semchave"',
      'url = "http://127.0.0.1:8"',
      'journal = "user:cliproxy"',
      "",
      "[[proxies]]",
      'name = "px-conta"',
      'url = "http://127.0.0.1:7"',
      'journal = "user:cliproxy"',
      'key_env = "PX_KEY"',
      "",
    ].join("\n");
    const get = server("px", root, extra, {
      env: { PX_KEY: "k" },
      stateDir: join(tmp, "px-state"),
      journal: async () => "",
      fetch: async (u: string) => {
        if (u.startsWith("http://127.0.0.1:9")) throw new Error("connection refused");
        return new Response(u.includes("/auth-files") ? auth : "{}", { status: 200, headers: { "content-type": "application/json" } });
      },
    });
    const list = await alertas(get);
    expect(sobre(list, "px-fora").length).toBeGreaterThanOrEqual(1);
    expect(sobre(list, "px-conta").length).toBeGreaterThanOrEqual(1);
    expect(sobre(list, "px-semchave")).toEqual([]);
  });
});
