// Projeto novo sem `hx init` (sem `.hx/lib`), rodando o hx do código-fonte: antes, nenhum
// perfil existia e `hx run` morria com "perfil 'main' exigido pelo workflow 'implement' não
// encontrado" (visto ao criar o projeto-alvo observatório). O piso passa a ser o mesmo que a
// release empacota (`scripts/package-harness.mjs`: `.ai/agents` → `lib/agents`).
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { materializeBuiltin } from "../../src/config/builtin-floor.ts";
import { loadConfig } from "../../src/config/index.ts";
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

test("PP.2: com .hx/lib (hx init) a release vence por nome e o piso embutido preenche o que falta", async () => {
  const d = projeto();
  const lib = join(d, ".hx", "lib", "agents");
  mkdirSync(lib, { recursive: true });
  // release antiga: só traz `main`, com prompt próprio
  writeFileSync(
    join(lib, "main.md"),
    "---\nname: main\ndescription: pinned\ntools: read_file\n---\npinned",
  );
  const cfg = await loadConfig(d);
  expect(cfg.agentsDirs.slice(0, 2)).toEqual([join(HX_SRC, ".ai", "agents"), lib]);
  const perfis = loadProfiles(cfg.agentsDirs);
  expect(perfis.main?.description).toBe("pinned");
  expect(perfis.reader).toBeDefined();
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

test("PP.5: os perfis padrão existem em todo projeto (orquestrador, implementação, leitura, pesquisa, revisão/teste)", async () => {
  const perfis = loadProfiles((await loadConfig(projeto())).agentsDirs);
  for (const nome of [
    "manager",
    "implementer",
    "reader",
    "researcher",
    "reviewer",
    "main",
    "planner",
  ])
    expect(Object.keys(perfis)).toContain(nome);
});

test("PP.6: as skills padrão existem em todo projeto", async () => {
  const cfg = await loadConfig(projeto());
  const skills = cfg.skillsDirs.flatMap((d) => (existsSync(d) ? readdirSync(d) : []));
  // X11 (ADR-0033): a skill `hx` virou as hx-* de operador; `hx-orientation` é a porta de entrada
  for (const nome of [
    "hx-orientation",
    "implementacao",
    "planejamento",
    "conflitos-de-merge",
    "tdd",
    "wiki",
    "frontend-web",
  ])
    expect(skills).toContain(nome);
});

test("PP.7: no binário o piso embutido é gravado uma vez em $HX_HOME/builtin/<hash>", () => {
  const home = mkdtempSync(join(tmpdir(), "hx-home-"));
  const files = { "agents/reader.md": "r", "skills/hx/SKILL.md": "s", "../fora.md": "x" };
  const dirs = materializeBuiltin(home, files, "abc");
  expect(dirs.agents).toBe(join(home, "builtin", "abc", "agents"));
  expect(readFileSync(join(dirs.skills, "hx", "SKILL.md"), "utf8")).toBe("s");
  expect(existsSync(join(home, "builtin", "fora.md"))).toBe(false);
  writeFileSync(join(dirs.agents, "reader.md"), "editado");
  materializeBuiltin(home, files, "abc");
  expect(readFileSync(join(dirs.agents, "reader.md"), "utf8")).toBe("editado");
});
