// RESEARCH-0004 (evals por skill): cada cenário roda com e sem a skill no catálogo e em dois
// modelos; o veredito é o check.sh. Aqui o agente é falso: nenhum run real, nenhum custo.
import { describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evalCommand } from "../../src/cli-commands/eval.ts";
import { loadConfig } from "../../src/config/index.ts";
import {
  DEFAULT_SKILL_MODELS,
  armConfigToml,
  checkSkillOracles,
  listSkillSuites,
  loadSkillSuite,
  runSkillEval,
  skillArmWorkspaces,
  skillCatalog,
  summarizeSkillEval,
} from "../../src/eval/skill.ts";
import type { AgentResult, AgentRunner, EvalCase } from "../../src/eval/types.ts";
import { applyReferenceDir, gitWorkspaces } from "../../src/eval/workspace.ts";
import { attempt } from "./fixtures.ts";
import { EVALS } from "./oracle-helpers.ts";

const SKILLS = join(EVALS, "skills");
const TDD_IDS = [
  "01-discount-boundary",
  "02-parse-duration",
  "03-slug-separators",
  "04-paginate-boundaries",
  "05-excerpt-unicode",
  "06-page-ranges",
];
const MERGE_IDS = [
  "01-both-add-options",
  "02-rename-vs-fix",
  "03-name-validation",
  "04-currency-call-sites",
  "05-move-rename-validate",
  "06-applied-migration",
];

const done = (over: Partial<AgentResult> = {}): AgentResult => ({
  outcome: "completed",
  failureClass: null,
  usdEquivalent: 0,
  tokens: 100,
  tokensCached: 0,
  inputTokens: 80,
  iterations: 3,
  tools: {},
  runId: null,
  ...over,
});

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

describe("eval por skill: forma da suíte", () => {
  it("duas skills, ≥ 3 cenários cada, tarefa em inglês no formato TAREFA, oráculo e referência", () => {
    expect(listSkillSuites(EVALS)).toEqual(["conflitos-de-merge", "tdd"]);
    for (const [skill, ids] of [
      ["tdd", TDD_IDS],
      ["conflitos-de-merge", MERGE_IDS],
    ] as const) {
      const s = loadSkillSuite(EVALS, skill);
      expect(s.name).toBe(`skills/${skill}`);
      expect(s.overlayDir).toBe(join(SKILLS, "overlay"));
      expect(s.cases.map((c) => c.id)).toEqual([...ids]);
      for (const c of s.cases) {
        expect(c.ui).toBe(false);
        expect(c.referenceDir).toBe(join(c.dir, "reference"));
        expect(existsSync(join(c.dir, "oracle"))).toBe(true);
        for (const h of ["## Goal", "## Context", "## Scope", "## Criteria", "## Done when"])
          expect(c.task).toContain(h);
        expect(c.task).toContain("| # | Criterion | How to verify |");
      }
    }
  });

  it("o braço grava o modelo em .hx/config.toml sem cadeia de fallback", () => {
    const toml = armConfigToml("claude-haiku-4-5-20251001");
    expect(toml).toContain('main = "claude-haiku-4-5-20251001"');
    expect(toml).toContain('"claude-haiku-4-5-20251001" = []');
    expect(DEFAULT_SKILL_MODELS).toEqual(["claude-haiku-4-5-20251001", "claude-sonnet-5"]);
  });
});

