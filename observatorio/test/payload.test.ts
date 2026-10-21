import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bunReader,
  readEventPayload,
  type FileReader,
  type LlmCallPayload,
  type PayloadResult,
  type ToolCallPayload,
} from "../src/sources/payload.ts";

const FIXTURE = join(import.meta.dir, "fixtures/runs-reais/payload/events.jsonl");
const lines = readFileSync(FIXTURE, "utf8").split("\n").filter((l) => l.trim() !== "");

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "payload-test-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function seqOf(line: string): number {
  const v: unknown = JSON.parse(line);
  return (v as { seq: number }).seq;
}

function tmpFile(name: string, keep: (seq: number) => boolean, transform?: (line: string) => string): string {
  const path = join(dir, name);
  const body = lines
    .filter((l) => keep(seqOf(l)))
    .map((l) => (transform ? transform(l) : l))
    .join("\n");
  writeFileSync(path, `${body}\n`);
  return path;
}

interface Spy extends FileReader {
  ranges: { start: number; end: number }[];
  stats: number;
}

function spyReader(): Spy {
  const spy: Spy = {
    ranges: [],
    stats: 0,
    stat(path) {
      spy.stats++;
      return bunReader.stat(path);
    },
    readRange(path, start, end) {
      spy.ranges.push({ start, end });
      return bunReader.readRange(path, start, end);
    },
  };
  return spy;
}

function asLlm(r: PayloadResult | null): LlmCallPayload {
  if (!r || !("payload" in r) || r.payload !== true || !("newMessages" in r)) throw new Error("esperava llm_call com payload");
  return r;
}

function asTool(r: PayloadResult | null): ToolCallPayload {
  if (!r || !("payload" in r) || r.payload !== true || !("toolCallId" in r)) throw new Error("esperava tool_call com payload");
  return r;
}

describe("readEventPayload: llm_call", () => {
  test("#107 traz 5 mensagens novas, previousSeq 103, output e system", async () => {
    const r = asLlm(await readEventPayload(FIXTURE, 107, {}, spyReader()));
    expect(r.newMessages).toHaveLength(5);
    expect(r.newMessages.map((m) => m.role)).toEqual(["assistant", "tool", "tool", "tool", "user"]);
    expect(r.newMessages[0]!.content).toBe("");
    expect(r.newMessages.slice(1, 4).map((m) => m.content.length)).toEqual([187, 3822, 83]);
    expect(r.newMessages[4]!.content).toBe("<budget>29/30 iterations</budget>");
    expect(r.previousSeq).toBe(103);
    expect(r.conversationLength).toBe(108);
    expect(r.output.length).toBeGreaterThan(0);
    expect(r.system.chars).toBeGreaterThan(0);
    expect(r.system.text.length).toBe(r.system.chars);
    expect(r.event).toMatchObject({ seq: 107, agent: "implementer", iteration: 29, outTokens: 2040 });
    expect(r.messages).toBeUndefined();
  });

  test("event.effort: null sem o campo (run antigo = padrão do provedor); o valor quando gravado", async () => {
    expect(asLlm(await readEventPayload(FIXTURE, 107, {}, spyReader())).event.effort).toBeNull();
    const path = tmpFile("effort.jsonl", () => true, (l) => {
      const o = JSON.parse(l) as Record<string, unknown>;
      if (o.seq === 107) o.effort = "xhigh";
      return JSON.stringify(o);
    });
    expect(asLlm(await readEventPayload(path, 107, {}, spyReader())).event.effort).toBe("xhigh");
  });

  test("full devolve as 108 mensagens", async () => {
    const r = asLlm(await readEventPayload(FIXTURE, 107, { full: true }, spyReader()));
    expect(r.messages).toHaveLength(108);
  });

  test("primeira llm_call do agente: input sem system, previousSeq null, toolCalls com arguments formatado", async () => {
    const r = asLlm(await readEventPayload(FIXTURE, 103, {}, spyReader()));
    expect(r.previousSeq).toBeNull();
    expect(r.newMessages.some((m) => m.role === "system")).toBe(false);
    expect(r.newMessages.length).toBe(r.conversationLength - 1);
    expect(r.toolCalls.map((t) => t.name)).toEqual(["run_command", "run_command", "run_command"]);
    expect(r.toolCalls[0]!.id).toBe("toolu_01BPTNb8drjV16W1JryWYvgT");
    expect(r.toolCalls[0]!.arguments).toBe('{\n  "command": "bun run tui:vet"\n}');
  });

  test("llm_call sem input → payload:false", async () => {
    const path = tmpFile("sem-input.jsonl", () => true, (l) => {
      const o = JSON.parse(l) as Record<string, unknown>;
      if (o.kind === "llm_call") delete o.input;
      return JSON.stringify(o);
    });
    const r = await readEventPayload(path, 107, {}, spyReader());
    expect(r).not.toBeNull();
    expect(r).toMatchObject({ payload: false, event: { seq: 107, agent: "implementer" } });
  });
});

