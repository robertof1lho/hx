// Testes para hx init — criação de projeto novo com harness versionado
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initProject } from "../../src/cli-commands/init.ts";
import { loadConfig } from "../../src/config/index.ts";
import { loadWorkerPolicies } from "../../src/workers/config.ts";
import { useFakeReleases } from "./fake-releases.ts";

describe("hx init", () => {
  let testDir: string;
  let restore: () => void;

  beforeEach(() => {
    testDir = join(tmpdir(), `hx-test-${process.pid}-${crypto.randomUUID()}`);
    ({ restore } = useFakeReleases());
  });

  afterEach(() => {
    restore();
    if (existsSync(testDir)) {
      rmSync(testDir, { recursive: true });
    }
  });

  it("cria novo projeto com estrutura .hx/", async () => {
    await initProject(testDir, { version: "v1.0.0", dry: false });

    expect(existsSync(join(testDir, ".hx"))).toBe(true);
    expect(existsSync(join(testDir, ".hx", "bin"))).toBe(true);
    expect(existsSync(join(testDir, ".hx", "lib", "core"))).toBe(true);
    expect(existsSync(join(testDir, ".hx", "lib", "skills"))).toBe(true);
    expect(existsSync(join(testDir, ".hx", "lib", "agents"))).toBe(true);
  });

  it("Q06: template do config diz que o catálogo de preços vale por padrão", async () => {
    await initProject(testDir, { version: "v1.0.0", dry: false });
    const cfg = readFileSync(join(testDir, ".hx", "config.toml"), "utf-8");
    expect(cfg).toContain("# [prices]");
    expect(cfg).toMatch(/catálogo/);
    expect(cfg).toMatch(/equivalente de API/);
  });

  it("ADR-0044: template traz o bloco [integrate] comentado com delivery e draft (desligado)", async () => {
    await initProject(testDir, { version: "v1.0.0", dry: false });
    const cfg = readFileSync(join(testDir, ".hx", "config.toml"), "utf-8");
    expect(cfg).toContain("# [integrate]");
    expect(cfg).toContain('# delivery = "push"');
    expect(cfg).toContain("# draft = false");
    // comentado: o config gerado segue sem integração
    const loaded = await loadConfig(testDir);
    expect(loaded.integrate).toMatchObject({ enabled: false, delivery: "push", draft: false });
  });

  it('Q31.2 com ai-jail no PATH o config gerado declara backend = "jail"', async () => {
    await initProject(testDir, { version: "v1.0.0", dry: false, hasAiJail: true });

    const cfgText = readFileSync(join(testDir, ".hx", "config.toml"), "utf-8");
    expect(cfgText).toMatch(/^\[operations\]\n(#.*\n)*backend = "jail"$/m);
    const prevHome = process.env.HX_HOME;
    process.env.HX_HOME = mkdtempSync(join(tmpdir(), "hx-home-q31-"));
    try {
      const ops = (await loadConfig(testDir)).operations;
      expect(ops.backend).toBe("jail");
      expect(ops.backendDefaulted).toBe(false); // decisão explícita, não padrão
    } finally {
      // biome-ignore lint/performance/noDelete: preciso remover a env var, não vazá-la como "undefined"
      if (prevHome === undefined) delete process.env.HX_HOME;
      else process.env.HX_HOME = prevHome;
    }
  });

  it('Q31.2 sem ai-jail o config declara backend = "local" e o init avisa em voz alta', async () => {
    const logged: string[] = [];
    const orig = console.log;
    console.log = (...a: unknown[]) => void logged.push(a.join(" "));
    try {
      await initProject(testDir, { version: "v1.0.0", dry: false, hasAiJail: false });
    } finally {
      console.log = orig;
    }
    const cfgText = readFileSync(join(testDir, ".hx", "config.toml"), "utf-8");
    expect(cfgText).toMatch(/^\[operations\]\n(#.*\n)*backend = "local"$/m);
    expect(cfgText).toContain("ai-jail");
    const warning = logged.find((l) => l.includes("sem sandbox")) ?? "";
    expect(warning).toContain("ai-jail");
    expect(warning).toContain("backend");
  });

  it("Q31.10 .gitignore do projeto novo ignora o .ai-jail", async () => {
    await initProject(testDir, { version: "v1.0.0", dry: false, hasAiJail: true });
    expect(readFileSync(join(testDir, ".gitignore"), "utf-8").split("\n")).toContain(".ai-jail");
  });

  it("cria .hx.lock com versão", async () => {
    await initProject(testDir, { version: "v1.0.0", dry: false });

    const lockContent = readFileSync(join(testDir, ".hx.lock"), "utf-8");
    expect(lockContent.trim()).toBe("v1.0.0");
  });

  it("cria .hx/config.toml com template", async () => {
    await initProject(testDir, { version: "v1.0.0", dry: false });

    const configContent = readFileSync(join(testDir, ".hx", "config.toml"), "utf-8");
    expect(configContent).toContain("[project]");
    expect(configContent).toContain("[llm]");
    expect(configContent).toContain("[budget]");
    expect(configContent).toContain("[observability]");
  });

  it("cria .hx/workers.toml com perfis vanilla", async () => {
    await initProject(testDir, { version: "v1.0.0", dry: false });

    const workersContent = readFileSync(join(testDir, ".hx", "workers.toml"), "utf-8");
    expect(workersContent).toContain("[workers.code-writer]");
    expect(workersContent).toContain("[workers.test-runner]");
    expect(workersContent).toContain("[workers.reviewer]");
  });

  it("A2.3: declara o worker wiki-curator na política segura (docs/**, sem rede, skill wiki)", async () => {
    await initProject(testDir, { version: "v1.0.0", dry: false });

    const policies = await loadWorkerPolicies(testDir);
    const curator = policies["wiki-curator"];
    expect(curator).toBeDefined();
    expect(curator?.writePaths).toEqual(["docs/**"]);
    expect(curator?.network).toEqual([]);
    expect(curator?.skills).toEqual(["wiki", "adr", "modelo-de-dominio"]);
    expect(curator?.tools).not.toContain("run_command");
  });

  it("atualiza .gitignore", async () => {
    await initProject(testDir, { version: "v1.0.0", dry: false });

    const gitignoreContent = readFileSync(join(testDir, ".gitignore"), "utf-8");
    expect(gitignoreContent).toContain(".hx/");
    expect(gitignoreContent).toContain(".env");
    expect(gitignoreContent).toContain("node_modules/");
  });

  it("versiona a política do projeto: ignora só o harness baixado e os runs", async () => {
    await initProject(testDir, { version: "v1.0.0", dry: false });

    const lines = readFileSync(join(testDir, ".gitignore"), "utf-8").split("\n");
    expect(lines).toContain(".hx/lib/");
    expect(lines).toContain(".ai/runs/");
    expect(lines).not.toContain(".hx/");
    expect(lines).not.toContain(".ai/");
  });

  it("gera config e workers que o loader do hx aceita", async () => {
    await initProject(testDir, { version: "v1.0.0", dry: false });

    const workers = await loadWorkerPolicies(testDir);
    expect(Object.keys(workers).sort()).toEqual([
      "code-writer",
      "reviewer",
      "test-runner",
      "wiki-curator",
    ]);

    // HX_HOME vazio: o ~/.hx real da máquina não pode mudar o resultado.
    const prevHome = process.env.HX_HOME;
    process.env.HX_HOME = mkdtempSync(join(tmpdir(), "hx-home-init-"));
    try {
      const cfg = await loadConfig(testDir);
      expect(cfg.observability.enabled).toBe(false); // opt-in, não liga Langfuse no init
      expect(cfg.llm.apiKeyEnv).toBe("HX_PROXY_KEY");
    } finally {
      // biome-ignore lint/performance/noDelete: preciso remover a env var, não vazá-la como "undefined"
      if (prevHome === undefined) delete process.env.HX_HOME;
      else process.env.HX_HOME = prevHome;
    }
  });

  it("--force atualiza o harness sem apagar config/workers editados", async () => {
    await initProject(testDir, { version: "v1.0.0", dry: false });
    writeFileSync(join(testDir, ".hx", "workers.toml"), '[workers.reader]\nbase = "reader"\n');

    await initProject(testDir, { version: "v1.1.0", dry: false, force: true });

    expect(readFileSync(join(testDir, ".hx", "workers.toml"), "utf-8")).toContain("reader");
    expect(readFileSync(join(testDir, ".hx", "VERSION"), "utf-8").trim()).toBe("v1.1.0");
  });

  it("rejeita se .hx/ já existe (sem --force)", async () => {
    await initProject(testDir, { version: "v1.0.0", dry: false });

    try {
      await initProject(testDir, { version: "v1.0.0", dry: false });
      expect(true).toBe(false); // deveria ter lançado erro
    } catch (e) {
      expect(String(e)).toContain(".hx/ já existe");
    }
  });

  it("sobrescreve .hx/ com --force", async () => {
    await initProject(testDir, { version: "v1.0.0", dry: false });
    const v1Lock = readFileSync(join(testDir, ".hx.lock"), "utf-8");

    await initProject(testDir, { version: "v1.1.0", dry: false, force: true });
    const v11Lock = readFileSync(join(testDir, ".hx.lock"), "utf-8");

    expect(v1Lock.trim()).toBe("v1.0.0");
    expect(v11Lock.trim()).toBe("v1.1.0");
  });

  it("simula com --dry-run", async () => {
    await initProject(testDir, { version: "v1.0.0", dry: true });

    expect(existsSync(join(testDir, ".hx"))).toBe(false);
    expect(existsSync(join(testDir, ".hx.lock"))).toBe(false);
  });
});
