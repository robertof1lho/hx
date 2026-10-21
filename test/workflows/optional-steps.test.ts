// ADR-0032: passos opcionais do `implement` — oracle depois de N correções, REPRODUCE,
// SIMPLIFY e passes de revisão por regra de diff. Agentes falsos por perfil (o JSON que o
// `runStructured` já teria validado), git e shell reais num repositório temporário.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import { HookRegistry } from "../../src/hooks/registry.ts";
import { Spend } from "../../src/kernel/budget.ts";
import { EventLog } from "../../src/kernel/events.ts";
import { LLMError } from "../../src/kernel/llm.ts";
import type { AgentResult } from "../../src/kernel/loop.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { type GateResult, ValidationReport, runGates } from "../../src/validation/gates.ts";
import { implementWorkflow } from "../../src/workflows/implement.ts";
import { createRunState, runWorkflow } from "../../src/workflows/runner.ts";
import { HALTED_ADVISOR_BLOCKER, selectReviewPasses } from "../../src/workflows/steps.ts";
import type { Ctx } from "../../src/workflows/types.ts";

type AgentOpts = Parameters<Ctx["agent"]>[2];
type Call = { profile: string; task: string; opts: AgentOpts };
type Agent = (call: Call, root: string) => Promise<AgentResult> | AgentResult;
type Verdict = { approved: boolean; notes: string; status?: string };

const PROFILES = { profiles: { main: {} as never } };
const done = (output = ""): AgentResult => ({
  ok: true,
  output,
  iterations: 1,
  reason: "completed",
});
const json = (value: unknown): AgentResult => done(JSON.stringify(value));

async function shell(root: string, cmd: string) {
  const p = Bun.spawn(["sh", "-c", cmd], { cwd: root, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
  ]);
  return { exitCode: await p.exited, stdout, stderr };
}

function fakeReport(passed: boolean, output = "falhou"): ValidationReport {
  const r: GateResult = {
    name: "projeto",
    passed,
    exitCode: passed ? 0 : 1,
    output,
    skipped: false,
  };
  return new ValidationReport([r]);
}

async function setup(opts: {
  workflow?: string;
  agents: Record<string, Agent>;
  /** Portões do projeto (sem `specs`); padrão: sempre verdes. */
  gates?: (root: string) => Promise<ValidationReport> | ValidationReport;
  reviewer?: (root: string) => Verdict | Promise<Verdict>;
}) {
  const root = mkdtempSync(join(tmpdir(), "hx-steps-"));
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, "test"));
  writeFileSync(join(root, "src", "app.txt"), "todo\n");
  writeFileSync(
    join(root, "config.toml"),
    `[operations]\nbackend = "local"\n[tools]\nallow_commands = ["sh", "git status", "git commit"]\n${opts.workflow ?? ""}\n`,
  );
  writeFileSync(join(root, ".gitignore"), ".hx/\n");
  await shell(
    root,
    "git init -q && git config user.email t@t && git config user.name t && git add -A && git commit -qm init",
  );
  const cfg = await loadConfig(root);
  const runDir = join(root, ".hx", "runs", "r1");
  mkdirSync(runDir, { recursive: true });
  const state = createRunState("r1", implementWorkflow.initial);
  state.data.reviewEnabled = opts.reviewer !== undefined;
  if (opts.reviewer) {
    const reviewer = opts.reviewer;
    state.data.reviewer = async () => reviewer(root);
  }
  const calls: Call[] = [];
  const ctx: Ctx = {
    cfg,
    input: { task: "deixe src/app.txt com done" },
    log: new EventLog(runDir, { echo: false }),
    spend: new Spend(),
    budget: cfg.budget,
    hooks: new HookRegistry(),
    registry: new ToolRegistry(),
    runDir,
    state,
    agent: async (profile, task, o) => {
      const call = { profile, task, opts: o };
      calls.push(call);
      const fn = opts.agents[profile];
      if (!fn) throw new Error(`perfil '${profile}' não encontrado`);
      return fn(call, root);
    },
    worker: async () => done(),
    gates: async (specs) =>
      specs ? runGates(specs, root) : (opts.gates?.(root) ?? fakeReport(true)),
    sh: (cmd) => shell(root, cmd),
  };
  return { root, ctx, calls };
}

