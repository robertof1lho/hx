// SPEC-0017 §9 (decisão): os perfis padrão listam as ferramentas `lsp_*` — leitura
// (definição, referências, hover) no `reader` e no `reviewer`, e também `lsp_diagnostics` no
// `main` e no `implementer`. Sem `[[lsp.servers]]` as ferramentas saem caladas e os perfis
// seguem carregando e rodando com o resto.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LspHub } from "../../src/lsp/client.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import { loadProfiles, profileTools } from "../../src/subagents/profiles.ts";

const AGENTS = resolve(import.meta.dir, "..", "..", ".ai", "agents");
const FAKE = join(import.meta.dir, "../fixtures/lsp/fake-lsp-server.ts");
const READ_LSP = ["lsp_definition", "lsp_references", "lsp_hover"];
const ALL_LSP = [...READ_LSP, "lsp_diagnostics"];
const EXPECTED: Record<string, string[]> = {
  reader: READ_LSP,
  reviewer: READ_LSP,
  main: ALL_LSP,
  implementer: ALL_LSP,
  // perfis de 2026-10-08 (planner reescrito, juízes e papéis opcionais)
  planner: READ_LSP,
  "completion-judge": READ_LSP,
  "proposal-arbiter": READ_LSP,
  "selection-judge": ["lsp_definition", "lsp_hover"],
  oracle: READ_LSP,
  "security-reviewer": READ_LSP,
  "silent-failure-hunter": READ_LSP,
  "test-engineer": READ_LSP,
  simplifier: ALL_LSP,
};
const hubs: LspHub[] = [];

afterEach(() => {
  for (const hub of hubs.splice(0)) hub.dispose();
});

const lspOf = (tools: readonly string[]): string[] =>
  tools.filter((t) => t.startsWith("lsp_")).sort();

test("P1: os perfis padrão listam as lsp_* decididas, com uma linha de quando preferir LSP a grep", () => {
  const profiles = loadProfiles([AGENTS]);
  for (const [name, tools] of Object.entries(EXPECTED)) {
    const profile = profiles[name];
    expect(profile, name).toBeDefined();
    expect(lspOf(profile?.tools ?? []), name).toEqual([...tools].sort());
    expect(profile?.systemPrompt, name).toMatch(/lsp_(references|definition)/);
    expect(profile?.systemPrompt, name).toMatch(/grep/);
  }
  // os outros perfis padrão não ganham lsp_*
  for (const [name, profile] of Object.entries(profiles)) {
    if (!(name in EXPECTED)) expect(lspOf(profile.tools), name).toEqual([]);
  }
});

async function orchestrator(lsp: boolean): Promise<Orchestrator> {
  const dir = mkdtempSync(join(tmpdir(), "hx-lsp-perfis-"));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "a.ts"), "const x = soma(1, 2);\n");
  const server = [
    "[[lsp.servers]]",
    'name = "ts"',
    `command = ${JSON.stringify(process.execPath)}`,
    `args = [${JSON.stringify(FAKE)}]`,
    'languages = [".ts"]',
  ].join("\n");
  writeFileSync(
    join(dir, "config.toml"),
    `[operations]\nbackend = "local"\n${lsp ? `${server}\n` : ""}`,
  );
  const orch = await Orchestrator.create(await loadConfig(dir), { echo: false });
  if (orch.lspHub) hubs.push(orch.lspHub);
  return orch;
}

test("P1: sem [[lsp.servers]] os perfis carregam, perdem só as lsp_* e as ferramentas restantes rodam", async () => {
  const orch = await orchestrator(false);
  const profiles = loadProfiles([AGENTS]);
  for (const name of Object.keys(EXPECTED)) {
    const profile = profiles[name];
    if (!profile) throw new Error(`perfil ${name} ausente`);
    const reg = profileTools(orch.registry, profile);
    expect(lspOf(reg.names()), name).toEqual([]);
    const rest = profile.tools.filter((t) => !t.startsWith("lsp_") && orch.registry.get(t));
    expect(reg.names().sort(), name).toEqual([...rest].sort());
    expect(await reg.call("read_file", { path: "src/a.ts" }), name).toContain("soma");
  }
});

test("P1: com [[lsp.servers]] os perfis recebem as lsp_* listadas e elas respondem", async () => {
  const orch = await orchestrator(true);
  const profiles = loadProfiles([AGENTS]);
  for (const [name, tools] of Object.entries(EXPECTED)) {
    const profile = profiles[name];
    if (!profile) throw new Error(`perfil ${name} ausente`);
    expect(lspOf(profileTools(orch.registry, profile).names()), name).toEqual([...tools].sort());
  }
  const reader = profiles.reader;
  if (!reader) throw new Error("reader ausente");
  const out = await profileTools(orch.registry, reader).call("lsp_definition", {
    file: "src/a.ts",
    line: 1,
    column: 11,
  });
  expect(out).toContain("src/def.ts:10:5");
});
