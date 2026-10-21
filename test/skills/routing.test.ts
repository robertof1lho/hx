// P2 (C1): tabela de roteamento de skills por código (ADR-0033, rota T).
import { expect, test } from "bun:test";
import { ciTask } from "../../src/github/fix-ci.ts";
import { gateFailureFeedback } from "../../src/orchestrator/handoff.ts";
import type { Skill } from "../../src/skills/loader.ts";
import {
  TASK_ROUTES,
  inlineNamedSkills,
  namedSkills,
  routeSkills,
  routedSkillsText,
} from "../../src/skills/routing.ts";

const names = (task: string) => routeSkills({ task }).map((r) => r.skill);

test("rename/move/retype em muitos arquivos → refatoracao-ampla", () => {
  for (const task of [
    "Rename `loadConfig` to `readConfig` across the codebase",
    "rename the Budget type everywhere it is used",
    "Move src/kernel/x.ts to src/core/x.ts and update all callers",
    "Renomeie a função foo para bar em todos os arquivos",
    "mude o tipo de `RunGate.cmd` para string[] em todo o projeto",
    "Change the signature of runGates and fix every call site",
  ]) {
    expect(names(task)).toEqual(["refatoracao-ampla"]);
  }
});

test("tarefa comum ou ambígua → nenhuma skill", () => {
  for (const task of [
    "Add a --json flag to hx runs",
    "corrigir o bug do parser de toml",
    "rename the button label on the settings screen",
    "update all dependencies",
    "move fast: implement the cache across sessions",
    "",
  ]) {
    expect(names(task)).toEqual([]);
  }
  expect(routedSkillsText("Add a flag")).toBe("");
});

test("texto da rota no formato das outras (skill_open + como seguir)", () => {
  const text = routedSkillsText("rename foo to bar across all files");
  expect(text).toContain('Before editing, call skill_open("refatoracao-ampla") and follow it:');
  expect(namedSkills(text)).toEqual(["refatoracao-ampla"]);
  expect(TASK_ROUTES.map((r) => r.skill)).toEqual(["refatoracao-ampla"]);
});

test("rotas existentes inalteradas: ci-vermelho no fix-ci, diagnostico-de-bugs na 2ª falha", () => {
  const task = ciTask("feat", { databaseId: 1, headSha: "abc" } as never, "boom");
  expect(namedSkills(task)).toEqual(["ci-vermelho"]);
  const data: Record<string, unknown> = {};
  const report = { feedback: () => "Gate 'testes' failed", firstFailure: { name: "testes" } };
  expect(namedSkills(gateFailureFeedback(data, report))).toEqual([]);
  expect(namedSkills(gateFailureFeedback(data, report))).toEqual(["diagnostico-de-bugs"]);
});

test("namedSkills ignora citação no meio de código (diff, saída de portão)", () => {
  expect(namedSkills("+  const s = 'call skill_open(\"tdd\") now';")).toEqual([]);
});

test("inlineNamedSkills: corpo das skills nomeadas, sem eager nem desconhecida", () => {
  const skills: Record<string, Skill> = {
    "refatoracao-ampla": {
      name: "refatoracao-ampla",
      description: "d",
      path: "p",
      body: "CORPO-R",
    },
    tdd: { name: "tdd", description: "d", path: "p", body: "CORPO-T" },
  };
  const text = [
    '- Before editing, call skill_open("refatoracao-ampla") and follow it: x.',
    '- Before editing, call skill_open("tdd") and follow it: y.',
    '- Before editing, call skill_open("nao-existe") and follow it: z.',
  ].join("\n");
  const out = inlineNamedSkills(text, skills, ["tdd"]);
  expect(out).toContain('<skill name="refatoracao-ampla">\nCORPO-R\n</skill>');
  expect(out).not.toContain("CORPO-T");
  expect(out).not.toContain("nao-existe");
  expect(inlineNamedSkills("nada aqui", skills)).toBe("");
});
