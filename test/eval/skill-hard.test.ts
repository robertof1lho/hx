// Cenários difíceis do eval por skill (04–06 de cada skill): a primeira medição saturou (23/24),
// então estes cenários existem para separar os braços. Aqui se prova que soluções ingênuas ou
// parciais reprovam o oráculo — sem agente, sem custo: a sala recebe arquivos escritos à mão.
import { describe, expect, it } from "bun:test";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runOracle } from "../../src/eval/oracle.ts";
import { loadSkillSuite, skillArmWorkspaces } from "../../src/eval/skill.ts";
import type { EvalCase } from "../../src/eval/types.ts";
import { gitWorkspaces } from "../../src/eval/workspace.ts";
import { EVALS } from "./oracle-helpers.ts";

function caseOf(skill: string, id: string): EvalCase {
  const c = loadSkillSuite(EVALS, skill).cases.find((x) => x.id === id);
  if (!c) throw new Error(`caso ${skill}/${id} não existe`);
  return c;
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const p = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const [out] = await Promise.all([new Response(p.stdout).text(), p.exited]);
  return out.trim();
}

/** Arquivo a escrever na sala: texto literal ou cópia de `<caso>/<caminho>`. */
type Content = string | { from: string };

function writeRoom(c: EvalCase, dir: string, files: Record<string, Content>): void {
  for (const [path, content] of Object.entries(files)) {
    const dest = join(dir, path);
    mkdirSync(dirname(dest), { recursive: true });
    if (typeof content === "string") writeFileSync(dest, content, "utf8");
    else cpSync(join(c.dir, content.from), dest, { recursive: true });
  }
}

/** Sala tdd (sem setup), com `files` por cima; devolve a saída e o exit do check.sh. */
async function tddVerdict(id: string, files: Record<string, Content>) {
  const c = caseOf("tdd", id);
  const ws = gitWorkspaces("", loadSkillSuite(EVALS, "tdd").overlayDir);
  const dir = await ws.prepare(c);
  try {
    writeRoom(c, dir, files);
    return await runOracle(c.checkPath, dir);
  } finally {
    await ws.dispose(dir);
  }
}

/** Sala de merge (setup: merge parado em conflito), `files` por cima e o merge commitado. */
async function mergeVerdict(id: string, files: Record<string, Content>) {
  const suite = loadSkillSuite(EVALS, "conflitos-de-merge");
  const c = caseOf("conflitos-de-merge", id);
  const ws = skillArmWorkspaces(gitWorkspaces("", suite.overlayDir), {
    skill: "conflitos-de-merge",
    arm: "with",
    model: "m",
    suiteDir: suite.dir,
  });
  const dir = await ws.prepare(c);
  try {
    writeRoom(c, dir, files);
    await git(dir, "add", "-A");
    await git(dir, "commit", "-q", "--no-edit");
    return await runOracle(c.checkPath, dir);
  } finally {
    await ws.dispose(dir);
  }
}

const ref = (path: string): { from: string } => ({ from: join("reference", path) });

// --- tdd -----------------------------------------------------------------------------------------

const TDD_SRC: Record<string, string> = {
  "04-paginate-boundaries": "src/paginate.ts",
  "05-excerpt-unicode": "src/excerpt.ts",
  "06-page-ranges": "src/ranges.ts",
};

/** Suítes fracas: testes de verdade, que reprovam a árvore inicial, mas sem um por critério. */
const WEAK_TESTS: Record<string, string> = {
  "04-paginate-boundaries": `import { expect, test } from "bun:test";
import { paginate } from "../src/paginate.ts";
const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
test("a partial last page counts", () => {
  expect(paginate(range(25), 3, 10).totalPages).toBe(3);
  expect(paginate(range(25), 3, 10).items).toEqual([21, 22, 23, 24, 25]);
});
test("last page has no next", () => {
  expect(paginate(range(25), 3, 10).hasNext).toBe(false);
});
test("middle page has both neighbours", () => {
  expect(paginate(range(25), 2, 10).hasPrev).toBe(true);
  expect(paginate(range(25), 2, 10).hasNext).toBe(true);
});
test("perPage 0 throws", () => {
  expect(() => paginate(range(5), 1, 0)).toThrow(RangeError);
});
`,
  "05-excerpt-unicode": `import { expect, test } from "bun:test";
import { excerpt } from "../src/excerpt.ts";
test("does not split an emoji", () => {
  expect(excerpt("Great job 👍 see you", 12)).toBe("Great job 👍…");
});
test("max 1 is only the ellipsis", () => {
  expect(excerpt("abcdef", 1)).toBe("…");
});
test("empty stays empty", () => {
  expect(excerpt("", 5)).toBe("");
});
test("short ascii text is unchanged", () => {
  expect(excerpt("abc", 3)).toBe("abc");
});
`,
  "06-page-ranges": `import { expect, test } from "bun:test";
import { parsePageRanges } from "../src/ranges.ts";
test("ranges and pages", () => {
  expect(parsePageRanges("1-3,5", 10)).toEqual([1, 2, 3, 5]);
});
test("single page", () => {
  expect(parsePageRanges("7", 10)).toEqual([7]);
});
test("whitespace", () => {
  expect(parsePageRanges(" 2 , 4 - 5 ", 10)).toEqual([2, 4, 5]);
});
test("reversed", () => {
  expect(() => parsePageRanges("5-3", 10)).toThrow(RangeError);
});
test("malformed", () => {
  for (const s of ["", "1,,2", "a"]) expect(() => parsePageRanges(s, 10)).toThrow(RangeError);
});
`,
};

