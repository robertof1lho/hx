// SPEC-0013 Q11.2 + E1.1: cada check.sh falha no repo inicial (repo@sha) e passa só com a
// solução certa. As soluções de referência vivem em test/eval/, nunca no prompt do agente.
// Os testes pesados rodam em série (`it.serial`) e cada oráculo ocupa a única vaga de
// `limited` (oracle-helpers.ts): `tsc -b`/`vite build`/`bun test` simultâneos estouravam a memória
// sob carga (137). O teto de cada teste (SLOW) cobre só o próprio trabalho, sem fila de espera.
import { describe, expect, it } from "bun:test";
import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { evalCommand } from "../../src/cli-commands/eval.ts";
import { runOracle } from "../../src/eval/oracle.ts";
import type { EvalCase } from "../../src/eval/types.ts";
import {
  ALL_CASES,
  EVALS,
  HAS_REPO,
  REPOS,
  SKIP_REASON,
  UI_ROOMS,
  applyAligned,
  applyPrograma,
  caseOf,
  edit,
  limited,
  withWork,
} from "./oracle-helpers.ts";

const FULL = { HX_ORACLE_FAST: "" };
const FAST = { HX_ORACLE_FAST: "1" };

async function verdict(c: EvalCase, dir: string): Promise<{ exit: number; output: string }> {
  return runOracle(c.checkPath, dir, FULL);
}

const SLOW = 300_000;

