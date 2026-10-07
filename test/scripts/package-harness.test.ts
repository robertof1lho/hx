// Pacote do harness (`hx-harness-<tag>.tar.gz`) e sua entrada na release.
// P1: estrutura que o init espera; P2: instala via installHarness + checksum;
// P3: generate-release-manifest.mjs lista o pacote no CHECKSUMS e no manifest.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checksumFor, installHarness } from "../../src/cli-commands/releases.ts";

const ROOT = join(import.meta.dir, "..", "..");
const TAG = "v9.8.7";
const NAME = `hx-harness-${TAG}.tar.gz`;

function run(argv: string[], cwd: string): string {
  const p = Bun.spawnSync(argv, { cwd, stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`${argv.join(" ")} falhou: ${p.stderr.toString()}`);
  return p.stdout.toString();
}

function sha256(data: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(data).digest("hex");
}

/** Lista recursiva de arquivos relativos a `dir`, ordenada. */
function walk(dir: string, prefix = ""): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walk(join(dir, e.name), rel));
    else out.push(rel);
  }
  return out.sort();
}

describe("package-harness", () => {
  let out: string;
  let tarball: string;

  beforeAll(() => {
    out = mkdtempSync(join(tmpdir(), "hx-pkg-"));
    run(["bun", "scripts/package-harness.mjs", TAG, "--out", out], ROOT);
    tarball = join(out, NAME);
  });

  afterAll(() => rmSync(out, { recursive: true, force: true }));

  it("P1: tarball traz lib/skills ← .ai/skills, lib/agents ← .ai/agents e VERSION, sem política", () => {
    const entries = run(["tar", "-tvzf", tarball], ROOT).split("\n").filter(Boolean);
    const files = entries
      .filter((l) => l.startsWith("-"))
      .map((l) => l.split(/\s+/).pop() ?? "")
      .map((p) => p.replace(/^\.\//, ""));
    const expected = [
      "VERSION",
      ...walk(join(ROOT, ".ai", "agents")).map((f) => `lib/agents/${f}`),
      ...walk(join(ROOT, ".ai", "skills")).map((f) => `lib/skills/${f}`),
    ].sort();
    expect([...files].sort()).toEqual(expected);
    // Ordem estável: o arquivo já sai ordenado.
    expect(files).toEqual([...files].sort());
    expect(files).not.toContain("config.toml");
    expect(files).not.toContain("workers.toml");
  });

  it("P1: .sha256 traz só o nome do arquivo e confere; geração é determinística", () => {
    const data = new Uint8Array(readFileSync(tarball));
    expect(readFileSync(`${tarball}.sha256`, "utf-8")).toBe(`${sha256(data)}  ${NAME}\n`);
    const again = mkdtempSync(join(tmpdir(), "hx-pkg2-"));
    try {
      run(["bun", "scripts/package-harness.mjs", TAG, "--out", again], ROOT);
      expect(sha256(new Uint8Array(readFileSync(join(again, NAME))))).toBe(sha256(data));
    } finally {
      rmSync(again, { recursive: true, force: true });
    }
  });

  it("P2: installHarness instala o pacote real com checksum conferido", async () => {
    const data = new Uint8Array(readFileSync(tarball));
    const sums = `${sha256(data)}  ${NAME}\n`;
    let base = "";
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req: Request): Response {
        const { pathname } = new URL(req.url);
        if (pathname === `/repos/robertof1lho/hx-releases/releases/tags/${TAG}`) {
          return Response.json({
            tag_name: TAG,
            assets: [
              { name: NAME, browser_download_url: `${base}/${NAME}` },
              { name: "CHECKSUMS-9.8.7.txt", browser_download_url: `${base}/CHECKSUMS-9.8.7.txt` },
            ],
          });
        }
        if (pathname === `/download/${NAME}`) return new Response(data);
        if (pathname === "/download/CHECKSUMS-9.8.7.txt") return new Response(sums);
        return new Response("not found", { status: 404 });
      },
    });
    base = `http://127.0.0.1:${server.port}/download`;
    const prev = process.env.HX_RELEASES_API;
    process.env.HX_RELEASES_API = `http://127.0.0.1:${server.port}`;
    const dir = mkdtempSync(join(tmpdir(), "hx-pkg-inst-"));
    try {
      const hx = join(dir, ".hx");
      mkdirSync(hx);
      writeFileSync(join(hx, "config.toml"), "# do projeto\n");
      await installHarness(hx, TAG);
      expect(walk(join(hx, "lib", "skills"))).toEqual(walk(join(ROOT, ".ai", "skills")));
      expect(walk(join(hx, "lib", "agents"))).toEqual(walk(join(ROOT, ".ai", "agents")));
      expect(readFileSync(join(hx, "lib", "skills", "tdd", "SKILL.md"), "utf-8")).toBe(
        readFileSync(join(ROOT, ".ai", "skills", "tdd", "SKILL.md"), "utf-8"),
      );
      expect(readFileSync(join(hx, "VERSION"), "utf-8").trim()).toBe(TAG);
      expect(readFileSync(join(hx, "config.toml"), "utf-8")).toBe("# do projeto\n");
    } finally {
      server.stop(true);
      // biome-ignore lint/performance/noDelete: remover a env var, não vazá-la como "undefined"
      if (prev === undefined) delete process.env.HX_RELEASES_API;
      else process.env.HX_RELEASES_API = prev;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("P3: generate-release-manifest.mjs lista o pacote no CHECKSUMS e no manifest", () => {
    const work = mkdtempSync(join(tmpdir(), "hx-manifest-"));
    try {
      mkdirSync(join(work, "dist", "build"), { recursive: true });
      copyFileSync(tarball, join(work, "dist", "build", NAME));
      writeFileSync(join(work, "dist", "build", "hx-linux-x64"), "binário falso\n");
      run(["node", join(ROOT, "scripts", "generate-release-manifest.mjs"), "9.8.7"], work);
      const rel = join(work, "dist", "release");
      const checksums = readFileSync(join(rel, "CHECKSUMS-9.8.7.txt"), "utf-8");
      const hash = sha256(new Uint8Array(readFileSync(tarball)));
      expect(checksumFor(checksums, NAME)).toBe(hash);
      expect(checksumFor(checksums, "hx-linux-x64")).not.toBeNull();
      const manifest = JSON.parse(readFileSync(join(rel, "manifest-9.8.7.json"), "utf-8")) as {
        harness?: { name: string; sha256: string; url: string };
      };
      expect(manifest.harness?.name).toBe(NAME);
      expect(manifest.harness?.sha256).toBe(hash);
      expect(manifest.harness?.url).toEndWith(`/releases/download/${TAG}/${NAME}`);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
