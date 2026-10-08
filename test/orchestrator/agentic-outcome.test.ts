// ADR-0034: o livro do desfecho agêntico lê vereditos de juízes delegados e a seleção best-of-N.
import { expect, test } from "bun:test";
import { AgenticLedger, SELECTION_AGENT } from "../../src/orchestrator/agentic-outcome.ts";

const feed = (recs: Record<string, unknown>[]) => {
  const l = new AgenticLedger();
  for (const r of recs) l.observe(r);
  return l;
};

test("veredito negativo de juiz delegado → halted_incomplete; positivo posterior do mesmo juiz limpa", () => {
  const rejected = { kind: "delegate_done", agent: "reviewer", ok: true, verdict: "REJECTED" };
  const commit = { kind: "commit_done" };
  expect(feed([rejected, commit]).verdict()).toEqual({
    outcome: "halted_incomplete",
    failureClass: "agent",
    incomplete: { verdicts: [{ agent: "reviewer", verdict: "REJECTED" }] },
  });
  const approved = { ...rejected, verdict: "APPROVED" };
  expect(feed([rejected, approved, commit]).verdict().outcome).toBe("completed");
});

test("candidatos de best-of-N não contam; a seleção sim", () => {
  const cand = { kind: "child_done", agent: "implementer", ok: false, candidate: true };
  expect(feed([cand]).verdict().outcome).toBe("completed");
  const failed = { kind: "selection", applied: false, reason: "inconsistent" };
  expect(feed([cand, failed]).verdict()).toMatchObject({
    outcome: "halted_delegation_failed",
    incomplete: { delegations: [{ agent: SELECTION_AGENT, reason: "inconsistent" }] },
  });
  expect(feed([failed, { kind: "selection", applied: true }]).verdict().outcome).toBe("completed");
});
