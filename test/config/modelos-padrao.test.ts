// Modelos padrão resilientes: projeto novo (ou sem `[models]`) roda com o `main` na família
// Claude e toda cadeia padrão tem reserva — a cota Codex esgotada (2026-10-08) não derruba o
// projeto. ADR-0013/ADR-0030: a cadeia dos juízes tenta toda a outra família antes da do
// implementador (que só vale com `family_guard = "prefer"`, nunca o próprio main), e a do `main`
// fica numa família só (a família que serviu o `main` também bloqueia os juízes). O repo do hx
// escolheu `family_guard = "model"` (emenda 2026-10-14): o teste C2 do repo fixa essa escolha.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configTemplate } from "../../src/cli-commands/init.ts";
import { detectStack } from "../../src/cli-commands/project-template.ts";
import {
  DEFAULT_FALLBACK_MODELS,
  loadConfig,
  modelsWithoutFallback,
  remapProfileModels,
} from "../../src/config/index.ts";
import { fallbackOrder } from "../../src/kernel/fallback.ts";
import { LLMClient } from "../../src/kernel/llm.ts";
import { familyOf } from "../../src/kernel/model-family.ts";
import { DEFAULT_MAIN_MODEL } from "../../src/kernel/models.ts";
import { loadProfiles } from "../../src/subagents/profiles.ts";

const REPO = join(import.meta.dir, "..", "..");
const JUIZ = "gpt-5.6-terra";

function projeto(toml: string): string {
  const d = mkdtempSync(join(tmpdir(), "hx-modelos-"));
  mkdirSync(join(d, ".hx"), { recursive: true });
  writeFileSync(join(d, ".hx", "config.toml"), toml);
  return d;
}

const familias = (model: string, chains: Readonly<Record<string, readonly string[]>>) =>
  new Set(fallbackOrder(model, chains).map((m) => familyOf(m)));

/**
 * Cadeia de juiz conforme a emenda de 2026-10-09 do ADR-0030: família conhecida em todos; os da
 * família do main só depois de todos os de outra família; o próprio main nunca.
 */
function juizOk(model: string, main: string, chains: Readonly<Record<string, readonly string[]>>) {
  const order = fallbackOrder(model, chains);
  const mainFam = familyOf(main);
  const firstSame = order.findIndex((m) => familyOf(m) === mainFam);
  const lastOther = order.findLastIndex((m) => familyOf(m) !== mainFam);
  return (
    order.every((m) => familyOf(m) !== null) &&
    !order.includes(main) &&
    (firstSame === -1 || firstSame > lastOther) &&
    familyOf(order[0] ?? "") !== mainFam
  );
}

test("C1: sem [models], o main é claude-sonnet-5-5", async () => {
  expect(DEFAULT_MAIN_MODEL).toBe("claude-sonnet-5-5");
  const cfg = await loadConfig(projeto(""));
  expect(cfg.models.main).toBe("claude-sonnet-5-5");
});

test("C1: [models] sem main ganha o main padrão; main explícito fica intocado", async () => {
  const semMain = await loadConfig(projeto('[models]\nreviewer = "x"\n'));
  expect(semMain.models).toEqual({ main: "claude-sonnet-5-5", reviewer: "x" });
  const explicito = await loadConfig(projeto('[models]\nmain = "gpt-5.5"\n'));
  expect(explicito.models.main).toBe("gpt-5.5");
});

test("C1: o config do hx init tem main = claude-sonnet-5-5 e cadeia para todo modelo que nomeia", async () => {
  const vazio = mkdtempSync(join(tmpdir(), "hx-init-modelos-"));
  const toml = configTemplate(vazio, "v0.0.0", "local", detectStack(vazio), "linux");
  const raw = Bun.TOML.parse(toml) as {
    models: Record<string, string>;
    fallback_models: Record<string, string[]>;
  };
  expect(raw.models.main).toBe("claude-sonnet-5-5");
  expect(raw.fallback_models).toEqual(DEFAULT_FALLBACK_MODELS);
  const cfg = await loadConfig(projeto(toml));
  // Modelos em uso num projeto novo: os papéis e os perfis do piso (.ai/agents do hx).
  const perfis = await loadProfiles(join(REPO, ".ai", "agents"));
  const emUso = [...Object.values(cfg.models), ...Object.values(perfis).map((p) => p.model ?? "")];
  expect(modelsWithoutFallback(emUso, cfg.fallbackModels)).toEqual([]);
});