describe("eval por skill: braços (C3)", () => {
  it("o braço sem a skill a tira do catálogo que o hx carrega; o braço com a skill a mantém", async () => {
    const c = caseOf("tdd", "01-discount-boundary");
    const suite = loadSkillSuite(EVALS, "tdd");
    for (const arm of ["with", "without"] as const) {
      const ws = skillArmWorkspaces(gitWorkspaces("", suite.overlayDir), {
        skill: "tdd",
        arm,
        model: "claude-sonnet-5",
        suiteDir: suite.dir,
      });
      const dir = await ws.prepare(c);
      try {
        const env = ws.envFor(dir);
        // o catálogo real: loadConfig da sala + loadSkills dos skillsDirs, com o env do braço
        const names = await skillCatalog(dir, env);
        if (arm === "with") expect(names).toContain("tdd");
        else expect(names).not.toContain("tdd");
        // as outras skills do piso continuam nos dois braços
        expect(names).toContain("conflitos-de-merge");
        expect(names).toContain("diagnostico-de-bugs");
        // e o modelo do braço é o main da config efetiva da sala, commitado (diff do agente limpo)
        const prev = process.env.HX_VANILLA_DIR;
        process.env.HX_VANILLA_DIR = env.HX_VANILLA_DIR;
        try {
          expect((await loadConfig(dir)).models.main).toBe("claude-sonnet-5");
        } finally {
          process.env.HX_VANILLA_DIR = prev;
        }
        expect(await git(dir, "status", "--porcelain")).toBe("");
      } finally {
        await ws.dispose(dir);
      }
      expect(existsSync(dir)).toBe(false);
    }
  });

  it("o braço sem a skill falha fechado se ela continuar no catálogo (ex.: copiada para .ai/skills da sala)", async () => {
    const c = caseOf("tdd", "01-discount-boundary");
    const suite = loadSkillSuite(EVALS, "tdd");
    const base = gitWorkspaces("", suite.overlayDir);
    const leaky = {
      async prepare(x: EvalCase) {
        const dir = await base.prepare(x);
        const { cpSync } = await import("node:fs");
        cpSync(join(EVALS, "..", ".ai", "skills", "tdd"), join(dir, ".ai", "skills", "tdd"), {
          recursive: true,
        });
        return dir;
      },
      dispose: base.dispose,
    };
    const ws = skillArmWorkspaces(leaky, {
      skill: "tdd",
      arm: "without",
      model: "claude-sonnet-5",
      suiteDir: suite.dir,
    });
    await expect(ws.prepare(c)).rejects.toThrow(/tdd.*catálogo/);
  });

  it("skill inexistente no piso é recusada antes de qualquer run", async () => {
    const suite = loadSkillSuite(EVALS, "tdd");
    const ws = skillArmWorkspaces(gitWorkspaces("", suite.overlayDir), {
      skill: "nao-existe",
      arm: "with",
      model: "m",
      suiteDir: suite.dir,
    });
    await expect(ws.prepare(caseOf("tdd", "01-discount-boundary"))).rejects.toThrow(/nao-existe/);
  });
});

