// Projeto novo sem `hx init` (sem `.hx/lib`), rodando o hx do código-fonte: antes, nenhum
// perfil existia e `hx run` morria com "perfil 'main' exigido pelo workflow 'implement' não
// encontrado" (visto ao criar o projeto-alvo observatório). O piso passa a ser o mesmo que a
// release empacota (`scripts/package-harness.mjs`: `.ai/agents` → `lib/agents`).
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadConfig } from "../../src/config.ts";
import { loadProfiles } from "../../src/subagents/profiles.ts";

const HX_SRC = resolve(import.meta.dir, "..", "..");

// O preload esvazia o piso (HX_VANILLA_DIR) para isolar a suíte; aqui o padrão é o objeto.
const salvo = process.env.HX_VANILLA_DIR;
beforeEach(() => {
  Reflect.deleteProperty(process.env, "HX_VANILLA_DIR");
});
afterEach(() => {
  if (salvo !== undefined) process.env.HX_VANILLA_DIR = salvo;
});

function projeto(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-proj-novo-"));
  writeFileSync(join(d, "config.toml"), "");
  return d;
}

test("PP.1: projeto sem .hx/lib usa os perfis padrão do checkout do hx (main, reviewer)", async () => {
  const cfg = await loadConfig(projeto());
  const perfis = loadProfiles(cfg.agentsDirs);
  expect(Object.keys(perfis)).toContain("main");
  expect(Object.keys(perfis)).toContain("reviewer");
  expect(cfg.agentsDirs[0]).toBe(join(HX_SRC, ".ai", "agents"));
  expect(cfg.skillsDirs[0]).toBe(join(HX_SRC, ".ai", "skills"));
});

test("PP.2: projeto com .hx/lib (hx init) mantém o piso da release, sem o do checkout", async () => {
  const d = projeto();
  mkdirSync(join(d, ".hx", "lib", "agents"), { recursive: true });
  const cfg = await loadConfig(d);
  expect(cfg.agentsDirs[0]).toBe(join(d, ".hx", "lib", "agents"));
  expect(cfg.agentsDirs).not.toContain(join(HX_SRC, ".ai", "agents"));
});

test("PP.3: o próprio repo do hx não duplica os perfis do checkout", async () => {
  const cfg = await loadConfig(HX_SRC);
  const n = cfg.agentsDirs.filter((p) => p === join(HX_SRC, ".ai", "agents")).length;
  expect(n).toBe(1);
});

test("PP.4: HX_VANILLA_DIR sobrepõe o piso do checkout", async () => {
  const v = mkdtempSync(join(tmpdir(), "hx-vanilla-"));
  process.env.HX_VANILLA_DIR = v;
  const cfg = await loadConfig(projeto());
  expect(cfg.agentsDirs[0]).toBe(join(v, "agents"));
  expect(cfg.skillsDirs[0]).toBe(join(v, "skills"));
});
