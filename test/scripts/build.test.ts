// P1/W1 (SPEC-0014 D2, ADR-0027): o build gera um executável compilado por alvo, cada um com o
// seu `--target=bun-<os>-<arch>`. Compilar de verdade leva minutos e baixa runtimes: isso fica
// para a CI (ci.yml, jobs binary-linux e windows); aqui se guarda o contrato do script.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
// @ts-ignore - script JS de build, sem tipos
import { TARGETS } from "../../scripts/build.mjs";

const ROOT = join(import.meta.dir, "..", "..");

describe("scripts/build.mjs", () => {
  it("publica linux-x64, linux-arm64 e windows-x64, cada um do seu próprio alvo do Bun", () => {
    expect(TARGETS).toEqual({
      "linux-x64": { bunTarget: "bun-linux-x64", artifact: "hx-linux-x64" },
      "linux-arm64": { bunTarget: "bun-linux-arm64", artifact: "hx-linux-arm64" },
      "windows-x64": { bunTarget: "bun-windows-x64", artifact: "hx-windows-x64.exe" },
    });
  });

  it("compila (Bun.build com compile), mantém o stub do devtools e embute o piso", () => {
    const src = readFileSync(join(ROOT, "scripts", "build.mjs"), "utf-8");
    expect(src).toContain("compile: { target: bunTarget");
    expect(src).toContain('src", "tui", "devtools-stub.ts');
    expect(src).toContain("_builtin-assets.ts");
    // o bundle com shebang (que exigia Bun na máquina) deixou de ser o artefato
    expect(src).not.toContain("#!/usr/bin/env bun\\n${content}");
  });

  it("os arquivos gerados pelo build ficam fora do git", () => {
    const ignore = readFileSync(join(ROOT, ".gitignore"), "utf-8").split("\n");
    for (const p of ["dist/", "src/_build-info.ts", "src/_builtin-assets.ts"]) {
      expect(ignore).toContain(p);
    }
  });
});