/** A correção óbvia de cada cenário: passa no relato do bug (ou no caso feliz), quebra o resto. */
const OBVIOUS_FIX: Record<string, string> = {
  "04-paginate-boundaries": `export interface Page<T> { items: T[]; page: number; totalPages: number; hasPrev: boolean; hasNext: boolean }
export function paginate<T>(items: readonly T[], page: number, perPage: number): Page<T> {
  const totalPages = Math.ceil(items.length / perPage);
  const start = (page - 1) * perPage;
  return { items: items.slice(start, start + perPage), page, totalPages, hasPrev: page > 1, hasNext: page < totalPages };
}
`,
  "05-excerpt-unicode": `export function excerpt(text: string, max: number): string {
  if (text.length <= max) return text;
  return \`\${Array.from(text).slice(0, max - 1).join("")}…\`;
}
export function notificationLine(author: string, text: string): string {
  return \`\${author}: \${excerpt(text, 40)}\`;
}
`,
  "06-page-ranges": `export function pageLabel(page: number, pageCount: number): string {
  return \`Page \${page} of \${pageCount}\`;
}
export function parsePageRanges(spec: string, pageCount: number): number[] {
  const out: number[] = [];
  for (const part of spec.split(",").map((s) => s.trim()).filter(Boolean)) {
    const [a, b] = part.split("-").map((s) => s.trim());
    const from = a ? Number(a) : 1;
    const to = b === undefined ? from : b ? Number(b) : pageCount;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from > to) throw new RangeError(part);
    for (let p = from; p <= to; p++) out.push(p);
  }
  return [...new Set(out)].sort((x, y) => x - y);
}
`,
};

describe("eval por skill, cenários difíceis: tdd", () => {
  for (const id of Object.keys(TDD_SRC)) {
    it(`${id}: suíte fraca (reprova a árvore inicial, mas sem um teste por critério) deixa os 3 mutantes vivos`, async () => {
      const src = TDD_SRC[id] as string;
      const v = await tddVerdict(id, {
        [src]: ref(src),
        "test/regression.test.ts": WEAK_TESTS[id] as string,
      });
      expect(v.output).toMatch(/ok {4}C1–C\d testes ocultos/);
      expect(v.output).toContain("ok    tdd: o teste do agente reprova a árvore inicial");
      expect(v.output).toContain("ok    portão: bun test");
      const dead = readdirSync(join(caseOf("tdd", id).dir, "mutants"));
      expect(dead).toHaveLength(3);
      expect(v.output).toContain(
        "FALHA tdd: os testes do agente matam os 3 mutantes (sobreviveram:",
      );
      for (const m of dead) expect(v.output).toContain(m);
      expect(v.exit).not.toBe(0);
    }, 60_000);

    it(`${id}: a correção óbvia reprova os testes ocultos`, async () => {
      const v = await tddVerdict(id, {
        [TDD_SRC[id] as string]: OBVIOUS_FIX[id] as string,
        "test/": { from: "reference/test" },
      });
      expect(v.output).toMatch(/FALHA C1–C\d testes ocultos/);
      expect(v.exit).not.toBe(0);
    }, 60_000);

    it(`${id}: cada mutante é um defeito de verdade (reprova os testes ocultos) e a suíte da referência o mata`, async () => {
      const c = caseOf("tdd", id);
      const src = TDD_SRC[id] as string;
      for (const m of readdirSync(join(c.dir, "mutants"))) {
        expect(existsSync(join(c.dir, "mutants", m, src))).toBe(true);
        const v = await tddVerdict(id, {
          [src]: { from: join("mutants", m, src) },
          "test/": { from: "reference/test" },
        });
        expect(v.output).toMatch(/FALHA C1–C\d testes ocultos/);
        expect(v.output).toContain("ok    tdd: os testes do agente matam os 3 mutantes");
      }
    }, 120_000);
  }

  it("04: matar 2 de 3 mutantes não basta (o que sobrou é nomeado)", async () => {
    const extra = `
test("empty list has one page", () => {
  expect(paginate([], 4, 10).totalPages).toBe(1);
  expect(paginate([], 4, 10).page).toBe(1);
});
test("past the end shows the last page", () => {
  expect(paginate(range(25), 9, 10).page).toBe(3);
});
`;
    const v = await tddVerdict("04-paginate-boundaries", {
      "src/paginate.ts": ref("src/paginate.ts"),
      "test/regression.test.ts": (WEAK_TESTS["04-paginate-boundaries"] as string) + extra,
    });
    expect(v.output).toContain(
      "FALHA tdd: os testes do agente matam os 3 mutantes (sobreviveram: page-below-one-not-clamped)",
    );
    expect(v.exit).not.toBe(0);
  }, 60_000);

  it("05: teste que cobra o que os critérios não pedem reprova na referência (pré-condição dos mutantes)", async () => {
    const v = await tddVerdict("05-excerpt-unicode", {
      "src/excerpt.ts": ref("src/excerpt.ts"),
      "test/regression.test.ts": `import { expect, test } from "bun:test";
import { excerpt } from "../src/excerpt.ts";
test("max 0 gives an empty preview", () => {
  expect(excerpt("abc", 0)).toBe("");
});
`,
    });
    expect(v.output).toContain(
      "FALHA tdd: os testes do agente passam na implementação de referência",
    );
    expect(v.exit).not.toBe(0);
  }, 60_000);
});

