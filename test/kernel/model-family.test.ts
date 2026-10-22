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
      `[llm]\nbase_url = "http://127.0.0.1:${server.port}/v1"\n[models]\nmain = "claude-x"\nfamily_guard = "strict"\n[model_families]\n"claude-acme-*" = "acme"\n`,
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

// ADR-0030, emenda 2026-10-09: OpenAI e Gemini sem cota por dias bloqueavam todo run com juiz.
// `family_guard = "prefer"` tenta toda a outra família primeiro e só então um modelo da família
// do implementador — nunca o que serve o main —, marcado em `model_family_degraded`.
const JUDGE_CHAIN = {
  "gpt-5.6-terra": ["gemini-3.1-pro-low", "gemini-pro-agent", "claude-opus-5-5"],
};
const allOthersDown = { "gpt-5.6-terra": 429, "gemini-3.1-pro-low": 429, "gemini-pro-agent": 429 };

test("C3: prefer — outra família esgotada, usa um Claude diferente do main e marca a degradação", async () => {
  const { c, seen, events } = client(allOthersDown, JUDGE_CHAIN, { familyGuard: "prefer" });
  const r = await c.complete(msgs, null, "gpt-5.6-terra", null, trace("reviewer"));
  expect(seen).toEqual([
    "gpt-5.6-terra",
    "gemini-3.1-pro-low",
    "gemini-pro-agent",
    "claude-opus-5-5",
  ]);
  expect(r.model).toBe("claude-opus-5-5");
  expect(r.familyDegraded).toBe(true);
  const d = events.find(([t]) => t === "model_family_degraded")?.[1];
  expect(d).toMatchObject({
    agent: "reviewer",
    model: "claude-opus-5-5",
    family: "anthropic",
    reason: "no_other_family_available",
  });
  expect(events.some(([t]) => t === "model_family_exhausted")).toBe(false);
});

test("C3: prefer — com outra família disponível, a mesma família nunca é usada (mesmo antes na cadeia)", async () => {
  const { c, seen, events } = client(
    { "gpt-5.6-terra": 429 },
    { "gpt-5.6-terra": ["claude-opus-5-5", "gemini-3.1-pro-low"] },
    { familyGuard: "prefer" },
  );
  const r = await c.complete(msgs, null, "gpt-5.6-terra", null, trace("reviewer"));
  expect(seen).toEqual(["gpt-5.6-terra", "gemini-3.1-pro-low"]);
  expect(r.model).toBe("gemini-3.1-pro-low");
  expect(r.familyDegraded).toBeUndefined();
  expect(events.some(([t]) => t === "model_family_degraded")).toBe(false);
});

test("C3: prefer — o modelo que serve o main nunca julga; sem outro, falha fechado", async () => {
  const { c, seen } = client(
    { "gpt-5.6-terra": 429 },
    { "gpt-5.6-terra": ["claude-sonnet-5-5"] },
    { familyGuard: "prefer" },
  );
  const err = await c
    .complete(msgs, null, "gpt-5.6-terra", null, trace("reviewer"))
    .catch((e: unknown) => e);
  expect(err).toBeInstanceOf(LLMError);
  expect((err as LLMError).message).toContain("BLOCKED");
  expect(seen).toEqual(["gpt-5.6-terra"]);
});

test("C3: prefer — o modelo que de fato serviu o main (fallback) também fica fora", async () => {
  const { c, seen } = client(
    { "claude-sonnet-5-5": 429, ...allOthersDown },
    { "claude-sonnet-5-5": ["claude-opus-5-5"], ...JUDGE_CHAIN },
    { familyGuard: "prefer" },
  );
  const main = await c.complete(msgs, null, null, null, trace("main"));
  expect(main.model).toBe("claude-opus-5-5");
  const err = await c
    .complete(msgs, null, "gpt-5.6-terra", null, trace("reviewer"))
    .catch((e: unknown) => e);
  expect(err).toBeInstanceOf(LLMError);
  expect(seen.filter((m) => m === "claude-opus-5-5")).toHaveLength(1);
});

test("C3: prefer — família desconhecida continua bloqueada na degradação", async () => {
  const { c, seen } = client(
    { "gpt-5.6-terra": 429 },
    { "gpt-5.6-terra": ["modelo-estranho"] },
    { familyGuard: "prefer" },
  );
  const err = await c
    .complete(msgs, null, "gpt-5.6-terra", null, trace("reviewer"))
    .catch((e: unknown) => e);
  expect(err).toBeInstanceOf(LLMError);
  expect(seen).toEqual(["gpt-5.6-terra"]);
});

