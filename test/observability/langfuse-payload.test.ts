import { expect, test } from "bun:test";
import {
  type LangfuseClient,
  LangfuseExporter,
  type LangfuseGenerationAttributes,
  type LangfuseObservation,
} from "../../src/observability/langfuse.ts";

function fakeClient(): { client: LangfuseClient; genArgs: LangfuseGenerationAttributes[] } {
  const genArgs: LangfuseGenerationAttributes[] = [];
  const obs = (): LangfuseObservation => ({
    startObservation: (_name, attrs) => {
      genArgs.push(attrs ?? {});
      return obs();
    },
    update: () => {},
    end: () => {},
  });
  return { client: { startObservation: () => obs(), forceFlush: () => {} }, genArgs };
}

const llm = {
  kind: "llm_call",
  runId: "r1",
  agent: "main",
  iteration: 1,
  model: "m",
  inTokens: 10,
  outTokens: 2,
  usd: 0,
  inputMessages: 1,
  inputSha256: "abc",
  inputChars: 5,
  outputChars: 5,
  input: [{ role: "user", content: "faça X" }],
  output: "feito",
};

test("Q09.4: Langfuse funciona sem payload e só recebe payload quando ligado", () => {
  const prev = process.env.HX_LOG_PAYLOADS;
  Reflect.deleteProperty(process.env, "HX_LOG_PAYLOADS");
  try {
    const off = fakeClient();
    const subOff = new LangfuseExporter(off.client, "hx", { logPayloads: false }).subscriber;
    subOff({ kind: "run_start", runId: "r1", task: "faça X" });
    subOff(llm);
    subOff({ kind: "llm_error", runId: "r1", input: llm.input, message: "x" });
    expect(off.genArgs).toHaveLength(2);
    expect(off.genArgs[0]?.input).toBeUndefined();
    expect(off.genArgs[0]?.output).toBeUndefined();
    expect(off.genArgs[0]?.usageDetails).toEqual({ input: 10, output: 2 });
    expect(off.genArgs[1]?.input).toBeUndefined();

    const on = fakeClient();
    const subOn = new LangfuseExporter(on.client, "hx", { logPayloads: true }).subscriber;
    subOn({ kind: "run_start", runId: "r1", task: "faça X" });
    subOn(llm);
    expect(on.genArgs[0]?.input).toEqual([{ role: "user", content: "faça X" }]);
    expect(on.genArgs[0]?.output).toEqual([{ role: "assistant", content: "feito" }]);
  } finally {
    if (prev !== undefined) process.env.HX_LOG_PAYLOADS = prev;
  }
});