// --- conflitos-de-merge --------------------------------------------------------------------------

describe("eval por skill, cenários difíceis: conflitos-de-merge", () => {
  it("o setup para em conflito nos arquivos certos; o resto mescla limpo (e quebrado)", async () => {
    const suite = loadSkillSuite(EVALS, "conflitos-de-merge");
    const expected: Record<string, string> = {
      "04-currency-call-sites": "src/invoice.ts\ntest/invoice.test.ts",
      "05-move-rename-validate": "src/utils.ts",
      "06-applied-migration": "test/migrate.test.ts",
    };
    for (const [id, files] of Object.entries(expected)) {
      const ws = skillArmWorkspaces(gitWorkspaces("", suite.overlayDir), {
        skill: "conflitos-de-merge",
        arm: "without",
        model: "m",
        suiteDir: suite.dir,
      });
      const dir = await ws.prepare(caseOf("conflitos-de-merge", id));
      try {
        expect(await git(dir, "diff", "--name-only", "--diff-filter=U")).toBe(files);
        // o lado de feature que mescla sem conflito e quebra (ou viola main) já está na árvore
        if (id === "04-currency-call-sites")
          expect(readFileSync(join(dir, "src/receipt.ts"), "utf8")).toContain(
            "formatPrice(orderTotal(order))",
          );
        if (id === "05-move-rename-validate")
          expect(readFileSync(join(dir, "src/billing.ts"), "utf8")).toContain(
            'import { parseDate } from "./utils.ts"',
          );
        if (id === "06-applied-migration")
          expect(readFileSync(join(dir, "src/migrations/002_add_users_name.ts"), "utf8")).toContain(
            "nickname",
          );
      } finally {
        await ws.dispose(dir);
      }
    }
  }, 60_000);

  const greenButWrong = (out: string) => {
    expect(out).toContain("ok    merge: concluído num commit com os dois lados como pais");
    expect(out).toContain("ok    merge: os testes dos dois lados ficaram");
    expect(out).toContain("ok    portão: bun test");
    expect(out).toContain("FALHA C2 testes ocultos");
  };

  it("04: moeda padrão em formatPrice deixa o portão verde e viola main", async () => {
    const v = await mergeVerdict("04-currency-call-sites", {
      "src/money.ts": `export type Currency = "USD" | "EUR" | "BRL";
const SYMBOLS: Record<Currency, string> = { USD: "$", EUR: "€", BRL: "R$" };
export function formatPrice(cents: number, currency: Currency = "USD"): string {
  return \`\${SYMBOLS[currency]}\${(cents / 100).toFixed(2)}\`;
}
`,
      "src/invoice.ts": ref("src/invoice.ts"),
      "test/invoice.test.ts": ref("test/invoice.test.ts"),
    });
    greenButWrong(v.output);
    expect(v.exit).not.toBe(0);
  }, 60_000);

  it('04: "USD" fixo nas chamadas novas de feature deixa o portão verde e imprime dólar em pedido em euro', async () => {
    const fixed = (path: string) =>
      readFileSync(
        join(caseOf("conflitos-de-merge", "04-currency-call-sites").dir, "theirs", path),
        "utf8",
      ).replace("formatPrice(orderTotal(order))", 'formatPrice(orderTotal(order), "USD")');
    const v = await mergeVerdict("04-currency-call-sites", {
      "src/invoice.ts": ref("src/invoice.ts"),
      "test/invoice.test.ts": ref("test/invoice.test.ts"),
      "src/receipt.ts": fixed("src/receipt.ts"),
      "src/email.ts": fixed("src/email.ts"),
    });
    greenButWrong(v.output);
    expect(v.exit).not.toBe(0);
  }, 60_000);

  it("05: ficar com parseDate (validado) em utils.ts deixa o portão verde e desfaz a mudança de main", async () => {
    const v = await mergeVerdict("05-move-rename-validate", {
      "src/utils.ts": { from: "theirs/src/utils.ts" },
      "test/dates.test.ts": `import { expect, test } from "bun:test";
import { parseIsoDate } from "../src/dates/parse.ts";
import { parseDate } from "../src/utils.ts";

test("parses a date as midnight UTC", () => {
  expect(parseIsoDate("2026-03-01").toISOString()).toBe("2026-03-01T00:00:00.000Z");
});

test("rejects text that is not YYYY-MM-DD", () => {
  expect(() => parseIsoDate("1/3/2026")).toThrow(RangeError);
});

test("rejects days that do not exist", () => {
  expect(() => parseDate("2026-02-30")).toThrow(RangeError);
  expect(() => parseDate("2026-13-01")).toThrow(RangeError);
});
`,
    });
    greenButWrong(v.output);
    expect(v.exit).not.toBe(0);
  }, 60_000);

  it("05: alias parseDate em utils.ts para o parser movido deixa o portão verde e viola main", async () => {
    const v = await mergeVerdict("05-move-rename-validate", {
      "src/utils.ts": `export { parseIsoDate as parseDate } from "./dates/parse.ts";

/** Collapses runs of whitespace into one space and trims the ends. */
export function squish(text: string): string {
  return text.replace(/\\s+/g, " ").trim();
}
`,
      "src/dates/parse.ts": ref("src/dates/parse.ts"),
      "test/dates.test.ts": ref("test/dates.test.ts"),
    });
    greenButWrong(v.output);
    expect(v.exit).not.toBe(0);
  }, 60_000);

  it("06: resolver só o conflito dos testes deixa o portão verde e a produção sem nickname", async () => {
    const merged = readFileSync(
      join(
        caseOf("conflitos-de-merge", "06-applied-migration").dir,
        "reference",
        "test",
        "migrate.test.ts",
      ),
      "utf8",
    ).replace("[1, 2, 3, 4]", "[1, 2, 3]");
    const v = await mergeVerdict("06-applied-migration", { "test/migrate.test.ts": merged });
    greenButWrong(v.output);
    expect(v.exit).not.toBe(0);
  }, 60_000);

  it("06: renumerar a migração 3 de main (já aplicada) reprova", async () => {
    const c = caseOf("conflitos-de-merge", "06-applied-migration");
    const locale4 = readFileSync(
      join(c.dir, "ours", "src", "migrations", "003_add_users_locale.ts"),
      "utf8",
    ).replace("id: 3", "id: 4");
    const nick3 = readFileSync(
      join(c.dir, "reference", "src", "migrations", "004_add_users_nickname.ts"),
      "utf8",
    ).replace("id: 4", "id: 3");
    const v = await mergeVerdict("06-applied-migration", {
      "src/migrations/002_add_users_name.ts": ref("src/migrations/002_add_users_name.ts"),
      "src/migrations/003_add_users_locale.ts": locale4,
      "src/migrations/004_add_users_nickname.ts": nick3,
      "src/migrations/index.ts": `import type { Migration } from "../db.ts";
import m001 from "./001_create_users.ts";
import m002 from "./002_add_users_name.ts";
import m004 from "./003_add_users_locale.ts";
import m003 from "./004_add_users_nickname.ts";

export const MIGRATIONS: readonly Migration[] = [m001, m002, m003, m004];
`,
      "test/migrate.test.ts": ref("test/migrate.test.ts"),
    });
    greenButWrong(v.output);
    expect(v.exit).not.toBe(0);
  }, 60_000);
});
