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

// D2 (auditoria de desfechos, run `5cccab`): commit entregue, portões verdes, juiz COMPLETE e
// mesmo assim `halted_delegation_failed` por uma delegação que falhou antes.
const failedChild = { kind: "delegate_done", agent: "implementer", ok: false, reason: "failed" };

test("D2: delegação que falhou, depois commit e COMPLETE do juiz → completed com aviso", () => {
  const judge = { kind: "completion_judge", verdict: "COMPLETE" };
  const l = feed([failedChild, { kind: "commit_done" }, judge]);
  expect(l.verdict()).toEqual({
    outcome: "completed",
    warnings: [
      "delegation_failed_superseded: implementer (failed); a commit and a completion-judge COMPLETE came after it",
    ],
  });
  expect(l.incomplete()).toBeUndefined();
  // o COMPLETE de um completion-judge delegado vale igual
  const delegated = {
    kind: "delegate_done",
    agent: "completion-judge",
    ok: true,
    verdict: "COMPLETE",
  };
  expect(feed([failedChild, delegated, { kind: "commit_done" }]).verdict().outcome).toBe(
    "completed",
  );
});

test("D2: sem COMPLETE depois da falha, segue halted_delegation_failed (e aguarda o juiz)", () => {
  const l = feed([failedChild, { kind: "commit_done" }]);
  expect(l.verdict()).toMatchObject({
    outcome: "halted_delegation_failed",
    incomplete: { delegations: [{ agent: "implementer", reason: "failed" }] },
  });
  expect(l.delegationsAwaitJudge()).toBe(true);
  // COMPLETE e commit ANTES da falha não a cobrem; sem commit depois, o juiz nem é chamado
  const before = feed([
    { kind: "commit_done" },
    { kind: "completion_judge", verdict: "COMPLETE" },
    failedChild,
  ]);
  expect(before.verdict().outcome).toBe("halted_delegation_failed");
  expect(before.delegationsAwaitJudge()).toBe(false);
  // INCOMPLETE do juiz não cobre
  const incomplete = feed([
    failedChild,
    { kind: "commit_done" },
    { kind: "completion_judge", verdict: "INCOMPLETE" },
  ]);
  expect(incomplete.verdict().outcome).toBe("halted_delegation_failed");
});

test("D3: o último wiki_gate vira evidência para o juiz; sem portão, nada", () => {
  expect(feed([]).evidence()).toBeUndefined();
  const ok = feed([{ kind: "wiki_gate", passed: true, output: "wiki em dia", source: "commit" }]);
  expect(ok.evidence()).toContain("## Harness evidence");
  expect(ok.evidence()).toContain("`commit` tool: passed");
  const bad = feed([
    { kind: "wiki_gate", passed: false, output: "- [link-quebrado] docs/x.md", source: "commit" },
  ]);
  expect(bad.evidence()).toContain("failed:\n- [link-quebrado] docs/x.md");
});
