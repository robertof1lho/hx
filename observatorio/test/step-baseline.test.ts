// Mediana de cada etapa nos runs terminados recentes do projeto: amostra sem o run aberto, só etapas
// concluídas, n informado; etapas de um run são relidas só quando o events.jsonl muda.
import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fsReader, type FileReader } from "../src/aggregates/reader.ts";
import { createServer } from "../src/server.ts";
import { createRunCache } from "../src/sources/run-cache.ts";
import type { GitRunner } from "../src/sources/runs.ts";
import { computeBaselines, createStepBaselineCache, median, slimLine } from "../src/sources/step-baseline.ts";
import { readSteps } from "../src/sources/steps.ts";

const ev = (o: Record<string, unknown>): string => `${JSON.stringify(o)}\n`;
const noGit: GitRunner = () => null;
const sync = (fn: () => void): void => fn();

/** Run de workflow: IMPLEMENT (implS segundos, implUsd) → VALIDATE (10 s); `ended` grava o run_end. */
function writeRun(root: string, runId: string, implS: number, implUsd: number, ended = true): string {
  const dir = join(root, ".ai", "runs", runId);
  mkdirSync(dir, { recursive: true });
  const t0 = 1791800000;
  let text =
    ev({ ts: t0, kind: "run_start", task: "x" }) +
    ev({ ts: t0 + 1, kind: "llm_call", model: "m", inTokens: 1, outTokens: 1, usd: implUsd }) +
    ev({ ts: t0 + implS, kind: "phase_done", phase: "IMPLEMENT", ok: true, next: "VALIDATE" }) +
    ev({ ts: t0 + implS + 10, kind: "phase_done", phase: "VALIDATE", ok: true, next: "DONE" });
  if (ended) text += ev({ ts: t0 + implS + 11, kind: "run_end", outcome: "completed" });
  writeFileSync(join(dir, "events.jsonl"), text);
  return dir;
}

function spy(): { reader: FileReader; reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    reader: {
      stat: (p) => fsReader.stat(p),
      readFrom: (p, offset) => {
        reads.push(p);
        return fsReader.readFrom(p, offset);
      },
    },
  };
}

