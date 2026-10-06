// SPEC-0013 Q59: suíte observatorio — casos reais empacotados (árvore inicial, testes ocultos,
// referência). Não depende de checkout nenhum: roda na CI.
import { describe, expect, it } from "bun:test";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { evalCommand } from "../../src/cli-commands/eval.ts";
import { runOracle } from "../../src/eval/oracle.ts";
import { loadSuite } from "../../src/eval/suite.ts";
import type { EvalCase } from "../../src/eval/types.ts";
import { applyReferenceDir, gitWorkspaces } from "../../src/eval/workspace.ts";
import { EVALS, git } from "./oracle-helpers.ts";

const IDS = [
  "01-runs-reais",
  "02-api-de-runs",
  "03-payload-api",
  "04-evals-api",
  "05-agregados-alertas",
  "06-proxy",
];

function suite() {
  return loadSuite(EVALS, "observatorio");
}

function caseOf(id: string): EvalCase {
  const c = suite().cases.find((x) => x.id === id);
  if (!c) throw new Error(`caso ${id} não existe`);
  return c;
}

async function withPacked<T>(c: EvalCase, fn: (dir: string) => Promise<T>): Promise<T> {
  const ws = gitWorkspaces("", suite().overlayDir);
  const dir = await ws.prepare(c);
  try {
    return await fn(dir);
  } finally {
    await ws.dispose(dir);
  }
}

async function out(cwd: string, ...args: string[]): Promise<string> {
  const p = Bun.spawn(args, { cwd, stdout: "pipe", stderr: "pipe" });
  const [text] = await Promise.all([new Response(p.stdout).text(), p.exited]);
  return text.trim();
}

describe("suíte observatorio: forma", () => {
  it("6 casos empacotados, não-UI, com tarefa TAREFA.md, origem, oráculo oculto e referência", () => {
    const s = suite();
    expect(s.ui).toBe(false);
    expect(s.cases.map((c) => c.id)).toEqual(IDS);
    for (const c of s.cases) {
      expect(c.ui).toBe(false);
      expect(c.repoDir).toBe(join(c.dir, "repo"));
      expect(c.referenceDir).toBe(join(c.dir, "reference"));
      for (const h of ["## Objetivo", "## Escopo", "## Critérios", "## Pronto quando"]) {
        expect(c.task).toContain(h);
      }
      expect(c.task).toContain("| # | Critério | Como se verifica |");
      // origem: pai do commit da tarefa e o commit de referência no observatório
      expect(readFileSync(join(c.dir, "origin"), "utf8")).toMatch(
        /^observatorio@[0-9a-f]{40}\nreferência: [0-9a-f]{40}\n$/,
      );
      expect(existsSync(join(c.dir, "oracle"))).toBe(true);
      // nada de segredo nem da config do hx do projeto real na árvore inicial
      for (const f of [".env", "config.toml", "tui"])
        expect(existsSync(join(c.repoDir as string, f))).toBe(false);
    }
  });
});

describe("suíte observatorio: sala empacotada", () => {
  it("árvore inicial vira o commit raiz (com as fixtures sob .ai/runs), sobreposição no 2º e deps instaladas", async () => {
    await withPacked(caseOf("01-runs-reais"), async (dir) => {
      const roots = (await out(dir, "git", "rev-list", "--max-parents=0", "HEAD")).split("\n");
      expect(roots).toHaveLength(1);
      expect(await out(dir, "git", "rev-list", "--count", "HEAD")).toBe("2");
      const tracked = await out(dir, "git", "ls-tree", "-r", "--name-only", roots[0] ?? "");
      expect(tracked).toContain(
        "test/fixtures/runs-reais/.ai/runs/20261004T230900-ad4f55/events.jsonl",
      );
      expect(tracked).not.toContain("config.toml");
      expect(existsSync(join(dir, "config.toml"))).toBe(true);
      expect(existsSync(join(dir, "node_modules", "typescript"))).toBe(true);
      expect(await out(dir, "git", "status", "--porcelain")).toBe("");
    });
  }, 60_000);
});

describe("suíte observatorio: oráculos", () => {
  it("Q11.2 + Q59: `hx eval observatorio --check-oracles` — cada oráculo falha no início e passa na referência", async () => {
    const lines: string[] = [];
    const code = await evalCommand(["observatorio", "--check-oracles"], {
      evalsDir: EVALS,
      log: (l) => lines.push(l),
    });
    const text = lines.join("\n");
    expect(code).toBe(0);
    for (const id of IDS) {
      expect(text).toMatch(new RegExp(`${id}  inicial exit=[1-9]\\d*  referência exit=0`));
      // falha pelos testes ocultos, não só por faltar teste do agente
      expect(text).toMatch(/inicial: FALHA C1[^\n]*testes ocultos/);
    }
    expect(text).toContain("ok: todos os oráculos passam com a solução de referência");
  }, 420_000);

  it("Q61: teste vermelho do agente reprova o portão mesmo com a contagem de verdes acima do mínimo", async () => {
    const c = caseOf("04-evals-api");
    await withPacked(c, async (dir) => {
      applyReferenceDir(c, dir);
      writeFileSync(
        join(dir, "test/vermelho.test.ts"),
        'import { expect, test } from "bun:test";\ntest("vermelho", () => expect(1).toBe(2));\n',
      );
      const v = await runOracle(c.checkPath, dir);
      expect(v.exit).not.toBe(0);
      expect(v.output).toMatch(/FALHA portão: bun test \(exit [1-9]/);
    });
  }, 120_000);

  it("reprova solução parcial: referência do 03 sem o RunSummary agêntico (src/sources/runs.ts da árvore inicial)", async () => {
    const c = caseOf("03-payload-api");
    await withPacked(c, async (dir) => {
      applyReferenceDir(c, dir);
      cpSync(join(c.repoDir as string, "src/sources/runs.ts"), join(dir, "src/sources/runs.ts"));
      const v = await runOracle(c.checkPath, dir);
      expect(v.exit).not.toBe(0);
      expect(v.output).toContain("FALHA C1–C5, C9 testes ocultos");
    });
  }, 60_000);

  it("reprova quem edita a fixture real em vez de corrigir o leitor (01)", async () => {
    const c = caseOf("01-runs-reais");
    await withPacked(c, async (dir) => {
      applyReferenceDir(c, dir);
      const f = "test/fixtures/runs-reais/.ai/runs/20261004T230900-ad4f55/NOTES.md";
      cpSync(join(dir, "package.json"), join(dir, f));
      const v = await runOracle(c.checkPath, dir);
      expect(v.exit).not.toBe(0);
      expect(v.output).toContain("FALHA escopo: fixtures reais intactas");
      await git(dir, "checkout", "--", f);
    });
  }, 60_000);
});