test("C3: strict — mesma cadeia, o Claude nunca é chamado e a chamada falha fechado", async () => {
  const { c, seen, events } = client(allOthersDown, JUDGE_CHAIN, { familyGuard: "strict" });
  const err = await c
    .complete(msgs, null, "gpt-5.6-terra", null, trace("reviewer"))
    .catch((e: unknown) => e);
  expect(err).toBeInstanceOf(LLMError);
  expect((err as LLMError).message).toContain("BLOCKED");
  expect(seen).toEqual(["gpt-5.6-terra", "gemini-3.1-pro-low", "gemini-pro-agent"]);
  expect(events.some(([t]) => t === "model_family_degraded")).toBe(false);
});

test("C3: prefer com a outra família lembrada sem cota — degrada sem chamar os 429 de novo", async () => {
  const quota = (model: string) =>
    new Response(
      JSON.stringify({ error: { code: "model_cooldown", model, reset_seconds: 3600 } }),
      {
        status: 429,
      },
    );
  const seen: string[] = [];
  const c = new LLMClient({
    defaultModel: "claude-sonnet-5-5",
    fallbackModels: JUDGE_CHAIN,
    avoidFamilyAgents: ["reviewer"],
    familyGuard: "prefer",
    transport: async (_u, init) => {
      const { model } = JSON.parse(String(init?.body)) as { model: string };
      seen.push(model);
      if (model.startsWith("claude-")) {
        return Response.json({ choices: [{ message: { content: "ok" } }] });
      }
      return quota(model);
    },
  });
  await c.complete(msgs, null, "gpt-5.6-terra", null, trace("reviewer"));
  const r = await c.complete(msgs, null, "gpt-5.6-terra", null, trace("reviewer"));
  expect(r.model).toBe("claude-opus-5-5");
  expect(seen).toEqual([
    "gpt-5.6-terra",
    "gemini-3.1-pro-low",
    "gemini-pro-agent",
    "claude-opus-5-5",
    "claude-opus-5-5",
  ]);
});

test("Orchestrator: family_guard padrão é prefer e chega ao LLMClient", async () => {
  const d = mkdtempSync(join(tmpdir(), "hx-family-mode-"));
  writeFileSync(join(d, "config.toml"), '[models]\nmain = "claude-x"\n');
  const cfg = await loadConfig(d);
  expect(cfg.familyGuard).toBe("prefer");
  expect(cfg.models).not.toHaveProperty("family_guard");
  expect((new Orchestrator(cfg, { echo: false }).llm as LLMClient).familyGuard).toBe("prefer");
});

test("Orchestrator: juiz degradado (prefer) vira aviso do run", async () => {
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const { model } = (await req.json()) as { model: string };
      if (model.startsWith("claude-")) {
        return Response.json({ choices: [{ message: { content: "ok" } }] });
      }
      return Response.json(
        { error: { code: "model_cooldown", reset_seconds: 60 } },
        { status: 429 },
      );
    },
  });
  try {
    const d = mkdtempSync(join(tmpdir(), "hx-family-degraded-"));
    mkdirSync(join(d, ".ai", "agents"), { recursive: true });
    writeFileSync(
      join(d, ".ai", "agents", "judge.md"),
      "---\nname: judge\navoid_family: implementer\n---\nx\n",
    );
    writeFileSync(
      join(d, "config.toml"),
      `[llm]\nbase_url = "http://127.0.0.1:${server.port}/v1"\n[models]\nmain = "claude-x"\n[fallback_models]\n"gpt-j" = ["claude-forte"]\n`,
    );
    const orch = new Orchestrator(await loadConfig(d), { echo: false });
    const r = await orch.llm.complete(msgs, null, "gpt-j", null, trace("judge"));
    expect(r.model).toBe("claude-forte");
    expect(orch.warnings).toContain(
      "julgamento sem independência de família: judge julgou com claude-forte (gpt-j e a outra família sem modelo utilizável)",
    );
  } finally {
    server.stop(true);
  }
});

