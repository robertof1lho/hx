// Guarda da distribuição (ADR-0023 emendado pelo ADR-0027): Linux x64/arm64 e Windows x64. A
// matriz de build, o manifesto da release e o release.yml não podem voltar a produzir binários
// darwin nem publicar no Homebrew.
import { describe, expect, it } from "bun:test";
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
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf-8");

function run(argv: string[], cwd: string): string {
  const p = Bun.spawnSync(argv, { cwd, stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`${argv.join(" ")} falhou: ${p.stderr.toString()}`);
  return p.stdout.toString();
}

describe("distribuição Linux + Windows", () => {
  it("a matriz de build gera linux-x64, linux-arm64 e windows-x64, cada um no runner do seu SO", () => {
    const out = run(
      ["node", join(ROOT, "scripts", "ci-build-matrix.mjs"), "--github-actions"],
      ROOT,
    );
    const { include } = JSON.parse(out) as {
      include: { os: string; target: string; artifact: string; bun_version: string }[];
    };
    expect(include.map((t) => t.artifact).sort()).toEqual([
      "hx-linux-arm64",
      "hx-linux-x64",
      "hx-windows-x64.exe",
    ]);
    for (const t of include) {
      expect(t.os).toStartWith(t.target.startsWith("windows") ? "windows" : "ubuntu");
      // P2: a versão do Bun é a de .bun-version, nunca `latest`
      expect(t.bun_version).toBe(read(".bun-version").trim());
    }
  });

  it("P2: nenhum workflow nem a matriz usam o Bun `latest`; setup-bun lê .bun-version", () => {
    for (const wf of ["build-portable.yml", "ci.yml", "release.yml"]) {
      const text = read(`.github/workflows/${wf}`);
      expect(text).not.toMatch(/bun-version:\s*latest/);
      const setups = [...text.matchAll(/uses: oven-sh\/setup-bun@\S+\n\s+with:\n\s+(\S+):/g)];
      expect(setups.length).toBe((text.match(/oven-sh\/setup-bun/g) ?? []).length);
      for (const m of setups) expect(m[1]).toBe("bun-version-file");
    }
    expect(read("scripts/ci-build-matrix.mjs")).not.toContain('"latest"');
  });

  it("o manifesto lista os binários linux e windows e não gera o arquivo do Homebrew", () => {
    const work = mkdtempSync(join(tmpdir(), "hx-manifest-linux-"));
    try {
      const build = join(work, "dist", "build");
      mkdirSync(build, { recursive: true });
      for (const b of ["hx-linux-x64", "hx-linux-arm64", "hx-windows-x64.exe", "hx-darwin-arm64"]) {
        writeFileSync(join(build, b), `${b}\n`);
      }
      run(["node", join(ROOT, "scripts", "generate-release-manifest.mjs"), "9.8.7"], work);
      const rel = join(work, "dist", "release");
      const checksums = readFileSync(join(rel, "CHECKSUMS-9.8.7.txt"), "utf-8");
      expect(checksums).not.toContain("darwin");
      const manifest = JSON.parse(readFileSync(join(rel, "manifest-9.8.7.json"), "utf-8")) as {
        binaries: { name: string; platform: string }[];
      };
      expect(manifest.binaries.map((b) => b.name).sort()).toEqual([
        "hx-linux-arm64",
        "hx-linux-x64",
        "hx-windows-x64.exe",
      ]);
      for (const b of manifest.binaries) {
        expect(b.platform).toBe(b.name.includes("windows") ? "windows" : "linux");
      }
      expect(checksums).toContain("hx-windows-x64.exe");
      expect(readdirSync(rel).filter((f) => f.includes("homebrew"))).toEqual([]);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("o release.yml não publica no Homebrew nem anuncia macOS; anuncia Linux e Windows", () => {
    const release = Bun.YAML.parse(read(".github/workflows/release.yml")) as {
      jobs: Record<string, unknown>;
    };
    expect(Object.keys(release.jobs).sort()).toEqual([
      "build",
      "create-release",
      "mirror-releases",
      "publish-npm",
    ]);
    const text = read(".github/workflows/release.yml");
    expect(text).not.toMatch(/homebrew|brew |darwin/i);
    expect(text).toContain("hx-linux-x64");
    expect(text).toContain("hx-windows-x64.exe");
    expect(existsSync(join(ROOT, "formula"))).toBe(false);
  });
});

// Código-fonte privado, binários no repo público hx-releases; npm por Trusted Publishing (OIDC).
describe("release.yml: espelho em hx-releases e npm por OIDC", () => {
  type Job = {
    needs?: string | string[];
    permissions?: Record<string, string>;
    steps: { name?: string; run?: string; env?: Record<string, string> }[];
  };
  const text = read(".github/workflows/release.yml");
  const jobs = (Bun.YAML.parse(text) as { jobs: Record<string, Job> }).jobs;
  const mirror = jobs["mirror-releases"] as Job;
  const npm = jobs["publish-npm"] as Job;

  it("o espelho usa HX_RELEASES_TOKEN e pula com ::notice:: quando ele falta", () => {
    const mirrorText = JSON.stringify(mirror);
    expect(mirrorText).toContain("secrets.HX_RELEASES_TOKEN");
    expect(mirrorText).toContain("robertof1lho/hx-releases");
    expect(mirrorText).toContain("::notice title=mirror-releases pulado::");
  });

  it("publish-npm roda depois do espelho, por OIDC, sem NPM_TOKEN", () => {
    expect(npm.needs).toContain("mirror-releases");
    expect(npm.permissions?.["id-token"]).toBe("write");
    expect(text).not.toMatch(/NPM_TOKEN|NODE_AUTH_TOKEN/);
    const runs = npm.steps.map((s) => s.run ?? "").join("\n");
    expect(runs).toMatch(/npm install -g npm@\^11\.5\.1/);
    expect(runs).toContain("--allow-same-version");
    expect(runs).toContain("npm publish --access public");
  });

  it("as notas da release apontam downloads para hx-releases, nunca para o repo privado", () => {
    expect(text).not.toMatch(/github\.com\/robertof1lho\/hx\//);
    expect(text).toContain("github.com/robertof1lho/hx-releases/releases/download/");
  });
});
