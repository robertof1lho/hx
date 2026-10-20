// Example project workflow for hx (skill `hx-authoring-workflows`).
// Copy it to `<project>/.ai/workflows/fix-failing-tests.ts`; hx loads it at startup and it runs
// as `hx run --workflow fix-failing-tests "<task>"` or over MCP as `hx__fix-failing-tests`.
//
//   RUN_SUITE → (green) DONE
//             → (red)   PATCH → VERIFY → (green) DONE
//                                       → (red, loops left) PATCH ↺
//                                       → (red, no loops left) FAIL
//
// The gates decide every transition; the model only edits code in PATCH.
// Self-contained on purpose: a project has no hx source to import types from, so the slice of
// the hx contract this file uses is declared below (`src/workflows/types.ts` is the full one).

interface GateResult {
  name: string;
  passed: boolean;
  skipped: boolean;
}

interface Report {
  readonly results: GateResult[];
  readonly passed: boolean;
  feedback(): string;
  summary(): string;
}

interface Ctx {
  readonly input: Record<string, unknown>;
  readonly budget: { readonly maxCorrectionLoops: number };
  readonly state: { correctionLoops: number; data: Record<string, unknown> };
  agent(
    profile: string,
    task: string,
    opts?: { handoff?: string },
  ): Promise<{ ok: boolean; output: string; reason: string }>;
  gates(): Promise<Report>;
}

interface PhaseResult {
  ok: boolean;
  reason?: string;
  outcome?: string;
}

interface Phase {
  run(ctx: Ctx): Promise<PhaseResult>;
  next(result: PhaseResult, st: { correctionLoops: number }): string;
}

const task = (ctx: Ctx): string => String(ctx.input.task);

// Runs the project's `[[validation.gates]]` and stores the verdict in `state.data` (JSON only:
// it is checkpointed to state.json, and a resumed run starts again from the phase it stopped in).
async function suite(ctx: Ctx): Promise<PhaseResult> {
  const report = await ctx.gates();
  if (!report.results.some((g) => !g.skipped)) return { ok: false, reason: "no_gates" };
  ctx.state.data.lastFailure = report.passed ? null : report.feedback();
  ctx.state.data.gates = report.summary();
  return { ok: report.passed, reason: report.passed ? "green" : "red" };
}

const phases: Record<string, Phase> = {
  RUN_SUITE: {
    run: suite,
    next: (r) => (r.ok ? "DONE" : r.reason === "no_gates" ? "FAIL" : "PATCH"),
  },
  PATCH: {
    async run(ctx) {
      ctx.state.correctionLoops += 1;
      const result = await ctx.agent(
        "main",
        `Make the failing gate pass by fixing the code under test.\n\nTask: ${task(ctx)}`,
        { handoff: String(ctx.state.data.lastFailure ?? "") },
      );
      return { ok: result.ok, reason: result.ok ? "patched" : result.reason };
    },
    next: (r) => (r.ok ? "VERIFY" : "FAIL"),
  },
  VERIFY: {
    async run(ctx) {
      const result = await suite(ctx);
      if (result.ok || ctx.state.correctionLoops < ctx.budget.maxCorrectionLoops) return result;
      return { ok: false, reason: "halted_max_corrections" };
    },
    next: (r) => (r.ok ? "DONE" : r.reason === "red" ? "PATCH" : "FAIL"),
  },
};

export default {
  name: "fix-failing-tests",
  describe:
    "Run the project's gates; while they are red, let the main agent patch the code and re-run them, up to the correction-loop budget.",
  input: {
    type: "object",
    required: ["task"],
    properties: { task: { type: "string" }, spec: { type: "string" } },
  },
  profiles: ["main"],
  initial: "RUN_SUITE",
  phases,
};
