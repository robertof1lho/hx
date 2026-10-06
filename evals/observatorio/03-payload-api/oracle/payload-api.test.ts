// Testes ocultos do caso 03 (F3d-3, parte da API; o agente não os vê). Tirados de
// test/payload.test.ts, test/server.test.ts e test/runs.test.ts do commit 40f1598 do observatório
// e reescritos para o contrato público: a rota HTTP pelo handler de createServer e o readRun.
// Nada de nome interno de src/sources/payload.ts (readEventPayload, FileReader): a forma fica livre.
// O critério 4 (índice por offset) só se vê por dentro; fica com os testes do próprio agente.
import { afterAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../src/server.ts";
import { readRun } from "../src/sources/runs.ts";

const REPO = join(import.meta.dir, "..");
const FIXTURE = join(REPO, "test", "fixtures", "runs-reais", "payload", "events.jsonl");
const lines = readFileSync(FIXTURE, "utf8").split("\n").filter((l) => l.trim() !== "");
const seqOf = (l: string): number => (JSON.parse(l) as { seq: number }).seq;

const tmp = mkdtempSync(join(tmpdir(), "obs-oraculo-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** Projeto temporário com um run cujo events.jsonl é a fixture (ou derivado dela). */
function project(name: string, body?: string): (path: string) => Promise<Response> {
  const root = join(tmp, name);
  const run = join(root, ".ai", "runs", "20261005T000000-payload");
  mkdirSync(run, { recursive: true });
  if (body === undefined) copyFileSync(FIXTURE, join(run, "events.jsonl"));
  else writeFileSync(join(run, "events.jsonl"), body);
  const app = createServer({ port: 0, projects: [{ name, root }] });
  return async (path) => await app.fetch(new Request(`http://localhost/api/projects/${name}/runs/20261005T000000-payload${path}`));
}

const get = project("pl");

interface Msg {
  role: string;
  content: string;
}
interface LlmBody {
  event: Record<string, unknown>;
  system: { chars: number; text: string };
  newMessages: Msg[];
  previousSeq: number | null;
  conversationLength: number;
  output: string;
  toolCalls: { id: string; name: string; arguments: unknown }[];
  messages?: Msg[];
}
interface ToolBody {
  tool: string;
  args: unknown;
  result: string;
  truncated?: boolean;
}
const parsed = (v: unknown): unknown => (typeof v === "string" ? JSON.parse(v) : v);

describe("oráculo F3d-3: llm_call", () => {
  test("C1 #107: 5 mensagens novas, previousSeq 103, saída e system", async () => {
    const res = await get("/events/107");
    expect(res.status).toBe(200);
    const b = (await res.json()) as LlmBody;
    expect(b.newMessages.map((m) => m.role)).toEqual(["assistant", "tool", "tool", "tool", "user"]);
    expect(b.newMessages.slice(1, 4).map((m) => m.content.length)).toEqual([187, 3822, 83]);
    expect(b.newMessages[4]?.content).toBe("<budget>29/30 iterations</budget>");
    expect(b.previousSeq).toBe(103);
    expect(b.conversationLength).toBe(108);
    expect(b.output.length).toBeGreaterThan(0);
    expect(b.system.chars).toBeGreaterThan(0);
    expect(b.system.text.length).toBe(b.system.chars);
    expect(b.event).toMatchObject({ seq: 107, agent: "implementer", iteration: 29, outTokens: 2040 });
    expect(b.messages).toBeUndefined();
  });

  test("C2 ?full=1 devolve as 108 mensagens", async () => {
    const b = (await (await get("/events/107?full=1")).json()) as LlmBody;
    expect(b.messages).toHaveLength(108);
  });

  test("C1 primeira llm_call do agente: tudo menos o system, previousSeq null, toolCalls completos", async () => {
    const b = (await (await get("/events/103")).json()) as LlmBody;
    expect(b.previousSeq).toBeNull();
    expect(b.newMessages.some((m) => m.role === "system")).toBe(false);
    expect(b.newMessages.length).toBe(b.conversationLength - 1);
    expect(b.toolCalls.map((t) => t.name)).toEqual(["run_command", "run_command", "run_command"]);
    expect(b.toolCalls[0]?.id).toBe("toolu_01BPTNb8drjV16W1JryWYvgT");
    expect(parsed(b.toolCalls[0]?.arguments)).toEqual({ command: "bun run tui:vet" });
  });
});

describe("oráculo F3d-3: tool_call", () => {
  test("C3 #105: resultado completo (3822) juntado pela mensagem tool, args completos", async () => {
    const res = await get("/events/105");
    expect(res.status).toBe(200);
    const b = (await res.json()) as ToolBody;
    expect(b.tool).toBe("run_command");
    expect(b.result.length).toBe(3822);
    expect(b.truncated === true).toBe(false);
    expect(parsed(b.args)).toEqual({ command: "bun test" });
  });

  test("C3 #104 e #106 casam pela ordem (187 e 83)", async () => {
    expect(((await (await get("/events/104")).json()) as ToolBody).result.length).toBe(187);
    expect(((await (await get("/events/106")).json()) as ToolBody).result.length).toBe(83);
  });

  test("C3 sem a próxima llm_call: o resultado cortado, truncated true", async () => {
    const semProxima = project("sem107", `${lines.filter((l) => seqOf(l) !== 107).join("\n")}\n`);
    const b = (await (await semProxima("/events/105")).json()) as ToolBody;
    expect(b.truncated).toBe(true);
    expect(b.result.length).toBeLessThan(3822);
    expect(b.result.startsWith("exit=0\nbun test")).toBe(true);
  });
});

describe("oráculo F3d-3: outros casos da rota", () => {
  test("C5 llm_call sem input → payload: false", async () => {
    const body = lines
      .map((l) => {
        const o = JSON.parse(l) as Record<string, unknown>;
        if (o.kind === "llm_call") delete o.input;
        return JSON.stringify(o);
      })
      .join("\n");
    const semPayload = project("sempayload", `${body}\n`);
    const res = await semPayload("/events/107");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ payload: false });
  });

  test("C5 seq inexistente → 404", async () => {
    expect((await get("/events/9999")).status).toBe(404);
  });

  test("outros tipos devolvem o evento inteiro", async () => {
    const res = await get("/events/1");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("agentic_run_start");
  });

  test("a rota de detalhe do run continua respondendo", async () => {
    expect((await get("")).status).toBe(200);
  });
});

describe("oráculo F3d-3: RunSummary agêntico (C9)", () => {
  test("tarefa, início e desfecho vêm de agentic_run_start/agentic_run_end", () => {
    const s = readRun(join(REPO, "test", "fixtures", "runs-reais", "agentico"));
    expect(s.task.startsWith("Tarefa F3d-2b: ")).toBe(true);
    expect(s.startedAt).toBe("2026-10-05T19:58:27.720Z");
    expect(s.endedAt).toBe("2026-10-05T20:16:52.330Z");
    expect(s.outcome).toBe("completed");
    expect(s.usdEquivalent).toBe(2.44945);
  });

  test("sem report.json, desfecho e gasto vêm do agentic_run_end", () => {
    const run = join(tmp, "run-agentico");
    mkdirSync(run, { recursive: true });
    const start = JSON.stringify({ kind: "agentic_run_start", ts: 1791230307.72, task: "# Tarefa Y\n\ncorpo" });
    const end = JSON.stringify({ kind: "agentic_run_end", ts: 1791231412.33, outcome: "failed", spend: { usdEquivalent: 1.5, tokens: 10 } });
    writeFileSync(join(run, "events.jsonl"), `${start}\n${end}\n`);
    const s = readRun(run);
    expect(s.task).toBe("Tarefa Y");
    expect(s.outcome).toBe("failed");
    expect(s.usdEquivalent).toBe(1.5);
    expect(s.endedAt).toBe("2026-10-05T20:16:52.330Z");
  });
});
