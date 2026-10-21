import { expect, test } from "bun:test";
// Run 20261009T002344-b53543 (finance-plan, 2026-10-09): o juiz pediu gpt-5.6-terra; o proxy deu
// 429 `model_cooldown` para os dois Gemini da cadeia (RESOURCE_EXHAUSTED aninhado, "Resets in
// 157h…") e o cliente os repediu em TODA chamada — 14 vezes. A cota volta em dias.
import {
  exhaustedProviderOf,
  parseResetTime,
  providerQuotaExhausted,
  quotaExhausted,
  resetSeconds,
} from "../../src/kernel/cooldown.ts";
import { LLMClient, LLMError } from "../../src/kernel/llm.ts";

const codexCooldown = (reset: number) =>
  JSON.stringify({
    error: {
      code: "model_cooldown",
      last_upstream_error: "usage_limit_reached: The usage limit has been reached",
      message: "All credentials for model gpt-5.6-terra are cooling down via provider codex",
      model: "gpt-5.6-terra",
      provider: "codex",
      reset_seconds: reset,
      reset_time: "2h0m0s",
    },
  });

const geminiNested = (pad = 0) =>
  JSON.stringify({
    error: {
      code: "model_cooldown",
      last_upstream_error: JSON.stringify(
        {
          error: {
            code: 429,
            message: `Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 157h36m43s.${" ".repeat(pad)}`,
            status: "RESOURCE_EXHAUSTED",
          },
        },
        null,
        2,
      ),
      model: "gemini-3.1-pro-low",
    },
  });

test("cooldown: reconhece model_cooldown, usage_limit_reached aninhado e RESOURCE_EXHAUSTED", () => {
  expect(quotaExhausted(429, codexCooldown(60))).toBe(true);
  expect(quotaExhausted(429, geminiNested())).toBe(true);
  expect(quotaExhausted(429, '{"error":{"status":"RESOURCE_EXHAUSTED"}}')).toBe(true);
  expect(quotaExhausted(429, "rate limit exceeded, cooling down")).toBe(false);
  expect(quotaExhausted(500, codexCooldown(60))).toBe(false);
});

// Codex direto (run finance-plan 20261012T200642-0875b1 seq 225): sem `code`, com
// `resets_in_seconds` e `resets_at` (epoch em segundos). Antes caía na janela padrão de 15 min.
test("cooldown: usage_limit_reached do Codex por resets_in_seconds e, sem ele, resets_at", () => {
  const codex =
    '{"error":{"type":"usage_limit_reached","message":"The usage limit has been reached","plan_type":"free","resets_at":1793452615,"eligible_promo":null,"limit_window_minutes":43200,"resets_in_seconds":1616699}}';
  expect(quotaExhausted(429, codex)).toBe(true);
  expect(resetSeconds(codex)).toBe(1616699);
  const soAt = '{"error":{"type":"usage_limit_reached","resets_at":1793452615}}';
  expect(resetSeconds(soAt, 1793452615_000 - 3600_000)).toBe(3600);
  expect(resetSeconds(soAt, 1793452615_000 + 5_000)).toBe(0); // já passou: sem espera negativa
  // corpo cortado: as mesmas chaves por regex
  expect(resetSeconds('{"error":{"type":"usage_limit_reached","resets_in_seconds":42,"pla')).toBe(
    42,
  );
  expect(resetSeconds('{"error":{"type":"usage_limit_reached","resets_at":100,"pla', 40_000)).toBe(
    60,
  );
});

test("cooldown: reset por reset_seconds, reset_time, corpo cortado e 'Resets in' do Gemini", () => {
  expect(resetSeconds(codexCooldown(7200))).toBe(7200);
  expect(resetSeconds('{"error":{"code":"model_cooldown","reset_time":"1h2m3s"}}')).toBe(3723);
  expect(resetSeconds('{"error":{"code":"model_cooldown","reset_seconds":90,"mess')).toBe(90);
  expect(resetSeconds(geminiNested())).toBe(157 * 3600 + 36 * 60 + 43);
  expect(resetSeconds('{"error":{"code":"model_cooldown"}}')).toBeNull();
  expect(parseResetTime("543h31m27s")).toBe(543 * 3600 + 31 * 60 + 27);
});

