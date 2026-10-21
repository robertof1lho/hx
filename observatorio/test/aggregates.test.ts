import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Aggregates,
  type Alerta,
  type FileReader,
  type RunStat,
  computeAggregates,
  computeAlerts,
  createAggCache,
  errorKey,
  fsReader,
  listRunStats,
} from "../src/aggregates";
import { type Config, loadConfig } from "../src/config.ts";
import { type Handler, createServer } from "../src/server.ts";

const FIX = join(import.meta.dir, "fixtures", "runs-reais");
const failGit = (): null => null;
// 2026-10-05 23:00 UTC: as fixtures vão de 2026-10-04 a 2026-10-05.
const NOW = Date.parse("2026-10-05T23:00:00Z");

const root = mkdtempSync(join(tmpdir(), "agg-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function spyReader(): FileReader & { reads: { path: string; offset: number }[] } {
  const reads: { path: string; offset: number }[] = [];
  return {
    reads,
    stat: (p) => fsReader.stat(p),
    readFrom: (p, offset) => {
      reads.push({ path: p, offset });
      return fsReader.readFrom(p, offset);
    },
  };
}

interface Call {
  ts: number;
  agent: string;
  model: string;
  inTokens: number;
  outTokens: number;
  cachedTokens: number;
  usd: number;
}

function callsOf(path: string): Call[] {
  const out: Call[] = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    const o = JSON.parse(line) as Record<string, unknown>;
    if (o.kind !== "llm_call") continue;
    out.push({
      ts: o.ts as number,
      agent: o.agent as string,
      model: o.model as string,
      inTokens: (o.inTokens as number | undefined) ?? 0,
      outTokens: (o.outTokens as number | undefined) ?? 0,
      cachedTokens: (o.cachedTokens as number | undefined) ?? 0,
      usd: (o.usd as number | undefined) ?? 0,
    });
  }
  return out;
}

const realRun = join(FIX, ".ai", "runs", "20261004T230900-ad4f55", "events.jsonl");
const agenticoFile = join(FIX, "agentico", "events.jsonl");
const payloadFile = join(FIX, "payload", "events.jsonl");

let fixRoot = "";
beforeAll(() => {
  fixRoot = join(root, "fix");
  const runs = join(fixRoot, ".ai", "runs");
  for (const [id, src] of [
    ["r-real", realRun],
    ["r-agentico", agenticoFile],
    ["r-payload", payloadFile],
  ] as const) {
    mkdirSync(join(runs, id), { recursive: true });
    copyFileSync(src, join(runs, id, "events.jsonl"));
  }
  copyFileSync(join(FIX, "agentico", "report.json"), join(runs, "r-agentico", "report.json"));
});

