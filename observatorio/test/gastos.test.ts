// Relatório "Gastos" e resumo pelo modelo barato (ADR-0040 do hx): agregação, privacidade,
// cache por hash e limiar, falha suave, prompt incremental, compactação e orçamento.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { computeGastos, gastosReport, type GastosReport } from "../src/gastos/report.ts";
import {
  compor,
  custoContexto,
  type FetchFn,
  gerarResumo,
  readHistorico,
  type ResumoDeps,
  type ResumoEntry,
  validar,
  aparar,
} from "../src/gastos/resumo.ts";
import { resolveGastosLlm } from "../src/gastos/llm-config.ts";
import { createServer } from "../src/server.ts";
import { ccFixture } from "./cc-fixture.ts";

const NO_GIT = (): null => null;
const NOW = Date.parse("2026-10-08T12:00:00Z");
const sec = (iso: string): number => Date.parse(iso) / 1000;

function writeRun(proj: string, runId: string, events: Record<string, unknown>[], report?: Record<string, unknown>): void {
  const dir = join(proj, ".ai", "runs", runId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "events.jsonl"), events.map((e) => JSON.stringify(e)).join("\n") + "\n");
  if (report) writeFileSync(join(dir, "report.json"), JSON.stringify(report));
}

const call = (iso: string, model: string, usd: number, inT = 1000, cached = 500): Record<string, unknown> => ({
  ts: sec(iso),
  kind: "llm_call",
  agent: "implementer",
  model,
  usd,
  inTokens: inT,
  outTokens: 100,
  cachedTokens: cached,
  input: "PROMPT SECRETO",
});

/** HX_HOME com uma sessão do CC (US$ 2,50) e um projeto com 4 runs. */
function fixture(): { home: string; proj: string; projects: { name: string; root: string }[] } {
  const f = ccFixture();
  const proj = f.proj;
  const start = (iso: string) => ({ ts: sec(iso), kind: "agentic_run_start", task: "SEGREDO tarefa privada /home/x/arquivo.ts" });
  writeRun(
    proj,
    "20261008T100000-aaa111",
    [start("2026-10-08T10:00:00Z"), call("2026-10-08T10:05:00Z", "claude-sonnet-5", 0.6), call("2026-10-08T10:06:00Z", "gpt-5.6-terra", 0.4, 2000, 0), { ts: sec("2026-10-08T10:10:00Z"), kind: "agentic_run_end", outcome: "completed" }],
    { outcome: "completed", spend: { usdEquivalent: 1 } },
  );
  writeRun(
    proj,
    "20261008T103000-bbb222",
    [start("2026-10-08T10:30:00Z"), call("2026-10-08T10:31:00Z", "claude-sonnet-5", 0.5), { ts: sec("2026-10-08T10:40:00Z"), kind: "agentic_run_end", outcome: "halted_max_iterations" }],
    { outcome: "halted_max_iterations", spend: { usdEquivalent: 0.5 } },
  );
  writeRun(proj, "20261008T113000-ccc333", [start("2026-10-08T11:30:00Z"), call("2026-10-08T11:31:00Z", "claude-haiku-4-5-20251001", 0.2)]);
  // fora da janela de 24h
  writeRun(
    proj,
    "20261002T100000-ddd444",
    [start("2026-10-02T10:00:00Z"), call("2026-10-02T10:01:00Z", "claude-sonnet-5", 9)],
    { outcome: "failed_validation", spend: { usdEquivalent: 9 } },
  );
  return { home: f.home, proj, projects: [{ name: basename(proj), root: proj }] };
}

