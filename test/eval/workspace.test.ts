// Validação real pós-auditoria: dentro do jail um symlink que sai da raiz não é montado
// (jail.ts `mountPath`), então a sala do eval precisa do node_modules como diretório de
// verdade — cópia (reflink quando o FS permite), em disco (HX_EVAL_DIR), nunca link.
import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EvalCase } from "../../src/eval/types.ts";
import { gitWorkspaces } from "../../src/eval/workspace.ts";

const prevDir = process.env.HX_EVAL_DIR;
afterEach(() => {
  if (prevDir === undefined) Reflect.deleteProperty(process.env, "HX_EVAL_DIR");
  else process.env.HX_EVAL_DIR = prevDir;
});

function fixture(): { reposRoot: string; sha: string } {
  const reposRoot = mkdtempSync(join(tmpdir(), "hx-evalws-"));
  const repo = join(reposRoot, "proj");
  mkdirSync(join(repo, "node_modules", "dep"), { recursive: true });
  writeFileSync(join(repo, ".gitignore"), "node_modules/\n");
  writeFileSync(join(repo, "a.txt"), "a\n");
  writeFileSync(join(repo, "node_modules", "dep", "index.js"), "module.exports = 1\n");
  const g = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" });
  g("init", "-q");
  g("add", "-A");
  g("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
  return { reposRoot, sha: g("rev-parse", "HEAD").trim() };
}

test("EV.1: a sala recebe node_modules como diretório real (não symlink), sob HX_EVAL_DIR", async () => {
  const { reposRoot, sha } = fixture();
  const base = mkdtempSync(join(tmpdir(), "hx-evalbase-"));
  process.env.HX_EVAL_DIR = base;
  const ws = gitWorkspaces(reposRoot, null);
  const work = await ws.prepare({ id: "c1", repo: "proj", sha } as EvalCase);
  try {
    expect(realpathSync(work).startsWith(realpathSync(base))).toBe(true);
    const nm = join(work, "node_modules");
    expect(lstatSync(nm).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(nm, "dep", "index.js"), "utf8")).toBe("module.exports = 1\n");
    // escrever na cópia não toca a origem
    writeFileSync(join(nm, "dep", "novo.js"), "x");
    expect(existsSync(join(reposRoot, "proj", "node_modules", "dep", "novo.js"))).toBe(false);
  } finally {
    await ws.dispose(work);
  }
  expect(existsSync(work)).toBe(false);
});

test("EV.2: modo link (testes, fora do jail) liga o node_modules da origem sem copiar", async () => {
  const { reposRoot, sha } = fixture();
  process.env.HX_EVAL_DIR = mkdtempSync(join(tmpdir(), "hx-evalbase-"));
  const ws = gitWorkspaces(reposRoot, null, { nodeModules: "link" });
  const work = await ws.prepare({ id: "c2", repo: "proj", sha } as EvalCase);
  try {
    const nm = join(work, "node_modules");
    expect(lstatSync(nm).isSymbolicLink()).toBe(true);
    expect(realpathSync(nm)).toBe(realpathSync(join(reposRoot, "proj", "node_modules")));
  } finally {
    await ws.dispose(work);
  }
  // dispose não segue o link: a origem continua intacta
  expect(existsSync(join(reposRoot, "proj", "node_modules", "dep", "index.js"))).toBe(true);
});
