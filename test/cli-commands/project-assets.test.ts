// ADR-0036: `hx init` copia os perfis e skills efetivos para `.ai/` do projeto e `hx upgrade`
// os mantém atuais sem pisar nas edições (manifesto `.ai/.hx-manifest.json` com SHA-256).
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { initProject } from "../../src/cli-commands/init.ts";
import {
  MANIFEST_PATH,
  assetOrigins,
  collectAssets,
  installAssets,
  readManifest,
  sha256,
  syncAssets,
  upgradeAssets,
} from "../../src/cli-commands/project-assets.ts";
import { upgradeHarness } from "../../src/cli-commands/upgrade.ts";
import { loadConfig } from "../../src/config/index.ts";
import { useFakeReleases } from "./fake-releases.ts";

const HX_SRC = resolve(import.meta.dir, "..", "..");

function put(path: string, body: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, body);
}

/** Piso falso (HX_VANILLA_DIR) com dois perfis e uma skill com `references/`. */
function floor(version = "1"): string {
  const v = mkdtempSync(join(tmpdir(), "hx-floor-"));
  put(join(v, "agents", "main.md"), `---\nname: main\ndescription: main ${version}\n---\nm\n`);
  put(join(v, "agents", "reader.md"), "---\nname: reader\ndescription: r\n---\nr\n");
  put(join(v, "skills", "tdd", "SKILL.md"), `---\nname: tdd\ndescription: t ${version}\n---\nt\n`);
  put(join(v, "skills", "tdd", "references", "ciclo.md"), `ciclo ${version}\n`);
  return v;
}

/** Captura o console.log durante `fn`. */
async function quiet<T>(fn: () => Promise<T> | T): Promise<{ value: T; out: string }> {
  const lines: string[] = [];
  const orig = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.join(" "));
  try {
    return { value: await fn(), out: lines.join("\n") };
  } finally {
    console.log = orig;
  }
}

const saved = process.env.HX_VANILLA_DIR;
let project: string;
beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "hx-assets-"));
});
afterEach(() => {
  if (saved === undefined) Reflect.deleteProperty(process.env, "HX_VANILLA_DIR");
  else process.env.HX_VANILLA_DIR = saved;
});

describe("collectAssets", () => {
  test("a release em .hx/lib vence o piso por nome; a skill vem com a pasta inteira", () => {
    process.env.HX_VANILLA_DIR = floor();
    put(join(project, ".hx", "lib", "agents", "main.md"), "release main\n");
    put(join(project, ".hx", "lib", "skills", "tdd", "SKILL.md"), "release tdd\n");
    const a = collectAssets(project);
    expect(a.get("agents/main.md")).toBe("release main\n");
    expect(a.get("agents/reader.md")).toContain("name: reader");
    expect(a.get("skills/tdd/SKILL.md")).toBe("release tdd\n");
    // a pasta da release substitui a do piso: o anexo do piso não sobra misturado
    expect(a.has("skills/tdd/references/ciclo.md")).toBe(false);
  });
});