/** Proxy falso no seam de transporte: plano por modelo (corpo do 429 ou "ok"). */
function fake(plan: Record<string, string | "ok">) {
  const seen: string[] = [];
  const transport = async (_url: string, init: RequestInit): Promise<Response> => {
    const { model } = JSON.parse(String(init.body)) as { model: string };
    seen.push(model);
    const step = plan[model] ?? "ok";
    if (step === "ok") return Response.json({ choices: [{ message: { content: `ok:${model}` } }] });
    return new Response(step, { status: 429 });
  };
  return { seen, transport };
}

const msgs = [{ role: "user", content: "oi" }];

test("C2: model_cooldown com reset_seconds fica fora da cadeia até o reset, sem chamada de rede", async () => {
  const f = fake({ terra: codexCooldown(2 * 3600), "gemini-a": geminiNested() });
  const events: [string, Record<string, unknown>][] = [];
  let now = 1_000_000;
  const c = new LLMClient({
    defaultModel: "terra",
    fallbackModels: { terra: ["gemini-a", "oss"] },
    transport: f.transport,
    now: () => now,
    onEvent: (t, d) => events.push([t, d]),
  });
  await c.complete(msgs);
  expect(f.seen).toEqual(["terra", "gemini-a", "oss"]);
  for (let i = 0; i < 5; i++) await c.complete(msgs);
  // os dois em cooldown não voltam ao fio: só o oss responde
  expect(f.seen).toEqual(["terra", "gemini-a", "oss", "oss", "oss", "oss", "oss", "oss"]);
  // um evento por modelo lembrado, não um por chamada
  const skips = events.filter(([t]) => t === "model_cooldown_skip");
  expect(skips.map(([, d]) => d.model)).toEqual(["terra", "gemini-a"]);
  // passado o reset do terra (2 h, abaixo do teto de 6 h), ele volta a ser pedido
  now += 2 * 3600_000 + 1;
  await c.complete(msgs);
  expect(f.seen.at(-2)).toBe("terra");
});

test("C2: o reset longo (157 h) vale até o teto de 6 h por processo; sem reset, a janela padrão", async () => {
  const f = fake({ "gemini-a": geminiNested(), sem: '{"error":{"code":"model_cooldown"}}' });
  let now = 1_000_000;
  const c = new LLMClient({
    defaultModel: "gemini-a",
    fallbackModels: { "gemini-a": ["ok-model"], sem: ["ok-model"] },
    transport: f.transport,
    now: () => now,
  });
  await c.complete(msgs);
  await c.complete(msgs, null, "sem");
  now += 5 * 3600_000;
  await c.complete(msgs);
  await c.complete(msgs, null, "sem"); // 5 h > 15 min: "sem" volta a ser pedido
  expect(f.seen).toEqual([
    "gemini-a",
    "ok-model",
    "sem",
    "ok-model",
    "ok-model",
    "sem",
    "ok-model",
  ]);
  now += 3600_000 + 1; // 6 h passadas: o teto vence o reset de 157 h
  await c.complete(msgs);
  expect(f.seen.at(-2)).toBe("gemini-a");
});

test("C2: todos os modelos da cadeia em cooldown — falha sem chamar o proxy", async () => {
  const f = fake({ terra: codexCooldown(3600), "gemini-a": geminiNested() });
  const c = new LLMClient({
    defaultModel: "terra",
    fallbackModels: { terra: ["gemini-a"] },
    transport: f.transport,
  });
  await c.complete(msgs).catch(() => undefined);
  expect(f.seen).toEqual(["terra", "gemini-a"]);
  const err = await c.complete(msgs).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(LLMError);
  expect((err as LLMError).status).toBe(429);
  expect((err as LLMError).message).toContain("no quota");
  expect((err as LLMError).operatorMessage).toContain("sem cota");
  expect(f.seen).toEqual(["terra", "gemini-a"]);
});

test("C2: o corpo do 429 é lido inteiro antes do corte de 500 caracteres da mensagem", async () => {
  // reset_seconds no fim de um corpo longo (o detalhe do erro é cortado em 500)
  const body = `{"error":{"code":"model_cooldown","message":"${"x".repeat(800)}","reset_seconds":60}}`;
  const f = fake({ terra: body });
  let now = 0;
  const c = new LLMClient({
    defaultModel: "terra",
    fallbackModels: { terra: ["b"] },
    transport: f.transport,
    now: () => now,
  });
  await c.complete(msgs);
  now += 61_000; // 60 s de reset, não os 15 min padrão
  await c.complete(msgs);
  expect(f.seen).toEqual(["terra", "b", "terra", "b"]);
});

