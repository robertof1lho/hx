// Modelos padrão resilientes: projeto novo (ou sem `[models]`) roda com o `main` na família
// Claude e toda cadeia padrão tem reserva — a cota Codex esgotada (2026-10-08) não derruba o
// projeto. ADR-0013/ADR-0030: a cadeia dos juízes tenta toda a outra família antes da do
// implementador (que só vale com `family_guard = "prefer"`, nunca o próprio main), e a do `main`
// fica numa família só (a família que serviu o `main` também bloqueia os juízes).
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
} from "../../src/config/index.ts";
import { fallbackOrder } from "../../src/kernel/fallback.ts";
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
  // orquestração (Opus) desce para o Sonnet 5.5 e o Haiku; o main sobe para o Opus. O Sonnet 5
  // saiu de todas as cadeias (decisão do dono, 2026-10-13): o Sonnet da escada é o 5.5.
  expect(fallbackOrder("claude-opus-5-5", DEFAULT_FALLBACK_MODELS)).toContain("claude-sonnet-5-5");
  for (const m of Object.keys(DEFAULT_FALLBACK_MODELS)) {
    expect(fallbackOrder(m, DEFAULT_FALLBACK_MODELS), m).not.toContain("claude-sonnet-5");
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

test("C2: o .hx/config.toml do repo do hx segue as mesmas regras", () => {
  const raw = Bun.TOML.parse(readFileSync(join(REPO, ".hx", "config.toml"), "utf8")) as {
    models: Record<string, string>;
    fallback_models: Record<string, string[]>;
  };
  const chains = { ...DEFAULT_FALLBACK_MODELS, ...raw.fallback_models };
  const main = raw.models.main ?? DEFAULT_MAIN_MODEL;
  expect(familias(main, chains).size).toBe(1);
  expect(juizOk(JUIZ, main, chains)).toBe(true);
  // os evals do hx não misturam famílias: a reserva da família do main fica recusada aqui
  expect(raw.models.family_guard).toBe("strict");
});