describe("hx init copia perfis e skills (C1, C2)", () => {
  test("C1: init --offline grava cada perfil e skill do piso real (o .ai/ do hx) em .ai/", async () => {
    Reflect.deleteProperty(process.env, "HX_VANILLA_DIR");
    const { out } = await quiet(() => initProject(project, { offline: true, hasAiJail: true }));
    const walk = (dir: string, pre = ""): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(join(dir, e.name), `${pre}${e.name}/`) : [`${pre}${e.name}`],
      );
    for (const kind of ["agents", "skills"]) {
      for (const rel of walk(join(HX_SRC, ".ai", kind))) {
        const copy = join(project, ".ai", kind, rel);
        expect(existsSync(copy)).toBe(true);
        expect(readFileSync(copy, "utf8")).toBe(
          readFileSync(join(HX_SRC, ".ai", kind, rel), "utf8"),
        );
      }
    }
    const nAgents = readdirSync(join(HX_SRC, ".ai", "agents")).filter((f) =>
      f.endsWith(".md"),
    ).length;
    const nSkills = readdirSync(join(HX_SRC, ".ai", "skills")).length;
    expect(out).toContain(`${nAgents} perfil(is) e ${nSkills} skill(s)`);
    const manifest = readManifest(project);
    expect(manifest.source).toBe("piso embutido");
    const main = readFileSync(join(project, ".ai", "agents", "main.md"), "utf8");
    expect(manifest.files["agents/main.md"]).toBe(sha256(main));
    // a resolução segue igual: o projeto vence, e agora é o projeto que traz o main
    const cfg = await loadConfig(project);
    expect(cfg.agentsDirs).toContain(join(project, ".ai", "agents"));
  }, 30_000);

  test("C2: rodar o init de novo (--force) nunca sobrescreve um arquivo existente", async () => {
    process.env.HX_VANILLA_DIR = floor();
    await quiet(() => initProject(project, { offline: true, hasAiJail: true }));
    const main = join(project, ".ai", "agents", "main.md");
    writeFileSync(main, "meu main\n");
    rmSync(join(project, ".ai", "agents", "reader.md"));
    const { out } = await quiet(() =>
      initProject(project, { offline: true, hasAiJail: true, force: true }),
    );
    expect(readFileSync(main, "utf8")).toBe("meu main\n");
    // o apagado volta no init (o init só preenche o que falta), o editado fica
    expect(existsSync(join(project, ".ai", "agents", "reader.md"))).toBe(true);
    expect(out).toContain("já existia(m)");
    // o hash do editado continua o do hx: o upgrade o reconhece como editado
    expect(readManifest(project).files["agents/main.md"]).not.toBe(sha256("meu main\n"));
  });

  test("C2: arquivo do projeto anterior ao init é mantido e fica fora do manifesto", () => {
    process.env.HX_VANILLA_DIR = floor();
    put(join(project, ".ai", "agents", "main.md"), "anterior\n");
    const r = installAssets(project, collectAssets(project), "piso embutido");
    expect(r.kept).toEqual(["agents/main.md"]);
    expect(readFileSync(join(project, ".ai", "agents", "main.md"), "utf8")).toBe("anterior\n");
    expect(readManifest(project).files["agents/main.md"]).toBeUndefined();
  });

  test("init com release baixada copia os perfis da release", async () => {
    process.env.HX_VANILLA_DIR = floor();
    const { restore } = useFakeReleases();
    try {
      await quiet(() => initProject(project, { version: "v1.0.0", hasAiJail: true }));
    } finally {
      restore();
    }
    expect(readFileSync(join(project, ".ai", "agents", "release-agent.md"), "utf8")).toContain(
      "release v1.0.0",
    );
    expect(readManifest(project).source).toBe("v1.0.0");
  });
});