// ADR-0043: o painel de juízes pula o candidato sem cota sem chamar o proxy nem emitir evento.
test("R4: unavailable() consulta a memória de cota até o reset, sem model_cooldown_skip", async () => {
  const f = fake({ "gemini-3-flash": geminiNested() });
  const events: string[] = [];
  let now = 1_000_000;
  const c = new LLMClient({
    defaultModel: "gemini-3-flash",
    fallbackModels: { "gemini-3-flash": ["ok-model"] },
    transport: f.transport,
    now: () => now,
    onEvent: (t) => events.push(t),
  });
  expect(c.unavailable("gemini-3-flash")).toBe(false);
  await c.complete(msgs);
  expect(c.unavailable("gemini-3-flash")).toBe(true);
  expect(c.unavailable("ok-model")).toBe(false);
  expect(events).not.toContain("model_cooldown_skip");
  now += 6 * 3600_000 + 1; // teto de 6 h por processo
  expect(c.unavailable("gemini-3-flash")).toBe(false);
});

// I2 (auditoria de 329 runs, 2026-10-21): depois do 429 de cota do `gemini-3.1-pro-low` ("Resets
// in 157h"), a cadeia pedia o `gemini-pro-agent` — mesmo provedor, mesma conta — e levava 429 de
// novo (69 vezes em 51 runs). O 429 de cota esfria o provedor inteiro (pelo `[quota]`).
const QUOTA_MAP = { "gpt-*": "codex", "claude-*": "claude", "gemini-*": "gemini" };
const GEMINI_CHAIN = { "gemini-3.1-pro-low": ["gemini-pro-agent", "gpt-oss-120b-medium"] };

test("I2: providerQuotaExhausted — cota com reset ou com provedor nomeado; 429 comum não", () => {
  expect(providerQuotaExhausted(429, geminiNested())).toBe(true); // Resets in 157h
  expect(providerQuotaExhausted(429, codexCooldown(60))).toBe(true);
  const viaProvider =
    '{"error":{"code":"model_cooldown","message":"All credentials for model gemini-pro-agent are cooling down via provider antigravity"}}';
  expect(providerQuotaExhausted(429, viaProvider)).toBe(true);
  expect(exhaustedProviderOf(viaProvider)).toBe("antigravity");
  expect(providerQuotaExhausted(429, '{"error":{"code":"model_cooldown"}}')).toBe(false);
  expect(providerQuotaExhausted(429, "rate limit exceeded, cooling down")).toBe(false);
  expect(providerQuotaExhausted(503, geminiNested())).toBe(false);
  expect(exhaustedProviderOf(geminiNested())).toBeNull();
});

test("I2: 429 de cota num modelo esfria todos do provedor até o reset; a cadeia os pula", async () => {
  const f = fake({ "gemini-3.1-pro-low": geminiNested(), "gemini-pro-agent": geminiNested() });
  const events: [string, Record<string, unknown>][] = [];
  let now = 1_000_000;
  const c = new LLMClient({
    defaultModel: "gemini-3.1-pro-low",
    fallbackModels: GEMINI_CHAIN,
    quotaMap: QUOTA_MAP,
    transport: f.transport,
    now: () => now,
    onEvent: (t, d) => events.push([t, d]),
  });
  const r = await c.complete(msgs, null, null, null, {
    runId: "r",
    agent: "reviewer",
    iteration: 1,
  });
  expect(r.model).toBe("gpt-oss-120b-medium");
  // o gemini-pro-agent nunca vai ao fio: o provedor gemini esfriou com o 1º 429
  expect(f.seen).toEqual(["gemini-3.1-pro-low", "gpt-oss-120b-medium"]);
  const cooled = events.filter(([t]) => t === "provider_cooldown");
  expect(cooled).toHaveLength(1);
  expect(cooled[0]?.[1]).toMatchObject({
    provider: "gemini",
    model: "gemini-3.1-pro-low",
    status: 429,
    agent: "reviewer",
    until: new Date(1_000_000 + 6 * 3600_000).toISOString(), // reset de 157 h, teto de 6 h
  });
  expect(c.unavailable("gemini-pro-agent")).toBe(true);
  expect(c.unavailable("gemini-2.5-flash")).toBe(true); // todo modelo do provedor
  expect(c.unavailable("gpt-oss-120b-medium")).toBe(false);
  for (let i = 0; i < 3; i++) await c.complete(msgs);
  expect(f.seen.filter((m) => m.startsWith("gemini"))).toEqual(["gemini-3.1-pro-low"]);
  // cadeia só de modelos do provedor esfriado: falha sem chamar o proxy
  const err = await c.complete(msgs, null, "gemini-pro-agent").catch((e: unknown) => e);
  expect(err).toBeInstanceOf(LLMError);
  expect((err as LLMError).status).toBe(429);
  expect(events.filter(([t]) => t === "provider_cooldown")).toHaveLength(1);
  // passado o reset (teto), o provedor volta à cadeia
  now += 6 * 3600_000 + 1;
  expect(c.unavailable("gemini-pro-agent")).toBe(false);
  await c.complete(msgs, null, "gemini-pro-agent").catch(() => null);
  expect(f.seen.at(-1)).toBe("gemini-pro-agent");
});

