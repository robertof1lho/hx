import { expect, test } from "bun:test";
import type { OperationsConfig } from "../../src/operations/factory.ts";
import { describeShell, selectShell } from "../../src/operations/local.ts";
import {
  type RunContext,
  SPEC_GATES,
  WIKI_GATE,
  autoPermissionsText,
  buildRunContext,
  childPosition,
  configGates,
  describePosition,
  environmentOf,
  readOnlyView,
  taskBlock,
  withNetworkAccess,
  workerEnvironment,
} from "../../src/prompts/run-context.ts";

const ops = (backend: OperationsConfig["backend"]): OperationsConfig => ({
  backend,
  root: "",
  sshHost: "",
  sshOpts: [],
  containerName: "",
  timeout: 30,
});

function ctx(over: Partial<RunContext> = {}): RunContext {
  return {
    workflow: "implement",
    phase: "IMPLEMENT",
    role: "main",
    position: describePosition({
      workflow: "implement",
      phase: "IMPLEMENT",
      role: "main",
      reviewEnabled: true,
      maxCorrectionLoops: 3,
    }),
    environment: environmentOf(ops("jail")),
    commands: ["bun test", "git status"],
    gates: configGates([
      { name: "check", cmd: "bun run check" },
      { name: "off", cmd: "false", enabled: false },
    ]),
    budget: {
      maxIterations: 40,
      maxLlmCalls: 0,
      maxWallSeconds: 600,
      maxIdleSeconds: 120,
      maxUsd: 2,
    },
    ...over,
  };
}

test("run_context: campos do contrato, portões e allowlist literais, sem portão desligado", () => {
  const text = buildRunContext(ctx());
  expect(text.startsWith("<run_context>\n")).toBe(true);
  expect(text.endsWith("\n</run_context>")).toBe(true);
  expect(text).toContain("workflow: implement");
  expect(text).toContain("phase: IMPLEMENT — implement the change that <task> asks for");
  expect(text).toContain("after_this_phase: every gate in <validation_gates> runs");
  expect(text).toContain("independent reviewer");
  expect(text).toContain("role: main — ");
  expect(text).toContain("<validation_gates>\n- check: bun run check\n</validation_gates>");
  expect(text).not.toContain("- off: false");
  expect(text).toContain("- bun test\n- git status");
  expect(text).toContain(
    "<budget>iterations: 40 for this agent; LLM calls: no limit; wall clock: 600 s for the whole task; idle: 120 s without any activity stops the task; cost: USD 2.00.",
  );
  expect(text).not.toContain("<handoff>");
});

test("run_context: jail e local descrevem ambientes diferentes", () => {
  const jail = buildRunContext(ctx({ environment: environmentOf(ops("jail")) }));
  const local = buildRunContext(ctx({ environment: environmentOf(ops("local")) }));
  expect(jail).toContain("- backend: jail — every command runs inside ai-jail");
  expect(local).toContain("- backend: local — no sandbox");
  expect(local).not.toContain("ai-jail");
});

test("W4 (ADR-0027): run_context diz qual shell roda os comandos — local no Windows com e sem bash", () => {
  const winCmd = describeShell(
    selectShell({ platform: "win32", which: () => null, exists: () => false }),
    "win32",
  );
  const semBash = buildRunContext(ctx({ environment: environmentOf(ops("local"), () => winCmd) }));
  expect(semBash).toContain("- shell: cmd.exe /d /s /c on Windows — not a POSIX shell");
  const gitBash = describeShell(
    selectShell({
      platform: "win32",
      which: (b) => (b === "bash" ? "C:\\Git\\bin\\bash.exe" : null),
    }),
    "win32",
  );
  const comBash = buildRunContext(ctx({ environment: environmentOf(ops("local"), () => gitBash) }));
  expect(comBash).toContain("- shell: bash -c on Windows — POSIX syntax");
  expect(buildRunContext(ctx())).toContain("- shell: sh -c inside ai-jail");
  // sem o campo (worker), a linha não aparece
  expect(
    buildRunContext(
      ctx({ environment: workerEnvironment({ readPaths: [], writePaths: [], network: [] }) }),
    ),
  ).not.toContain("- shell:");
});

test("NET.1: run_context do jail diz que comandos e portões rodam sem rede", () => {
  const jail = buildRunContext(ctx({ environment: environmentOf(ops("jail")) }));
  expect(jail).toContain("- network: none —");
  expect(jail).toContain("--no-network");
  expect(jail).not.toContain("not restricted");
});