describe("agregação (C7)", () => {
  test("total = CC + hx, desfechos, modelos (CC rotulado), mais caros e desperdício", () => {
    const { home, projects } = fixture();
    const g = computeGastos({ periodo: "24h", now: NOW, home, projects, git: NO_GIT });
    // runs em 24h: aaa (1,00), bbb (0,50), ccc (0,20 rodando) e o da fixture do CC (0,75)
    expect(g.hx.usd).toBeCloseTo(2.45, 9);
    expect(g.hx.porDesfecho).toEqual({ completed: 2, halted_max_iterations: 1, running: 1 });
    // CC: sessão vista antes da janela? firstSeen 09:00 de hoje, dentro das 24h → custo inteiro
    expect(g.cc).toMatchObject({ sessoes: 1, modelos: ["claude-opus-4-1"], efforts: ["high"], apiMs: 120_000, usd: 2.5 });
    expect(g.total.usd).toBeCloseTo(4.95, 9);
    expect(g.maisCaros.map((r) => [r.runId, r.outcome])).toEqual([
      ["20261008T100000-aaa111", "completed"],
      ["20261008T093000-abc123", "completed"],
      ["20261008T103000-bbb222", "halted_max_iterations"],
    ]);
    expect(g.desperdicio.usd).toBeCloseTo(0.5, 9);
    expect(g.desperdicio.runs).toBe(1);
    const sonnet = g.porModelo.find((m) => m.modelo === "claude-sonnet-5");
    expect(sonnet).toMatchObject({ origem: "hx", chamadas: 2, tokens: 2200, cacheHitRate: 0.5 });
    expect(sonnet?.usd).toBeCloseTo(1.1, 9);
    expect(sonnet?.serieHoras.length).toBe(24);
    expect(sonnet?.serieHoras.at(-2)).toBeCloseTo(1.1, 9); // 10h-11h
    const cc = g.porModelo.find((m) => m.origem === "cc");
    expect(cc).toMatchObject({ modelo: "claude-opus-4-1", tokens: null, usd: 2.5 });
    expect(cc?.nota).toContain("OpenTelemetry");
  });

  test("período 7d inclui o run antigo; 'all' sem início", () => {
    const { home, projects } = fixture();
    const g = computeGastos({ periodo: "7d", now: NOW, home, projects, git: NO_GIT });
    expect(g.hx.porDesfecho.failed_validation).toBe(1);
    expect(g.desperdicio.usd).toBeCloseTo(9.5, 9);
    expect(computeGastos({ periodo: "all", now: NOW, home, projects, git: NO_GIT }).desde).toBeNull();
  });

  test("delta desde a mudança anterior fica em $HX_HOME/observatorio", () => {
    const { home, proj, projects } = fixture();
    const a = gastosReport({ periodo: "24h", now: NOW, home, projects, git: NO_GIT });
    expect(a.delta.usd).toBeNull();
    writeRun(proj, "20261008T115000-eee555", [{ ts: sec("2026-10-08T11:50:00Z"), kind: "agentic_run_start", task: "x" }, call("2026-10-08T11:51:00Z", "claude-sonnet-5", 1.25)]);
    const b = gastosReport({ periodo: "24h", now: NOW + 60_000, home, projects, git: NO_GIT });
    expect(b.delta.usd).toBeCloseTo(1.25, 6);
    expect(b.delta.desde).toBe(new Date(NOW).toISOString());
    // sem mudança: o delta continua o da última mudança
    const c = gastosReport({ periodo: "24h", now: NOW + 120_000, home, projects, git: NO_GIT });
    expect(c.delta.usd).toBeCloseTo(1.25, 6);
  });

  test("GET /api/gastos valida o período", async () => {
    const { home } = fixture();
    const app = createServer({ port: 0, projects: [] }, undefined, { env: { HX_HOME: home }, now: () => NOW, sessions: { git: NO_GIT } });
    expect((await app.fetch(new Request("http://x/api/gastos?period=ontem"))).status).toBe(400);
    const g = (await (await app.fetch(new Request("http://x/api/gastos?period=24h"))).json()) as GastosReport;
    expect(g.periodo).toBe("24h");
    expect(g.total.ccUsd).toBe(2.5);
  });
});

// ---------- modelo falso ----------

interface FakeLlm {
  fetch: FetchFn;
  bodies: Record<string, unknown>[];
  calls: () => number;
}

function fakeLlm(reply: (system: string, user: string) => { status?: number; text?: string } = () => ({})): FakeLlm {
  const bodies: Record<string, unknown>[] = [];
  const fetch: FetchFn = async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as { messages: { content: string }[]; model: string };
    bodies.push(body as unknown as Record<string, unknown>);
    const system = body.messages[0]?.content ?? "";
    const user = body.messages[1]?.content ?? "";
    const r = reply(system, user);
    if (r.status && r.status !== 200) return new Response("no", { status: r.status });
    const text =
      r.text ??
      (system.includes("rolling memory")
        ? "Memória: gasto subiu e o desperdício caiu."
        : JSON.stringify({ resumo: "O gasto subiu. O desperdício caiu.", sugestoes: [{ texto: "Corte runs longos", porque: "38% do custo veio de um run." }] }));
    return Response.json({ model: body.model, choices: [{ message: { content: text } }], usage: { prompt_tokens: 100, completion_tokens: 20 } });
  };
  return { fetch, bodies, calls: () => bodies.length };
}