test("C2: cadeias padrão — main numa família só; juízes na família do main só no fim", () => {
  const main = familias(DEFAULT_MAIN_MODEL, DEFAULT_FALLBACK_MODELS);
  expect([...main]).toEqual(["anthropic"]);
  expect(juizOk(JUIZ, DEFAULT_MAIN_MODEL, DEFAULT_FALLBACK_MODELS)).toBe(true);
  // ADR-0030, emenda 2026-10-09: o gpt-oss não age como juiz com ferramentas. Emenda 2026-10-13:
  // a Anthropic é a assinatura principal, então o juiz desce a escada Claude inteira (Haiku
  // incluso) antes de falhar — nunca o próprio modelo do main.
  expect(DEFAULT_FALLBACK_MODELS[JUIZ]).toEqual([
    "gemini-3.1-pro-low",
    "gemini-pro-agent",
    "claude-opus-5-5",
    "claude-opus-5",
    "claude-haiku-4-5-20251001",
  ]);
  // toda cadeia padrão tem ao menos uma reserva
  for (const [m, alts] of Object.entries(DEFAULT_FALLBACK_MODELS)) {
    expect(alts.length, m).toBeGreaterThan(0);
  }
});

// Emenda 2026-10-13 (decisão do dono): a Anthropic é a assinatura principal. Todo papel — juízes,
// leitura, orquestração e o main, que os workers usam — tem modelos Claude na cadeia, e toda
// cadeia termina no Haiku, a última reserva antes de falhar.
test("C3: toda cadeia padrão passa pela Anthropic e termina no Haiku", () => {
  for (const m of Object.keys(DEFAULT_FALLBACK_MODELS)) {
    const order = fallbackOrder(m, DEFAULT_FALLBACK_MODELS);
    expect(order.filter((x) => familyOf(x) === "anthropic").length, m).toBeGreaterThanOrEqual(2);
    expect(order.at(-1), m).toBe("claude-haiku-4-5-20251001");
  }
  // orquestração (Opus) desce para o Sonnet 5.5 e o Haiku; o main sobe para o Opus. Decisão do dono
  // (2026-10-14): onde o Sonnet 5.5 aparece, o Sonnet 5 vem logo depois — na cadeia do próprio
  // Sonnet 5.5, é a primeira reserva.
  expect(fallbackOrder("claude-opus-5-5", DEFAULT_FALLBACK_MODELS)).toContain("claude-sonnet-5-5");
  expect(DEFAULT_FALLBACK_MODELS["claude-sonnet-5-5"]?.[0]).toBe("claude-sonnet-5");
  for (const [m, alts] of Object.entries(DEFAULT_FALLBACK_MODELS)) {
    const i = alts.indexOf("claude-sonnet-5-5");
    if (i >= 0) expect(alts[i + 1], m).toBe("claude-sonnet-5");
  }
  expect(fallbackOrder(DEFAULT_MAIN_MODEL, DEFAULT_FALLBACK_MODELS)).toContain("claude-opus-5-5");
});

test("C2: perfis juízes do piso (avoid_family) tentam toda a outra família antes da do main", async () => {
  const perfis = await loadProfiles(join(REPO, ".ai", "agents"));
  const juizes = Object.values(perfis).filter((p) => p.avoidFamily === "implementer");
  expect(juizes.length).toBeGreaterThan(0);
  for (const p of juizes) {
    expect(juizOk(p.model ?? "", DEFAULT_MAIN_MODEL, DEFAULT_FALLBACK_MODELS), p.name).toBe(true);
  }
});

