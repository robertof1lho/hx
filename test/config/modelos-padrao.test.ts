// Modelos padrão resilientes: projeto novo (ou sem `[models]`) roda com o `main` na família
// Claude e toda cadeia padrão tem reserva — a cota Codex esgotada (2026-10-08) não derruba o
// projeto. ADR-0013/ADR-0030: a cadeia dos juízes nunca entra na família do implementador, e a
// do `main` fica numa família só (a família que serviu o `main` também bloqueia os juízes).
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

test("C2: cadeias padrão — main numa família só; juízes nunca na família do main", () => {
  const main = familias(DEFAULT_MAIN_MODEL, DEFAULT_FALLBACK_MODELS);
  expect([...main]).toEqual(["anthropic"]);
  const juiz = familias(JUIZ, DEFAULT_FALLBACK_MODELS);
  expect(juiz.has("anthropic")).toBe(false);
  expect(juiz.has(null)).toBe(false);
  // toda cadeia padrão tem ao menos uma reserva
  for (const [m, alts] of Object.entries(DEFAULT_FALLBACK_MODELS)) {
    expect(alts.length, m).toBeGreaterThan(0);
  }
});

test("C2: perfis juízes do piso (avoid_family) usam o terra, cuja cadeia fica fora da família do main", async () => {
  const perfis = await loadProfiles(join(REPO, ".ai", "agents"));
  const juizes = Object.values(perfis).filter((p) => p.avoidFamily === "implementer");
  expect(juizes.length).toBeGreaterThan(0);
  for (const p of juizes) {
    const fams = familias(p.model ?? "", DEFAULT_FALLBACK_MODELS);
    expect(fams.has(familyOf(DEFAULT_MAIN_MODEL)), p.name).toBe(false);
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
  const mainFam = familyOf(main);
  expect(familias(JUIZ, chains).has(mainFam)).toBe(false);
});
