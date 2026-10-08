// Fronteiras de camada do AGENTS.md: `kernel/` e `tools/` não importam de `orchestrator/` (as
// dependências apontam para dentro). Até 2026-10-08 nada conferia isso; só a regra escrita
// (achado do julgamento da skill modulos-profundos).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..", "..");
const SRC = join(ROOT, "src");

/** Camada interna → camadas de que ela não pode depender. */
const FORBIDDEN: Record<string, string[]> = {
  kernel: ["orchestrator"],
  tools: ["orchestrator"],
};

/** Especificadores relativos de `import … from`, `export … from`, `import(…)` e `require(…)`. */
function relativeSpecifiers(source: string): string[] {
  const out: string[] = [];
  const patterns = [
    /\b(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const re of patterns) {
    for (const m of source.matchAll(re)) {
      const spec = m[1];
      if (spec?.startsWith(".")) out.push(spec);
    }
  }
  return out;
}

/** Violações de um arquivo: `<arquivo> → <alvo>` para cada import que entra numa camada proibida. */
function boundaryViolations(file: string, source: string): string[] {
  const layer = relative(SRC, file).split("/")[0] ?? "";
  const banned = FORBIDDEN[layer];
  if (!banned) return [];
  const out: string[] = [];
  for (const spec of relativeSpecifiers(source)) {
    const target = relative(SRC, resolve(dirname(file), spec));
    const targetLayer = target.split("/")[0] ?? "";
    if (banned.includes(targetLayer)) out.push(`${relative(ROOT, file)} → src/${target}`);
  }
  return out;
}

describe("fronteiras de camada (AGENTS.md)", () => {
  test("kernel/ e tools/ não importam de orchestrator/", () => {
    const glob = new Bun.Glob("{kernel,tools}/**/*.{ts,tsx}");
    const violations: string[] = [];
    for (const rel of glob.scanSync({ cwd: SRC })) {
      const file = join(SRC, rel);
      violations.push(...boundaryViolations(file, readFileSync(file, "utf8")));
    }
    expect(violations).toEqual([]);
  });

  test("o verificador acusa import estático, dinâmico, export e require para orchestrator/", () => {
    const file = join(SRC, "kernel", "loop.ts");
    const source = [
      'import { Orchestrator } from "../orchestrator/machine.ts";',
      'export type { X } from "../orchestrator/types.ts";',
      'const m = await import("../orchestrator/review.ts");',
      'const r = require("../orchestrator/handoff.ts");',
      'import { ok } from "./budget.ts";',
      'import { readFileSync } from "node:fs";',
    ].join("\n");
    expect(boundaryViolations(file, source)).toEqual([
      "src/kernel/loop.ts → src/orchestrator/machine.ts",
      "src/kernel/loop.ts → src/orchestrator/types.ts",
      "src/kernel/loop.ts → src/orchestrator/review.ts",
      "src/kernel/loop.ts → src/orchestrator/handoff.ts",
    ]);
  });

  test("camadas sem regra (orchestrator/, cli) podem importar de qualquer lugar", () => {
    const file = join(SRC, "orchestrator", "machine.ts");
    expect(boundaryViolations(file, 'import { x } from "../kernel/loop.ts";')).toEqual([]);
  });
});
