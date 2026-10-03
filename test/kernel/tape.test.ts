import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend, defaultBudget } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { LLMClient, LLMError } from "../../src/kernel/llm.ts";
import { AgentLoop } from "../../src/kernel/loop.ts";
import { recordingTransport, replayTransport, transportFromEnv } from "../../src/kernel/tape.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";

const SECRET = "sk-tape-secret-0123456789";
const tmp = () => mkdtempSync(join(tmpdir(), "hx-tape-"));
let prevKey: string | undefined;
beforeEach(() => {
  prevKey = process.env.HX_PROXY_KEY;
  process.env.HX_PROXY_KEY = SECRET;
});
afterEach(() => {
  if (prevKey === undefined) Reflect.deleteProperty(process.env, "HX_PROXY_KEY");
  else process.env.HX_PROXY_KEY = prevKey;
});

/** Proxy falso: 1ª chamada pede a ferramenta, 2ª encerra. Conta as chamadas. */
function fakeProxy(): { url: string; calls: () => number; stop: () => void } {
  let n = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      await req.json();
      n += 1;
      const message =
        n % 2 === 1
          ? {
              role: "assistant",
              content: null,
              tool_calls: [
                { id: "t1", type: "function", function: { name: "noop", arguments: "{}" } },
              ],
            }
          : { role: "assistant", content: "pronto" };
      return Response.json({
        choices: [{ message }],
        usage: {
          prompt_tokens: 100 * n,
          completion_tokens: 5,
          prompt_tokens_details: { cached_tokens: 40 * n },
        },
      });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}/v1`,
    calls: () => n,
    stop: () => server.stop(true),
  };
}

async function runOnce(client: LLMClient, task: string): Promise<Record<string, unknown>> {
  const reg = new ToolRegistry();
  reg.add({
    name: "noop",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => "ok",
  });
  const spend = new Spend();
  const loop = new AgentLoop(client, new EventLog(tmp(), { echo: false }), spend, defaultBudget());
  const profile = {
    name: "t",
    description: "d",
    model: null,
    tools: [],
    systemPrompt: "s",
    maxIterations: 5,
    runtime: "model",
    eagerSkills: [],
  };
  const result = await loop.run(profile, reg, task);
  const { elapsedS: _drop, ...spendJson } = spend.toJSON();
  return { result, spend: spendJson };
}

test("Q13.1: replay reproduz o report (exceto timestamps) com 0 chamadas ao proxy", async () => {
  const proxy = fakeProxy();
  const tape = join(tmp(), "fita.jsonl");
  try {
    const rec = new LLMClient({
      baseUrl: proxy.url,
      apiKey: SECRET,
      defaultModel: "gpt-5.5",
      transport: recordingTransport(tape),
    });
    const recorded = await runOnce(rec, "faça");
    expect(proxy.calls()).toBe(2);

    const rep = new LLMClient({
      baseUrl: proxy.url,
      apiKey: SECRET,
      defaultModel: "gpt-5.5",
      transport: replayTransport(tape),
    });
    const replayed = await runOnce(rep, "faça");
    expect(proxy.calls()).toBe(2); // nenhuma chamada nova
    expect(replayed).toEqual(recorded);
  } finally {
    proxy.stop();
  }
});

test("Q13.1: HX_RECORD/HX_REPLAY escolhem a fita pelo ambiente", () => {
  expect(transportFromEnv({})).toBeUndefined();
  expect(transportFromEnv({ HX_REPLAY: "/nao/existe.jsonl" })).toBeFunction();
  expect(transportFromEnv({ HX_RECORD: join(tmp(), "f.jsonl") })).toBeFunction();
});

test("Q13.2: request divergente falha com diff legível", async () => {
  const proxy = fakeProxy();
  const tape = join(tmp(), "fita.jsonl");
  try {
    const rec = new LLMClient({ baseUrl: proxy.url, transport: recordingTransport(tape) });
    await runOnce(rec, "faça");
    // adultera a fita: a tarefa gravada muda
    writeFileSync(tape, readFileSync(tape, "utf8").replaceAll('"faça"', '"outra coisa"'));
    const rep = new LLMClient({ baseUrl: proxy.url, transport: replayTransport(tape) });
    const err = await runOnce(rep, "faça").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LLMError);
    const msg = (err as Error).message;
    expect(msg).toContain("fita diverge");
    expect(msg).toContain('-       "content": "outra coisa"');
    expect(msg).toContain('+       "content": "faça"');
    expect(proxy.calls()).toBe(2);
  } finally {
    proxy.stop();
  }
});

test("Q13.2: fita esgotada também falha sem chamar o proxy", async () => {
  const tape = join(tmp(), "vazia.jsonl");
  writeFileSync(tape, "");
  const rep = new LLMClient({ baseUrl: "http://127.0.0.1:1/v1", transport: replayTransport(tape) });
  await expect(rep.complete([{ role: "user", content: "x" }])).rejects.toThrow("fita esgotada");
});

test("Q13.3: a fita não contém HX_PROXY_KEY", async () => {
  const proxy = fakeProxy();
  const tape = join(tmp(), "fita.jsonl");
  try {
    const rec = new LLMClient({
      baseUrl: proxy.url,
      apiKey: SECRET,
      transport: recordingTransport(tape),
    });
    await runOnce(rec, `use a chave ${SECRET}`);
    const text = readFileSync(tape, "utf8");
    expect(text.length).toBeGreaterThan(0);
    expect(text.split(SECRET).length - 1).toBe(0);
  } finally {
    proxy.stop();
  }
});