// ADR-0030, emenda 2026-10-14 (decisão do dono): só a assinatura Claude em uso. Neste repo todo
// agente tem um Claude como primeira escolha e a OpenAI só como reserva; `family_guard = "model"`
// deixa o juiz no Claude, nunca no modelo do implementador. Os perfis de .ai/agents/ (padrão do
// produto) não mudam: o remapeamento é do `.hx/config.toml`.
test("C2: o .hx/config.toml do repo do hx — juízes Claude-primeiro, nunca o main, OpenAI só no fim", async () => {
  const prev = process.env.HX_HOME;
  process.env.HX_HOME = mkdtempSync(join(tmpdir(), "hx-home-c2-"));
  try {
    const cfg = await loadConfig(REPO);
    expect(cfg.familyGuard).toBe("model");
    const main = cfg.models.main ?? DEFAULT_MAIN_MODEL;
    expect(main).toBe("claude-sonnet-5-5");
    const perfis = remapProfileModels(loadProfiles(join(REPO, ".ai", "agents")), cfg.modelProfiles);
    const juizes = Object.values(perfis).filter((p) => p.avoidFamily === "implementer");
    expect(juizes.map((p) => p.name).sort()).toEqual([
      "completion-judge",
      "oracle",
      "proposal-arbiter",
      "reviewer",
      "security-reviewer",
      "selection-judge",
      "silent-failure-hunter",
    ]);
    const claudePrimeiro = (order: readonly string[]) => {
      const lastClaude = order.findLastIndex((m) => familyOf(m) === "anthropic");
      const firstOther = order.findIndex((m) => familyOf(m) !== "anthropic");
      return firstOther === -1 || firstOther > lastClaude;
    };
    for (const p of juizes) {
      expect(p.model, p.name).toBe("claude-opus-5-5");
      // a ordem do LLMClient no modo `model`: a cadeia, sem os modelos do implementador
      const order = fallbackOrder(p.model ?? "", cfg.fallbackModels).filter((m) => m !== main);
      expect(order[0], p.name).toBe("claude-opus-5-5");
      expect(claudePrimeiro(order), p.name).toBe(true);
      expect(
        order.some((m) => familyOf(m) === "openai"),
        p.name,
      ).toBe(true);
      expect(
        order.every((m) => familyOf(m) !== null),
        p.name,
      ).toBe(true);
    }
    expect(perfis.reader?.model).toBe("claude-haiku-4-5-20251001");
    expect(perfis.researcher?.model).toBe("claude-haiku-4-5-20251001");
    expect(perfis.manager?.model).toBe("claude-opus-5-5");
    expect(perfis.planner?.model).toBe("claude-opus-5-5");
    // main, juízes e leitura: escada Claude primeiro, OpenAI só depois
    for (const m of [main, "claude-opus-5-5", "claude-haiku-4-5-20251001"]) {
      const order = fallbackOrder(m, cfg.fallbackModels);
      expect(claudePrimeiro(order), m).toBe(true);
      expect(
        order.some((x) => familyOf(x) === "openai"),
        m,
      ).toBe(true);
    }
    // o LLMClient real com o config do repo: juiz no Opus 5.5; sem Claude, cai na OpenAI
    const plano = (down: (m: string) => boolean) => {
      const seen: string[] = [];
      const c = new LLMClient({
        defaultModel: main,
        fallbackModels: cfg.fallbackModels,
        familyGuard: cfg.familyGuard,
        avoidFamilyAgents: juizes.map((p) => p.name),
        transport: async (_u, init) => {
          const { model } = JSON.parse(String(init?.body)) as { model: string };
          seen.push(model);
          return down(model)
            ? new Response("cooldown", { status: 429 })
            : Response.json({ choices: [{ message: { content: "ok" } }] });
        },
      });
      return { c, seen };
    };
    const trace = { runId: "r", agent: "reviewer", iteration: 1 };
    const msgs = [{ role: "user", content: "oi" }];
    const ok = plano(() => false);
    const r = await ok.c.complete(msgs, null, "claude-opus-5-5", null, trace);
    expect(r.model).toBe("claude-opus-5-5");
    expect(r.familyDegraded).toBe(true);
    const semClaude = plano((m) => m.startsWith("claude-"));
    const r2 = await semClaude.c.complete(msgs, null, "claude-opus-5-5", null, trace);
    expect(r2.model).toBe("gpt-5.6-terra");
    // o Sonnet 5.5 é o main (pulado); o Sonnet 5, que vem logo depois dele na cadeia, não é
    expect(semClaude.seen).toEqual([
      "claude-opus-5-5",
      "claude-opus-5",
      "claude-sonnet-5",
      "claude-haiku-4-5-20251001",
      "gpt-5.6-terra",
    ]);
    expect(semClaude.seen).not.toContain(main);
  } finally {
    // biome-ignore lint/performance/noDelete: preciso remover a env var, não vazá-la como "undefined"
    if (prev === undefined) delete process.env.HX_HOME;
    else process.env.HX_HOME = prev;
  }
});
