import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadResumeState, noStateMessage } from "../../src/workflows/runner.ts";

test("resume sem state.json explica o porquê e aponta a tarefa para rodar de novo", () => {
  const runDir = mkdtempSync(join(tmpdir(), "hx-sem-estado-"));
  writeFileSync(
    join(runDir, "events.jsonl"),
    `${JSON.stringify({ kind: "run_start", task: "## Goal\nO orçamento soma as despesas do mês." })}\n`,
  );
  expect(() => loadResumeState(runDir)).toThrow("run sem state.json");
  const msg = noStateMessage(runDir);
  expect(msg).toContain("parou antes de gravar o primeiro checkpoint");
  expect(msg).toContain("`hx run`");
  expect(msg).toContain('A tarefa começa com "## Goal"');
  expect(msg).toContain(join(runDir, "events.jsonl"));
});

test("resume sem state.json nem events.jsonl ainda explica, sem o começo da tarefa", () => {
  const runDir = mkdtempSync(join(tmpdir(), "hx-sem-estado-"));
  const msg = noStateMessage(runDir);
  expect(msg).toContain("não há de onde retomar");
  expect(msg).not.toContain("A tarefa começa com");
});