function events(ctx: Ctx): Record<string, unknown>[] {
  return readFileSync(join(ctx.runDir, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}
const kinds = (ctx: Ctx) => events(ctx).map((e) => String(e.kind));

const writeApp =
  (text: string): Agent =>
  (_c, root) => {
    writeFileSync(join(root, "src", "app.txt"), text);
    return done();
  };

/** Portão do projeto: verde só quando src/app.txt diz `done`. */
const appGate = (root: string) =>
  fakeReport(
    readFileSync(join(root, "src", "app.txt"), "utf8").trim() === "done",
    "app.txt ainda não diz done",
  );

// ---------- C1: tudo desligado por padrão ----------

test("C1: sem [workflow], o implement não chama nenhum perfil novo nem fase nova", async () => {
  let n = 0;
  const { ctx, calls } = await setup({
    agents: { main: (_c, root) => (++n >= 3 ? writeApp("done\n")(_c, root) : done()) },
    gates: appGate,
    reviewer: () => ({ approved: true, notes: "ok" }),
  });
  const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
  expect(s.outcome).toBe("completed");
  expect(new Set(calls.map((c) => c.profile))).toEqual(new Set(["main"]));
  expect(s.phases).not.toContain("REPRODUCE");
  expect(s.phases).not.toContain("SIMPLIFY");
  const k = kinds(ctx);
  for (const kind of ["oracle_call", "reproduce_start", "simplify_start", "review_pass_selected"])
    expect(k).not.toContain(kind);
});

// ---------- C2: oracle ----------

const ADVICE = {
  assessment: "change_course",
  diagnosis: "the fix patches the symptom",
  next_steps: ["write done into src/app.txt"],
  evidence: ["src/app.txt:1"],
  verify_with: "cat src/app.txt",
  confidence: "medium",
  summary_pt: "mude o rumo",
};

test("C2: no laço N o oracle aconselha e o JSON entra no handoff do próximo CORRECT", async () => {
  let main = 0;
  const { ctx, calls } = await setup({
    workflow: "[workflow]\noracle_after_corrections = 2",
    agents: {
      main: (c, root) => (++main === 3 ? writeApp("done\n")(c, root) : done()),
      oracle: () => json(ADVICE),
    },
    gates: appGate,
  });
  const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
  expect(s.outcome).toBe("completed");
  const oracle = calls.filter((c) => c.profile === "oracle");
  expect(oracle).toHaveLength(1);
  // A consulta leva a tarefa, a saída do portão que falhou e o diff/notas no handoff.
  expect(oracle[0]?.task).toContain("deixe src/app.txt com done");
  expect(oracle[0]?.opts?.handoff).toContain("app.txt ainda não diz done");
  // K1: o oracle pode citar um ADR, então mantém o catálogo da wiki
  expect(oracle[0]?.opts?.wiki).toBe(true);
  const corrects = calls.filter((c) => c.profile === "main").slice(1);
  expect(corrects[0]?.opts?.handoff).not.toContain("## Advisor");
  expect(corrects[1]?.opts?.handoff).toContain("## Advisor");
  expect(corrects[1]?.opts?.handoff).toContain('"verify_with": "cat src/app.txt"');
  expect(corrects[1]?.opts?.handoff).toContain("write done into src/app.txt");
  expect(kinds(ctx)).toEqual(expect.arrayContaining(["oracle_call", "oracle_advice"]));
});

for (const [label, oracle] of [
  [
    "schema inválido",
    () => ({ ok: false, output: "ERROR", iterations: 2, reason: "output_schema" }),
  ],
  [
    "LLM BLOCKED por família (ADR-0030)",
    () => {
      throw new LLMError(
        "BLOCKED: agente 'oracle' (avoid_family: implementer) sem modelo permitido",
      );
    },
  ],
] as Array<[string, Agent]>) {
  test(`C2: oracle com ${label} não bloqueia o run (evento oracle_failed)`, async () => {
    let main = 0;
    const { ctx, calls } = await setup({
      workflow: "[workflow]\noracle_after_corrections = 1",
      agents: { main: (c, root) => (++main === 2 ? writeApp("done\n")(c, root) : done()), oracle },
      gates: appGate,
    });
    const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
    expect(s.outcome).toBe("completed");
    expect(kinds(ctx)).toContain("oracle_failed");
    expect(calls.filter((c) => c.profile === "main")[1]?.opts?.handoff).not.toContain("## Advisor");
  });
}

test("C2: blocker com confiança alta encerra o run com halted_advisor_blocker", async () => {
  const { ctx, calls } = await setup({
    workflow: "[workflow]\noracle_after_corrections = 1",
    agents: {
      main: () => done(),
      oracle: () => json({ ...ADVICE, assessment: "blocker", confidence: "high" }),
    },
    gates: appGate,
  });
  const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
  expect(s.outcome).toBe(HALTED_ADVISOR_BLOCKER);
  expect(s.failureClass).toBe("agent");
  expect(calls.filter((c) => c.profile === "main")).toHaveLength(1);
  expect(kinds(ctx)).toContain("oracle_blocker");
});

test("C2: blocker com confiança média só aconselha", async () => {
  let main = 0;
  const { ctx } = await setup({
    workflow: "[workflow]\noracle_after_corrections = 1",
    agents: {
      main: (c, root) => (++main === 2 ? writeApp("done\n")(c, root) : done()),
      oracle: () => json({ ...ADVICE, assessment: "blocker", confidence: "medium" }),
    },
    gates: appGate,
  });
  expect((await runWorkflow(implementWorkflow, ctx, PROFILES)).outcome).toBe("completed");
});

// ---------- C3: REPRODUCE ----------

const CHECK = 'grep -q done src/app.txt || { echo "expected done"; exit 1; }\n';

function testEngineer(extra: Array<Record<string, unknown>> = []): Agent {
  return (_c, root) => {
    writeFileSync(join(root, "test", "repro.sh"), CHECK);
    writeFileSync(join(root, "test", "ja-passa.sh"), "exit 0\n");
    return json({
      mode: "reproduce",
      tests: [
        {
          criterion: "C1",
          file: "test/repro.sh",
          name: "repro",
          command: "sh test/repro.sh",
          observed: "fails_on_assertion",
          excerpt: "expected done",
        },
        {
          criterion: "C1",
          file: "test/ja-passa.sh",
          name: "ja-passa",
          command: "sh test/ja-passa.sh",
          observed: "fails_on_assertion",
          excerpt: "",
        },
        ...extra,
      ],
      not_testable: [],
      files_written: ["test/repro.sh", "test/ja-passa.sh"],
      summary_pt: "ok",
    });
  };
}

test("C3: REPRODUCE confinado aos test_paths; só o que falha agora vira portão; passa depois", async () => {
  const { ctx, calls } = await setup({
    workflow: "[workflow]\nreproduce = true",
    agents: {
      "test-engineer": testEngineer([
        {
          criterion: "C2",
          file: "src/app.txt",
          name: "fora",
          command: "sh test/repro.sh",
          observed: "fails_on_assertion",
          excerpt: "",
        },
        {
          criterion: "C3",
          file: "test/repro.sh",
          name: "rm",
          command: "rm -rf src",
          observed: "fails_on_assertion",
          excerpt: "",
        },
      ]),
      main: writeApp("done\n"),
    },
  });
  const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
  expect(s.outcome).toBe("completed");
  expect(s.phases.slice(0, 3)).toEqual(["REPRODUCE", "IMPLEMENT", "VALIDATE"]);
  const te = calls.find((c) => c.profile === "test-engineer");
  expect(te?.opts?.writePaths).toEqual(ctx.cfg.workflow.testPaths);
  expect(te?.opts?.commands).toEqual(["sh", "git status"]);
  expect(te?.opts?.wiki).toBe(false);
  // O implementador sabe o que ficou congelado.
  expect(calls.find((c) => c.profile === "main")?.opts?.extraContext).toContain("test/repro.sh");
  const ev = events(ctx);
  const doneEv = ev.find((e) => e.kind === "reproduce_done");
  expect(doneEv).toMatchObject({ kept: 1, dropped: 3, files: ["test/repro.sh"] });
  const dropped = ev
    .filter((e) => e.kind === "reproduce_test_dropped")
    .map((e) => [e.name, e.reason]);
  expect(dropped).toEqual([
    ["ja-passa", "command exited 0 before the change"],
    ["fora", "file outside test_paths"],
    ["rm", "command not allowed"],
  ]);
  expect(String(ev.find((e) => e.kind === "validation")?.summary)).toContain(
    "reproduce: sh test/repro.sh=ok",
  );
});

test("C3: o comando do REPRODUCE é portão do VALIDATE — sem a correção, vai ao CORRECT", async () => {
  let main = 0;
  const { ctx, calls } = await setup({
    workflow: "[workflow]\nreproduce = true",
    agents: {
      "test-engineer": testEngineer(),
      main: (c, root) => (++main === 2 ? writeApp("done\n")(c, root) : done()),
    },
  });
  const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
  expect(s.outcome).toBe("completed");
  expect(s.phases).toContain("CORRECT");
  expect(calls.filter((c) => c.profile === "main")[1]?.opts?.handoff).toContain("expected done");
});

test("C3: editar o teste congelado reprova o VALIDATE e o orquestrador o restaura", async () => {
  let main = 0;
  const { ctx, calls, root } = await setup({
    workflow: "[workflow]\nreproduce = true",
    agents: {
      "test-engineer": testEngineer(),
      main: (_c, r) => {
        main += 1;
        if (main === 1) writeFileSync(join(r, "test", "repro.sh"), "exit 0\n");
        else writeFileSync(join(r, "src", "app.txt"), "done\n");
        return done();
      },
    },
  });
  const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
  expect(s.outcome).toBe("completed");
  expect(readFileSync(join(root, "test", "repro.sh"), "utf8")).toBe(CHECK);
  expect(kinds(ctx)).toContain("reproduce_tests_edited");
  expect(calls.filter((c) => c.profile === "main")[1]?.opts?.handoff).toContain(
    "reproduce-integrity",
  );
});

test("C3: test-engineer que falha não para o run (IMPLEMENT segue sem portões extras)", async () => {
  const { ctx } = await setup({
    workflow: "[workflow]\nreproduce = true",
    agents: {
      "test-engineer": () => ({ ok: false, output: "", iterations: 1, reason: "output_schema" }),
      main: writeApp("done\n"),
    },
  });
  const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
  expect(s.outcome).toBe("completed");
  expect(kinds(ctx)).toContain("reproduce_failed");
});

test("C3: com --plan, o REPRODUCE vem depois do PLAN", async () => {
  const { ctx } = await setup({
    workflow: "[workflow]\nreproduce = true",
    agents: {
      planner: () => done("1. passo"),
      "test-engineer": testEngineer(),
      main: writeApp("done\n"),
    },
  });
  ctx.input.plan = true;
  const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
  expect(s.phases.slice(0, 3)).toEqual(["PLAN", "REPRODUCE", "IMPLEMENT"]);
});

// ---------- C4: SIMPLIFY ----------

const SIMPLE = {
  changes: [{ file: "src/app.txt", line: 1, kind: "flatten", why: "x" }],
  skipped: [],
  checks: [],
  summary_pt: "ok",
};
const simplifierWriting =
  (text: string): Agent =>
  (c, root) => {
    writeApp(text)(c, root);
    return json(SIMPLE);
  };

test("C4: portão vermelho depois do SIMPLIFY restaura o snapshot e segue ao REVIEW, nunca ao CORRECT", async () => {
  const { ctx, calls, root } = await setup({
    workflow: "[workflow]\nsimplify = true",
    agents: {
      main: writeApp("done\n"),
      simplifier: simplifierWriting("done, mas quebrado\n"),
    },
    gates: appGate,
    reviewer: (r) => ({
      approved: readFileSync(join(r, "src", "app.txt"), "utf8") === "done\n",
      notes: "",
    }),
  });
  const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
  expect(s.outcome).toBe("completed");
  expect(s.phases).toEqual(["IMPLEMENT", "VALIDATE", "SIMPLIFY", "REVIEW"]);
  expect(readFileSync(join(root, "src", "app.txt"), "utf8")).toBe("done\n");
  const sim = calls.find((c) => c.profile === "simplifier");
  expect(sim?.opts?.writePaths).toEqual(["src/app.txt"]);
  expect(events(ctx).find((e) => e.kind === "simplify_reverted")).toMatchObject({
    gate: "projeto",
    restored: ["src/app.txt"],
  });
});

test("C4: SIMPLIFY verde mantém a edição; roda uma vez por run", async () => {
  let main = 0;
  const { ctx, calls, root } = await setup({
    workflow: "[workflow]\nsimplify = true",
    agents: {
      main: (c, r) => (++main === 1 ? writeApp("done\n")(c, r) : done()),
      simplifier: simplifierWriting("done\n\n"),
    },
    gates: (r) => fakeReport(readFileSync(join(r, "src", "app.txt"), "utf8").startsWith("done")),
    reviewer: () => ({ approved: main >= 2, notes: "corrija" }),
  });
  const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
  expect(s.outcome).toBe("completed");
  expect(readFileSync(join(root, "src", "app.txt"), "utf8")).toBe("done\n\n");
  expect(calls.filter((c) => c.profile === "simplifier")).toHaveLength(1);
  // K1: passo que lê código e devolve JSON não recebe o catálogo da wiki
  expect(calls.find((c) => c.profile === "simplifier")?.opts?.wiki).toBe(false);
  expect(kinds(ctx)).toContain("simplify_done");
});

// ---------- C5: passes de revisão ----------

const diffOf = (file: string, added: string) =>
  `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1,2 @@\n x\n+${added}\n`;

test("C5: regra determinística do diff escolhe os passes", () => {
  const both = ["security", "silent-failure"] as const;
  const pick = (diff: string | null) =>
    selectReviewPasses(diff, both)
      .filter((s) => s.run)
      .map((s) => s.pass);
  expect(pick(diffOf("src/a.ts", "const x = 1;"))).toEqual([]);
  expect(pick(diffOf("src/a.ts", "const p = Bun.spawn(['ls']);"))).toEqual(["security"]);
  expect(pick(diffOf("src/a.ts", "await fetch(url);"))).toEqual(["security"]);
  expect(pick(diffOf("src/a.ts", "const k = process.env.KEY;"))).toEqual(["security"]);
  expect(pick(diffOf("src/operations/ssh.ts", "const x = 1;"))).toEqual(["security"]);
  expect(pick(diffOf("src/permissions/mode.ts", "const x = 1;"))).toEqual(["security"]);
  expect(pick(diffOf("src/a.ts", "} catch {"))).toEqual(["silent-failure"]);
  expect(pick(diffOf("src/a.ts", "const v = a ?? b;"))).toEqual(["silent-failure"]);
  expect(pick(diffOf("src/a.ts", 'return x || "";'))).toEqual(["silent-failure"]);
  expect(pick(diffOf("src/a.ts", "  return;"))).toEqual(["silent-failure"]);
  expect(pick(diffOf("src/tools/grep.ts", "const x = 1;"))).toEqual(["silent-failure"]);
  expect(pick(diffOf("src/tools/shell.ts", "const x = 1;"))).toEqual([
    "security",
    "silent-failure",
  ]);
  // Linha removida não conta.
  expect(
    pick(
      "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1 @@\n-} catch {\n x\n",
    ),
  ).toEqual([]);
  // Diff indisponível: na dúvida, roda os candidatos.
  expect(pick(null)).toEqual(["security", "silent-failure"]);
  // Só candidatos configurados.
  expect(
    selectReviewPasses(diffOf("src/a.ts", "} catch {"), ["security"]).map((s) => s.run),
  ).toEqual([false]);
});

const SEC_FINDING = {
  id: "F1",
  file: "src/app.txt",
  line: 1,
  sink: "x",
  category: "command-injection",
  cwe: "CWE-78",
  severity: "high",
  confidence: "high",
  source: "args",
  path: "a→b",
  why_unmitigated: "no check",
  new_in_change: true,
  fix: "validate",
};
const security =
  (verdict: string, severity: string): Agent =>
  () =>
    json({
      verdict,
      mode: "scan",
      findings: [{ ...SEC_FINDING, severity }],
      refuted: [],
      reviewed_paths: [],
      summary_pt: "x",
    });

async function reviewRun(pass: Agent, reviewer: Verdict, added = "Bun.spawn(['ls'])") {
  let main = 0;
  return setup({
    workflow: '[workflow]\nreview_passes = ["security", "silent-failure"]',
    agents: {
      main: (c, r) => (++main === 1 ? writeApp(`${added}\n`) : writeApp("done\n"))(c, r),
      "security-reviewer": pass,
    },
    reviewer: () => (main >= 2 ? { approved: true, notes: "ok" } : reviewer),
  });
}

test("C5: passe com BLOCK e achado high reprova a revisão aprovada; achados viram notas do CORRECT", async () => {
  const { ctx, calls } = await reviewRun(security("BLOCK", "high"), {
    approved: true,
    notes: "ok",
  });
  const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
  expect(s.phases).toEqual([
    "IMPLEMENT",
    "VALIDATE",
    "REVIEW",
    "CORRECT_CHECK",
    "CORRECT",
    "VALIDATE",
    "REVIEW",
  ]);
  const handoff = calls.filter((c) => c.profile === "main")[1]?.opts?.handoff;
  expect(handoff).toContain("security-reviewer");
  expect(handoff).toContain("src/app.txt:1");
  expect(handoff).toContain("CWE-78");
  const ev = events(ctx);
  expect(
    ev.filter((e) => e.kind === "review_pass_selected").map((e) => [e.pass, e.run]),
  ).toContainEqual(["security", true]);
  expect(ev.find((e) => e.kind === "review_verdict")).toMatchObject({
    approved: false,
    blockedBy: ["security"],
  });
  expect(calls.find((c) => c.profile === "security-reviewer")?.opts?.wiki).toBe(false);
  // Só o passe selecionado rodou (o silent-failure não casou com o diff).
  expect(calls.some((c) => c.profile === "silent-failure-hunter")).toBe(false);
});

test("C5: BLOCK só com achado medium não reprova (veredito recalculado em código)", async () => {
  const { ctx } = await reviewRun(security("BLOCK", "medium"), { approved: true, notes: "ok" });
  const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
  expect(s.phases).toEqual(["IMPLEMENT", "VALIDATE", "REVIEW"]);
  expect(s.outcome).toBe("completed");
});

test("C5: passe que falha é registrado e não aprova nem reprova", async () => {
  const failing: Agent = () => ({ ok: false, output: "", iterations: 1, reason: "output_schema" });
  const approved = await reviewRun(failing, { approved: true, notes: "ok" });
  const s = await runWorkflow(implementWorkflow, approved.ctx, PROFILES);
  expect(s.outcome).toBe("completed");
  expect(events(approved.ctx).find((e) => e.kind === "review_pass")).toMatchObject({
    status: "failed",
  });

  const rejected = await reviewRun(failing, { approved: false, notes: "falta X" });
  const r = await runWorkflow(implementWorkflow, rejected.ctx, PROFILES);
  expect(r.phases).toContain("CORRECT");
});

test("C5: revisão inconclusiva continua halted_unreviewed mesmo com passe bloqueando", async () => {
  const { ctx } = await reviewRun(security("BLOCK", "critical"), {
    approved: false,
    notes: "",
    status: "inconclusive",
  });
  const s = await runWorkflow(implementWorkflow, ctx, PROFILES);
  expect(s.outcome).toBe("halted_unreviewed");
});
