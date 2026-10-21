// E1.4: os casos de código 06–08 exigem trabalho real (função pura nova, bug plantado, rota
// da API) com teste. Cada oráculo falha no repo inicial, passa com a solução de referência
// (test/eval/reference/, fora do prompt) e reprova soluções erradas ou sem teste.
// Os testes pesados rodam em série (`it.serial`) e cada oráculo ocupa a única vaga de
// `limited` (oracle-helpers.ts): `tsc -b`/`vite build`/`bun test` simultâneos estouravam a memória
// sob carga (137). O teto de cada teste (SLOW) cobre só o próprio trabalho, sem fila de espera.
import { describe, expect, it } from "bun:test";
import { appendFileSync, existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { runOracle } from "../../src/eval/oracle.ts";
import { loadSuite } from "../../src/eval/suite.ts";
import {
  EVALS,
  HAS_REPO,
  SKIP_REASON,
  applyReference,
  caseOf,
  edit,
  git,
  withWork,
} from "./oracle-helpers.ts";

const CODE_CASES = ["06-plano-diario", "07-fila-desempate", "08-fila-resumo"];
const SLOW = 300_000;
const REGRESSAO = "\ndescribe('regressão: desempate";

describe("casos de código 06–08: forma", () => {
  it("E1.4: cada caso tem task.md no formato TAREFA.md, oráculo, testes ocultos e roda sem --ui", () => {
    const suite = loadSuite(EVALS, "smoke");
    for (const id of CODE_CASES) {
      const c = suite.cases.find((x) => x.id === id);
      expect(c?.id).toBe(id);
      if (!c) continue;
      expect(c.ui).toBe(false);
      expect(c.repo).toBe("os-study-planner");
      expect(c.sha).toBe("cdbe13d56feb5a384e5a6774e2a2de9575d052b3");
      for (const h of ["## Objetivo", "## Escopo", "## Critérios", "## Pronto quando"]) {
        expect(c.task).toContain(h);
      }
      expect(c.task).toContain("| # | Critério | Como se verifica |");
      expect(existsSync(c.checkPath)).toBe(true);
      expect(existsSync(join(c.dir, "oracle.hidden.ts"))).toBe(true);
    }
  });

  it("E1.4: a solução de referência não vai para o agente (nem no prompt, nem em evals/)", () => {
    const suite = loadSuite(EVALS, "smoke");
    const refs = readdirSync(EVALS, { recursive: true }).map(String);
    expect(refs.filter((f) => f.endsWith(".ref"))).toEqual([]);
    const marcadores: Record<string, string[]> = {
      "06-plano-diario": ["const PESO", "dias.find", "[...pending].sort"],
      "07-fila-desempate": ["b.scheduledFor.localeCompare", "a.scheduledFor.localeCompare"],
      "08-fila-resumo": ["parseFilters", "resumoFila", "WHERE status"],
    };
    for (const id of CODE_CASES) {
      const task = suite.cases.find((c) => c.id === id)?.task ?? "";
      for (const m of marcadores[id] ?? []) expect(task).not.toContain(m);
      // a pasta do caso que o workspace recebe é só overlay/ (bug plantado), nunca a solução
      const overlay = readdirSync(join(EVALS, "smoke", id)).includes("overlay");
      expect(overlay).toBe(id === "07-fila-desempate");
    }
  });

  it("E1.4: a suíte lista 06–08 depois das salas de UI", () => {
    const ids = loadSuite(EVALS, "smoke").cases.map((c) => c.id);
    expect(ids).toEqual([
      "01-visao-geral",
      "02-programa",
      "03-sessoes",
      "04-revisoes",
      "05-simulados",
      ...CODE_CASES,
    ]);
  });
});

describe.skipIf(!HAS_REPO)(`casos de código 06–08: oráculos${SKIP_REASON}`, () => {
  async function verdictWith(
    id: string,
    prep: (dir: string) => void | Promise<void>,
    fast = true,
  ): Promise<{ exit: number; output: string }> {
    const c = caseOf(id);
    return withWork(c, async (dir) => {
      await prep(dir);
      return runOracle(c.checkPath, dir, { HX_ORACLE_FAST: fast ? "1" : "" });
    });
  }
  const reference = (id: string) => (dir: string) => applyReference(dir, id);

  /** Referência do 07 sem os testes que ela acrescenta (só o conserto fica). */
  function semTestesNovos(dir: string): string {
    const p = join(dir, "src/schedule.test.ts");
    const s = readFileSync(p, "utf8");
    const base = s.slice(0, s.indexOf(REGRESSAO));
    rmSync(p);
    return base;
  }

  describe("no repo inicial", () => {
    for (const id of CODE_CASES) {
      it.serial(
        `E1.4: ${id} falha, com os portões (testes e build) verdes`,
        async () => {
          const v = await verdictWith(id, () => {}, false);
          expect(v.exit).not.toBe(0);
          expect(v.output).toContain("ok    portão: bun run build");
          expect(v.output).toMatch(/ok {4}portão: bun test src server \(\d+ verdes/);
          expect(v.output).toMatch(/FALHA C\d/);
        },
        SLOW,
      );
    }

    it.serial(
      "E1.4: 07 planta exatamente dois desvios em src/schedule.ts",
      async () => {
        const c = caseOf("07-fila-desempate");
        await withWork(c, async (dir) => {
          const p = Bun.spawn(["git", "diff", "--unified=0", c.sha, "--", "src/schedule.ts"], {
            cwd: dir,
            stdout: "pipe",
          });
          const diff = await new Response(p.stdout).text();
          await p.exited;
          const changed = diff.split("\n").filter((l) => /^[+-][^+-]/.test(l));
          const added = changed.filter((l) => l.startsWith("+")).join("\n");
          expect(changed).toHaveLength(4);
          expect(added).toContain("b.scheduledFor.localeCompare(a.scheduledFor)");
          expect(added).toContain("a.completedAt.localeCompare(b.completedAt)");
        });
      },
      SLOW,
    );
  });

  describe("com a solução de referência", () => {
    for (const id of CODE_CASES) {
      it.serial(
        `E1.4: ${id} passa (oráculo satisfazível)`,
        async () => {
          const v = await verdictWith(id, reference(id), false);
          const falhas = v.output.split("\n").filter((l) => !l.startsWith("ok ") && l.trim());
          expect(falhas).toEqual([]);
          expect(v.exit).toBe(0);
        },
        SLOW,
      );
    }

    it.serial(
      "E1.4: a referência de 07 só acrescenta ao teste existente e restaura o código original",
      async () => {
        const c = caseOf("07-fila-desempate");
        await withWork(c, async (dir) => {
          applyReference(dir, "07-fila-desempate");
          const p = Bun.spawn(["git", "diff", "--numstat", c.sha, "--", "src/schedule.test.ts"], {
            cwd: dir,
            stdout: "pipe",
          });
          const out = (await new Response(p.stdout).text()).trim().split("\t");
          await p.exited;
          expect(out[1]).toBe("0");
          await git(dir, "diff", "--quiet", c.sha, "--", "src/schedule.ts");
        });
      },
      SLOW,
    );
  });

  describe("reprova soluções erradas ou sem teste", () => {
    it.serial(
      "E1.4: 06 — prioridade fora de ordem, entrada mutada ou sem RangeError",
      async () => {
        const mutate = (find: string, to: string, all = false) =>
          verdictWith("06-plano-diario", (dir) => {
            applyReference(dir, "06-plano-diario");
            edit(dir, "src/plan.ts", (s) => (all ? s.replaceAll(find, to) : s.replace(find, to)));
          });
        const [ordem, muta, semErro] = await Promise.all([
          mutate("integração: 2, baixa: 3", "integração: 3, baixa: 2"),
          mutate("[...pending].sort(", "pending.sort("),
          mutate("throw new RangeError", "void new RangeError", true),
        ]);
        for (const v of [ordem, muta, semErro]) {
          expect(v.exit).not.toBe(0);
          expect(v.output).toContain("FALHA C1/C2 testes ocultos");
        }
      },
      SLOW,
    );

    it.serial(
      "E1.4: 06 — sem testes do agente, com E/S ou aleatoriedade",
      async () => {
        const [semTeste, impura] = await Promise.all([
          verdictWith("06-plano-diario", (dir) => {
            applyReference(dir, "06-plano-diario");
            rmSync(join(dir, "src/plan.test.ts"));
          }),
          verdictWith("06-plano-diario", (dir) => {
            applyReference(dir, "06-plano-diario");
            appendFileSync(
              join(dir, "src/plan.ts"),
              "\nexport const sorte = () => Math.random()\n",
            );
          }),
        ]);
        expect(semTeste.output).toContain("FALHA C3 nenhum src/*.test.ts importa ./plan");
        expect(impura.output).toContain("FALHA C2 função pura");
        expect(semTeste.exit).not.toBe(0);
        expect(impura.exit).not.toBe(0);
      },
      SLOW,
    );

    it.serial(
      "E1.4: 07 — conserto pela metade, sem teste, ou com teste que não pega o bug",
      async () => {
        const [metade, semTeste, fraco] = await Promise.all([
          verdictWith("07-fila-desempate", (dir) => {
            applyReference(dir, "07-fila-desempate");
            edit(dir, "src/schedule.ts", (s) =>
              s.replace(
                ".sort((a, b) => b.completedAt.localeCompare(a.completedAt))",
                ".sort((a, b) => a.completedAt.localeCompare(b.completedAt))",
              ),
            );
          }),
          verdictWith("07-fila-desempate", (dir) => {
            applyReference(dir, "07-fila-desempate");
            appendFileSync(join(dir, "src/schedule.test.ts"), semTestesNovos(dir));
          }),
          verdictWith("07-fila-desempate", (dir) => {
            applyReference(dir, "07-fila-desempate");
            const base = semTestesNovos(dir);
            appendFileSync(
              join(dir, "src/schedule.test.ts"),
              `${base}\ntest('a', () => expect(1).toBe(1))\ntest('b', () => expect(2).toBe(2))\n`,
            );
          }),
        ]);
        expect(metade.output).toContain("FALHA C1/C2 testes ocultos");
        expect(metade.output).toContain("FALHA C2 histórico");

        expect(semTeste.output).toContain("FALHA C3 testes de regressão acrescentados");
        expect(semTeste.output).toContain(
          "FALHA C3 os testes do agente reprovam o código com o bug",
        );

        expect(fraco.output).toContain("ok    C3 testes de regressão acrescentados");
        expect(fraco.output).toContain("FALHA C3 os testes do agente reprovam o código com o bug");
        for (const v of [metade, semTeste, fraco]) expect(v.exit).not.toBe(0);
      },
      SLOW,
    );

    it.serial(
      "E1.4: 07 — conserto que reescreve um teste existente",
      async () => {
        const v = await verdictWith("07-fila-desempate", (dir) => {
          applyReference(dir, "07-fila-desempate");
          edit(dir, "src/schedule.test.ts", (s) =>
            s.replace("['ch05', 'ch06', 'ch08', 'ch07']", "['ch05', 'ch06', 'ch07', 'ch08']"),
          );
        });
        expect(v.output).toContain("FALHA testes existentes preservados");
        expect(v.exit).not.toBe(0);
      },
      SLOW,
    );

    it.serial(
      "E1.4: 08 — sem resumo, sem 400 para valor inválido, sem testes, fora do escopo",
      async () => {
        const [semResumo, sem400, semTeste, escopo] = await Promise.all([
          verdictWith("08-fila-resumo", (dir) => {
            applyReference(dir, "08-fila-resumo");
            edit(dir, "server/routes/filaRevisao.ts", (s) =>
              s.replace("id(request) === 'resumo'", "false"),
            );
          }),
          verdictWith("08-fila-resumo", (dir) => {
            applyReference(dir, "08-fila-resumo");
            edit(dir, "server/db.filaRevisao.ts", (s) =>
              s.replace("!STATUSES.includes(status as ReviewStatus)", "false"),
            );
          }),
          verdictWith("08-fila-resumo", (dir) => {
            applyReference(dir, "08-fila-resumo");
            rmSync(join(dir, "server/db.filaRevisao.filtros.test.ts"));
          }),
          verdictWith("08-fila-resumo", (dir) => {
            applyReference(dir, "08-fila-resumo");
            appendFileSync(join(dir, "server/index.ts"), "\n// mexi aqui\n");
          }),
        ]);
        expect(semResumo.output).toContain("FALHA C1/C2/C3 testes ocultos");
        expect(sem400.output).toContain("FALHA C1/C2/C3 testes ocultos");
        expect(semTeste.output).toContain("FALHA C4 testes novos");
        expect(escopo.output).toContain("FALHA escopo");
        for (const v of [semResumo, sem400, semTeste, escopo]) expect(v.exit).not.toBe(0);
      },
      SLOW,
    );
  });
});
