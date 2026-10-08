import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { LLMClient, LLMError } from "../../src/kernel/llm.ts";
import type { AgentLike } from "../../src/kernel/loop.ts";
import { familyOf } from "../../src/kernel/model-family.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

// ADR-0030: um perfil com `avoid_family: implementer` (revisor, juízes) nunca recebe, por
// fallback, um modelo da família do implementador — sem alternativa permitida, falha fechado.

test("familyOf: prefixo do id dá a família; [model_families] (glob) vence", () => {
  expect(familyOf("claude-sonnet-5")).toBe("anthropic");
  expect(familyOf("gpt-5.6-terra")).toBe("openai");
  expect(familyOf("gpt-oss-120b-medium")).toBe("openai");
  expect(familyOf("codex-auto-review")).toBe("openai");
  expect(familyOf("o3-mini")).toBe("openai");
  expect(familyOf("gemini-3.1-pro-low")).toBe("google");
  expect(familyOf("openrouter/anthropic/claude-x")).toBe("anthropic");
  expect(familyOf("modelo-estranho")).toBeNull();
  expect(familyOf("claude-gateway-gemini-3-flash", { "claude-gateway-gemini-*": "google" })).toBe(
    "google",
  );
  expect(familyOf("modelo-estranho", { "modelo-*": "acme" })).toBe("acme");
});

type Step = number | "ok";

/** LLM falso no seam de transporte: cada modelo responde pelo plano (status HTTP ou "ok"). */
function fakeLLM(plan: Record<string, Step>) {
  const seen: string[] = [];
  const transport = async (_url: string, init: RequestInit): Promise<Response> => {
    const { model } = JSON.parse(String(init.body)) as { model: string };
    seen.push(model);
    const step = plan[model] ?? "ok";
    if (step === "ok") return Response.json({ choices: [{ message: { content: `ok:${model}` } }] });
    return new Response("cooldown", { status: step });
  };
  return { seen, transport };
}

function client(
  plan: Record<string, Step>,
  fallbackModels: Record<string, string[]>,
  extra: Partial<ConstructorParameters<typeof LLMClient>[0]> = {},
) {
  const llm = fakeLLM(plan);
  const events: [string, Record<string, unknown>][] = [];
  const c = new LLMClient({
    defaultModel: "claude-sonnet-5-5",
    fallbackModels,
    transport: llm.transport,
    onEvent: (type, data) => events.push([type, data]),
    avoidFamilyAgents: ["reviewer"],
    ...extra,
  });
  return { c, seen: llm.seen, events };
}

const trace = (agent: string) => ({ runId: "r", agent, iteration: 1 });
const msgs = [{ role: "user", content: "oi" }];

test("C1: o revisor pula o fallback da família do implementador e usa o de outra família", async () => {
  const { c, seen, events } = client(
    { "gpt-5.6-terra": 429 },
    { "gpt-5.6-terra": ["claude-sonnet-5", "gemini-3.1-pro-low"] },
  );
  const r = await c.complete(msgs, null, "gpt-5.6-terra", null, trace("reviewer"));
  expect(seen).toEqual(["gpt-5.6-terra", "gemini-3.1-pro-low"]);
  expect(r.model).toBe("gemini-3.1-pro-low");
  const blocked = events.find(([t]) => t === "model_family_blocked")?.[1];
  expect(blocked).toMatchObject({
    agent: "reviewer",
    model: "claude-sonnet-5",
    family: "anthropic",
    implementerFamilies: ["anthropic"],
  });
});

test("C1: agente sem a restrição segue a cadeia como antes (cai no Claude)", async () => {
  const { c, seen } = client({ "gpt-5.6-terra": 429 }, { "gpt-5.6-terra": ["claude-sonnet-5"] });
  const r = await c.complete(msgs, null, "gpt-5.6-terra", null, trace("reader"));
  expect(seen).toEqual(["gpt-5.6-terra", "claude-sonnet-5"]);
  expect(r.model).toBe("claude-sonnet-5");
});

test("C1: o modelo pedido da mesma família também é recusado, antes de qualquer chamada", async () => {
  const { c, seen } = client({}, { "claude-opus-5": ["gpt-5.5"] });
  const r = await c.complete(msgs, null, "claude-opus-5", null, trace("reviewer"));
  expect(seen).toEqual(["gpt-5.5"]);
  expect(r.model).toBe("gpt-5.5");
  expect(r.requestedModel).toBe("claude-opus-5");
});

