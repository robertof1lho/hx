// Nome curto do run (src/observability/run-name.ts): derivação determinística, leitura do disco e
// paridade com a cópia do observatório.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as obs from "../../observatorio/src/sources/run-name.ts";
import {
  RUN_NAME_MAX,
  UNTITLED_RUN,
  clipRunName,
  deriveRunName,
  readNameOverride,
  resolveRunName,
} from "../../src/observability/run-name.ts";

// Tarefas no formato das reais (finance-plan, hx, `--issue`), cada uma com o nome esperado.
const CASES: { task: string; name: string; source: string }[] = [
  {
    task: "Implement the task in .ai/tasks/t73-testes-visuais.md (read it in full first, and ADR-0013). Split: worker 1 the seed (scripts/semear-demo.ts + test/semear-demo.test.ts); worker 2 the geometry helpers",
    name: "t73 testes visuais",
    source: "task-file",
  },
  {
    task: "Implement the task in .ai/tasks/t60-patrimonio-sem-scroll.md (read it in full first, including the addendum).",
    name: "t60 patrimonio sem scroll",
    source: "task-file",
  },
  {
    task: "Leia `docs/tarefas/F4-evals.md` e implemente.",
    name: "F4 evals",
    source: "task-file",
  },
  {
    task: '## Goal\nResolve GitHub issue #42: Login fails when the password has a space\n\n## Context\n- Source: GitHub issue #42.\n\n<github_issue number="42">\nTitle: Login fails when the password has a space\n\nbody\n</github_issue>\n\n## Scope\n- x',
    name: "Login fails when the password has a space",
    source: "issue",
  },
  {
    task: "# T56: labels for Valor and Aporte in each position of 'Atualizar mês'\n\n## Goal\nIn the 'Atualizar mês' modal, the second line of each position block shows small labels.\n\n## Context\n- T55 made each position a two-line block",
    name: "T56: labels for Valor and Aporte in each",
    source: "text",
  },
  {
    task: "## Goal\nGive every hx run a short human-readable **name** (like Claude Code titles its sessions), stored with the run. When done: checks green.\n\n## Context\n- Read `AGENTS.md`.",
    name: "Give every hx run a short human-readable name",
    source: "goal",
  },
  {
    task: "## Objetivo\nO observatório mostra o custo por fase.\n\n## Escopo\n- só a API",
    name: "O observatório mostra o custo por fase",
    source: "goal",
  },
  {
    task: "corrige o bug do parser de TOML que quebra com chave entre aspas",
    name: "corrige o bug do parser de TOML que quebra",
    source: "text",
  },
  {
    task: "\n\n  - fix the flaky test in `test/kernel/loop.test.ts`  \nmore detail here",
    name: "fix the flaky test in test/kernel/loop.test.ts",
    source: "text",
  },
  { task: "", name: UNTITLED_RUN, source: "text" },
  { task: "## Goal\n\n## Context\n", name: UNTITLED_RUN, source: "text" },
];

test("deriva o nome de tarefas variadas: arquivo de tarefa, issue, título, Goal e texto", () => {
  for (const c of CASES) {
    expect({ task: c.task.slice(0, 40), ...deriveRunName(c.task) }).toEqual({
      task: c.task.slice(0, 40),
      name: c.name,
      source: c.source as never,
    });
  }
});

test("todo nome é uma linha só, com no máximo RUN_NAME_MAX caracteres", () => {
  const long = `${"palavra ".repeat(40)}\nsegunda linha`;
  for (const task of [...CASES.map((c) => c.task), long, "x".repeat(300)]) {
    const { name } = deriveRunName(task);
    expect(name).not.toContain("\n");
    expect([...name].length).toBeLessThanOrEqual(RUN_NAME_MAX);
    expect(name.length).toBeGreaterThan(0);
  }
  expect(clipRunName("x".repeat(300))).toBe("x".repeat(RUN_NAME_MAX));
  // sem reticências e sem palavra solta no fim: o nome faz sentido sozinho
  expect(clipRunName("Limite mensal na categoria de gastos fixos da família toda", 40)).toBe(
    "Limite mensal na categoria de gastos",
  );
  expect(clipRunName("Search the docs for the", 18)).toBe("Search the docs");
  expect(clipRunName("Título curto.")).toBe("Título curto");
});

test("a cópia do observatório deriva igual (paridade)", () => {
  for (const c of CASES) expect(obs.deriveRunName(c.task)).toEqual(deriveRunName(c.task));
  expect(obs.RUN_NAME_MAX).toBe(RUN_NAME_MAX);
});

test("resolveRunName: último run_named > report > derivado da tarefa (run antigo)", () => {
  const start = { kind: "run_start", task: "Implement the task in .ai/tasks/t9-x.md" };
  expect(resolveRunName([start], null)).toEqual({
    name: "t9 x",
    source: "task-file",
    derived: true,
  });
  expect(resolveRunName([start], { name: "do report", nameSource: "llm" })).toEqual({
    name: "do report",
    source: "llm",
    derived: false,
  });
  const events = [
    start,
    { kind: "run_named", name: "t9 x", source: "task-file" },
    { kind: "run_named", name: "manual", source: "manual" },
  ];
  expect(resolveRunName(events, { name: "do report", nameSource: "llm" })).toEqual({
    name: "manual",
    source: "manual",
    derived: false,
  });
});

test("name.json é o nome manual; ausente ou ilegível não vale", () => {
  const dir = mkdtempSync(join(tmpdir(), "hx-rn-"));
  expect(readNameOverride(dir)).toBeNull();
  writeFileSync(join(dir, "name.json"), "{");
  expect(readNameOverride(dir)).toBeNull();
  writeFileSync(join(dir, "name.json"), JSON.stringify({ name: "meu run" }));
  expect(readNameOverride(dir)).toEqual({ name: "meu run", source: "manual" });
});
