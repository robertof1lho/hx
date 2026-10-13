// `hx init --llm-url/--llm-key-env/--model/--judge-model`: quem não tem o CLIProxy local gera um
// config que já fala com o próprio provedor — [llm], [models] e cada perfil de modelo fixo
// remapeado (juízes → --judge-model). Sem as flags, o config sai byte a byte como antes.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  configTemplate,
  initProject,
  shippedProfileModels,
  validateProviderFlags,
} from "../../src/cli-commands/init.ts";
import { detectStack } from "../../src/cli-commands/project-template.ts";
import { loadConfig } from "../../src/config/index.ts";

const AI = join(import.meta.dir, "..", "..", ".ai");
let prevVanilla: string | undefined;
beforeEach(() => {
  prevVanilla = process.env.HX_VANILLA_DIR;
  // os perfis do piso (os do checkout) entram como num projeto novo
  process.env.HX_VANILLA_DIR = AI;
});
afterEach(() => {
  process.env.HX_VANILLA_DIR = prevVanilla;
});

async function quiet<T>(fn: () => Promise<T>): Promise<{ value: T; out: string[] }> {
  const out: string[] = [];
  const orig = console.log;
  console.log = (...a: unknown[]) => void out.push(a.join(" "));
  try {
    return { value: await fn(), out };
  } finally {
    console.log = orig;
  }
}

/** Perfis do checkout com `model:` no frontmatter, lidos do arquivo (sem a função testada). */
function expectedProfiles(): { all: string[]; judges: string[] } {
  const all: string[] = [];
  const judges: string[] = [];
  for (const f of readdirSync(join(AI, "agents")).filter((n) => n.endsWith(".md"))) {
    const text = readFileSync(join(AI, "agents", f), "utf8");
    const front = text.split("---")[1] ?? "";
    if (!/^model:\s*\S/m.test(front)) continue;
    const name = f.replace(/\.md$/, "");
    all.push(name);
    if (/^avoid_family:\s*implementer\s*$/m.test(front)) judges.push(name);
  }
  return { all: all.sort(), judges: judges.sort() };
}

const FLAGS = {
  llmUrl: "http://127.0.0.1:9/v1",
  llmKeyEnv: "OPENAI_API_KEY",
  model: "gpt-4.1",
  judgeModel: "gpt-4.1-mini",
};

test("perfis de modelo fixo vêm do frontmatter efetivo, com a marca de juiz", () => {
  const dir = mkdtempSync(join(tmpdir(), "hx-prov-"));
  const got = shippedProfileModels(dir);
  const exp = expectedProfiles();
  expect(got.map((p) => p.name)).toEqual(exp.all);
  expect(got.filter((p) => p.judge).map((p) => p.name)).toEqual(exp.judges);
  expect(exp.judges).toContain("reviewer");
});

test("init com as flags: [llm], main, painel desligado e todo perfil fixo remapeado", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "hx-prov-")), "p");
  const { out } = await quiet(() =>
    initProject(dir, { offline: true, hasAiJail: false, platform: "linux", provider: FLAGS }),
  );
  const text = readFileSync(join(dir, ".hx", "config.toml"), "utf8");
  expect(text).not.toMatch(/^\[fallback_models\]$/m); // só o exemplo comentado
  expect(text).not.toContain("gpt-5.6-terra");
  expect(out.join("\n")).not.toContain("ℹ endpoint e modelos");
  const cfg = await loadConfig(dir);
  expect(cfg.llm.baseUrl).toBe("http://127.0.0.1:9/v1");
  expect(cfg.llm.apiKeyEnv).toBe("OPENAI_API_KEY");
  expect(cfg.models.main).toBe("gpt-4.1");
  expect(cfg.panelReviewer).toEqual([]);
  expect(cfg.fallbackModels["gpt-4.1"]).toBeUndefined();
  const exp = expectedProfiles();
  const raw = Bun.TOML.parse(text) as { models: { profiles: Record<string, string> } };
  expect(Object.keys(raw.models.profiles).sort()).toEqual(exp.all);
  for (const name of exp.all) {
    expect(raw.models.profiles[name]).toBe(exp.judges.includes(name) ? "gpt-4.1-mini" : "gpt-4.1");
  }
});

