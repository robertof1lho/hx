// Cache de resumos e linhas do tempo de runs: arquivo igual não é relido, crescimento lê só os bytes
// novos, mudança de tamanho/mtime invalida. O leitor é um espião sobre o fs real (pasta temporária).
import { describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fsReader, type FileReader } from "../src/aggregates/reader.ts";
import { createRunCache } from "../src/sources/run-cache.ts";
import { countRuns, listRuns, readRun } from "../src/sources/runs.ts";
import { readTimeline } from "../src/sources/timeline.ts";

interface Leitura {
  path: string;
  offset: number;
}

function spy(): { reader: FileReader; reads: Leitura[] } {
  const reads: Leitura[] = [];
  return {
    reads,
    reader: {
      stat: (p) => fsReader.stat(p),
      readFrom: (p, offset) => {
        reads.push({ path: p, offset });
        return fsReader.readFrom(p, offset);
      },
    },
  };
}

const ev = (o: Record<string, unknown>): string => `${JSON.stringify(o)}\n`;

function novoRun(): { dir: string; events: string } {
  const root = mkdtempSync(join(tmpdir(), "obs-run-cache-"));
  const dir = join(root, ".ai", "runs", "20261012T000000-abc123");
  mkdirSync(dir, { recursive: true });
  const events = join(dir, "events.jsonl");
  writeFileSync(
    events,
    ev({ ts: 1791800000, seq: 1, kind: "run_start", task: "# Tarefa grande\n\n## Goal\nx" }) +
      ev({ ts: 1791800010, seq: 2, kind: "llm_call", model: "m", inTokens: 100, outTokens: 10, cachedTokens: 50, usd: 0.5 }) +
      ev({ ts: 1791800020, seq: 3, kind: "phase_done", phase: "plan", ok: true }),
  );
  return { dir, events };
}

const doEvents = (reads: Leitura[], events: string): Leitura[] => reads.filter((r) => r.path === events);

describe("createRunCache: resumo", () => {
  test("igual ao readRun sem cache", () => {
    const { dir } = novoRun();
    const cache = createRunCache(spy().reader);
    expect(cache.summary(dir)).toEqual(readRun(dir));
  });

  test("arquivo inalterado: nenhuma releitura do events.jsonl", () => {
    const { dir, events } = novoRun();
    const s = spy();
    const cache = createRunCache(s.reader);
    const a = cache.summary(dir);
    expect(doEvents(s.reads, events).length).toBe(1);
    const b = cache.summary(dir);
    cache.summary(dir);
    expect(doEvents(s.reads, events).length).toBe(1);
    expect(b).toEqual(a);
  });

  test("linhas acrescentadas: lê só a partir do offset anterior e soma ao resumo", () => {
    const { dir, events } = novoRun();
    const s = spy();
    const cache = createRunCache(s.reader);
    cache.summary(dir);
    const tamanho = fsReader.stat(events)?.size ?? 0;
    appendFileSync(events, ev({ ts: 1791800030, seq: 4, kind: "llm_call", model: "m", inTokens: 100, outTokens: 10, usd: 0.25 }));
    const r = cache.summary(dir);
    const lidas = doEvents(s.reads, events);
    expect(lidas.map((l) => l.offset)).toEqual([0, tamanho]);
    expect(r.usdEquivalent).toBe(0.75);
    expect(r.tokens).toBe(220);
    expect(r).toEqual(readRun(dir));
  });

  test("linha final incompleta: fica para a próxima leitura e não vira aviso duplicado", () => {
    const { dir, events } = novoRun();
    const cache = createRunCache(spy().reader);
    const linha = ev({ ts: 1791800040, seq: 4, kind: "run_end", outcome: "completed" });
    appendFileSync(events, linha.slice(0, 20));
    const parcial = cache.summary(dir);
    expect(parcial).toEqual(readRun(dir));
    expect(parcial.outcome).toBe("running");
    appendFileSync(events, linha.slice(20));
    const fim = cache.summary(dir);
    expect(fim.outcome).toBe("completed");
    expect(fim.warnings).toEqual([]);
    expect(fim).toEqual(readRun(dir));
  });

  test("tamanho menor ou mtime nova com o mesmo tamanho: relê do começo", () => {
    const { dir, events } = novoRun();
    const s = spy();
    const cache = createRunCache(s.reader);
    cache.summary(dir);
    // Reescrito menor.
    writeFileSync(events, ev({ ts: 1791800000, seq: 1, kind: "run_start", task: "Outra" }));
    expect(cache.summary(dir).task).toBe("Outra");
    // Reescrito com o mesmo tamanho (outra tarefa de 5 letras) e mtime nova.
    writeFileSync(events, ev({ ts: 1791800000, seq: 1, kind: "run_start", task: "Nova!" }));
    utimesSync(events, new Date(), new Date(Date.now() + 5000));
    expect(cache.summary(dir).task).toBe("Nova!");
    expect(doEvents(s.reads, events).map((l) => l.offset)).toEqual([0, 0, 0]);
  });

  test("report.json lido uma vez enquanto não muda; mudança é vista", () => {
    const { dir } = novoRun();
    const report = join(dir, "report.json");
    writeFileSync(report, JSON.stringify({ outcome: "completed", spend: { usdEquivalent: 2, tokens: 9 } }));
    const s = spy();
    const cache = createRunCache(s.reader);
    expect(cache.summary(dir).outcome).toBe("completed");
    cache.summary(dir);
    expect(s.reads.filter((r) => r.path === report).length).toBe(1);
    writeFileSync(report, JSON.stringify({ outcome: "failed_x", spend: { usdEquivalent: 3 } }));
    utimesSync(report, new Date(), new Date(Date.now() + 5000));
    const r = cache.summary(dir);
    expect(r.outcome).toBe("failed_x");
    expect(r).toEqual(readRun(dir));
  });

  test("pause.json e cc-session.json entram no resumo e mudam com o arquivo", () => {
    const { dir } = novoRun();
    const cache = createRunCache(spy().reader);
    expect(cache.summary(dir).paused).toBe(false);
    writeFileSync(join(dir, "pause.json"), JSON.stringify({ paused: true }));
    writeFileSync(join(dir, "cc-session.json"), JSON.stringify({ sessionId: "sess-1" }));
    const r = cache.summary(dir);
    expect(r.paused).toBe(true);
    expect(r.ccSessionId).toBe("sess-1");
    expect(r).toEqual(readRun(dir));
  });

  test("pasta sem eventos e sem report: resumo 'empty' igual ao readRun", () => {
    const root = mkdtempSync(join(tmpdir(), "obs-run-cache-vazio-"));
    const dir = join(root, ".ai", "runs", "r-vazio");
    mkdirSync(dir, { recursive: true });
    expect(createRunCache(spy().reader).summary(dir)).toEqual(readRun(dir));
  });

  test("linha inválida no meio: mesmo aviso (número da linha) que o readRun, também depois de crescer", () => {
    const { dir, events } = novoRun();
    appendFileSync(events, "\n{quebrada\n");
    const cache = createRunCache(spy().reader);
    expect(cache.summary(dir)).toEqual(readRun(dir));
    appendFileSync(events, ev({ ts: 1791800050, seq: 9, kind: "phase_done", phase: "x" }));
    const r = cache.summary(dir);
    expect(r).toEqual(readRun(dir));
    expect(r.warnings).toEqual(["events.jsonl: linha 5 inválida, ignorada"]);
  });
});

