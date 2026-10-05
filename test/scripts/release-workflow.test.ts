// Guarda da distribuição só Linux (ADR-0023): a matriz de build, o manifesto da release e o
// release.yml não podem voltar a produzir binários darwin nem publicar no Homebrew.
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

describe("distribuição só Linux", () => {
  it("a matriz de build gera só linux-x64 e linux-arm64, em runner Ubuntu", () => {
    const out = run(
      ["node", join(ROOT, "scripts", "ci-build-matrix.mjs"), "--github-actions"],
      ROOT,
    );
    const { include } = JSON.parse(out) as {
      include: { os: string; target: string; artifact: string }[];
    };
    expect(include.map((t) => t.artifact).sort()).toEqual(["hx-linux-arm64", "hx-linux-x64"]);
    for (const t of include) expect(t.os).toStartWith("ubuntu");
  });

  it("o manifesto lista só binários linux e não gera o arquivo de checksums do Homebrew", () => {
    const work = mkdtempSync(join(tmpdir(), "hx-manifest-linux-"));
    try {
      const build = join(work, "dist", "build");
      mkdirSync(build, { recursive: true });
      for (const b of ["hx-linux-x64", "hx-linux-arm64", "hx-darwin-arm64"]) {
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
      ]);
      expect(manifest.binaries.every((b) => b.platform === "linux")).toBe(true);
      expect(readdirSync(rel).filter((f) => f.includes("homebrew"))).toEqual([]);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it("o release.yml não publica no Homebrew nem anuncia binários macOS; npm e download ficam", () => {
    const release = Bun.YAML.parse(read(".github/workflows/release.yml")) as {
      jobs: Record<string, unknown>;
    };
    expect(Object.keys(release.jobs).sort()).toEqual(["build", "create-release", "publish-npm"]);
    const text = read(".github/workflows/release.yml");
    expect(text).not.toMatch(/homebrew|brew |darwin/i);
    expect(text).toContain("hx-linux-x64");
    expect(existsSync(join(ROOT, "formula"))).toBe(false);
  });
});
