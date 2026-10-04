// Guarda do config.toml versionado deste repo — não do loader (isso é config.test.ts).
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { loadProfiles } from "../src/subagents/profiles.ts";

// Os perfis do repo carregam o contrato de tarefa de docs/templates/TAREFA.md: a
// sala 02 do hx run --ui gastou 30 iterações explorando sem critério de pronto.
test("perfis do repo: main trata Critérios como pronto; reviewer julga contra eles", () => {
  const p = loadProfiles(join(import.meta.dir, "..", ".ai", "agents"));
  expect(Object.keys(p).sort()).toEqual([
    "curator",
    "implementer",
    "main",
    "manager",
    "reader",
    "researcher",
    "reviewer",
  ]);
  const main = p.main?.systemPrompt ?? "";
  expect(main).toContain("Definição de pronto");
  expect(main).toContain("| # | Critério | Como se verifica |");
  expect(main).toContain("A exploração termina quando");
  expect(p.reviewer?.systemPrompt ?? "").toContain("Critérios");
  expect(p.reviewer?.eagerSkills).toEqual(["revisao-dois-eixos"]);
  // Papéis só de leitura (ler diretório, comando simples) no modelo leve, escolha do operador.
  expect(p.reader?.model).toBe("gpt-oss-120b-medium");
  expect(p.researcher?.model).toBe("gpt-oss-120b-medium");
});

test("débito #6: [budget_agentic] do repo tem teto rígido de custo e de tempo", async () => {
  // HX_HOME vazio: o ~/.hx real da máquina não pode mascarar o arquivo do repo.
  const prev = process.env.HX_HOME;
  process.env.HX_HOME = mkdtempSync(join(tmpdir(), "hx-home-repo-"));
  try {
    const cfg = await loadConfig(join(import.meta.dir, ".."));
    // Delegação externa (Claude Code → hx --agentic) não vê o custo da subtarefa;
    // sem estes tetos, nada a para.
    expect(cfg.budgetAgentic.maxUsd).toBeGreaterThan(0);
    expect(cfg.budgetAgentic.maxWallSeconds).toBeGreaterThan(0);
  } finally {
    // biome-ignore lint/performance/noDelete: preciso remover a env var, não vazá-la como "undefined"
    if (prev === undefined) delete process.env.HX_HOME;
    else process.env.HX_HOME = prev;
  }
});