describe("createRunCache: linha do tempo", () => {
  test("igual ao readTimeline; inalterado não relê; crescimento lê só o novo", () => {
    const { dir, events } = novoRun();
    const s = spy();
    const cache = createRunCache(s.reader);
    expect(cache.timeline(dir)).toEqual(readTimeline(dir));
    cache.timeline(dir);
    expect(doEvents(s.reads, events).length).toBe(1);
    const tamanho = fsReader.stat(events)?.size ?? 0;
    appendFileSync(events, ev({ ts: 1791800060, seq: 5, kind: "tool_call", tool: "bash", result: "ERROR: x" }));
    expect(cache.timeline(dir)).toEqual(readTimeline(dir));
    expect(doEvents(s.reads, events).map((l) => l.offset)).toEqual([0, tamanho]);
  });

  test("guarda no máximo N linhas do tempo (as mais recentes em uso)", () => {
    const s = spy();
    const cache = createRunCache(s.reader, { timelineMax: 2 });
    const runs = [novoRun(), novoRun(), novoRun()];
    for (const r of runs) cache.timeline(r.dir);
    // O primeiro saiu do cache: é relido do começo.
    cache.timeline(runs[0]?.dir ?? "");
    expect(doEvents(s.reads, runs[0]?.events ?? "").map((l) => l.offset)).toEqual([0, 0]);
    // O terceiro continua lá.
    cache.timeline(runs[2]?.dir ?? "");
    expect(doEvents(s.reads, runs[2]?.events ?? "").length).toBe(1);
  });
});

describe("countRuns", () => {
  test("conta o mesmo que listRuns sem ler nenhum events.jsonl", () => {
    const root = join(import.meta.dir, "fixtures", "runs");
    expect(countRuns(root)).toBe(listRuns(root).length);
    const reais = join(import.meta.dir, "fixtures", "runs-reais");
    expect(countRuns(reais)).toBe(listRuns(reais).length);
  });

  test("listRuns com o leitor do cache dá o mesmo que sem cache", () => {
    const root = join(import.meta.dir, "fixtures", "runs-reais");
    const cache = createRunCache();
    expect(listRuns(root, undefined, (d) => cache.summary(d))).toEqual(listRuns(root));
  });
});

// Integração A + E: a marca `slow` (acima do p95, ≥ 10 chamadas) é recalculada a cada leitura e nunca
// fica grudada no evento guardado no cache quando o run cresce e o p95 sobe.
describe("createRunCache: slow recalculado com o run crescendo", () => {
  test("chamada lenta deixa de ser lenta quando chegam outras mais lentas", () => {
    const { dir, events } = novoRun();
    const chamada = (seq: number, durationMs: number) =>
      ev({ ts: 1791800100 + seq, seq, kind: "llm_call", agent: "main", model: "m", usd: 0, durationMs });
    let linhas = "";
    for (let i = 0; i < 10; i++) linhas += chamada(10 + i, 1000);
    linhas += chamada(20, 9000);
    appendFileSync(events, linhas);
    const cache = createRunCache(spy().reader);
    const lentas = (tl: ReturnType<typeof cache.timeline>) => tl.filter((e) => e.slow).map((e) => e.seq);
    expect(lentas(cache.timeline(dir))).toEqual([20]);

    let maisLentas = "";
    for (let i = 0; i < 10; i++) maisLentas += chamada(30 + i, 20000);
    appendFileSync(events, maisLentas);
    utimesSync(events, new Date(), new Date(Date.now() + 5000));
    const depois = cache.timeline(dir);
    expect(depois.find((e) => e.seq === 20)?.slow).toBeUndefined();
    expect(lentas(depois)).toEqual(lentas(readTimeline(dir)));
  });
});