test("NET.3: perfil com network open anuncia web_fetch/web_search; none não muda o ambiente", () => {
  const base = environmentOf(ops("jail"));
  expect(withNetworkAccess(base, "none")).toEqual(base);
  const open = withNetworkAccess(base, "open");
  expect(open.network).toContain(base.network);
  expect(open.network).toContain("web_fetch and web_search");
  expect(open.network).toContain("logged");
  const worker = workerEnvironment({
    readPaths: [],
    writePaths: [],
    network: [],
    networkAccess: "open",
  });
  expect(worker.network).toContain("web_fetch and web_search");
});

test("run_context: worker mostra os caminhos e a rede da capacidade efetiva", () => {
  const env = workerEnvironment({
    readPaths: ["src/**", "docs/**"],
    writePaths: ["docs/**"],
    network: [],
  });
  const text = buildRunContext(ctx({ environment: env, commands: null }));
  expect(text).toContain("- network: none (no network access)");
  expect(text).toContain("- writable: docs/**");
  expect(text).toContain("- readable: src/**, docs/**");
  expect(text).toContain("commands: none (this agent has no run_command tool)");
  const net = workerEnvironment({ readPaths: [], writePaths: [], network: ["api.github.com"] });
  expect(net.network).toBe("only these hosts: api.github.com");
  expect(net.writable).toBe("nothing");
});

test("run_context: allowlist desligada (yolo) e vazia", () => {
  expect(buildRunContext(ctx({ commands: "any" }))).toContain("--unsafe-yolo");
  expect(buildRunContext(ctx({ commands: [] }))).toContain("allowlist is empty");
});

test("run_context: handoff na retomada/correção vira <handoff> dentro do bloco", () => {
  const text = buildRunContext(
    ctx({ phase: "CORRECT", handoff: "## Why you are correcting\nGate 'check' failed" }),
  );
  expect(text).toContain(
    "<handoff>\n## Why you are correcting\nGate 'check' failed\n</handoff>\n</run_context>",
  );
  expect(buildRunContext(ctx({ handoff: "   " }))).not.toContain("<handoff>");
});

test("run_context: portões embutidos do spec aparecem como built-in", () => {
  const text = buildRunContext(ctx({ workflow: "spec", phase: "DRAFT", gates: SPEC_GATES }));
  expect(text).toContain("- escopo-docs: (built-in) fails when any file outside docs/ changed");
  expect(text).toContain("- spec-completa: (built-in)");
  expect(text).toContain("- wiki-regressao: (built-in)");
});

test("run_context: sem portões configurados diz isso", () => {
  expect(buildRunContext(ctx({ gates: [] }))).toContain(
    "<validation_gates>\n(none configured)\n</validation_gates>",
  );
});

test("posição: CORRECT, REVIEW, revisão desligada e fase desconhecida", () => {
  const base = { workflow: "implement", role: "main", reviewEnabled: true, maxCorrectionLoops: 3 };
  expect(describePosition({ ...base, phase: "CORRECT", correctionLoops: 2 }).now).toContain(
    "correction loop 2 of 3",
  );
  const review = describePosition({ ...base, phase: "REVIEW", role: "reviewer" });
  expect(review.expects).toContain("exactly APPROVED or REJECTED");
  expect(describePosition({ ...base, phase: "IMPLEMENT", reviewEnabled: false }).next).toContain(
    "review is disabled",
  );
  expect(describePosition({ ...base, workflow: "custom", phase: "PLAN" }).now).toContain(
    "phase PLAN of the custom workflow",
  );
});

test("auditoria p1 R7/R8: DOCUMENT pede inglês; PLAN nomeia o token de status", () => {
  const base = { workflow: "implement", role: "main", reviewEnabled: true, maxCorrectionLoops: 3 };
  const doc = describePosition({ ...base, phase: "DOCUMENT" });
  expect(doc.expects).toContain("in English");
  expect(doc.expects).not.toContain("Portuguese");
  const plan = describePosition({ ...base, phase: "PLAN", role: "planner" });
  for (const token of ["DONE", "DONE_WITH_CONCERNS", "NEEDS_CONTEXT", "BLOCKED"]) {
    expect(plan.expects).toContain(token);
  }
  expect(plan.expects).toContain("first line is the status token");
});

