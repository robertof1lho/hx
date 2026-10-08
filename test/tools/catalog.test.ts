// A lista estática de `src/tools/catalog.ts` (lida pelo lint de perfis) tem de bater com o
// registro real do run: ferramenta nova sem entrada na lista, ou entrada que não existe mais,
// quebra aqui.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { memoryTools } from "../../src/memory/tools.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import { PROFILE_TOOL_NAMES, isKnownProfileTool } from "../../src/tools/catalog.ts";
import { lspTools } from "../../src/tools/lsp.ts";

test("CATALOG: a lista estática é exatamente o registro do run (+ memória e LSP opcionais)", async () => {
  const d = mkdtempSync(join(tmpdir(), "hx-catalog-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: d\n---\nprompt\n",
  );
  writeFileSync(join(d, "config.toml"), '[operations]\nbackend = "local"\n');
  const orch = new Orchestrator(await loadConfig(d), { echo: false });
  orch.rebuildRegistry();
  const optional = [
    ...memoryTools({} as never, "p"),
    ...lspTools({} as never, { root: d, resolve: (r) => r }),
  ].map((t) => t.name);
  const real = new Set([...orch.registry.names(), ...optional]);
  expect([...PROFILE_TOOL_NAMES].sort()).toEqual([...real].sort());
});

test("CATALOG: MCP é dinâmico; complete_task e authorize não vêm do frontmatter", () => {
  expect(isKnownProfileTool("mcp__github__*")).toBe(true);
  expect(isKnownProfileTool("mcp__github__list_issues")).toBe(true);
  expect(isKnownProfileTool("read_file")).toBe(true);
  expect(isKnownProfileTool("complete_task")).toBe(false);
  expect(isKnownProfileTool("authorize")).toBe(false);
  expect(isKnownProfileTool("bash")).toBe(false);
});