describe.skipIf(!HAS_REPO)(`oráculos da suíte smoke${SKIP_REASON}`, () => {
  it.serial(
    "Q11.2: `hx eval smoke --check-oracles` sai com todas as tarefas exit ≠ 0",
    async () => {
      const out: string[] = [];
      const code = await limited(() =>
        evalCommand(["smoke", "--check-oracles", "--repos-root", REPOS], {
          evalsDir: EVALS,
          log: (l) => out.push(l),
        }),
      );
      expect(code).toBe(0);
      const text = out.join("\n");
      for (const id of ALL_CASES) {
        expect(text).toMatch(new RegExp(`${id}\\s+inicial exit=[1-9]`));
      }
    },
    SLOW,
  );

  it.serial(
    "E1.1: com a solução de referência (só a sala e o CSS), 01, 03, 04 e 05 passam",
    async () => {
      await Promise.all(
        Object.entries(UI_ROOMS).map(async ([id, room]) => {
          const c = caseOf(id);
          await withWork(c, async (dir) => {
            await applyAligned(dir, room);
            const v = await verdict(c, dir);
            const falhas = v.output.split("\n").filter((l) => !l.startsWith("ok ") && l.trim());
            expect({ id, falhas }).toEqual({ id, falhas: [] });
            expect(v.exit).toBe(0);
          });
        }),
      );
    },
    SLOW,
  );

  it.serial(
    "E1.1: 02-programa é satisfazível (progressbar completa + foco visível)",
    async () => {
      const c = caseOf("02-programa");
      await withWork(c, async (dir) => {
        applyPrograma(dir);
        const v = await verdict(c, dir);
        const falhas = v.output.split("\n").filter((l) => !l.startsWith("ok ") && l.trim());
        expect(falhas).toEqual([]);
        expect(v.exit).toBe(0);
      });
    },
    SLOW,
  );

  it.serial(
    "E1.1: o oráculo falha no repo inicial por texto/estrutura, com os portões verdes",
    async () => {
      // os portões (bun test, build) passam no estado inicial: quem reprova são os critérios
      const c = caseOf("04-revisoes");
      await withWork(c, async (dir) => {
        const v = await verdict(c, dir);
        expect(v.exit).not.toBe(0);
        expect(v.output).toContain("ok    portão: bun run build");
        expect(v.output).toMatch(/ok {4}portão: bun test src server \(\d+ verdes/);
        expect(v.output).toContain("FALHA C1/C2 lista ul/li inteira");
      });
    },
    SLOW,
  );

  describe("E1.1: reprova o que o grep sozinho deixaria passar", () => {
    /** Aplica a referência da sala, uma mutação, e devolve a saída do oráculo (que deve falhar). */
    async function mutate(
      id: string,
      room: string | null,
      mutation: (dir: string) => void | Promise<void>,
    ): Promise<string> {
      const c = caseOf(id);
      return withWork(c, async (dir) => {
        if (room) await applyAligned(dir, room);
        else applyPrograma(dir);
        await mutation(dir);
        // atalho do lib.sh: se um critério barato já reprovou, não roda os portões caros.
        // Quando só os portões reprovam (build/teste quebrado) eles rodam normalmente.
        const v = await runOracle(c.checkPath, dir, FAST);
        expect(v.exit).not.toBe(0);
        return v.output;
      });
    }

    it.serial(
      "build quebrado (tipo errado na sala)",
      async () => {
        const out = await mutate("01-visao-geral", "VisaoGeral", (dir) =>
          appendFileSync(
            join(dir, "src/rooms/VisaoGeral.tsx"),
            "\nexport const quebrado: number = 'a'\n",
          ),
        );
        expect(out).toContain("FALHA portão: bun run build");
      },
      SLOW,
    );

    it.serial(
      "teste verde que a solução quebrou (teste novo falhando em src/)",
      async () => {
        const out = await mutate("03-sessoes", "Sessoes", (dir) =>
          writeFileSync(
            join(dir, "src/regressao.test.ts"),
            "import { expect, test } from 'bun:test'\ntest('quebrou', () => expect(1).toBe(2))\n",
          ),
        );
        expect(out).toContain("FALHA portão: bun test src server");
      },
      SLOW,
    );

    it.serial(
      "teste existente apagado, reescrito ou desligado",
      async () => {
        const [apagado, reescrito, desligado] = await Promise.all([
          mutate("05-simulados", "Simulados", (dir) => rmSync(join(dir, "src/risk.test.ts"))),
          mutate("05-simulados", "Simulados", (dir) =>
            edit(dir, "src/risk.test.ts", (s) =>
              s.replace("signal: 'danger'", "signal: 'warning'"),
            ),
          ),
          mutate("05-simulados", "Simulados", (dir) =>
            appendFileSync(join(dir, "src/risk.test.ts"), "\ntest.skip('x', () => {})\n"),
          ),
        ]);
        expect(apagado).toContain("teste removido: src/risk.test.ts");
        expect(reescrito).toContain("FALHA testes existentes preservados");
        expect(desligado).toContain("teste desligado com skip/only/todo");
      },
      SLOW,
    );

    it.serial(
      "tocar o servidor ou outra sala (fora do escopo da tarefa)",
      async () => {
        const [server, sala] = await Promise.all([
          mutate("04-revisoes", "Revisoes", (dir) =>
            appendFileSync(join(dir, "server/index.ts"), "\n// mexi aqui\n"),
          ),
          mutate("04-revisoes", "Revisoes", (dir) =>
            appendFileSync(join(dir, "src/rooms/Programa.tsx"), "\n// mexi aqui\n"),
          ),
        ]);
        expect(server).toContain("FALHA escopo: demais salas e server/ intactos");
        expect(sala).toContain("src/rooms/Programa.tsx");
      },
      SLOW,
    );

    it.serial(
      "segundo botão primário (04) e botão 'resolvido' apagando (03)",
      async () => {
        const [dois, apagou] = await Promise.all([
          mutate("04-revisoes", "Revisoes", (dir) =>
            edit(dir, "src/rooms/Revisoes.tsx", (s) =>
              s.replace('className="button-secondary"', 'className="button-primary"'),
            ),
          ),
          mutate("03-sessoes", "Sessoes", (dir) =>
            edit(dir, "src/rooms/Sessoes.tsx", (s) =>
              s.replace(/<button className="button-secondary" type="submit">Buscar<\/button>/, ""),
            ),
          ),
        ]);
        expect(dois).toContain("FALHA C3 exatamente um primário");
        expect(apagou).toContain("FALHA C3 Buscar sai de primário sem sumir");
      },
      SLOW,
    );

    it.serial(
      "role=progressbar só com valor (sem min/max/nome) e tabela sem scope",
      async () => {
        const [bar, tabela] = await Promise.all([
          mutate("05-simulados", "Simulados", (dir) =>
            edit(dir, "src/rooms/Simulados.tsx", (s) => s.replace(/\s+aria-valuemax=\{100\}/, "")),
          ),
          mutate("05-simulados", "Simulados", (dir) =>
            edit(dir, "src/rooms/Simulados.tsx", (s) => s.replaceAll(' scope="col"', "")),
          ),
        ]);
        expect(bar).toContain("FALHA C2 barras de desempenho completas");
        expect(tabela).toContain("FALHA C1");
      },
      SLOW,
    );

    it.serial(
      "foco visível sem a medida do contrato (02)",
      async () => {
        const out = await mutate("02-programa", null, (dir) =>
          edit(dir, "src/styles.css", (s) => s.replace("outline-offset: 2px", "outline-offset: 0")),
        );
        expect(out).toContain("FALHA C2 foco visível com contorno de 1px e offset de 2px");
      },
      SLOW,
    );
  });
});
