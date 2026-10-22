// No Windows, um processo de console criado sem CREATE_NO_WINDOW abre uma janela (o relato: janelas
// do Git Bash piscando e roubando o foco a cada `run_command`, gate, git e worker). `windowsHide: true`
// liga a flag; no Linux/macOS é no-op. Esta guarda varre `src/` e exige a opção em toda chamada que
// sobe processo filho: `Bun.spawn`/`Bun.spawnSync` e as funções importadas de `node:child_process`.
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..", "..");
const SRC = join(ROOT, "src");

/** Chamadas que não têm como levar a opção: `arquivo:linha` → motivo. Vazia hoje. */
const ALLOWLIST: Record<string, string> = {};

const CHILD_PROCESS_FNS = new Set([
  "spawn",
  "spawnSync",
  "exec",
  "execSync",
  "execFile",
  "execFileSync",
  "fork",
]);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...sourceFiles(p));
    else if (/\.(ts|tsx)$/.test(e.name) && !e.name.endsWith(".d.ts")) out.push(p);
  }
  return out;
}

/** Nomes locais das funções de spawn importadas de `child_process` (respeita `as`). */
function childProcessNames(source: string): string[] {
  const names: string[] = [];
  const re = /import\s*\{([^}]*)\}\s*from\s*["'](?:node:)?child_process["']/g;
  for (const m of source.matchAll(re)) {
    for (const part of (m[1] ?? "").split(",")) {
      const [orig, alias] = part.trim().split(/\s+as\s+/);
      if (orig && CHILD_PROCESS_FNS.has(orig)) names.push(alias ?? orig);
    }
  }
  return names;
}

/** Texto do `(` em `open` até o `)` que o fecha, pulando strings e templates. */
function argsText(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    const c = source[i];
    if (c === '"' || c === "'" || c === "`") {
      for (i++; i < source.length && source[i] !== c; i++) if (source[i] === "\\") i++;
      continue;
    }
    if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return source.slice(open, i + 1);
  }
  return source.slice(open);
}

function lineOf(source: string, index: number): number {
  return source.slice(0, index).split("\n").length;
}

/** Violações de um arquivo: `arquivo:linha` de cada chamada sem `windowsHide`. */
function windowsHideViolations(rel: string, source: string): string[] {
  const names = childProcessNames(source).map((n) => n.replace(/\$/g, "\\$"));
  const callee = [
    String.raw`\bBun\.spawn(?:Sync)?`,
    ...names.map((n) => String.raw`(?<![.\w])${n}`),
  ];
  const re = new RegExp(String.raw`(?:${callee.join("|")})\s*\(`, "g");
  const out: string[] = [];
  for (const m of source.matchAll(re)) {
    const idx = m.index ?? 0;
    const lineStart = source.lastIndexOf("\n", idx) + 1;
    const prefix = source.slice(lineStart, idx).trim();
    if (prefix.startsWith("//") || prefix.startsWith("*")) continue;
    const where = `${rel}:${lineOf(source, idx)}`;
    if (where in ALLOWLIST) continue;
    if (!argsText(source, idx + m[0].length - 1).includes("windowsHide")) out.push(where);
  }
  return out;
}

describe("windowsHide em toda chamada que sobe processo filho", () => {
  test("nenhuma chamada em src/ deixa de passar windowsHide", () => {
    const violations = sourceFiles(SRC).flatMap((f) =>
      windowsHideViolations(relative(ROOT, f), readFileSync(f, "utf-8")),
    );
    expect(violations).toEqual([]);
  });

  test("a varredura acusa a chamada sem a opção e aceita a que tem", () => {
    const src = [
      'import { spawnSync as run } from "node:child_process";',
      'Bun.spawn(["git", "status"], { cwd: "." });',
      'Bun.spawnSync(["git"], { stdout: "pipe", windowsHide: true });',
      'run("git", ["log"], { stdio: "pipe" });',
      "// Bun.spawn(argv) em comentário não conta",
    ].join("\n");
    expect(windowsHideViolations("x.ts", src)).toEqual(["x.ts:2", "x.ts:4"]);
  });
});