function deps(home: string, llm: FakeLlm, over: Partial<ResumoDeps> = {}): ResumoDeps {
  return {
    home,
    fetch: llm.fetch,
    llm: { baseUrl: "http://proxy/v1", apiKey: "k", modelos: ["claude-haiku-4-5-20251001", "claude-sonnet-5"] },
    config: { limiarUsd: 1, orcamentoTokens: 3000, janela: 3 },
    now: () => NOW,
    ...over,
  };
}

function report(home: string, projects: { name: string; root: string }[], now = NOW): GastosReport {
  return gastosReport({ periodo: "24h", now, home, projects, git: NO_GIT });
}

describe("resumo: privacidade e formato (C7, C8)", () => {
  test("o modelo só recebe números agregados: sem tarefa, prompt, caminhos", async () => {
    const { home, proj, projects } = fixture();
    const llm = fakeLlm();
    const r = await gerarResumo(report(home, projects), deps(home, llm));
    expect(r.resumo?.resumo).toBe("O gasto subiu. O desperdício caiu.");
    expect(r.resumo?.sugestoes).toEqual([{ texto: "Corte runs longos", porque: "38% do custo veio de um run." }]);
    const sent = JSON.stringify(llm.bodies);
    for (const proibido of ["SEGREDO", "PROMPT SECRETO", "arquivo.ts", proj, "/home/", "\\\"task\\\"", "\\\"input\\\"", "transcript"])
      expect(sent).not.toContain(proibido);
    expect(sent).toContain("aaa111"); // id curto do run
    expect(sent).not.toContain("20261008T100000-aaa111");
  });

  test("resposta longa: tenta de novo uma vez e, se seguir longa, apara", async () => {
    const { home, projects } = fixture();
    const longo = JSON.stringify({
      resumo: "Um. Dois. Três. Quatro. Cinco.",
      sugestoes: [1, 2, 3, 4].map((i) => ({ texto: `faça ${i}`, porque: `Porque ${i}. E mais.` })),
    });
    const llm = fakeLlm(() => ({ text: longo }));
    const r = await gerarResumo(report(home, projects), deps(home, llm));
    expect(llm.calls()).toBe(2);
    expect(r.resumo?.resumo).toBe("Um. Dois. Três.");
    expect(r.resumo?.sugestoes.length).toBe(3);
    expect(r.resumo?.sugestoes[0]?.porque).toBe("Porque 1.");
  });

  test("sem sugestões: o resumo diz 'Sem sugestões.'", () => {
    const v = validar(JSON.stringify({ resumo: "Tudo estável.", sugestoes: [] }));
    expect(v.ok).toBe(true);
    if (v.ok) expect(aparar(v).resumo).toBe("Tudo estável. Sem sugestões.");
  });

  test("falha suave: sem cota (429 em toda a cadeia) e JSON inválido devolvem os números com motivo", async () => {
    const { home, projects } = fixture();
    const semCota = fakeLlm(() => ({ status: 429 }));
    const a = await gerarResumo(report(home, projects), deps(home, semCota));
    expect(semCota.calls()).toBe(2); // haiku e a reserva
    expect(a.resumo).toBeNull();
    expect(a.motivo).toContain("sem cota");
    const lixo = fakeLlm(() => ({ text: "não sei" }));
    const b = await gerarResumo(report(home, projects), deps(home, lixo));
    expect(b.resumo).toBeNull();
    expect(b.motivo).toContain("JSON");
  });

  test("endpoint nunca falha: sem proxy devolve dados e motivo", async () => {
    const { home } = fixture();
    const app = createServer({ port: 0, projects: [] }, undefined, {
      env: { HX_HOME: home },
      now: () => NOW,
      sessions: { git: NO_GIT },
      fetch: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    const res = await app.fetch(new Request("http://x/api/gastos/resumo?period=24h", { method: "POST", headers: { "x-observatorio-acao": "1" } }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { resumo: unknown; motivo: string; dados: GastosReport; modelo: string };
    expect(body.resumo).toBeNull();
    expect(body.motivo).toContain("ECONNREFUSED");
    expect(body.dados.total.ccUsd).toBe(2.5);
    expect(body.modelo).toBe("claude-haiku-4-5-20251001");
  });
});

describe("resumo: cache, limiar e histórico (C8, C11)", () => {
  test("mesmo hash não chama o modelo; force chama; histórico append-only", async () => {
    const { home, projects } = fixture();
    const llm = fakeLlm();
    await gerarResumo(report(home, projects), deps(home, llm));
    const again = await gerarResumo(report(home, projects), deps(home, llm));
    expect(llm.calls()).toBe(1);
    expect(again.cache).toBe(true);
    await gerarResumo(report(home, projects), deps(home, llm), { force: true });
    expect(llm.calls()).toBe(2);
    const hist = readHistorico(home).filter((e) => e.tipo === "resumo") as ResumoEntry[];
    expect(hist.map((e) => e.id)).toEqual([1, 2]);
    expect(hist[0]).toMatchObject({ periodo: "24h", modelo: "claude-haiku-4-5-20251001", inputTokens: 100, outputTokens: 20 });
    expect(hist[0]?.totais.usd).toBeCloseTo(4.95, 6);
  });

  test("automático só refaz quando o total andou mais que o limiar", async () => {
    const { home, proj, projects } = fixture();
    const llm = fakeLlm();
    await gerarResumo(report(home, projects), deps(home, llm), { auto: true });
    writeRun(proj, "20261008T115000-fff666", [{ ts: sec("2026-10-08T11:50:00Z"), kind: "agentic_run_start", task: "x" }, call("2026-10-08T11:51:00Z", "claude-sonnet-5", 0.3)]);
    await gerarResumo(report(home, projects), deps(home, llm), { auto: true });
    expect(llm.calls()).toBe(1);
    writeRun(proj, "20261008T115500-ggg777", [{ ts: sec("2026-10-08T11:55:00Z"), kind: "agentic_run_start", task: "x" }, call("2026-10-08T11:56:00Z", "claude-sonnet-5", 2)]);
    await gerarResumo(report(home, projects), deps(home, llm), { auto: true });
    expect(llm.calls()).toBe(2);
  });

  test("incremental: o resumo novo recebe o anterior (texto e totais) e o delta", async () => {
    const { home, proj, projects } = fixture();
    const llm = fakeLlm();
    await gerarResumo(report(home, projects), deps(home, llm));
    writeRun(proj, "20261008T115000-hhh888", [{ ts: sec("2026-10-08T11:50:00Z"), kind: "agentic_run_start", task: "x" }, call("2026-10-08T11:51:00Z", "claude-sonnet-5", 1.5)]);
    await gerarResumo(report(home, projects), deps(home, llm));
    const user = JSON.parse(String((llm.bodies[1] as { messages: { content: string }[] }).messages[1]?.content));
    expect(user.anteriores.length).toBe(1);
    expect(user.anteriores[0].resumo).toBe("O gasto subiu. O desperdício caiu.");
    expect(user.anteriores[0].totais.usd).toBeCloseTo(4.95, 6);
    expect(user.deltaDesdeAnterior.usd).toBeCloseTo(1.5, 6);
    expect(user.deltaDesdeAnterior.desperdicioUsd).toEqual({ de: 0.5, para: 0.5 });
  });

  test("compactação: com N+1 anteriores, o mais antigo vira memória (cobre o id certo)", async () => {
    const { home, proj, projects } = fixture();
    const llm = fakeLlm();
    for (let i = 0; i < 4; i++) {
      writeRun(proj, `20261008T11${String(i).padStart(2, "0")}00-x${i}`, [{ ts: sec(`2026-10-08T11:0${i}:00Z`), kind: "agentic_run_start", task: "x" }, call(`2026-10-08T11:0${i}:30Z`, "claude-sonnet-5", 0.01)]);
      await gerarResumo(report(home, projects), deps(home, llm));
    }
    expect(readHistorico(home).filter((e) => e.tipo === "memoria").length).toBe(0); // 3 anteriores: cabe
    writeRun(proj, "20261008T115900-x9", [{ ts: sec("2026-10-08T11:59:00Z"), kind: "agentic_run_start", task: "x" }, call("2026-10-08T11:59:30Z", "claude-sonnet-5", 0.01)]);
    const r = await gerarResumo(report(home, projects), deps(home, llm));
    expect(r.memoria).toMatchObject({ cobre: [1, 1], texto: "Memória: gasto subiu e o desperdício caiu." });
    const main = llm.bodies.at(-1) as { messages: { content: string }[] };
    const user = JSON.parse(String(main.messages[1]?.content));
    expect(user.memoria.cobre).toEqual([1, 1]);
    expect(user.anteriores.map((a: { id: number }) => a.id)).toEqual([2, 3, 4]);
    // a memória nova parte da anterior mais os que saem da janela, nunca do histórico inteiro
    const memCall = llm.bodies.find((b) => String((b as { messages: { content: string }[] }).messages[0]?.content).includes("rolling memory")) as { messages: { content: string }[] };
    const memUser = JSON.parse(String(memCall.messages[1]?.content));
    expect(memUser.resumosQueSaem.map((x: { id: number }) => x.id)).toEqual([1]);
  });

  test("orçamento: corta o resumo antigo, depois modelos além de 5, depois a série", () => {
    const { home, projects } = fixture();
    const g = report(home, projects);
    // 8 modelos para o corte de modelos ter o que cortar
    for (let i = 0; i < 6; i++) g.porModelo.push({ modelo: `m${i}`, origem: "hx", fonte: "hx", usd: 0.01, chamadas: 1, tokens: 1, cacheHitRate: 0, serieHoras: new Array(24).fill(0.001) });
    const anterior = (id: number): ResumoEntry => ({
      tipo: "resumo",
      id,
      at: "2026-10-08T00:00:00Z",
      periodo: "24h",
      dataHash: `h${id}`,
      totais: { usd: 1, ccUsd: 0, hxUsd: 1, desperdicioUsd: 0, hxRuns: 1, porDesfecho: {} },
      resumo: "x".repeat(800),
      sugestoes: [],
      modelo: "m",
      inputTokens: 0,
      outputTokens: 0,
      cortes: [],
    });
    const hist = [anterior(1), anterior(2), anterior(3)];
    const cfg = { limiarUsd: 1, janela: 3, orcamentoTokens: 100_000 };
    expect(compor(g, hist, cfg).cortes).toEqual([]);
    const tudo = compor(g, hist, { ...cfg, orcamentoTokens: 300 });
    expect(tudo.cortes).toEqual(["resumo-antigo→memória", "resumo-antigo→memória", "resumo-antigo→memória", "modelos>5", "série-horária"]);
    expect(tudo.dobrar.map((r) => r.id)).toEqual([1, 2, 3]);
    expect(tudo.contexto.dados.porModelo.length).toBe(5);
    // só um pouco acima: só o resumo mais antigo sai
    const base = compor(g, hist, cfg);
    const um = compor(g, hist, { ...cfg, orcamentoTokens: custoContexto(base.contexto) - 10 });
    expect(um.cortes).toEqual(["resumo-antigo→memória"]);
    expect(um.dobrar.map((r) => r.id)).toEqual([1]);
  });
});

describe("config do modelo", () => {
  test("proxy e reservas do hx; a chave só do ambiente", () => {
    const toml = `[llm]\nbase_url = "http://p:1/v1"\napi_key_env = "K"\n[fallback_models]\n"claude-haiku-4-5-20251001" = ["gemini-3-flash"]\n`;
    const c = resolveGastosLlm(undefined, "/hx", { K: "segredo" }, (p) => (p === "/hx/.hx/config.toml" ? toml : null));
    expect(c).toEqual({ baseUrl: "http://p:1/v1", apiKey: "segredo", modelos: ["claude-haiku-4-5-20251001", "gemini-3-flash"] });
    const d = resolveGastosLlm({ modelo: "m", fallback: ["n"] }, "/hx", {}, () => null);
    expect(d).toEqual({ baseUrl: "http://127.0.0.1:8317/v1", apiKey: null, modelos: ["m", "n"] });
  });
});