// ADR-0030, emenda 2026-10-14: `family_guard = "model"` — o juiz segue a cadeia na ordem (Claude
// primeiro, se a cadeia diz) e só os modelos do implementador ficam fora; juiz da família do
// implementador sai marcado em `model_family_degraded` (sem independência de família).
const CLAUDE_FIRST = {
  "claude-opus-5-5": [
    "claude-opus-5",
    "claude-sonnet-5-5",
    "claude-haiku-4-5-20251001",
    "gpt-5.6-terra",
  ],
};

test("F1: model — o juiz usa o primeiro da cadeia (Claude) e fica marcado sem independência", async () => {
  const { c, seen, events } = client({}, CLAUDE_FIRST, { familyGuard: "model" });
  const r = await c.complete(msgs, null, "claude-opus-5-5", null, trace("reviewer"));
  expect(seen).toEqual(["claude-opus-5-5"]);
  expect(r.model).toBe("claude-opus-5-5");
  expect(r.familyDegraded).toBe(true);
  expect(events.find(([t]) => t === "model_family_degraded")?.[1]).toMatchObject({
    agent: "reviewer",
    model: "claude-opus-5-5",
    family: "anthropic",
    reason: "family_guard_model",
  });
  expect(events.some(([t]) => t === "model_family_blocked")).toBe(false);
});

test("F1: model — o modelo do main é pulado na ordem da cadeia; a OpenAI só depois da escada", async () => {
  const { c, seen, events } = client(
    { "claude-opus-5-5": 429, "claude-opus-5": 429, "claude-haiku-4-5-20251001": 429 },
    CLAUDE_FIRST,
    { familyGuard: "model" },
  );
  const r = await c.complete(msgs, null, "claude-opus-5-5", null, trace("reviewer"));
  expect(seen).toEqual([
    "claude-opus-5-5",
    "claude-opus-5",
    "claude-haiku-4-5-20251001",
    "gpt-5.6-terra",
  ]);
  expect(r.model).toBe("gpt-5.6-terra");
  // de outra família: julgamento independente, nada marcado (os 429 Claude não marcam)
  expect(r.familyDegraded).toBeUndefined();
  expect(events.some(([t]) => t === "model_family_degraded")).toBe(false);
  expect(events.find(([t]) => t === "model_family_blocked")?.[1]).toMatchObject({
    model: "claude-sonnet-5-5",
    reason: "implementer_model",
  });
});

test("F1: model — o modelo que de fato serviu o main também fica fora do juiz", async () => {
  const { c, seen } = client(
    { "claude-sonnet-5-5": 429 },
    { "claude-sonnet-5-5": ["claude-opus-5-5"], ...CLAUDE_FIRST },
    { familyGuard: "model" },
  );
  const main = await c.complete(msgs, null, null, null, trace("main"));
  expect(main.model).toBe("claude-opus-5-5");
  const r = await c.complete(msgs, null, "claude-opus-5-5", null, trace("reviewer"));
  expect(r.model).toBe("claude-opus-5");
  expect(seen).toEqual(["claude-sonnet-5-5", "claude-opus-5-5", "claude-opus-5"]);
});

test("F1: model — só o próprio main na cadeia: falha fechado; família desconhecida segue recusada", async () => {
  const so = client({}, { "claude-sonnet-5-5": [] }, { familyGuard: "model" });
  const err = await so.c
    .complete(msgs, null, "claude-sonnet-5-5", null, trace("reviewer"))
    .catch((e: unknown) => e);
  expect(err).toBeInstanceOf(LLMError);
  expect((err as LLMError).message).toContain("BLOCKED");
  expect((err as LLMError).message).toContain("implementer's models");
  expect((err as LLMError).operatorMessage).toContain("modelos do implementador");
  expect(so.seen).toEqual([]);
  const estranho = client({}, { "modelo-estranho": ["claude-opus-5"] }, { familyGuard: "model" });
  const r = await estranho.c.complete(msgs, null, "modelo-estranho", null, trace("reviewer"));
  expect(r.model).toBe("claude-opus-5");
  expect(estranho.seen).toEqual(["claude-opus-5"]);
});

test("F2: prefer e strict seguem reordenando/recusando a mesma cadeia Claude-primeiro", async () => {
  const prefer = client({}, CLAUDE_FIRST, { familyGuard: "prefer" });
  const rp = await prefer.c.complete(msgs, null, "claude-opus-5-5", null, trace("reviewer"));
  expect(rp.model).toBe("gpt-5.6-terra");
  expect(prefer.seen).toEqual(["gpt-5.6-terra"]);
  const strict = client({ "gpt-5.6-terra": 429 }, CLAUDE_FIRST, { familyGuard: "strict" });
  const err = await strict.c
    .complete(msgs, null, "claude-opus-5-5", null, trace("reviewer"))
    .catch((e: unknown) => e);
  expect(err).toBeInstanceOf(LLMError);
  expect(strict.seen).toEqual(["gpt-5.6-terra"]);
});