test("C2: sem modelo permitido na cadeia, falha fechado com erro explícito e sem chamar o Claude", async () => {
  const { c, seen, events } = client(
    { "gpt-5.6-terra": 429 },
    { "gpt-5.6-terra": ["claude-sonnet-5"] },
  );
  const err = await c
    .complete(msgs, null, "gpt-5.6-terra", null, trace("reviewer"))
    .catch((e: unknown) => e);
  expect(err).toBeInstanceOf(LLMError);
  expect((err as LLMError).fallbackable).toBe(false);
  expect((err as LLMError).status).toBe(429);
  expect((err as LLMError).message).toContain("BLOCKED");
  expect((err as LLMError).message).toContain("avoid_family");
  expect(seen).toEqual(["gpt-5.6-terra"]);
  expect(events.some(([t]) => t === "model_family_exhausted")).toBe(true);
});

test("C2: família desconhecida não prova diversidade — bloqueia", async () => {
  const { c, seen } = client({}, {});
  const err = await c
    .complete(msgs, null, "modelo-estranho", null, trace("reviewer"))
    .catch((e: unknown) => e);
  expect(err).toBeInstanceOf(LLMError);
  expect(seen).toEqual([]);
});

test("C3: model_fallback leva as famílias de origem e destino", async () => {
  const { c, events } = client(
    { "gpt-5.6-terra": 429 },
    { "gpt-5.6-terra": ["gemini-3.1-pro-low"] },
  );
  await c.complete(msgs, null, "gpt-5.6-terra", null, trace("reviewer"));
  const fb = events.find(([t]) => t === "model_fallback")?.[1];
  expect(fb).toMatchObject({
    from: "gpt-5.6-terra",
    to: "gemini-3.1-pro-low",
    fromFamily: "openai",
    toFamily: "google",
    agent: "reviewer",
  });
});

test("família do implementador inclui a que de fato serviu o main neste run", async () => {
  // o main caiu do Claude para o Gemini: o revisor não pode mais cair no Gemini.
  const { c, seen } = client(
    { "claude-sonnet-5-5": 429, "gpt-5.6-terra": 429 },
    { "claude-sonnet-5-5": ["gemini-3.1-flash-lite"], "gpt-5.6-terra": ["gemini-3.1-pro-low"] },
  );
  const main = await c.complete(msgs, null, null, null, trace("main"));
  expect(main.model).toBe("gemini-3.1-flash-lite");
  const err = await c
    .complete(msgs, null, "gpt-5.6-terra", null, trace("reviewer"))
    .catch((e: unknown) => e);
  expect(err).toBeInstanceOf(LLMError);
  expect(seen.at(-1)).toBe("gpt-5.6-terra");
});

test("a família do implementador acompanha a troca do modelo default", async () => {
  const { c, seen } = client({}, { "gpt-5.5": ["claude-sonnet-5"] });
  // a TUI troca o default pelo `AgentLike` (machine.ts), que não é readonly
  (c as AgentLike).defaultModel = "gpt-5.6-terra";
  const r = await c.complete(msgs, null, "gpt-5.5", null, trace("reviewer"));
  expect(r.model).toBe("claude-sonnet-5");
  expect(seen).toEqual(["claude-sonnet-5"]);
});

test("guardAgents troca o conjunto de agentes restritos", async () => {
  const { c, seen } = client({}, {}, { avoidFamilyAgents: [] });
  c.guardAgents(["judge"]);
  const err = await c
    .complete(msgs, null, "claude-opus-5", null, trace("judge"))
    .catch((e: unknown) => e);
  expect(err).toBeInstanceOf(LLMError);
  expect(seen).toEqual([]);
});

test("Orchestrator: perfil com avoid_family entra na guarda; [model_families] vale no cliente", async () => {
  const seen: string[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      seen.push(((await req.json()) as { model: string }).model);
      return Response.json({ choices: [{ message: { content: "ok" } }] });
    },
  });
  try {
    const d = mkdtempSync(join(tmpdir(), "hx-family-"));
    mkdirSync(join(d, ".ai", "agents"), { recursive: true });
    writeFileSync(
      join(d, ".ai", "agents", "judge.md"),
      "---\nname: judge\navoid_family: implementer\n---\nx\n",
    );
    writeFileSync(
      join(d, "config.toml"),
      `[llm]\nbase_url = "http://127.0.0.1:${server.port}/v1"\n[models]\nmain = "claude-x"\n[model_families]\n"claude-acme-*" = "acme"\n`,
    );
    const orch = new Orchestrator(await loadConfig(d), { echo: false });
    const blocked = await orch.llm
      .complete(msgs, null, "claude-y", null, trace("judge"))
      .catch((e: unknown) => e);
    expect(blocked).toBeInstanceOf(LLMError);
    const ok = await orch.llm.complete(msgs, null, "claude-acme-1", null, trace("judge"));
    expect(ok.model).toBe("claude-acme-1");
    expect(seen).toEqual(["claude-acme-1"]);
  } finally {
    server.stop(true);
  }
});