describe("hx upgrade respeita edições (C3)", () => {
  test("intocado é atualizado, editado ganha .hx-new, apagado continua apagado, novo é adicionado", () => {
    process.env.HX_VANILLA_DIR = floor("1");
    installAssets(project, collectAssets(project), "piso embutido");
    const ai = (rel: string) => join(project, ".ai", rel);
    writeFileSync(ai("agents/reader.md"), "meu reader\n");
    rmSync(ai("skills/tdd/references/ciclo.md"));

    process.env.HX_VANILLA_DIR = floor("2");
    const v2 = collectAssets(project);
    v2.set("agents/reader.md", "reader 2\n");
    v2.set("agents/novo.md", "novo\n");
    const r = syncAssets(project, v2, "piso embutido");

    expect(r.updated.sort()).toEqual(["agents/main.md", "skills/tdd/SKILL.md"]);
    expect(readFileSync(ai("agents/main.md"), "utf8")).toContain("main 2");
    expect(r.edited).toEqual(["agents/reader.md"]);
    expect(readFileSync(ai("agents/reader.md"), "utf8")).toBe("meu reader\n");
    expect(readFileSync(ai("agents/reader.md.hx-new"), "utf8")).toBe("reader 2\n");
    expect(r.deleted).toEqual(["skills/tdd/references/ciclo.md"]);
    expect(existsSync(ai("skills/tdd/references/ciclo.md"))).toBe(false);
    expect(r.added).toEqual(["agents/novo.md"]);
    // o manifesto avança só para o que o hx gravou
    const m = readManifest(project).files;
    expect(m["agents/main.md"]).toBe(sha256(readFileSync(ai("agents/main.md"), "utf8")));
    expect(m["agents/reader.md"]).not.toBe(sha256("reader 2\n"));

    // num segundo upgrade o editado continua editado
    const again = syncAssets(project, v2, "piso embutido");
    expect(again.edited).toEqual(["agents/reader.md"]);
    expect(again.updated).toEqual([]);
  });

  test("editado sem versão nova no hx fica quieto: sem .hx-new e fora da lista", () => {
    process.env.HX_VANILLA_DIR = floor("1");
    installAssets(project, collectAssets(project), "piso embutido");
    writeFileSync(join(project, ".ai", "agents", "reader.md"), "meu reader\n");
    const r = syncAssets(project, collectAssets(project), "piso embutido");
    expect(r.edited).toEqual([]);
    expect(existsSync(join(project, ".ai", "agents", "reader.md.hx-new"))).toBe(false);
    expect(readFileSync(join(project, ".ai", "agents", "reader.md"), "utf8")).toBe("meu reader\n");
  });

  test("--force sobrescreve editados e restaura apagados, listando-os", () => {
    process.env.HX_VANILLA_DIR = floor("1");
    installAssets(project, collectAssets(project), "piso embutido");
    writeFileSync(join(project, ".ai", "agents", "reader.md"), "meu reader\n");
    rmSync(join(project, ".ai", "agents", "main.md"));
    const assets = collectAssets(project);
    const r = syncAssets(project, assets, "piso embutido", { force: true });
    expect(r.overwritten.sort()).toEqual(["agents/main.md", "agents/reader.md"]);
    expect(readFileSync(join(project, ".ai", "agents", "reader.md"), "utf8")).toBe(
      assets.get("agents/reader.md") ?? "",
    );
    expect(existsSync(join(project, ".ai", "agents", "main.md"))).toBe(true);
  });

  test("dry-run não grava nada", () => {
    process.env.HX_VANILLA_DIR = floor("1");
    const r = syncAssets(project, collectAssets(project), "piso embutido", { dry: true });
    expect(r.added.length).toBe(4);
    expect(existsSync(join(project, ".ai"))).toBe(false);
  });

  test("hx upgrade sem versão sincroniza .ai/ com o piso e lista os editados em pt-BR", async () => {
    process.env.HX_VANILLA_DIR = floor("1");
    await quiet(() => initProject(project, { offline: true, hasAiJail: true }));
    writeFileSync(join(project, ".ai", "agents", "reader.md"), "meu reader\n");
    process.env.HX_VANILLA_DIR = floor("2");
    put(join(process.env.HX_VANILLA_DIR, "agents", "reader.md"), "reader 2\n");
    const { out } = await quiet(() => upgradeAssets(project));
    expect(readFileSync(join(project, ".ai", "agents", "main.md"), "utf8")).toContain("main 2");
    expect(out).toContain("1 arquivo(s) editado(s) por você foram mantidos");
    expect(out).toContain(".ai/agents/reader.md → .ai/agents/reader.md.hx-new");
  });

  test("hx upgrade <versão> atualiza o perfil intocado vindo da release", async () => {
    process.env.HX_VANILLA_DIR = floor();
    const { restore } = useFakeReleases();
    try {
      await quiet(() => initProject(project, { version: "v1.0.0", hasAiJail: true }));
      await quiet(() => upgradeHarness(project, "v1.0.1", { noTest: true }));
    } finally {
      restore();
    }
    expect(readFileSync(join(project, ".ai", "agents", "release-agent.md"), "utf8")).toContain(
      "release v1.0.1",
    );
    expect(readManifest(project).source).toBe("v1.0.1");
  });
});

describe("hx doctor: origem (C4)", () => {
  test("perfil e skill do projeto contam como projeto; os demais, piso ou release", async () => {
    process.env.HX_VANILLA_DIR = floor();
    put(join(project, ".ai", "agents", "main.md"), "---\nname: main\n---\nmeu\n");
    put(join(project, ".hx", "lib", "agents", "lib.md"), "---\nname: lib\n---\nl\n");
    put(join(project, ".ai", "skills", "minha", "SKILL.md"), "---\nname: minha\n---\nx\n");
    writeFileSync(join(project, "config.toml"), "");
    const cfg = await loadConfig(project);
    const { loadSkills } = await import("../../src/skills/loader.ts");
    const skills = loadSkills(cfg.skillsDirs);
    const o = assetOrigins(
      cfg,
      Object.fromEntries(Object.entries(skills).map(([n, s]) => [n, s.path])),
      cfg.skillsDirs,
    );
    expect(o.agentes).toEqual({ main: "projeto", reader: "piso", lib: "release" });
    expect(o.skills).toEqual({ tdd: "piso", minha: "projeto" });
  });
});

test("manifesto fica em .ai/.hx-manifest.json", () => {
  expect(MANIFEST_PATH).toBe(".ai/.hx-manifest.json");
});