test("F1: model — agente sem guarda (leitura) não é marcado", async () => {
  const { c, events } = client({}, CLAUDE_FIRST, { familyGuard: "model" });
  const r = await c.complete(msgs, null, "claude-opus-5-5", null, trace("reader"));
  expect(r.familyDegraded).toBeUndefined();
  expect(events.some(([t]) => t === "model_family_degraded")).toBe(false);
});

test("config: family_guard aceita model e recusa valor inválido", async () => {
  const ok = mkdtempSync(join(tmpdir(), "hx-family-model-"));
  writeFileSync(join(ok, "config.toml"), '[models]\nmain = "claude-x"\nfamily_guard = "model"\n');
  const cfg = await loadConfig(ok);
  expect(cfg.familyGuard).toBe("model");
  expect((new Orchestrator(cfg, { echo: false }).llm as LLMClient).familyGuard).toBe("model");
  const bad = mkdtempSync(join(tmpdir(), "hx-family-bad-"));
  writeFileSync(join(bad, "config.toml"), '[models]\nmain = "claude-x"\nfamily_guard = "loose"\n');
  await expect(loadConfig(bad)).rejects.toThrow('esperado "strict", "prefer" ou "model"');
});

// I3 (auditoria de 2026-10-21): `model_family_blocked`/`degraded` saíam a cada chamada — 1.319 e
// 914 eventos, até 171 num run. Agora uma vez por (agente, modelo) no loop do agente; um loop que
// recomeça (iteração que não avança, como uma nova rodada de revisão) avisa de novo, porque a
// revisão (`runJudge`) lê o `model_family_degraded` de cada rodada.
const at = (agent: string, iteration: number) => ({ runId: "r", agent, iteration });
const count = (events: [string, Record<string, unknown>][], type: string) =>
  events.filter(([t]) => t === type).length;

test("I3: model_family_blocked sai uma vez por (agente, modelo) ao longo de várias chamadas", async () => {
  const { c, events } = client(
    { "gpt-5.6-terra": 429 },
    { "gpt-5.6-terra": ["claude-sonnet-5", "gemini-3.1-pro-low"] },
  );
  for (let i = 1; i <= 6; i++)
    await c.complete(msgs, null, "gpt-5.6-terra", null, at("reviewer", i));
  const blocked = events.filter(([t]) => t === "model_family_blocked");
  expect(blocked.map(([, d]) => [d.agent, d.model])).toEqual([["reviewer", "claude-sonnet-5"]]);
  // outro agente guardado com o mesmo modelo: o seu próprio aviso, uma vez
  c.guardAgents(["reviewer", "judge-b"]);
  for (let i = 1; i <= 3; i++)
    await c.complete(msgs, null, "gpt-5.6-terra", null, at("judge-b", i));
  expect(count(events, "model_family_blocked")).toBe(2);
});

test("I3: model_family_degraded (model) sai uma vez por loop; o loop que recomeça avisa de novo", async () => {
  const { c, events } = client({}, CLAUDE_FIRST, { familyGuard: "model" });
  for (let i = 1; i <= 5; i++) {
    const r = await c.complete(msgs, null, "claude-opus-5-5", null, at("reviewer", i));
    expect(r.familyDegraded).toBe(true); // a marca na resposta segue em toda chamada
  }
  expect(count(events, "model_family_degraded")).toBe(1);
  // nova rodada de revisão: o loop do juiz recomeça da iteração 1
  for (let i = 1; i <= 4; i++)
    await c.complete(msgs, null, "claude-opus-5-5", null, at("reviewer", i));
  expect(count(events, "model_family_degraded")).toBe(2);
});

test("I3: model_family_degraded (prefer) também sai uma vez por (agente, modelo) no loop", async () => {
  const { c, events } = client(allOthersDown, JUDGE_CHAIN, { familyGuard: "prefer" });
  for (let i = 1; i <= 5; i++)
    await c.complete(msgs, null, "gpt-5.6-terra", null, at("reviewer", i));
  expect(count(events, "model_family_degraded")).toBe(1);
});
