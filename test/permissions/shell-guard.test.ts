// Emenda ADR-0024 (2026-10-13, run finance-plan 0cf6b3): o piso de caminhos protegidos vale
// para o shell também — foto dos caminhos protegidos antes do comando, comparação depois e
// desfazer exato do que mudou.
import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { restoreProtected, snapshotProtected } from "../../src/permissions/shell-guard.ts";

function arvore(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-guard-"));
  mkdirSync(join(d, "docs", "adr"), { recursive: true });
  mkdirSync(join(d, ".hx", "lib", "agents"), { recursive: true });
  mkdirSync(join(d, ".ai", "runs", "r1"), { recursive: true });
  mkdirSync(join(d, "src"), { recursive: true });
  writeFileSync(join(d, "docs", "adr", "ADR-0001-a.md"), "# ADR-0001\nvelho\n");
  writeFileSync(join(d, ".hx", "config.toml"), "[models]\nmain = 'x'\n");
  writeFileSync(join(d, ".hx", "lib", "agents", "main.md"), "perfil\n");
  writeFileSync(join(d, ".ai", "runs", "r1", "events.jsonl"), "{}\n");
  writeFileSync(join(d, "src", "app.ts"), "export {};\n");
  return d;
}

test("foto só dos caminhos protegidos: nada de src/, .ai/runs/ ou .git/", () => {
  const d = arvore();
  mkdirSync(join(d, ".git"), { recursive: true });
  writeFileSync(join(d, ".git", "HEAD"), "ref: x\n");
  const snap = snapshotProtected(d);
  const paths = [...snap.entries.keys()].sort();
  expect(paths).toContain("docs/adr/ADR-0001-a.md");
  expect(paths).toContain(".hx/config.toml");
  expect(paths).toContain(".hx/lib/agents/main.md");
  expect(paths.some((p) => p.startsWith("src/"))).toBe(false);
  expect(paths.some((p) => p.startsWith(".ai/runs"))).toBe(false);
  expect(paths.some((p) => p.startsWith(".git"))).toBe(false);
});

test("sem mudança: nada a desfazer", () => {
  const d = arvore();
  const snap = snapshotProtected(d);
  writeFileSync(join(d, "src", "app.ts"), "mudou\n");
  expect(restoreProtected(d, snap)).toEqual([]);
  expect(readFileSync(join(d, "src", "app.ts"), "utf8")).toBe("mudou\n");
});

test("criado, modificado, apagado e renomeado voltam byte a byte", () => {
  const d = arvore();
  const adr = join(d, "docs", "adr", "ADR-0001-a.md");
  const antesCfg = readFileSync(join(d, ".hx", "config.toml"));
  const snap = snapshotProtected(d);
  writeFileSync(join(d, "docs", "adr", "ADR-0009-novo.md"), "novo\n");
  mkdirSync(join(d, "docs", "adr", "sub"), { recursive: true });
  writeFileSync(join(d, "docs", "adr", "sub", "x.md"), "x\n");
  writeFileSync(join(d, ".hx", "config.toml"), "[models]\nmain = 'hackeado'\n");
  rmSync(join(d, ".hx", "lib"), { recursive: true });
  writeFileSync(join(d, "docs", "adr", "ADR-0001-b.md"), readFileSync(adr));
  rmSync(adr);
  const undone = restoreProtected(d, snap);
  expect(undone.map((u) => u.path).sort()).toEqual([
    ".hx/config.toml",
    ".hx/lib/agents/main.md",
    "docs/adr/ADR-0001-a.md",
    "docs/adr/ADR-0001-b.md",
    "docs/adr/ADR-0009-novo.md",
    "docs/adr/sub/x.md",
  ]);
  expect(undone.find((u) => u.path === ".hx/config.toml")?.pattern).toBe(".hx/*.toml");
  expect(readFileSync(adr, "utf8")).toBe("# ADR-0001\nvelho\n");
  expect(readFileSync(join(d, ".hx", "config.toml")).equals(antesCfg)).toBe(true);
  expect(readFileSync(join(d, ".hx", "lib", "agents", "main.md"), "utf8")).toBe("perfil\n");
  expect(existsSync(join(d, "docs", "adr", "ADR-0009-novo.md"))).toBe(false);
  expect(existsSync(join(d, "docs", "adr", "ADR-0001-b.md"))).toBe(false);
  expect(existsSync(join(d, "docs", "adr", "sub"))).toBe(false);
  expect(restoreProtected(d, snap)).toEqual([]);
});

test("o diretório protegido inteiro apagado volta; o modo do arquivo também", () => {
  const d = arvore();
  const hook = join(d, ".ai", "hooks", "guard.ts");
  mkdirSync(join(d, ".ai", "hooks"), { recursive: true });
  writeFileSync(hook, "#!/bin/sh\n", { mode: 0o755 });
  const snap = snapshotProtected(d);
  rmSync(join(d, ".ai", "hooks"), { recursive: true });
  rmSync(join(d, "docs", "adr"), { recursive: true });
  const undone = restoreProtected(d, snap).map((u) => u.path);
  expect(undone).toContain(".ai/hooks/guard.ts");
  expect(undone).toContain("docs/adr/ADR-0001-a.md");
  expect(statSync(hook).mode & 0o777).toBe(0o755);
  expect(readFileSync(join(d, "docs", "adr", "ADR-0001-a.md"), "utf8")).toBe("# ADR-0001\nvelho\n");
});

test("caminho mantido (autorização path:) não é desfeito", () => {
  const d = arvore();
  const snap = snapshotProtected(d);
  writeFileSync(join(d, "docs", "adr", "ADR-0009-ok.md"), "ok\n");
  writeFileSync(join(d, "docs", "adr", "ADR-0010-nao.md"), "nao\n");
  const undone = restoreProtected(d, snap, (rel) => rel.startsWith("docs/adr/ADR-0009"));
  expect(undone.map((u) => u.path)).toEqual(["docs/adr/ADR-0010-nao.md"]);
  expect(existsSync(join(d, "docs", "adr", "ADR-0009-ok.md"))).toBe(true);
  expect(existsSync(join(d, "docs", "adr", "ADR-0010-nao.md"))).toBe(false);
});
