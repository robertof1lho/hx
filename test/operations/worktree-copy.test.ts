// Trilha S3: cópia do node_modules do filho/sala por plataforma, com fallback em fs.cpSync
// e aviso de tamanho e tempo — nunca symlink para o pai, nunca sem node_modules por causa
// do comando de cópia.
import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CopyNotice,
  copyNodeModules,
  nodeModulesCopyCommands,
} from "../../src/operations/worktree.ts";

const dirs: string[] = [];
const savedPath = process.env.PATH;

afterEach(() => {
  process.env.PATH = savedPath;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function repoComDeps(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-nm-"));
  dirs.push(d);
  mkdirSync(join(d, "node_modules", "dep", "lib"), { recursive: true });
  writeFileSync(join(d, "node_modules", "dep", "index.js"), "module.exports = 1\n");
  writeFileSync(join(d, "node_modules", "dep", "lib", "a.js"), "x".repeat(1000));
  mkdirSync(join(d, "node_modules", ".bin"));
  symlinkSync("../dep/index.js", join(d, "node_modules", ".bin", "dep"));
  return d;
}

test("S3.1: argv de cópia por plataforma (linux reflink, darwin clonefile → cp -R, outras sem cp)", () => {
  expect(nodeModulesCopyCommands("linux", "/a/nm", "/b/nm")).toEqual([
    ["cp", "-a", "--reflink=auto", "/a/nm/.", "/b/nm"],
  ]);
  expect(nodeModulesCopyCommands("darwin", "/a/nm", "/b/nm")).toEqual([
    ["cp", "-cR", "/a/nm/.", "/b/nm"],
    ["cp", "-R", "/a/nm/.", "/b/nm"],
  ]);
  expect(nodeModulesCopyCommands("win32", "/a/nm", "/b/nm")).toEqual([]);
});

test("S3.1: sem cp no PATH a cópia cai em fs.cpSync — diretório real, symlinks internos preservados", async () => {
  const repo = repoComDeps();
  const semCp = mkdtempSync(join(tmpdir(), "hx-nopath-"));
  dirs.push(semCp);
  process.env.PATH = semCp;
  const dest = join(repo, "filho", "node_modules");
  mkdirSync(join(repo, "filho"));
  const notices: CopyNotice[] = [];
  await copyNodeModules(repo, dest, { onNotice: (n) => notices.push(n) });
  expect(lstatSync(dest).isDirectory()).toBe(true);
  expect(lstatSync(dest).isSymbolicLink()).toBe(false);
  expect(readFileSync(join(dest, "dep", "index.js"), "utf8")).toBe("module.exports = 1\n");
  expect(readlinkSync(join(dest, ".bin", "dep"))).toBe("../dep/index.js");
  // cópia, não link: escrever no filho não altera o pai
  writeFileSync(join(dest, "dep", "novo.js"), "1");
  expect(existsSync(join(repo, "node_modules", "dep", "novo.js"))).toBe(false);
  expect(notices[0]?.method).toBe("cpSync");
});

test("S3.1: plataforma sem comando de cópia (win32) também copia via fs.cpSync", async () => {
  const repo = repoComDeps();
  const dest = join(repo, "sala-nm");
  await copyNodeModules(repo, dest, { platform: "win32", onNotice: () => {} });
  expect(readFileSync(join(dest, "dep", "lib", "a.js"), "utf8")).toHaveLength(1000);
});

test("S3.2: o fallback registra aviso com tamanho copiado e tempo", async () => {
  const repo = repoComDeps();
  const semCp = mkdtempSync(join(tmpdir(), "hx-nopath-"));
  dirs.push(semCp);
  process.env.PATH = semCp;
  const notices: CopyNotice[] = [];
  await copyNodeModules(repo, join(repo, "dest"), { onNotice: (n) => notices.push(n) });
  expect(notices).toHaveLength(1);
  const n = notices[0];
  expect(n?.method).toBe("cpSync");
  // 1000 bytes de a.js + 19 de index.js (o symlink não conta como conteúdo)
  expect(n?.bytes).toBeGreaterThanOrEqual(1019);
  expect(typeof n?.ms).toBe("number");
  expect(n?.message).toContain("node_modules");
  expect(n?.message).toMatch(/KB|MB|GB|B\b/);
});

test("S3.2: cópia rápida pelo cp não emite aviso", async () => {
  const repo = repoComDeps();
  const notices: CopyNotice[] = [];
  await copyNodeModules(repo, join(repo, "dest"), { onNotice: (n) => notices.push(n) });
  expect(readFileSync(join(repo, "dest", "dep", "index.js"), "utf8")).toBe("module.exports = 1\n");
  expect(notices).toEqual([]);
});

test("S3.2: cópia pelo cp acima do limiar (FS sem reflink) também avisa tamanho e tempo", async () => {
  const repo = repoComDeps();
  const notices: CopyNotice[] = [];
  await copyNodeModules(repo, join(repo, "dest"), {
    slowMs: 0,
    onNotice: (n) => notices.push(n),
  });
  expect(notices).toHaveLength(1);
  expect(notices[0]?.method).toBe("cp");
  expect(notices[0]?.bytes).toBeGreaterThanOrEqual(1019);
  expect(notices[0]?.message).toContain("sem reflink");
});