describe("readEventPayload: tool_call", () => {
  test("#105 → resultado completo (3822 chars), truncated false", async () => {
    const r = asTool(await readEventPayload(FIXTURE, 105, {}, spyReader()));
    expect(r.result.length).toBe(3822);
    expect(r.truncated).toBe(false);
    expect(r.tool).toBe("run_command");
    expect(r.toolCallId).toBeTruthy();
    expect(r.args).toBe('{\n  "command": "bun test"\n}');
  });

  test("#105 → argumentos da llm_call anterior, argsTruncated false", async () => {
    expect(asTool(await readEventPayload(FIXTURE, 105)).argsTruncated).toBe(false);
  });

  test("sem a llm_call anterior e args cortados no log → argsTruncated true, args do log", async () => {
    const cutArgs = `{"path":"a.ts","old":"${"x".repeat(290)}…`;
    const path = tmpFile("sem-103.jsonl", (s) => s !== 103, (l) => {
      const o = JSON.parse(l) as Record<string, unknown>;
      if (o.seq === 105) o.args = cutArgs;
      return JSON.stringify(o);
    });
    const r = asTool(await readEventPayload(path, 105, {}, spyReader()));
    expect(r.args).toBe(cutArgs);
    expect(r.argsTruncated).toBe(true);
  });

  test("#104 e #106 casam por ordem (187 e 83 chars)", async () => {
    expect(asTool(await readEventPayload(FIXTURE, 104)).result.length).toBe(187);
    expect(asTool(await readEventPayload(FIXTURE, 106)).result.length).toBe(83);
  });

  test("arquivo sem a #107 → resultado cortado, truncated true", async () => {
    const path = tmpFile("sem-107.jsonl", (s) => s !== 107);
    const r = asTool(await readEventPayload(path, 105, {}, spyReader()));
    expect(r.truncated).toBe(true);
    expect(r.result.length).toBeLessThan(3822);
    expect(r.result.startsWith("exit=0\nbun test")).toBe(true);
  });

  test("primeira llm_call seguinte sem input → não usa a posterior, truncated true", async () => {
    const path = join(dir, "llm-sem-input-antes-107.jsonl");
    const body = lines.flatMap((l) => {
      if (seqOf(l) !== 107) return [l];
      const o = JSON.parse(l) as Record<string, unknown>;
      delete o.input;
      o.seq = 106.5;
      return [JSON.stringify(o), l];
    });
    writeFileSync(path, `${body.join("\n")}\n`);
    const r = asTool(await readEventPayload(path, 105, {}, spyReader()));
    expect(r.truncated).toBe(true);
    expect(r.result.length).toBeLessThan(3822);
    expect(r.result.startsWith("exit=0\nbun test")).toBe(true);
  });
});

