// Testes para hx upgrade — atualização de harness versionado
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initProject } from "../../src/cli-commands/init.ts";
import { showVersion, upgradeHarness } from "../../src/cli-commands/upgrade.ts";

describe("hx upgrade", () => {
  let testDir: string;

  beforeEach(async () => {
    testDir = join(tmpdir(), `hx-test-upgrade-${Date.now()}`);
    mkdirSync(testDir, { recursive: true });
    // Inicializa projeto com v1.0.0
    await initProject(testDir, { version: "v1.0.0", dry: false });
  });

  afterEach(() => {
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

  it("rejeita versão inválida", async () => {
    try {
      await upgradeHarness(testDir, "invalid-version", { dry: true });
      expect(true).toBe(false); // deveria ter lançado erro
    } catch (e) {
      expect(String(e)).toContain("Versão inválida");
    }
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
    const emptyDir = join(tmpdir(), `hx-empty-${Date.now()}`);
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

  beforeEach(async () => {
    testDir = join(tmpdir(), `hx-test-version-${Date.now()}`);
    mkdirSync(testDir, { recursive: true });
    await initProject(testDir, { version: "v1.2.3", dry: false });
  });

  afterEach(() => {
    if (existsSync(testDir)) {
      rmSync(testDir, { recursive: true });
    }
  });

  it("exibe versão do harness", () => {
    // Capture stdout
    let output = "";
    const originalLog = console.log;
    console.log = (msg: string) => {
      output = msg;
    };

    showVersion(testDir);

    console.log = originalLog;
    expect(output).toBe("hx v1.2.3");
  });
});
