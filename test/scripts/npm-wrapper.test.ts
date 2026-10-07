// R5 (SPEC-0014 D9): o wrapper npm repassa os argumentos ao binário sem shell, propaga o código
// de saída e escolhe o binário pela plataforma. Roda o `npm-wrapper/bin/hx.js` de verdade contra
// um binário falso (script sh) — por isso só fora do Windows.
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
// @ts-ignore - módulo JS do wrapper, sem tipos
import { binaryName, candidates } from "../../npm-wrapper/bin/hx.js";

const ROOT = join(import.meta.dir, "..", "..");
const WRAPPER = join(ROOT, "npm-wrapper", "bin", "hx.js");
const NODE = Bun.which("node") ?? process.execPath; // o wrapper roda em Node; Bun também serve
const POSIX = process.platform !== "win32";

// Imprime cada argumento numa linha e sai com o código pedido em $FAKE_EXIT.
const FAKE = '#!/bin/sh\nfor a in "$@"; do printf "[%s]\\n" "$a"; done\nexit "${FAKE_EXIT:-0}"\n';

describe("npm-wrapper/bin/hx.js", () => {
  let dir: string;
  let pkgBin: string;
  const plat = binaryName() as string | null;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "hx-npmw-"));
    pkgBin = join(dir, "pkg", "bin");
    mkdirSync(pkgBin, { recursive: true });
    copyFileSync(WRAPPER, join(pkgBin, "hx.js"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const fakeAt = (d: string) => {
    mkdirSync(d, { recursive: true });
    const p = join(d, plat as string);
    writeFileSync(p, FAKE);
    chmodSync(p, 0o755);
    return p;
  };
  const runWrapper = (args: string[], env: Record<string, string> = {}) =>
    Bun.spawnSync([NODE, join(pkgBin, "hx.js"), ...args], {
      cwd: dir,
      env: { PATH: process.env.PATH ?? "", ...env },
      stdout: "pipe",
      stderr: "pipe",
    });

  it("escolhe o binário por plataforma (Linux x64/arm64, Windows x64)", () => {
    expect(binaryName("linux", "x64")).toBe("hx-linux-x64");
    expect(binaryName("linux", "arm64")).toBe("hx-linux-arm64");
    expect(binaryName("win32", "x64")).toBe("hx-windows-x64.exe");
    expect(binaryName("darwin", "arm64")).toBeNull();
    expect(binaryName("win32", "arm64")).toBeNull();
  });

  it("procura HX_BINARY, depois bin/ do pacote, depois o PATH — nunca `hx` (seria ele mesmo)", () => {
    const list = candidates(
      "hx-linux-x64",
      { HX_BINARY: "/x/hx", PATH: ["/a", "/b"].join(delimiter) },
      "/pkg/bin",
    );
    expect(list).toEqual([
      "/x/hx",
      join("/pkg/bin", "hx-linux-x64"),
      join("/a", "hx-linux-x64"),
      join("/b", "hx-linux-x64"),
    ]);
  });

  it.skipIf(!POSIX)('R5: `run "a b; touch x"` chega como UM argumento e não cria x', () => {
    fakeAt(pkgBin);
    const p = runWrapper(["run", "a b; touch x"]);
    expect(p.stderr.toString()).toBe("");
    expect(p.stdout.toString()).toBe("[run]\n[a b; touch x]\n");
    expect(p.exitCode).toBe(0);
    expect(existsSync(join(dir, "x"))).toBe(false);
  });

  it.skipIf(!POSIX)("R5: argumentos com aspas, $ e vazio passam intactos", () => {
    fakeAt(pkgBin);
    const p = runWrapper(["it's", '"q"', "$HOME", ""]);
    expect(p.stdout.toString()).toBe(`[it's]\n["q"]\n[$HOME]\n[]\n`);
  });

  it.skipIf(!POSIX)("R5: propaga o código de saída do binário", () => {
    fakeAt(pkgBin);
    expect(runWrapper(["version"], { FAKE_EXIT: "7" }).exitCode).toBe(7);
  });

  it.skipIf(!POSIX)("acha o binário no PATH quando não está em bin/ do pacote", () => {
    const onPath = join(dir, "path-bin");
    fakeAt(onPath);
    const p = runWrapper(["version"], { PATH: `${onPath}${delimiter}${process.env.PATH ?? ""}` });
    expect(p.exitCode).toBe(0);
    expect(p.stdout.toString()).toBe("[version]\n");
  });

  it.skipIf(!POSIX)("sem binário: sai 1 dizendo onde procurou", () => {
    const p = runWrapper(["version"], { PATH: "/nonexistent" });
    expect(p.exitCode).toBe(1);
    expect(p.stderr.toString()).toContain("não encontrado");
    expect(p.stderr.toString()).toContain(plat as string);
  });
});