describe("readEventPayload: tool_call sem a llm_call seguinte", () => {
  const cut = `${"x".repeat(300)}…`; // o formato de trim() do loop do hx

  function withResult(name: string, keep: (seq: number) => boolean, result: string, extra: string[] = []): string {
    const path = tmpFile(name, keep, (l) => {
      const o = JSON.parse(l) as Record<string, unknown>;
      if (o.seq === 105) o.result = result;
      return JSON.stringify(o);
    });
    if (extra.length > 0) appendFileSync(path, `${extra.join("\n")}\n`);
    return path;
  }

  test("resultado curto (não cortado no log) → truncated false, pending false", async () => {
    const path = withResult("curto.jsonl", (s) => s !== 107, "ok: 3 matches");
    const r = asTool(await readEventPayload(path, 105, {}, spyReader()));
    expect(r.result).toBe("ok: 3 matches");
    expect(r.truncated).toBe(false);
    expect(r.pending).toBe(false);
  });

  test("cortado e o agente ainda não chamou o modelo de novo → pending true", async () => {
    const path = withResult("pendente.jsonl", (s) => s !== 107, cut);
    const r = asTool(await readEventPayload(path, 105, {}, spyReader()));
    expect(r.truncated).toBe(true);
    expect(r.pending).toBe(true);
  });

  test("cortado e o agente terminou (agent_done) → pending false", async () => {
    const done = JSON.stringify({ seq: 200, kind: "agent_done", agent: "implementer", iterations: 29 });
    const path = withResult("terminou.jsonl", (s) => s !== 107, cut, [done]);
    const r = asTool(await readEventPayload(path, 105, {}, spyReader()));
    expect(r.truncated).toBe(true);
    expect(r.pending).toBe(false);
  });

  test("cortado e o run terminou (run_end) → pending false", async () => {
    const end = JSON.stringify({ seq: 200, kind: "run_end", outcome: "failed" });
    const path = withResult("run-end.jsonl", (s) => s !== 107, cut, [end]);
    const r = asTool(await readEventPayload(path, 105, {}, spyReader()));
    expect(r.truncated).toBe(true);
    expect(r.pending).toBe(false);
  });

  test("agent_done de outro agente não encerra este → pending true", async () => {
    const other = JSON.stringify({ seq: 200, kind: "agent_done", agent: "reviewer", iterations: 3 });
    const path = withResult("outro-agente.jsonl", (s) => s !== 107, cut, [other]);
    expect(asTool(await readEventPayload(path, 105, {}, spyReader())).pending).toBe(true);
  });

  test("recuperado da llm_call seguinte → pending false", async () => {
    expect(asTool(await readEventPayload(FIXTURE, 105, {}, spyReader())).pending).toBe(false);
  });
});

describe("readEventPayload: índice", () => {
  test("seq inexistente → null", async () => {
    expect(await readEventPayload(FIXTURE, 999, {}, spyReader())).toBeNull();
  });

  test("outros tipos devolvem o evento inteiro", async () => {
    const r = await readEventPayload(FIXTURE, 1, {}, spyReader());
    expect(r).not.toBeNull();
    expect(r).toHaveProperty("event.kind", "agentic_run_start");
    expect(r).not.toHaveProperty("payload");
  });

  test("segundo pedido não reindexa nem relê o arquivo inteiro", async () => {
    const spy = spyReader();
    const size = readFileSync(FIXTURE).length;
    await readEventPayload(FIXTURE, 107, {}, spy);
    const full = (x: { start: number; end: number }) => x.start === 0 && x.end >= size;
    expect(spy.ranges.filter(full)).toHaveLength(1); // a construção do índice
    spy.ranges.length = 0;
    const r = asLlm(await readEventPayload(FIXTURE, 107, {}, spy));
    expect(r.newMessages).toHaveLength(5);
    expect(spy.ranges.length).toBeGreaterThan(0);
    expect(spy.ranges.filter(full)).toHaveLength(0);
    // nenhum range lê mais que um evento (a maior linha tem < size)
    expect(Math.max(...spy.ranges.map((x) => x.end - x.start))).toBeLessThan(size);
  });

  test("arquivo que cresce é reindexado", async () => {
    const path = tmpFile("cresce.jsonl", (s) => s <= 106);
    const spy = spyReader();
    expect(await readEventPayload(path, 107, {}, spy)).toBeNull();
    const l107 = lines.find((l) => seqOf(l) === 107)!;
    appendFileSync(path, `${l107}\n`);
    const before = spy.ranges.length;
    const r = asLlm(await readEventPayload(path, 107, {}, spy));
    expect(r.newMessages).toHaveLength(5);
    const size = readFileSync(path).length;
    expect(spy.ranges.slice(before).some((x) => x.start === 0 && x.end === size)).toBe(true);
    // e o resultado do tool_call passa a ser completo
    expect(asTool(await readEventPayload(path, 105, {}, spy)).truncated).toBe(false);
  });
});
