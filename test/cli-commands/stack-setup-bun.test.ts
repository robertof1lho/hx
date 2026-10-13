// Preset Bun no `.hx/config.toml`: portão lint só com `scripts.lint`; os comentários do hx colados
// no que explicam (rótulo da pilha certa acima dos portões, dependências só acima de `[setup]`).
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { applyStackPreset } from "../../src/cli-commands/stack-setup.ts";
import { loadConfig } from "../../src/config/index.ts";

function put(root: string, rel: string, body: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
}

function bunProject(pkg: object): string {
  const root = mkdtempSync(join(tmpdir(), "hx-stacksetup-bun-"));
  put(root, ".hx/config.toml", '[operations]\nbackend = "local"\n');
  put(root, "package.json", JSON.stringify(pkg));
  put(root, "bun.lock", "");
  return root;
}

const configText = (root: string): string => readFileSync(join(root, ".hx/config.toml"), "utf8");
const gateCmds = (text: string): string[] =>
  (
    (Bun.TOML.parse(text) as { validation?: { gates?: { cmd: string }[] } }).validation?.gates ?? []
  ).map((g) => g.cmd);

test("bun com scripts.lint: portão `bun run lint` antes de testes", async () => {
  const root = bunProject({ scripts: { lint: "biome check .", test: "bun test" } });
  const a = applyStackPreset(await loadConfig(root));
  expect(a?.preset.id).toBe("bun");
  expect(gateCmds(configText(root))).toEqual(["bun x tsc --noEmit", "bun run lint", "bun test"]);
});

test("bun sem scripts.lint: nenhum portão lint", async () => {
  const root = bunProject({ scripts: { test: "bun test" } });
  applyStackPreset(await loadConfig(root));
  expect(gateCmds(configText(root))).toEqual(["bun x tsc --noEmit", "bun test"]);
});

/** Linha anterior não vazia a `line` (pula nada: tem de estar colada). */
function lineAbove(text: string, line: RegExp): string | undefined {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => line.test(l));
  return at > 0 ? lines[at - 1] : undefined;
}

function expectBunNotes(text: string): void {
  expect(text).not.toContain("Python");
  expect(lineAbove(text, /^\[\[validation\.gates\]\]/)).toBe(
    "# Portões da pilha TypeScript com Bun (hx, ADR-0038): o que o hx roda para conferir o trabalho.",
  );
  expect(text.match(/# Portões da pilha/g)?.length).toBe(1);
  expect(text.match(/# Dependências \(hx, ADR-0038\)/g)?.length).toBe(1);
  expect(lineAbove(text, /^\[setup\]/)).toBe(
    "# quando um manifesto muda. Os agentes não têm rede e não instalam nada.",
  );
  expect(lineAbove(text, /^\[tools\]/) ?? "").not.toMatch(/^#/);
}

test("config de um projeto bun: rótulo da pilha certa acima dos portões, sem Python", async () => {
  const root = bunProject({ scripts: { test: "bun test" } });
  applyStackPreset(await loadConfig(root));
  expectBunNotes(configText(root));
});

test("pilha trocada de Python (pip) para Bun: nenhum comentário da pilha antiga fica solto (finance-plan)", async () => {
  const root = bunProject({ scripts: { test: "bun test" } });
  applyStackPreset(await loadConfig(root), { stack: "python-pip" });
  expect(configText(root)).toContain("Python com pip e venv");
  applyStackPreset(await loadConfig(root), { stack: "bun", replaceGates: true });
  const text = configText(root);
  expectBunNotes(text);
  expect(gateCmds(text)).toEqual(["bun x tsc --noEmit", "bun test"]);
  // de novo, sem mudança: idempotente
  applyStackPreset(await loadConfig(root), { stack: "bun" });
  expect(configText(root)).toBe(text);
});
