// Testes do cliente de GitHub Releases (init/upgrade) contra servidor falso.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initProject } from "../../src/cli-commands/init.ts";
import {
  ReleaseError,
  getLatestVersion,
  installHarness,
  releasesApiBase,
} from "../../src/cli-commands/releases.ts";
import { type FakeReleases, useFakeReleases } from "./fake-releases.ts";

describe("releases (GitHub Releases)", () => {
  let fake: FakeReleases;
  let restore: () => void;
  let dir: string;

  beforeEach(() => {
    ({ fake, restore } = useFakeReleases());
    dir = mkdtempSync(join(tmpdir(), "hx-rel-"));
  });

  afterEach(() => {
    restore();
    rmSync(dir, { recursive: true, force: true });
  });

  it("R1: getLatestVersion lê tag_name do servidor via HX_RELEASES_API", async () => {
    fake.latest = "v3.4.5";
    expect(await getLatestVersion()).toBe("v3.4.5");
    expect(fake.requests).toContain("/repos/robertof1lho/hx/releases/latest");
  });

  it("R2: init baixa, verifica checksum e extrai o harness em .hx/", async () => {
    fake.latest = "v1.2.0";
    await initProject(dir, {});
    expect(readFileSync(join(dir, ".hx", "lib", "core", "harness.txt"), "utf-8")).toBe(
      "harness v1.2.0\n",
    );
    expect(readFileSync(join(dir, ".hx", "VERSION"), "utf-8").trim()).toBe("v1.2.0");
    expect(readFileSync(join(dir, ".hx.lock"), "utf-8").trim()).toBe("v1.2.0");
    // config.toml é o template do init, não o que veio no tarball.
    expect(readFileSync(join(dir, ".hx", "config.toml"), "utf-8")).toContain("[project]");
    // Baixa pela URL de API do asset (vale em repo público e privado).
    expect(fake.requests).toContain(
      "/repos/robertof1lho/hx/releases/assets/v1.2.0/hx-harness-v1.2.0.tar.gz",
    );
    expect(fake.requests).toContain(
      "/repos/robertof1lho/hx/releases/assets/v1.2.0/CHECKSUMS-1.2.0.txt",
    );
  });

  it("R7: repo privado — baixa pela URL de API do asset, não pelo browser_download_url", async () => {
    // Achado no primeiro release real (v0.1.0-rc1): com repo privado o
    // browser_download_url não aceita o token e devolve 404.
    fake.privateRepo = true;
    fake.latest = "v1.3.0";
    await initProject(dir, {});
    expect(readFileSync(join(dir, ".hx", "VERSION"), "utf-8").trim()).toBe("v1.3.0");
    expect(fake.requests.some((r) => r.startsWith("/download/"))).toBe(false);
  });

  it("R3: checksum divergente → erro e nada é extraído em .hx/", async () => {
    fake.badChecksum = true;
    const hx = join(dir, ".hx");
    const err = await installHarness(hx, "v1.0.0").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ReleaseError);
    expect(String(err)).toContain("Checksum SHA-256 não confere");
    const entries = existsSync(hx) ? readdirSync(hx) : [];
    expect(entries).toEqual([]);
  });

  it("R4: 404 → mensagem de release inexistente", async () => {
    fake.failWith = 404;
    const err = await installHarness(join(dir, ".hx"), "v9.9.9").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ReleaseError);
    expect(String(err)).toContain("Release v9.9.9 não encontrada");
  });

  it("R4: 403/429 → mensagem de rate limit sugerindo GITHUB_TOKEN", async () => {
    for (const status of [403, 429]) {
      fake.failWith = status;
      const err = await getLatestVersion().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ReleaseError);
      expect(String(err)).toContain("Limite de requisições");
      expect(String(err)).toContain("GITHUB_TOKEN");
    }
  });

  it("R4: sem rede → mensagem de conectividade", async () => {
    process.env.HX_RELEASES_API = "http://127.0.0.1:1";
    const err = await getLatestVersion().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ReleaseError);
    expect(String(err)).toContain("Sem conexão");
  });

  it("R6: testes nunca apontam para a API real", () => {
    expect(releasesApiBase()).not.toContain("github.com");
    expect(releasesApiBase()).toStartWith("http://127.0.0.1:");
  });
});