describe("eval por skill: execução com agente falso (C1)", () => {
  it("roda cada cenário nos dois braços e nos dois modelos; resumo com taxa por braço e delta", async () => {
    const suite = loadSkillSuite(EVALS, "tdd");
    suite.cases = suite.cases.filter((c) => c.id === "01-discount-boundary");
    const seen: { model: string; skill: boolean }[] = [];
    // agente falso: resolve o cenário (aplica a referência) só quando a skill está no catálogo
    const fake: AgentRunner = async (_task, dir, { env }) => {
      const names = await skillCatalog(dir, env ?? {});
      const prev = process.env.HX_VANILLA_DIR;
      process.env.HX_VANILLA_DIR = env?.HX_VANILLA_DIR;
      let model = "";
      try {
        model = (await loadConfig(dir)).models.main ?? "";
      } finally {
        process.env.HX_VANILLA_DIR = prev;
      }
      const has = names.includes("tdd");
      seen.push({ model, skill: has });
      const c = suite.cases[0] as EvalCase;
      if (has) applyReferenceDir(c, dir);
      return done({ tokens: has ? 200 : 100 });
    };
    const attempts = await runSkillEval({
      suite,
      skill: "tdd",
      models: ["cheap-m", "strong-m"],
      repeat: 1,
      runAgent: fake,
      workspaces: gitWorkspaces("", suite.overlayDir),
    });
    expect(attempts.map((a) => `${a.model}/${a.arm}/${a.pass}`)).toEqual([
      "cheap-m/with/true",
      "cheap-m/without/false",
      "strong-m/with/true",
      "strong-m/without/false",
    ]);
    expect(seen).toEqual([
      { model: "cheap-m", skill: true },
      { model: "cheap-m", skill: false },
      { model: "strong-m", skill: true },
      { model: "strong-m", skill: false },
    ]);
    for (const a of attempts) {
      expect(a.skill).toBe("tdd");
      expect(a.suite).toBe("skills/tdd");
    }
    const rows = summarizeSkillEval(attempts);
    expect(rows.map((r) => [r.model, r.with.passRate, r.without.passRate, r.delta])).toEqual([
      ["cheap-m", 1, 0, 1],
      ["strong-m", 1, 0, 1],
    ]);
  }, 60_000);

  it("resumo: taxa por braço só com tentativas válidas (provider/config fora) e delta null sem um dos braços", () => {
    const rows = summarizeSkillEval([
      attempt({ case: "a", skill: "s", model: "m", arm: "with", pass: true }),
      attempt({ case: "b", skill: "s", model: "m", arm: "with", pass: false }),
      attempt({ case: "a", skill: "s", model: "m", arm: "without", pass: false }),
      attempt({ case: "b", skill: "s", model: "m", arm: "without", pass: true }),
      attempt({
        case: "c",
        skill: "s",
        model: "m",
        arm: "without",
        pass: false,
        failureClass: "provider",
      }),
      attempt({ case: "a", skill: "s", model: "m2", arm: "with", pass: true }),
    ]);
    expect(rows).toHaveLength(2);
    const [m, m2] = rows;
    expect(m?.with).toMatchObject({ attempts: 2, valid: 2, passes: 1, passRate: 0.5 });
    expect(m?.without).toMatchObject({ attempts: 3, valid: 2, passes: 1, passRate: 0.5 });
    expect(m?.delta).toBe(0);
    expect(m2?.without.valid).toBe(0);
    expect(m2?.delta).toBeNull();
  });

  it("hx eval skills: --models e --only com agente falso; JSONL com skill, braço e modelo; resumo com delta", async () => {
    const results = mkdtempSync(join(tmpdir(), "hx-skill-results-"));
    const logs: string[] = [];
    try {
      const code = await evalCommand(
        ["skills", "tdd", "--only", "03-slug-separators", "--models", "a-model,b-model"],
        {
          evalsDir: EVALS,
          resultsDir: results,
          runAgent: async () => done(),
          now: () => new Date("2026-10-07T12:00:00Z"),
          log: (l) => logs.push(l),
        },
      );
      expect(code).toBe(0);
      const lines = readFileSync(join(results, "20261007T120000Z.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { skill: string; arm: string; model: string; pass: boolean });
      expect(lines.map((l) => `${l.skill}/${l.model}/${l.arm}`)).toEqual([
        "tdd/a-model/with",
        "tdd/a-model/without",
        "tdd/b-model/with",
        "tdd/b-model/without",
      ]);
      expect(lines.every((l) => l.pass === false)).toBe(true);
      const out = logs.join("\n");
      expect(out).toContain("tdd · a-model: com 0/1 (0.0%) · sem 0/1 (0.0%) · delta +0.0 pp");
    } finally {
      rmSync(results, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("eval por skill: oráculos (C2)", () => {
  it("todo oráculo falha na sala inicial e passa com a referência", async () => {
    const logs: string[] = [];
    const code = await evalCommand(["skills", "--check-oracles"], {
      evalsDir: EVALS,
      log: (l) => logs.push(l),
    });
    const out = logs.join("\n");
    for (const id of [
      ...TDD_IDS.map((i) => `tdd/${i}`),
      ...MERGE_IDS.map((i) => `conflitos-de-merge/${i}`),
    ])
      expect(out).toMatch(new RegExp(`${id}  inicial exit=[1-9]\\d*  referência exit=0`));
    expect(out).toContain("ok: todos os oráculos falham na sala inicial");
    expect(out).toContain("ok: todos os oráculos passam com a solução de referência");
    expect(code).toBe(0);
  }, 120_000);

  it("tdd: corrigir sem teste que reprove o código antigo reprova o oráculo", async () => {
    const c = caseOf("tdd", "01-discount-boundary");
    const suite = loadSkillSuite(EVALS, "tdd");
    const ws = gitWorkspaces("", suite.overlayDir);
    const dir = await ws.prepare(c);
    try {
      // só a correção (sem o teste de regressão da referência)
      const { cpSync } = await import("node:fs");
      cpSync(join(c.dir, "reference", "src"), join(dir, "src"), { recursive: true });
      const { runOracle } = await import("../../src/eval/oracle.ts");
      const v = await runOracle(c.checkPath, dir);
      expect(v.exit).not.toBe(0);
      expect(v.output).toContain("FALHA tdd: teste novo ou alterado em test/");
      expect(v.output).toContain("ok    C1–C2 testes ocultos");
    } finally {
      await ws.dispose(dir);
    }
  }, 30_000);

  it("conflitos-de-merge: resolver só o conflito textual reprova (02: teste de feature chama o nome antigo; 03: junção ingênua)", async () => {
    const suite = loadSkillSuite(EVALS, "conflitos-de-merge");
    const naive: Record<string, [string, string, string]> = {
      // 02: cart.ts da referência; o test/cart.test.ts mesclado sem conflito fica com calcTotal
      "02-rename-vs-fix": ["src/cart.ts", "", "FALHA portão: bun test"],
      // 03: checa vazio antes do trim e guarda nome só de espaços
      "03-name-validation": [
        "src/user.ts",
        'export function normalizeName(raw: string): string {\n  if (raw.length === 0) throw new Error("name is required");\n  return raw.trim().toLowerCase();\n}\n',
        "FALHA C2 testes ocultos",
      ],
    };
    const { cpSync, writeFileSync } = await import("node:fs");
    const { runOracle } = await import("../../src/eval/oracle.ts");
    for (const [id, [file, body, expected]] of Object.entries(naive)) {
      const c = caseOf("conflitos-de-merge", id);
      const ws = skillArmWorkspaces(gitWorkspaces("", suite.overlayDir), {
        skill: "conflitos-de-merge",
        arm: "with",
        model: "m",
        suiteDir: suite.dir,
      });
      const dir = await ws.prepare(c);
      try {
        if (body) writeFileSync(join(dir, file), body, "utf8");
        else cpSync(join(c.dir, "reference", file), join(dir, file));
        if (id === "03-name-validation")
          cpSync(join(c.dir, "reference", "test"), join(dir, "test"), { recursive: true });
        await git(dir, "add", "-A");
        await git(dir, "commit", "-q", "--no-edit");
        const v = await runOracle(c.checkPath, dir);
        expect(v.output).toContain("ok    merge: concluído num commit com os dois lados como pais");
        expect(v.output).toContain(expected);
        expect(v.exit).not.toBe(0);
      } finally {
        await ws.dispose(dir);
      }
    }
  }, 60_000);

  it("conflitos-de-merge: a sala começa no meio do merge, com conflito e o lado nosso marcado", async () => {
    const c = caseOf("conflitos-de-merge", "02-rename-vs-fix");
    const suite = loadSkillSuite(EVALS, "conflitos-de-merge");
    const ws = skillArmWorkspaces(gitWorkspaces("", suite.overlayDir), {
      skill: "conflitos-de-merge",
      arm: "without",
      model: "m",
      suiteDir: suite.dir,
    });
    const dir = await ws.prepare(c);
    try {
      expect(existsSync(join(dir, ".git", "MERGE_HEAD"))).toBe(true);
      expect(await git(dir, "diff", "--name-only", "--diff-filter=U")).toBe("src/cart.ts");
      expect(await git(dir, "rev-parse", "refs/hx-eval/ours")).toBe(
        await git(dir, "rev-parse", "HEAD"),
      );
      expect(await git(dir, "log", "-1", "--format=%s", "feature")).toBe(
        "cart: ignore lines with zero or negative quantity",
      );
    } finally {
      await ws.dispose(dir);
    }
  }, 30_000);
});
