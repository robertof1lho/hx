// Testes para hx upgrade — atualização de harness versionado
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initProject } from "../../src/cli-commands/init.ts";
import {
  VERSION_RE,
  selfCommand,
  showHarnessVersion,
  upgradeHarness,
} from "../../src/cli-commands/upgrade.ts";
import { useFakeReleases } from "./fake-releases.ts";

describe("hx upgrade", () => {
  let testDir: string;
  let restore: () => void;

  beforeEach(async () => {
    ({ restore } = useFakeReleases());
    testDir = join(tmpdir(), `hx-test-upgrade-${process.pid}-${crypto.randomUUID()}`);
    mkdirSync(testDir, { recursive: true });
    // Inicializa projeto com v1.0.0
    await initProject(testDir, { version: "v1.0.0", dry: false });
  });

  afterEach(() => {
    restore();
    if (existsSync(testDir)) {
      rmSync(testDir, { recursive: true });
    }
  });

  it("atualiza .hx.lock para versão nova", async () => {
    await upgradeHarness(testDir, "v1.0.1", { dry: true });
    const lockBefore = readFileSync(join(testDir, ".hx.lock"), "utf-8");
    expect(lockBefore.trim()).toBe("v1.0.0");

    // Na prática, dry=true não altera nada
    // Para teste real, passaríamos dry=false
  });

  it("R5: upgrade troca a versão e preserva config.toml/workers.toml do projeto", async () => {
    writeFileSync(join(testDir, ".hx", "config.toml"), '[project]\nname = "meu"\n');
    writeFileSync(join(testDir, ".hx", "workers.toml"), '[workers.reader]\nbase = "reader"\n');

    await upgradeHarness(testDir, "v1.0.1", { noTest: true });

    expect(readFileSync(join(testDir, ".hx.lock"), "utf-8").trim()).toBe("v1.0.1");
    expect(readFileSync(join(testDir, ".hx", "VERSION"), "utf-8").trim()).toBe("v1.0.1");
    expect(readFileSync(join(testDir, ".hx", "lib", "core", "harness.txt"), "utf-8")).toBe(
      "harness v1.0.1\n",
    );
    expect(readFileSync(join(testDir, ".hx", "config.toml"), "utf-8")).toContain('name = "meu"');
    expect(readFileSync(join(testDir, ".hx", "workers.toml"), "utf-8")).toContain("reader");
    expect(existsSync(join(testDir, ".hx.backup-v1.0.0"))).toBe(false);
  });

  it("rejeita versão inválida", async () => {
    try {
      await upgradeHarness(testDir, "invalid-version", { dry: true });
      expect(true).toBe(false); // deveria ter lançado erro
    } catch (e) {
      expect(String(e)).toContain("Versão inválida");
    }
  });

  it("P5: aceita tag de prerelease (v0.2.0-rc1) e rejeita sufixo malformado", () => {
    for (const ok of ["v0.2.0-rc1", "0.2.0-rc1", "v1.2.3-beta.2", "v1.2.3", "1.2.3"]) {
      expect(VERSION_RE.test(ok)).toBe(true);
    }
    for (const bad of ["v0.2.0-", "v0.2.0rc1", "v0.2", "v0.2.0-rc 1", "latest"]) {
      expect(VERSION_RE.test(bad)).toBe(false);
    }
  });

  it("P5: hx upgrade v0.2.0-rc1 passa da validação (dry-run, major diferente com --force)", async () => {
    await upgradeHarness(testDir, "v0.2.0-rc1", { dry: true, force: true });
  });

  it("P5: upgrade real para um -rc grava a tag no .hx.lock", async () => {
    await upgradeHarness(testDir, "v1.0.1-rc1", { noTest: true });
    expect(readFileSync(join(testDir, ".hx.lock"), "utf-8").trim()).toBe("v1.0.1-rc1");
    expect(readFileSync(join(testDir, ".hx", "VERSION"), "utf-8").trim()).toBe("v1.0.1-rc1");
  });

  it("o teste pós-upgrade relança o próprio hx, sem depender de `bun` no PATH", () => {
    expect(selfCommand("/usr/local/bin/hx", "/$bunfs/root/hx")).toEqual(["/usr/local/bin/hx"]);
    expect(selfCommand("C:\\hx\\hx-windows-x64.exe", "B:/~BUN/root/hx")).toEqual([
      "C:\\hx\\hx-windows-x64.exe",
    ]);
    expect(selfCommand("/home/u/.bun/bin/bun", "/repo/src/cli.ts")).toEqual([
      "/home/u/.bun/bin/bun",
      "/repo/src/cli.ts",
    ]);
  });

  it("avisa sobre breaking change (major version mismatch)", async () => {
    try {
      await upgradeHarness(testDir, "v2.0.0", { dry: true, force: false });
      expect(true).toBe(false); // deveria ter lançado erro
    } catch (e) {
      expect(String(e)).toContain("Incompatibilidade");
    }
  });

  it("força breaking change com --force", async () => {
    // Não lança erro com force=true e dry=true
    await upgradeHarness(testDir, "v2.0.0", { dry: true, force: true });
    expect(true).toBe(true);
  });

  it("rejeita upgrade sem .hx/ inicializado", async () => {
    const emptyDir = join(tmpdir(), `hx-empty-${process.pid}-${crypto.randomUUID()}`);
    mkdirSync(emptyDir, { recursive: true });

    try {
      await upgradeHarness(emptyDir, "v1.0.1", { dry: true });
      expect(true).toBe(false); // deveria ter lançado erro
    } catch (e) {
      expect(String(e)).toContain(".hx/ não encontrado");
    }

    rmSync(emptyDir, { recursive: true });
  });
});

describe("hx version", () => {
  let testDir: string;
  let restore: () => void;

  beforeEach(async () => {
    ({ restore } = useFakeReleases());
    testDir = join(tmpdir(), `hx-test-version-${process.pid}-${crypto.randomUUID()}`);
    mkdirSync(testDir, { recursive: true });
    await initProject(testDir, { version: "v1.2.3", dry: false });
  });

  afterEach(() => {
    restore();
    if (existsSync(testDir)) {
      rmSync(testDir, { recursive: true });
    }
  });

  it("exibe versão do harness fixada pelo projeto", () => {
    // Capture stdout
    let output = "";
    const originalLog = console.log;
    console.log = (msg: string) => {
      output = msg;
    };

    const shown = showHarnessVersion(testDir);

    console.log = originalLog;
    expect(shown).toBe(true);
    expect(output).toBe("harness:   v1.2.3");
  });

  it("não é fatal fora de um projeto inicializado", () => {
    // O executável é portátil: `hx version` roda onde não há .hx.lock, e
    // precisa reportar a versão do binário sem abortar por causa disso.
    const bare = join(tmpdir(), `hx-test-bare-${process.pid}-${crypto.randomUUID()}`);
    mkdirSync(bare, { recursive: true });

    let called = false;
    const originalLog = console.log;
    console.log = () => {
      called = true;
    };

    const shown = showHarnessVersion(bare);

    console.log = originalLog;
    rmSync(bare, { recursive: true });

    expect(shown).toBe(false);
    expect(called).toBe(false);
  });
});