describe("computeAggregates sobre as fixtures reais", () => {
  test("dia/modelo/papel/projeto batem com a soma independente dos llm_call", () => {
    const calls = [...callsOf(realRun), ...callsOf(agenticoFile), ...callsOf(payloadFile)];
    expect(calls.length).toBeGreaterThan(10);
    const agg = computeAggregates([{ name: "fix", root: fixRoot }], {
      dias: 7,
      now: NOW,
      git: failGit,
    });

    expect(agg.porDia.length).toBe(7);
    expect(agg.porDia[6]?.dia).toBe("2026-10-05");
    expect(agg.porDia[0]?.dia).toBe("2026-09-29");

    const sumBy = (
      key: (c: Call) => string,
    ): Map<string, { n: number; usd: number; tok: number }> => {
      const m = new Map<string, { n: number; usd: number; tok: number }>();
      for (const c of calls) {
        const a = m.get(key(c)) ?? { n: 0, usd: 0, tok: 0 };
        a.n++;
        a.usd += c.usd;
        a.tok += c.inTokens + c.outTokens;
        m.set(key(c), a);
      }
      return m;
    };

    const byDay = sumBy((c) => new Date(c.ts * 1000).toISOString().slice(0, 10));
    for (const row of agg.porDia) {
      const exp = byDay.get(row.dia) ?? { n: 0, usd: 0, tok: 0 };
      expect(row.usd).toBeCloseTo(exp.usd, 9);
      expect(row.tokens).toBe(exp.tok);
    }
    expect(byDay.size).toBe(2);
    expect(agg.porDia.reduce((s, r) => s + r.runs, 0)).toBe(3);
    expect(agg.porDia.find((r) => r.dia === "2026-10-04")?.runs).toBe(1);
    expect(agg.porDia.find((r) => r.dia === "2026-10-04")?.concluidos).toBe(1);
    expect(agg.porDia.find((r) => r.dia === "2026-10-05")?.concluidos).toBe(1);

    const byModel = sumBy((c) => c.model);
    expect(agg.porModelo.length).toBe(byModel.size);
    for (const m of agg.porModelo) {
      const exp = byModel.get(m.modelo);
      expect(exp).toBeDefined();
      expect(m.chamadas).toBe(exp?.n ?? -1);
      expect(m.usd).toBeCloseTo(exp?.usd ?? -1, 9);
      expect(m.tokens).toBe(exp?.tok ?? -1);
      const inSum = calls.filter((c) => c.model === m.modelo).reduce((s, c) => s + c.inTokens, 0);
      const cached = calls
        .filter((c) => c.model === m.modelo)
        .reduce((s, c) => s + c.cachedTokens, 0);
      expect(m.cacheHitRate).toBeCloseTo(inSum > 0 ? cached / inSum : 0, 9);
      expect(m.duracaoMediaMs).toBeNull(); // fixtures sem durationMs
    }

    const byRole = sumBy((c) => c.agent);
    expect(agg.porPapel.length).toBe(byRole.size);
    for (const p of agg.porPapel) {
      expect(p.chamadas).toBe(byRole.get(p.agente)?.n ?? -1);
      expect(p.usd).toBeCloseTo(byRole.get(p.agente)?.usd ?? -1, 9);
    }

    const total = calls.reduce((s, c) => s + c.usd, 0);
    expect(agg.porProjeto).toHaveLength(1);
    expect(agg.porProjeto[0]?.projeto).toBe("fix");
    expect(agg.porProjeto[0]?.runs).toBe(3);
    expect(agg.porProjeto[0]?.usd).toBeCloseTo(total, 9);
    expect(agg.desfechos.completed).toBe(2);
  });

  test("a raiz de fixtures sem git usa só a raiz e dados fora da janela somem", () => {
    const agg = computeAggregates([{ name: "real", root: FIX }], {
      dias: 7,
      now: NOW,
      git: failGit,
    });
    const exp = callsOf(realRun).reduce((s, c) => s + c.usd, 0);
    expect(agg.porProjeto[0]?.usd).toBeCloseTo(exp, 9);
    const late = computeAggregates([{ name: "real", root: FIX }], {
      dias: 3,
      now: Date.parse("2026-10-20T00:00:00Z"),
      git: failGit,
    });
    expect(late.porDia).toHaveLength(3);
    expect(late.porModelo).toEqual([]);
    expect(late.porDia.every((d) => d.usd === 0 && d.runs === 0)).toBe(true);
  });

  test("listRunStats resume cada run", () => {
    const stats = listRunStats([{ name: "fix", root: fixRoot }], { git: failGit });
    expect(stats.map((s) => s.runId).sort()).toEqual(["r-agentico", "r-payload", "r-real"]);
    const real = stats.find((s) => s.runId === "r-real");
    expect(real?.ended).toBe(true);
    expect(real?.outcome).toBe("completed");
    expect(real?.usd).toBeCloseTo(
      callsOf(realRun).reduce((s, c) => s + c.usd, 0),
      9,
    );
    expect(real?.startedAt).toBe(1791155340960);
    const pay = stats.find((s) => s.runId === "r-payload");
    expect(pay?.ended).toBe(false);
    expect(pay?.outcome).toBeNull();
    expect(pay?.lastEventAt).toBe(1791230674910);
  });
});