test("ADR-0032: posição dos passos opcionais pede o JSON do output_schema", () => {
  const base = { workflow: "implement", reviewEnabled: true, maxCorrectionLoops: 3 };
  const cases = [
    { phase: "CORRECT_CHECK", role: "oracle", now: "advise the implementing agent" },
    { phase: "REPRODUCE", role: "test-engineer", now: "fail now and pass" },
    { phase: "SIMPLIFY", role: "simplifier", now: "without changing its behaviour" },
    { phase: "REVIEW", role: "security-reviewer", now: "review pass" },
    { phase: "REVIEW", role: "silent-failure-hunter", now: "review pass" },
  ];
  for (const c of cases) {
    const pos = describePosition({ ...base, phase: c.phase, role: c.role });
    expect(pos.now).toContain(c.now);
    expect(pos.expects).toContain("output_schema");
  }
  // O revisor da mesma fase segue com APPROVED/REJECTED.
  expect(describePosition({ ...base, phase: "REVIEW", role: "reviewer" }).expects).toContain(
    "exactly APPROVED or REJECTED",
  );
});

test("posição de filho: delegate e team com worktree citam o pai", () => {
  const parent = { workflow: "agentic", phase: "RUN", agent: "manager" };
  expect(childPosition("delegate", parent).now).toContain(
    "subagent that manager started with delegate",
  );
  const team = childPosition("team", parent, "worktree");
  expect(team.now).toContain("spawn_team");
  expect(team.now).toContain("own git worktree");
  expect(team.next).toContain("returns to manager");
});

test("taskBlock envolve a tarefa intacta", () => {
  expect(taskBlock("  faça X\n")).toBe("<task>\nfaça X\n</task>");
});

test("Q55: modo auto acrescenta a linha de permissões conforme a autoridade; strict não muda", () => {
  const manager = buildRunContext(
    ctx({ permissions: { mode: "auto", authority: true, agentic: true } }),
  );
  expect(manager).toContain(autoPermissionsText({ authority: true, agentic: true }));
  expect(manager).toContain("authorize(agent, pattern, reason)");
  const child = autoPermissionsText({ authority: false, agentic: true });
  expect(child).toContain("BLOCKED: needs authorization from the manager");
  expect(child).toContain("Hard floor");
  expect(autoPermissionsText({ authority: false, agentic: false })).toContain("no manager");
  expect(buildRunContext(ctx())).not.toContain("permissions:");
});

// P2 (C4): filho ou worker só leitura (reader) não vê comandos que escrevem nem portões que não
// roda; os fatos do ambiente ficam.
test("readOnlyView: tira comandos de escrita e portões que a allowlist filtrada não roda", () => {
  const gates = [
    { name: "tipos", cmd: "bun x tsc --noEmit" },
    { name: "check", cmd: "bun run check" },
    WIKI_GATE,
  ];
  const v = readOnlyView(
    ["bun test", "bun x tsc", "git status", "git add", "git commit", "rm"],
    gates,
  );
  expect(v.commands).toEqual(["bun test", "bun x tsc", "git status"]);
  expect(v.gates.map((g) => g.name)).toEqual(["tipos"]);
  // sem run_command: nenhum portão; com `any` ou no modo auto, todo portão com comando
  expect(readOnlyView(null, gates).gates).toEqual([]);
  expect(readOnlyView("any", gates).gates.map((g) => g.name)).toEqual(["tipos", "check"]);
  expect(readOnlyView(["ls"], gates, true).gates.map((g) => g.name)).toEqual(["tipos", "check"]);
});

test("run_context só leitura: sem git commit nem portão que não roda; ambiente intacto", () => {
  const full = buildRunContext(ctx({ commands: ["bun test", "git status", "git commit"] }));
  const reader = buildRunContext(
    ctx({ commands: ["bun test", "git status", "git commit"], readOnly: true }),
  );
  expect(full).toContain("- git commit");
  expect(full).toContain("- check: bun run check");
  expect(reader).not.toContain("git commit");
  expect(reader).not.toContain("<validation_gates>\n");
  expect(reader).toContain("- bun test");
  expect(reader).toContain("- backend: jail");
  expect(reader).toContain("- readable: the project root");
  expect(reader.length).toBeLessThan(full.length);
  // portão que a allowlist roda continua visível
  const runs = buildRunContext(ctx({ commands: ["bun run check", "git add"], readOnly: true }));
  expect(runs).toContain("<validation_gates>\n- check: bun run check\n</validation_gates>");
  expect(runs).not.toContain("git add");
});