test("só --model: juízes caem no --model, com aviso; --judge-model sem --model é erro", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "hx-prov-")), "p");
  const { out } = await quiet(() =>
    initProject(dir, {
      offline: true,
      hasAiJail: false,
      platform: "linux",
      provider: { model: "gpt-4.1" },
    }),
  );
  expect(out.join("\n")).toContain("sem --judge-model");
  const raw = Bun.TOML.parse(readFileSync(join(dir, ".hx", "config.toml"), "utf8")) as {
    llm: { api_key_env: string; base_url?: string };
    models: { profiles: Record<string, string> };
  };
  expect(raw.models.profiles.reviewer).toBe("gpt-4.1");
  expect(raw.llm.api_key_env).toBe("HX_PROXY_KEY");
  expect(raw.llm.base_url).toBeUndefined();
  await expect(
    initProject(join(dir, "..", "q"), { offline: true, provider: { judgeModel: "x" } }),
  ).rejects.toThrow(/--judge-model exige --model/);
});

test("validação das flags: URL, nome de variável; juiz igual ao main é aviso, não erro", () => {
  expect(validateProviderFlags({ llmUrl: "api.openai.com" })).toEqual({
    error: expect.stringContaining("--llm-url"),
  });
  expect(validateProviderFlags({ llmKeyEnv: "sk-123 abc" })).toEqual({
    error: expect.stringContaining("--llm-key-env"),
  });
  const igual = validateProviderFlags({ model: "m", judgeModel: "m" });
  expect("warnings" in igual && igual.warnings[0]).toContain("--judge-model igual ao --model");
  expect(validateProviderFlags(FLAGS)).toEqual({ warnings: [] });
});

test("sem as flags: config do setup padrão, inalterado, e a dica das flags no fim", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "hx-prov-")), "p");
  const { out } = await quiet(() =>
    initProject(dir, { offline: true, hasAiJail: false, platform: "linux" }),
  );
  const text = readFileSync(join(dir, ".hx", "config.toml"), "utf8");
  // o mesmo template de antes, sem provedor
  expect(text).toBe(
    configTemplate(dir, "(piso embutido)", "local", detectStack(dir), "linux", undefined),
  );
  expect(text).toContain(
    '[llm]\n# base_url = "http://127.0.0.1:8317/v1"\napi_key_env = "HX_PROXY_KEY"\n',
  );
  expect(text).toContain('main = "claude-sonnet-5-5"');
  expect(text).toContain('[fallback_models]\n"claude-sonnet-5-5" = [');
  expect(text).not.toContain("[models.profiles]");
  expect(text).not.toContain("panel_reviewer");
  const dica = out.find((l) => l.includes("ℹ endpoint e modelos")) ?? "";
  expect(dica).toContain("--llm-url, --llm-key-env, --model e --judge-model");
  expect(dica).toContain("[llm] e [models] em .hx/config.toml");
  expect(dica).toContain("hx setup");
  expect(out.join("\n")).not.toMatch(/cliproxy/i);
});

test("config existente: as flags não o tocam e o init avisa", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "hx-prov-")), "p");
  await quiet(() => initProject(dir, { offline: true, hasAiJail: false, platform: "linux" }));
  const path = join(dir, ".hx", "config.toml");
  writeFileSync(path, `${readFileSync(path, "utf8")}# editado\n`);
  const before = readFileSync(path, "utf8");
  const { out } = await quiet(() =>
    initProject(dir, {
      offline: true,
      hasAiJail: false,
      platform: "linux",
      force: true,
      provider: FLAGS,
    }),
  );
  expect(readFileSync(path, "utf8")).toBe(before);
  expect(out.join("\n")).toContain("já existe e não foi alterado");
});
