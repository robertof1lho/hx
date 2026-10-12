// Guarda de desempenho: projeto sintético com ~30 runs de ~5 MB cada (como o finance-plan real, com
// 174 MB em .ai/runs). A TUI consulta /api/projects, a lista de runs e o detalhe a cada ~2 s; antes
// do cache cada consulta reparseava tudo (~1 s por rota) e a fila do laço de eventos não esvaziava.
//
// Orçamentos:
// - frio (1ª rodada de projects + lista + detalhe): o parse de ~150 MB de JSON uma vez. Medido
//   ~0,4 s (0,7 s no código antigo); 1,5 s dá ~4x de folga para máquina carregada e ainda pega quem
//   voltar a ler tudo mais de uma vez por rodada.
// - quente (a mesma rodada, sem mudança nos arquivos): só stat + JSON da resposta. Medido ~2 ms; no
//   código antigo ~600 ms. O limite de 200 ms falha se alguma rota voltar a reler os logs e fica
//   longe do ruído do agendador (mediana de 5 rodadas).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../src/config.ts";
import { createServer, type Handler } from "../src/server.ts";

const RUNS = 30;
const LLM_CALLS = 40;
const PAYLOAD = 125_000; // ~125 KB por llm_call (inputMessages), como nos runs reais
const FRIO_MS = 1500;
const QUENTE_MS = 200;

let root = "";
let app: Handler;
let runIds: string[] = [];

function runId(i: number): string {
  return `20261012T${String(100000 + i).slice(1)}0-perf${String(i).padStart(2, "0")}`;
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "obs-perf-"));
  const filler = "x".repeat(PAYLOAD);
  runIds = [];
  for (let i = 0; i < RUNS; i++) {
    const id = runId(i);
    runIds.push(id);
    const dir = join(root, ".ai", "runs", id);
    mkdirSync(dir, { recursive: true });
    const t0 = 1791800000 + i * 3600;
    const lines: string[] = [JSON.stringify({ ts: t0, seq: 1, kind: "run_start", task: `# Tarefa ${i}\n\n## Goal\nx` })];
    let seq = 2;
    for (let c = 0; c < LLM_CALLS; c++) {
      lines.push(
        JSON.stringify({
          ts: t0 + c * 10,
          seq: seq++,
          kind: "llm_call",
          agent: "implementer",
          model: "m",
          inTokens: 1000,
          outTokens: 100,
          cachedTokens: 500,
          usd: 0.01,
          inputMessages: [{ role: "user", content: filler }],
        }),
      );
      lines.push(JSON.stringify({ ts: t0 + c * 10 + 5, seq: seq++, kind: "tool_call", tool: "bash", result: "ok" }));
    }
    lines.push(JSON.stringify({ ts: t0 + 999, seq: seq++, kind: "run_end", outcome: "completed" }));
    writeFileSync(join(dir, "events.jsonl"), `${lines.join("\n")}\n`);
    writeFileSync(join(dir, "report.json"), JSON.stringify({ outcome: "completed", spend: { usdEquivalent: 0.4, tokens: 44000 } }));
  }
  const config: Config = { port: 0, projects: [{ name: "grande", root }] };
  // Sem git: o projeto sintético não é repositório (só a raiz conta como worktree).
  app = createServer(config, undefined, { sessions: { git: () => null } });
});

afterAll(() => {
  if (root !== "") rmSync(root, { recursive: true, force: true });
});

async function rodada(): Promise<number> {
  const t = performance.now();
  const projetos = await app.fetch(new Request("http://localhost/api/projects"));
  expect(await projetos.json()).toEqual([{ name: "grande", runs: RUNS }]);
  const lista = await app.fetch(new Request("http://localhost/api/projects/grande/runs"));
  const runs = (await lista.json()) as unknown[];
  expect(runs.length).toBe(RUNS);
  const detalhe = await app.fetch(new Request(`http://localhost/api/projects/grande/runs/${runIds[0]}`));
  const d = (await detalhe.json()) as { timeline: unknown[] };
  expect(d.timeline.length).toBe(LLM_CALLS * 2 + 2);
  return performance.now() - t;
}

describe("desempenho com runs grandes", () => {
  test(`frio < ${FRIO_MS} ms; quente (projects + lista + detalhe) < ${QUENTE_MS} ms`, async () => {
    const frio = await rodada();
    expect(frio).toBeLessThan(FRIO_MS);
    // Mediana de 5 rodadas quentes: um soluço do GC ou do agendador não derruba o teste.
    const quentes: number[] = [];
    for (let i = 0; i < 5; i++) quentes.push(await rodada());
    quentes.sort((a, b) => a - b);
    expect(quentes[2] ?? Infinity).toBeLessThan(QUENTE_MS);
  }, 60_000);
});
