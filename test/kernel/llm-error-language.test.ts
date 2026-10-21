// .ai/PROMPTING.md: o erro do cliente de LLM chega em inglês ao modelo (resultado de ferramenta
// do pai) e em pt-BR ao operador (evento `llm_error`, relatório).
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend, defaultBudget } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { LLMClient, LLMError, type LLMReply, operatorText } from "../../src/kernel/llm.ts";
import { AgentLoop } from "../../src/kernel/loop.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { subagentTools } from "../../src/tools/subagent.ts";
import { teamTools } from "../../src/tools/team.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "hx-llmerr-"));
const servers: Array<{ stop(force?: boolean): void }> = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop(true);
});

function proxy(status: number, body: string): string {
  const server = Bun.serve({ port: 0, fetch: () => new Response(body, { status }) });
  servers.push(server);
  return `http://127.0.0.1:${server.port}/v1`;
}

const prof = (name: string): AgentProfile => ({
  name,
  description: `perfil ${name}`,
  model: null,
  tools: [],
  systemPrompt: name,
  maxIterations: 2,
  runtime: "model",
  eagerSkills: [],
});

/** Filho cujo cliente lança o erro real do `LLMClient` (401 do proxy). */
async function realError(): Promise<LLMError> {
  const c = new LLMClient({
    baseUrl: proxy(401, '{"error":"bad key"}'),
    apiKey: "k",
    defaultModel: "gpt-5.5",
    sleep: async () => {},
  });
  const e = await c.complete([{ role: "user", content: "oi" }]).catch((x: unknown) => x);
  expect(e).toBeInstanceOf(LLMError);
  return e as LLMError;
}

const PT = /recusou|do endpoint de LLM|confira/;

test("LLMError: message em inglês para o modelo, operatorMessage em pt-BR", async () => {
  const e = await realError();
  expect(e.message).toContain("HTTP 401 from the LLM endpoint");
  expect(e.message).toContain("refused the key");
  expect(e.message).not.toMatch(PT);
  expect(e.operatorMessage).toContain("HTTP 401 do endpoint de LLM");
  expect(e.operatorMessage).toContain("recusou a chave");
  expect(operatorText(e)).toBe(e.operatorMessage);
  // texto único (testes, fitas) vale para os dois
  const plain = new LLMError("x");
  expect(plain.operatorMessage).toBe("x");
  expect(operatorText(new Error("y"))).toBe("y");
});

test("cancelamento: inglês ao modelo, pt-BR ao operador", async () => {
  const ac = new AbortController();
  ac.abort();
  const c = new LLMClient({
    baseUrl: proxy(200, "{}"),
    apiKey: "k",
    defaultModel: "gpt-5.5",
    sleep: async () => {},
  });
  const e = (await c
    .complete([{ role: "user", content: "oi" }], null, null, null, undefined, ac.signal)
    .catch((x: unknown) => x)) as LLMError;
  expect(e).toBeInstanceOf(LLMError);
  expect(e.message).not.toContain("cancelada");
  expect(e.operatorMessage).toContain("cancelada");
});

function throwingChild(err: LLMError) {
  return {
    defaultModel: "m",
    complete: async (): Promise<LLMReply> => {
      throw err;
    },
  };
}

test("delegate: o pai lê o erro do filho em inglês; o evento llm_error fica em pt-BR", async () => {
  const err = await realError();
  const log = new EventLog(tmp(), { echo: false });
  const seen: Record<string, unknown>[] = [];
  log.subscribe((e) => seen.push(e));
  const registry = new ToolRegistry(
    subagentTools({
      llm: throwingChild(err) as never,
      log,
      spend: new Spend(),
      budget: defaultBudget(),
      depth: 0,
      profiles: { main: prof("main"), researcher: prof("researcher") },
      toolRegistry: new ToolRegistry(),
      skillsTools: [],
    }),
  );
  const out = await registry.call("delegate", { agent: "researcher", task: "x" });
  expect(out).toStartWith("ERROR:");
  expect(out).toContain("HTTP 401 from the LLM endpoint");
  expect(out).not.toMatch(PT);
  const ev = seen.find((e) => e.kind === "llm_error");
  expect(String(ev?.message)).toContain("recusou a chave");
});

test("spawn_team: o resultado do filho que lança vem em inglês", async () => {
  const err = await realError();
  const log = new EventLog(tmp(), { echo: false });
  const budget = defaultBudget();
  const [spawn] = teamTools({
    log,
    budget,
    depth: 0,
    profiles: { manager: prof("manager"), a: prof("a") },
    toolRegistry: new ToolRegistry(),
    skillsTools: [],
    runnerFactory: (_p: AgentProfile, depth: number) =>
      new AgentLoop(throwingChild(err) as never, log, new Spend(), budget, { depth }),
    withEagerSkills: (p: AgentProfile) => p,
  });
  const out = await spawn!.fn({ assignments: JSON.stringify([{ agent: "a", task: "x" }]) });
  expect(out).toContain("ERROR: LLMError: HTTP 401 from the LLM endpoint");
  expect(out).not.toMatch(PT);
});