describe("median", () => {
  test("ímpar, par, vazio", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});

describe("computeBaselines", () => {
  test("ignora a etapa em andamento e conta cada ocorrência", () => {
    const root = mkdtempSync(join(tmpdir(), "obs-baseline-"));
    const a = readSteps(writeRun(root, "20261001T000000-aaaaaa", 100, 1));
    const b = readSteps(writeRun(root, "20261002T000000-bbbbbb", 300, 3));
    const running = readSteps(writeRun(root, "20261003T000000-cccccc", 900, 9, false), {
      running: true,
      currentPhase: null,
    });
    const out = computeBaselines([a, b, running]);
    // O run "em andamento" acima tem as fases concluídas (contam); só a etapa aberta fica de fora.
    expect(out.IMPLEMENT).toEqual({ durationMs: 300_000, usd: 3, n: 3 });
    expect(out.VALIDATE?.n).toBe(3);
    expect(out.VALIDATE?.durationMs).toBe(10_000);
  });
});

describe("createStepBaselineCache", () => {
  function project(): { root: string; current: string } {
    const root = mkdtempSync(join(tmpdir(), "obs-baseline-proj-"));
    // 6 terminados com IMPLEMENT de 100..600 s; 1 em andamento (fora); o atual (fora, 10 000 s).
    for (let i = 1; i <= 6; i++) writeRun(root, `2026100${i}T000000-run00${i}`, i * 100, i);
    writeRun(root, "20261008T000000-vivo00", 5000, 50, false);
    writeRun(root, "20261009T000000-atual0", 10_000, 100);
    return { root, current: "20261009T000000-atual0" };
  }

  test("medianas dos terminados, sem o run atual e sem os em andamento, com n", () => {
    const { root, current } = project();
    const runCache = createRunCache();
    const cache = createStepBaselineCache({ git: noGit, schedule: sync, summary: (d) => runCache.summary(d) });
    const b = cache.forRun(root, current);
    expect(b.IMPLEMENT).toEqual({ durationMs: 350_000, usd: 3.5, n: 6 });
    expect(b.VALIDATE).toEqual({ durationMs: 10_000, usd: 0, n: 6 });
  });

  test("amostra limitada aos mais recentes", () => {
    const { root, current } = project();
    const runCache = createRunCache();
    const cache = createStepBaselineCache({ git: noGit, schedule: sync, summary: (d) => runCache.summary(d), sample: 2 });
    // Os dois terminados mais novos (fora o atual): 500 e 600 s.
    expect(cache.forRun(root, current).IMPLEMENT).toEqual({ durationMs: 550_000, usd: 5.5, n: 2 });
  });

  test("segunda consulta sem mudança não relê; arquivo alterado é relido", () => {
    const { root, current } = project();
    const runCache = createRunCache();
    const s = spy();
    let t = 0;
    const cache = createStepBaselineCache({
      git: noGit,
      schedule: sync,
      summary: (d) => runCache.summary(d),
      reader: s.reader,
      now: () => t,
      ttlMs: 1000,
    });
    const a = cache.forRun(root, current);
    expect(s.reads.length).toBe(6);
    t = 5000; // a amostra venceu: varre as pastas de novo, mas não reparseia nada inalterado
    expect(cache.forRun(root, current)).toEqual(a);
    expect(s.reads.length).toBe(6);
    appendFileSync(join(root, ".ai", "runs", "20261001T000000-run001", "events.jsonl"), ev({ ts: 1791809999, kind: "x" }));
    cache.forRun(root, current);
    expect(s.reads.length).toBe(7);
  });

  test("dentro do prazo, um run terminado novo só entra quando a amostra vence", () => {
    const { root, current } = project();
    const runCache = createRunCache();
    let t = 0;
    const cache = createStepBaselineCache({ git: noGit, schedule: sync, summary: (d) => runCache.summary(d), now: () => t, ttlMs: 1000 });
    expect(cache.forRun(root, current).IMPLEMENT?.n).toBe(6);
    writeRun(root, "20261007T000000-novo00", 700, 7);
    expect(cache.forRun(root, current).IMPLEMENT?.n).toBe(6);
    t = 2000;
    expect(cache.forRun(root, current).IMPLEMENT?.n).toBe(7);
  });

  test("projeto sem runs: vazio", () => {
    const root = mkdtempSync(join(tmpdir(), "obs-baseline-vazio-"));
    const runCache = createRunCache();
    const cache = createStepBaselineCache({ git: noGit, schedule: sync, summary: (d) => runCache.summary(d) });
    expect(cache.forRun(root, "x")).toEqual({});
  });
});

describe("detalhe do run", () => {
  test("cada etapa traz `baseline` (mediana dos outros runs do projeto) ou null", async () => {
    const root = mkdtempSync(join(tmpdir(), "obs-baseline-srv-"));
    for (let i = 1; i <= 5; i++) writeRun(root, `2026100${i}T000000-run00${i}`, 100, 1);
    const runId = "20261009T000000-atual0";
    const dir = writeRun(root, runId, 400, 4);
    appendFileSync(
      join(dir, "events.jsonl"),
      ev({ ts: 1791801000, kind: "phase_done", phase: "SOLO", ok: true, next: "DONE" }),
    );
    const app = createServer({ port: 0, projects: [{ name: "p", root }] });
    type Body = { steps: { name: string; baseline: unknown }[] };
    const detail = async (): Promise<Body> =>
      (await (await app.fetch(new Request(`http://localhost/api/projects/p/runs/${runId}`))).json()) as Body;
    // A primeira resposta não espera a leitura dos outros runs (sem referência ainda).
    expect((await detail()).steps.every((s) => s.baseline === null)).toBe(true);
    let body = await detail();
    for (let i = 0; i < 50 && body.steps[0]?.baseline === null; i++) {
      await Bun.sleep(5);
      body = await detail();
    }
    const byName = Object.fromEntries(body.steps.map((s) => [s.name, s.baseline]));
    expect(byName.IMPLEMENT).toEqual({ durationMs: 100_000, usd: 1, n: 5 });
    expect(byName.SOLO).toBeNull();
  });
});

describe("slimLine", () => {
  test("llm_call perde os payloads e guarda os campos curtos; tool_call sai", () => {
    const big = JSON.stringify({ ts: 1, kind: "llm_call", agent: "a", usd: 0.5, inputMessages: [{ content: "x".repeat(1000) }], output: "y" });
    expect(JSON.parse(slimLine(big) ?? "")).toEqual({ ts: 1, kind: "llm_call", agent: "a", usd: 0.5 });
    expect(slimLine(JSON.stringify({ ts: 1, kind: "tool_call", result: "z" }))).toBeNull();
    const other = JSON.stringify({ ts: 1, kind: "phase_done", phase: "P" });
    expect(slimLine(other)).toBe(other);
  });

  test("runs reais: a mesma referência que as etapas lidas por inteiro", () => {
    const root = join(import.meta.dir, "fixtures", "runs-reais");
    const runCache = createRunCache();
    const cache = createStepBaselineCache({ git: noGit, schedule: sync, summary: (d) => runCache.summary(d), sample: 1000 });
    const full = computeBaselines(
      readdirSync(join(root, ".ai", "runs"))
        .map((id) => join(root, ".ai", "runs", id))
        .filter((d) => runCache.summary(d).outcome !== "running" && runCache.summary(d).outcome !== "empty")
        .map((d) => readSteps(d)),
    );
    expect(Object.keys(full).length).toBeGreaterThan(0);
    expect(cache.forRun(root, "nenhum")).toEqual(full);
  });
});

describe("leitura em segundo plano", () => {
  test("a primeira consulta devolve {} e agenda; depois da fatia, as medianas", () => {
    const root = mkdtempSync(join(tmpdir(), "obs-baseline-async-"));
    for (let i = 1; i <= 5; i++) writeRun(root, `2026100${i}T000000-run00${i}`, 100, 1);
    const runCache = createRunCache();
    const queued: (() => void)[] = [];
    const cache = createStepBaselineCache({ git: noGit, summary: (d) => runCache.summary(d), schedule: (fn) => queued.push(fn) });
    expect(cache.forRun(root, "atual")).toEqual({});
    expect(queued.length).toBe(1);
    expect(cache.forRun(root, "atual")).toEqual({});
    expect(queued.length).toBe(1); // já agendado: não agenda de novo
    queued.shift()?.();
    expect(cache.forRun(root, "atual").IMPLEMENT).toEqual({ durationMs: 100_000, usd: 1, n: 5 });
  });
});