test("I2: provedor nomeado sem reset esfria o provedor pela janela padrão (15 min)", async () => {
  const via =
    '{"error":{"code":"model_cooldown","message":"All credentials for model gemini-3.1-pro-low are cooling down via provider antigravity"}}';
  const f = fake({ "gemini-3.1-pro-low": via });
  const events: [string, Record<string, unknown>][] = [];
  let now = 1_000_000;
  const c = new LLMClient({
    defaultModel: "gemini-3.1-pro-low",
    fallbackModels: GEMINI_CHAIN,
    quotaMap: QUOTA_MAP,
    transport: f.transport,
    now: () => now,
    onEvent: (t, d) => events.push([t, d]),
  });
  await c.complete(msgs);
  expect(f.seen).toEqual(["gemini-3.1-pro-low", "gpt-oss-120b-medium"]);
  expect(events.find(([t]) => t === "provider_cooldown")?.[1]).toMatchObject({
    provider: "gemini",
    proxyProvider: "antigravity",
    until: new Date(1_000_000 + 15 * 60_000).toISOString(),
  });
  now += 15 * 60_000 + 1;
  expect(c.unavailable("gemini-pro-agent")).toBe(false);
});

test("I2: 429 comum (rate limit, sem reset nem provedor) não esfria o provedor", async () => {
  const f = fake({
    "gemini-3.1-pro-low": "rate limit exceeded, cooling down",
    "gemini-pro-agent": "ok",
  });
  const events: [string, Record<string, unknown>][] = [];
  const c = new LLMClient({
    defaultModel: "gemini-3.1-pro-low",
    fallbackModels: GEMINI_CHAIN,
    quotaMap: QUOTA_MAP,
    transport: f.transport,
    onEvent: (t, d) => events.push([t, d]),
  });
  const r = await c.complete(msgs);
  expect(r.model).toBe("gemini-pro-agent");
  expect(f.seen).toEqual(["gemini-3.1-pro-low", "gemini-pro-agent"]);
  expect(events.some(([t]) => t === "provider_cooldown")).toBe(false);
  // e o model_cooldown sem reset nem provedor fica só no modelo (como antes)
  const g = fake({ "gemini-3.1-pro-low": '{"error":{"code":"model_cooldown"}}' });
  const d = new LLMClient({
    defaultModel: "gemini-3.1-pro-low",
    fallbackModels: GEMINI_CHAIN,
    quotaMap: QUOTA_MAP,
    transport: g.transport,
  });
  await d.complete(msgs);
  expect(g.seen).toEqual(["gemini-3.1-pro-low", "gemini-pro-agent"]);
  expect(d.unavailable("gemini-3.1-pro-low")).toBe(true);
  expect(d.unavailable("gemini-pro-agent")).toBe(false);
});

test("I2: modelo sem provedor no [quota] fica só ele lembrado", async () => {
  const f = fake({ terra: codexCooldown(3600) });
  const events: [string, Record<string, unknown>][] = [];
  const c = new LLMClient({
    defaultModel: "terra",
    fallbackModels: { terra: ["terra-mini", "oss"] },
    quotaMap: QUOTA_MAP,
    transport: f.transport,
    onEvent: (t, d) => events.push([t, d]),
  });
  await c.complete(msgs);
  expect(f.seen).toEqual(["terra", "terra-mini"]);
  expect(events.some(([t]) => t === "provider_cooldown")).toBe(false);
});