describe("errosFrequentes", () => {
  test("agrupa erros normalizando números e caminhos, com contagem e exemplo", () => {
    const dir = join(root, "err");
    const run = join(dir, ".ai", "runs", "e1");
    mkdirSync(run, { recursive: true });
    const ts = NOW / 1000 - 100;
    const lines = [
      { ts, kind: "run_start" },
      {
        ts,
        kind: "tool_call",
        tool: "run_command",
        result: "ERROR: arquivo src/a.ts linha 12 não existe",
      },
      {
        ts,
        kind: "tool_call",
        tool: "run_command",
        result: "ERROR: arquivo test/b.ts linha 345 não existe",
      },
      {
        ts,
        kind: "tool_call",
        tool: "run_command",
        result: "ERROR: arquivo x/c.ts linha 7 não existe",
      },
      { ts, kind: "tool_call", tool: "write_file", result: "BLOCKED: fora do escopo" },
      { ts, kind: "tool_call", tool: "write_file", result: "ok" },
      { ts, kind: "llm_error", message: "timeout após 30s" },
      { ts, kind: "model_fallback", from: "a", to: "m2" },
      { ts, kind: "agentic_run_end", outcome: "halted_budget", failureClass: "budget" },
    ];
    writeFileSync(join(run, "events.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    const agg = computeAggregates([{ name: "e", root: dir }], { dias: 2, now: NOW, git: failGit });
    expect(agg.errosFrequentes[0]).toEqual({
      chave: "ERROR|run_command|arquivo … linha # não existe",
      n: 3,
      exemplo: "arquivo src/a.ts linha 12 não existe",
    });
    expect(agg.errosFrequentes.map((e) => e.n)).toEqual([3, 1, 1]);
    expect(agg.errosFrequentes.map((e) => e.chave)).toContain("BLOCKED|write_file|fora do escopo");
    expect(agg.errosFrequentes.map((e) => e.chave)).toContain("llm_error|-|timeout após #s");
    expect(agg.desfechos).toEqual({ halted_budget: 1 });
    expect(agg.classesDeFalha).toEqual({ budget: 1 });
    expect(agg.porDia[1]?.falhos).toBe(1);
    expect(agg.porModelo.find((m) => m.modelo === "m2")?.fallbacks).toBe(1);
  });

  test("a chave é cortada em ~60 caracteres", () => {
    expect(errorKey("ERROR", "t", "palavra ".repeat(30)).split("|")[2]?.length).toBeLessThanOrEqual(
      60,
    );
  });

  test("fixtures reais (sem ERROR/BLOCKED/llm_error) não geram grupos", () => {
    const agg = computeAggregates([{ name: "fix", root: fixRoot }], {
      dias: 7,
      now: NOW,
      git: failGit,
    });
    expect(agg.errosFrequentes).toEqual([]);
  });
});

describe("leitura incremental e sem payload", () => {
  test("2ª chamada sem mudança não lê; arquivo crescido lê do offset; linha incompleta espera", () => {
    const dir = join(root, "inc");
    const run = join(dir, ".ai", "runs", "i1");
    mkdirSync(run, { recursive: true });
    const file = join(run, "events.jsonl");
    const base = NOW / 1000 - 50;
    const l1 = JSON.stringify({ ts: base, kind: "run_start" });
    const l2 = JSON.stringify({
      ts: base + 1,
      kind: "llm_call",
      agent: "a",
      model: "m",
      inTokens: 10,
      outTokens: 5,
      usd: 0.5,
    });
    writeFileSync(file, `${l1}\n${l2}\n`);
    const reader = spyReader();
    const opts = { dias: 2, now: NOW, git: failGit, reader, cache: createAggCache() };

    const a1 = computeAggregates([{ name: "p", root: dir }], opts);
    expect(a1.porProjeto[0]?.usd).toBeCloseTo(0.5, 9);
    const evReads = () => reader.reads.filter((r) => r.path === file);
    expect(evReads()).toEqual([{ path: file, offset: 0 }]);

    computeAggregates([{ name: "p", root: dir }], opts);
    expect(evReads()).toHaveLength(1); // sem mudança: não relê

    const l3 = JSON.stringify({
      ts: base + 2,
      kind: "llm_call",
      agent: "a",
      model: "m",
      inTokens: 1,
      outTokens: 1,
      usd: 0.25,
    });
    const l4 = JSON.stringify({
      ts: base + 3,
      kind: "llm_call",
      agent: "a",
      model: "m",
      inTokens: 1,
      outTokens: 1,
      usd: 1,
    });
    const firstSize = Buffer.byteLength(`${l1}\n${l2}\n`);
    appendFileSync(file, `${l3}\n${l4.slice(0, 20)}`); // última linha incompleta
    const a2 = computeAggregates([{ name: "p", root: dir }], opts);
    expect(evReads()[1]).toEqual({ path: file, offset: firstSize });
    expect(a2.porProjeto[0]?.usd).toBeCloseTo(0.75, 9);

    appendFileSync(file, `${l4.slice(20)}\n`);
    const a3 = computeAggregates([{ name: "p", root: dir }], opts);
    expect(evReads()[2]).toEqual({ path: file, offset: firstSize + Buffer.byteLength(`${l3}\n`) });
    expect(a3.porProjeto[0]?.usd).toBeCloseTo(1.75, 9);
    expect(a3.porModelo[0]?.chamadas).toBe(3);
  });

  test("o resultado não carrega texto de payload", () => {
    const dir = join(root, "pay");
    const run = join(dir, ".ai", "runs", "p1");
    mkdirSync(run, { recursive: true });
    const ts = NOW / 1000 - 10;
    const big = "x".repeat(5000);
    const secret = "PAYLOAD-LLM " + big;
    const lines = [
      {
        ts,
        kind: "llm_call",
        agent: "a",
        model: "m",
        inTokens: 1,
        outTokens: 1,
        usd: 0.1,
        input: [{ content: secret }],
        output: secret,
      },
      { ts, kind: "tool_call", tool: "run_command", result: "ERROR: " + big },
    ];
    writeFileSync(join(run, "events.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    const agg = computeAggregates([{ name: "p", root: dir }], { dias: 2, now: NOW, git: failGit });
    const json = JSON.stringify(agg);
    expect(json).not.toContain("PAYLOAD-LLM"); // input/output do llm_call descartados
    expect(json).not.toContain("x".repeat(250)); // result de tool_call truncado
    expect(agg.errosFrequentes[0]?.exemplo.length).toBeLessThanOrEqual(200);
    // Sem payload: ~2 KB são as linhas por dia de taxas/aprovação da janela de 2 dias.
    expect(json.length).toBeLessThan(3000);
    // fixtures: o JSON agregado é minúsculo frente aos ~400 KB de payload
    const fixAgg = computeAggregates([{ name: "fix", root: fixRoot }], {
      dias: 7,
      now: NOW,
      git: failGit,
    });
    // (com as tabelas por agente e a falha por projeto/skill; o payload segue fora, ver acima)
    expect(JSON.stringify(fixAgg).length).toBeLessThan(7000);
  });
});

describe("computeAlerts", () => {
  const T = Date.parse("2026-10-05T12:00:00Z");
  const MIN = 60_000;
  const H = 3_600_000;
  const base = { runs: [], vms: [], proxies: [], usdHoje: 1, usdDia: 20, now: T };
  const run = (o: Partial<RunStat>): RunStat => ({
    projeto: "p",
    runId: "r1",
    startedAt: T - 2 * H,
    lastEventAt: T - MIN,
    ended: false,
    outcome: null,
    failureClass: null,
    usd: 0,
    tarefa: "Tarefa F3d-1: TUI em Go",
    ...o,
  });

  // Ruído visto pelo operador em 2026-10-05: ⚠ 11 com 1–2 alertas de verdade.
  test("halted_user é parada do operador, não falha", () => {
    const r = run({ ended: true, outcome: "halted_user", failureClass: "user" });
    expect(computeAlerts({ ...base, runs: [r] })).toEqual([]);
  });

  test("falha refeita depois e concluída (mesma tarefa) não alerta; refeita ainda falhando, alerta", () => {
    const falhou = run({
      runId: "r1",
      ended: true,
      outcome: "halted_no_progress",
      failureClass: "agent",
      startedAt: T - 3 * H,
      lastEventAt: T - 2 * H,
    });
    const refeita = run({
      runId: "r2",
      ended: true,
      outcome: "completed",
      startedAt: T - H,
      lastEventAt: T - 30 * MIN,
    });
    expect(computeAlerts({ ...base, runs: [falhou, refeita] })).toEqual([]);
    const outraTarefa = { ...refeita, tarefa: "Tarefa F4: evals" };
    expect(computeAlerts({ ...base, runs: [falhou, outraTarefa] }).map((a) => a.tipo)).toEqual([
      "run_falhou",
    ]);
    const refeitaFalhou = { ...refeita, outcome: "halted_llm_error" };
    expect(computeAlerts({ ...base, runs: [falhou, refeitaFalhou] }).map((a) => a.alvo)).toEqual([
      "p/r1",
      "p/r2",
    ]);
  });

  test("run sem fim e mudo há mais de 24 h vira abandonado (atenção), não parado para sempre", () => {
    const a = computeAlerts({ ...base, runs: [run({ lastEventAt: T - 25 * H })] });
    expect(a).toEqual([
      {
        nivel: "atencao",
        tipo: "run_abandonado",
        alvo: "p/r1",
        motivo: "sem run_end e sem eventos há 25 h (processo morto?)",
        desde: new Date(T - 25 * H).toISOString(),
      },
    ]);
  });

  test("run pausado (hx pause) não vira parado nem abandonado, por mais longa que seja a pausa", () => {
    const runs = [
      run({ lastEventAt: T - 25 * H, paused: true }),
      run({ runId: "r2", lastEventAt: T - 31 * MIN, paused: true }),
    ];
    expect(computeAlerts({ ...base, runs })).toEqual([]);
  });

  test("proxy degradado pela conta sem cota vira UM alerta, não dois", () => {
    const proxies = [
      {
        name: "local",
        estado: "degradado",
        motivo: "conta(s) indisponível(is): codex#1 (error)",
        contas: [
          {
            conta: "codex#1",
            status: "error",
            mensagem: '{"type":"usage_limit_reached"}',
            indisponivel: true,
          },
        ],
      },
    ];
    const a = computeAlerts({ ...base, proxies });
    expect(a.map((x) => x.tipo)).toEqual(["proxy"]);
    expect(a[0]?.motivo).toContain("usage_limit_reached");
  });

  test("tudo normal: nenhum alerta", () => {
    const vms = [{ name: "v", estado: "ok", motivo: "" }];
    const proxies = [
      {
        name: "px",
        estado: "ok",
        motivo: "",
        contas: [{ conta: "a", status: "active", mensagem: "", indisponivel: false }],
      },
    ];
    expect(
      computeAlerts({
        ...base,
        runs: [run({}), run({ runId: "r2", ended: true, outcome: "completed" })],
        vms,
        proxies,
      }),
    ).toEqual([]);
  });

  test("run_parado: > 30 min sem evento dispara; 30 min ou run terminado não", () => {
    const a = computeAlerts({ ...base, runs: [run({ lastEventAt: T - 31 * MIN })] });
    expect(a).toEqual([
      {
        nivel: "atencao",
        tipo: "run_parado",
        alvo: "p/r1",
        motivo: "sem eventos há 31 min",
        desde: new Date(T - 31 * MIN).toISOString(),
      },
    ]);
    expect(computeAlerts({ ...base, runs: [run({ lastEventAt: T - 30 * MIN })] })).toEqual([]);
    expect(
      computeAlerts({
        ...base,
        runs: [run({ lastEventAt: T - 3 * H, ended: true, outcome: "completed" })],
      }),
    ).toEqual([]);
  });

  test("run_falhou: halted_/failed_ nas últimas 24 h dispara; fora da janela ou completed não", () => {
    const f = run({
      ended: true,
      outcome: "halted_budget",
      failureClass: "orcamento",
      lastEventAt: T - 2 * H,
    });
    const a = computeAlerts({
      ...base,
      runs: [
        f,
        run({
          runId: "r2",
          ended: true,
          outcome: "failed_gate",
          failureClass: "gate",
          lastEventAt: T - 3 * H,
        }),
      ],
    });
    expect(a.map((x) => [x.nivel, x.tipo, x.alvo])).toEqual([
      ["critico", "run_falhou", "p/r2"],
      ["critico", "run_falhou", "p/r1"],
    ]);
    expect(a[1]?.motivo).toContain("halted_budget");
    expect(a[1]?.motivo).toContain("orcamento");
    expect(
      computeAlerts({
        ...base,
        runs: [run({ ended: true, outcome: "halted_x", lastEventAt: T - 25 * H })],
      }),
    ).toEqual([]);
    // janela de 6 h (2026-10-05): falha de 7 h atrás já é histórico, fica na tela de runs
    expect(
      computeAlerts({
        ...base,
        runs: [run({ ended: true, outcome: "halted_x", lastEventAt: T - 7 * H })],
      }),
    ).toEqual([]);
    expect(
      computeAlerts({
        ...base,
        runs: [run({ ended: true, outcome: "completed", lastEventAt: T - H })],
      }),
    ).toEqual([]);
  });

  test("run_falhou: halted_needs_authority diz que falta autoridade, não que o agente errou", () => {
    const r = run({
      ended: true,
      outcome: "halted_needs_authority",
      failureClass: "config",
      lastEventAt: T - H,
    });
    const [a] = computeAlerts({ ...base, runs: [r] });
    expect(a).toMatchObject({ nivel: "critico", tipo: "run_falhou", alvo: "p/r1" });
    expect(a?.motivo).toBe(
      "halted_needs_authority (config): a correção precisa de autoridade (gerente ou operador); veja needsAuthority no report",
    );
  });

  test("run_falhou: halted_needs_authority cita os caminhos bloqueados primeiro (até 5, +N)", () => {
    const r = run({
      ended: true,
      outcome: "halted_needs_authority",
      failureClass: "config",
      lastEventAt: T - H,
      bloqueados: ["docs/adr/ADR-0009-x.md", ".hx/config.toml"],
    });
    const [a] = computeAlerts({ ...base, runs: [r] });
    expect(a?.motivo).toBe(
      "halted_needs_authority (config): bloqueado sem autoridade: docs/adr/ADR-0009-x.md, .hx/config.toml (precisa do gerente ou do operador)",
    );
    const muitos = run({
      ended: true,
      outcome: "halted_needs_authority",
      failureClass: null,
      lastEventAt: T - H,
      bloqueados: ["a", "b", "c", "d", "e", "f", "g"],
    });
    expect(computeAlerts({ ...base, runs: [muitos] })[0]?.motivo).toContain(": a, b, c, d, e +2 (");
  });

  test("halted_needs_authority: os caminhos vêm do needsAuthority.targets do report.json", () => {
    const proj = join(root, "auth");
    const dir = join(proj, ".ai", "runs", "r-auth");
    mkdirSync(dir, { recursive: true });
    const ts = (T - H) / 1000;
    writeFileSync(
      join(dir, "events.jsonl"),
      `${JSON.stringify({ ts, kind: "run_start", task: "crie o ADR" })}\n${JSON.stringify({ ts, kind: "run_end", outcome: "halted_needs_authority" })}\n`,
    );
    writeFileSync(
      join(dir, "report.json"),
      JSON.stringify({
        outcome: "halted_needs_authority",
        failureClass: "config",
        needsAuthority: { targets: ["docs/adr/ADR-0009-x.md"], why: "unchanged", reason: "r" },
      }),
    );
    const runs = listRunStats([{ name: "auth", root: proj }], { git: failGit });
    expect(runs[0]?.bloqueados).toEqual(["docs/adr/ADR-0009-x.md"]);
    const [a] = computeAlerts({ ...base, runs });
    expect(a?.motivo).toContain("bloqueado sem autoridade: docs/adr/ADR-0009-x.md");
  });

  test("proxy: fora/chave recusada críticos, degradado atenção, ok nada", () => {
    const px = (name: string, estado: string) => ({ name, estado, motivo: "m" });
    const a = computeAlerts({
      ...base,
      proxies: [
        px("a", "degradado"),
        px("b", "fora"),
        px("c", "chave recusada"),
        px("d", "ok"),
        px("e", "sem chave"),
      ],
    });
    expect(a.map((x) => [x.nivel, x.tipo, x.alvo])).toEqual([
      ["critico", "proxy", "b"],
      ["critico", "proxy", "c"],
      ["atencao", "proxy", "a"],
    ]);
  });

  test("proxy_conta: usage_limit_reached em status ou mensagem dispara; conta normal não", () => {
    const contas = [
      { conta: "x", status: "usage_limit_reached", mensagem: "", indisponivel: true },
      { conta: "y", status: "error", mensagem: "429 usage_limit_reached", indisponivel: true },
      { conta: "z", status: "active", mensagem: "", indisponivel: false },
    ];
    const a = computeAlerts({
      ...base,
      proxies: [{ name: "px", estado: "ok", motivo: "", contas }],
    });
    expect(a.map((x) => [x.nivel, x.tipo, x.alvo])).toEqual([
      ["atencao", "proxy_conta", "px/x"],
      ["atencao", "proxy_conta", "px/y"],
    ]);
  });

  test("vm: inacessível crítico, degradada atenção, ok nada", () => {
    const vm = (name: string, estado: string) => ({ name, estado, motivo: "m" });
    const a = computeAlerts({
      ...base,
      vms: [vm("a", "degradada"), vm("b", "inacessível"), vm("c", "ok")],
    });
    expect(a.map((x) => [x.nivel, x.tipo, x.alvo])).toEqual([
      ["critico", "vm", "b"],
      ["atencao", "vm", "a"],
    ]);
  });

  test("gasto_dia: acima do limite dispara; igual ou abaixo não", () => {
    const a = computeAlerts({ ...base, usdHoje: 20.5 });
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({
      nivel: "atencao",
      tipo: "gasto_dia",
      desde: new Date(T).toISOString(),
    });
    expect(computeAlerts({ ...base, usdHoje: 20 })).toEqual([]);
  });

  test("ordem: crítico antes de atenção, depois por desde", () => {
    const a = computeAlerts({
      ...base,
      runs: [
        run({ runId: "p2", lastEventAt: T - 60 * MIN }),
        run({ runId: "p1", lastEventAt: T - 90 * MIN }),
      ],
      vms: [{ name: "v", estado: "inacessível", motivo: "" }],
    });
    expect(a.map((x) => x.alvo)).toEqual(["v", "p/p1", "p/p2"]);
  });
});

describe("config [alertas]", () => {
  test("usd_dia lido do TOML; ausente = sem seção; inválido = padrão 20 com aviso", () => {
    const dir = mkdtempSync(join(root, "cfg-"));
    const write = (name: string, body: string): string => {
      const p = join(dir, name);
      writeFileSync(p, body);
      return p;
    };
    expect(loadConfig(write("a.toml", "[alertas]\nusd_dia = 5.5\n")).alertas?.usdDia).toBe(5.5);
    expect(loadConfig(write("b.toml", "port = 1\n")).alertas).toBeUndefined();
    expect(loadConfig(write("c.toml", "[alertas]\n")).alertas?.usdDia).toBe(20);
    const bad = loadConfig(write("d.toml", '[alertas]\nusd_dia = "x"\n'));
    expect(bad.alertas?.usdDia).toBe(20);
    expect(bad.warnings?.length).toBe(1);
  });
});

describe("config [otel]", () => {
  test("port lida do TOML; ausente = sem seção; inválida = 4318 com aviso", () => {
    const dir = mkdtempSync(join(root, "cfg-otel-"));
    const write = (name: string, body: string): string => {
      const p = join(dir, name);
      writeFileSync(p, body);
      return p;
    };
    expect(loadConfig(write("a.toml", "[otel]\nport = 4999\n")).otel?.port).toBe(4999);
    expect(loadConfig(write("b.toml", "port = 1\n")).otel).toBeUndefined();
    const bad = loadConfig(write("c.toml", "[otel]\nport = 99999\n"));
    expect(bad.otel?.port).toBe(4318);
    expect(bad.warnings?.length).toBe(1);
  });
});

describe("rotas /api/aggregates e /api/alerts", () => {
  const fixCfg = (): Config => ({ port: 0, projects: [{ name: "fix", root: fixRoot }] });
  // HX_HOME vazio: sem ele o servidor lê o registro real de runs da máquina (~/.hx/runs/index.jsonl)
  // e o tempo do teste passa a depender de quantos runs o operador tem.
  const semRegistro = join(root, "hx-home-vazio");
  const app = (config: Config): Handler =>
    createServer(config, undefined, {
      sessions: { git: failGit },
      now: () => NOW,
      env: { HX_HOME: semRegistro },
      ssh: async () => ({ code: 255, stdout: "", stderr: "x" }),
    });
  const get = async (h: Handler, path: string): Promise<unknown> =>
    (await h.fetch(new Request(`http://localhost${path}`))).json();

  test("/api/aggregates?dias=7 devolve porDia com 7 entradas; sem dias ou inválido volta a 10; 1..90", async () => {
    const h = app(fixCfg());
    const agg = (await get(h, "/api/aggregates?dias=7")) as Aggregates;
    expect(agg.porDia).toHaveLength(7);
    expect(agg.porDia.at(-1)?.dia).toBe("2026-10-05");
    expect(Object.keys(agg).sort()).toEqual([
      "agentes",
      "aprovacaoPrimeira",
      "bloqueiosPorMotivo",
      "classesDeFalha",
      "custoPorConcluido",
      "desfechos",
      "errosFrequentes",
      "ferramentas",
      "janelaDias",
      "porDia",
      "porModelo",
      "porPapel",
      "porProjeto",
      "portoes",
      "skills",
      "taxasErro",
    ]);
    expect(agg.janelaDias).toBe(7);
    expect(agg.porProjeto[0]?.projeto).toBe("fix");
    expect(((await get(h, "/api/aggregates")) as Aggregates).porDia).toHaveLength(10);
    for (const bad of ["0", "91", "abc", "-3", "2.5"]) {
      expect(((await get(h, `/api/aggregates?dias=${bad}`)) as Aggregates).porDia).toHaveLength(10);
    }
    expect(((await get(h, "/api/aggregates?dias=3")) as Aggregates).porDia).toHaveLength(3);
    expect(((await get(h, "/api/aggregates?dias=90")) as Aggregates).porDia).toHaveLength(90);
  });

  test("/api/alerts devolve array de alertas (runs das fixtures param há > 30 min)", async () => {
    const h = app(fixCfg());
    const alerts = (await get(h, "/api/alerts")) as Alerta[];
    expect(Array.isArray(alerts)).toBe(true);
    for (const a of alerts) {
      expect(["critico", "atencao"]).toContain(a.nivel);
      expect(typeof a.tipo).toBe("string");
      expect(typeof a.alvo).toBe("string");
      expect(Number.isNaN(Date.parse(a.desde))).toBe(false);
    }
    expect(await get(app({ port: 0, projects: [] }), "/api/alerts")).toEqual([]);
  });

  test("/api/alerts: conta de proxy com usage_limit_reached (vinda de detail) gera proxy_conta", async () => {
    const auth = JSON.stringify({
      files: [
        {
          auth_index: "a1",
          provider: "codex",
          status: "error",
          status_message: "usage_limit_reached",
          unavailable: true,
        },
        {
          auth_index: "b2",
          provider: "claude",
          status: "ready",
          status_message: "ok",
          unavailable: false,
        },
      ],
    });
    const cfg: Config = {
      port: 0,
      projects: [],
      proxies: [
        {
          name: "px",
          url: "http://127.0.0.1:1",
          journal: { scope: "user", unit: "cliproxy" },
          keyEnv: "K",
          usageQueue: false,
        },
      ],
    };
    const h = createServer(cfg, undefined, {
      now: () => NOW,
      env: { K: "chave", HX_HOME: semRegistro },
      stateDir: join(root, "px-state"),
      journal: async () => "",
      fetch: async (u) =>
        new Response(u.includes("/auth-files") ? auth : "{}", {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    const alerts = (await get(h, "/api/alerts")) as Alerta[];
    // A conta sem cota é o motivo do "degradado": um alerta só, que nomeia a conta (2026-10-05).
    expect(alerts.filter((a) => a.tipo === "proxy_conta")).toHaveLength(0);
    const proxy = alerts.filter((a) => a.tipo === "proxy");
    expect(proxy).toHaveLength(1);
    expect(proxy[0]).toMatchObject({ nivel: "atencao", alvo: "px" });
    expect(proxy[0]?.motivo).toContain("Codex (sem cota)");
  });

  test("/api/alerts: VM inacessível e limite de gasto baixo geram alertas", async () => {
    const vm = { name: "v1", ssh: "host", projects: [] };
    const alerts = (await get(
      app({ ...fixCfg(), vms: [vm], alertas: { usdDia: 0 } }),
      "/api/alerts",
    )) as Alerta[];
    expect(alerts.some((a) => a.tipo === "vm" && a.nivel === "critico" && a.alvo === "v1")).toBe(
      true,
    );
    expect(alerts.some((a) => a.tipo === "gasto_dia")).toBe(true);
  });
});
