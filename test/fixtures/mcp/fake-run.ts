// Run falso para os testes do controle assíncrono do MCP (SPEC-0013 Q56): imita o que importa do
// `hx run --run-id <id> <tarefa>` — eventos no `.ai/runs/<id>/events.jsonl` do cwd, duração
// configurável (FAKE_RUN_MS), SIGINT vira `halted_user` com report.json, fim normal vira
// `completed`. FAKE_RUN_EXIT=<n> sai antes de qualquer evento (admissão recusada).
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const i = args.indexOf("--run-id");
const runId = i >= 0 ? (args[i + 1] ?? "") : "";
const task = args.filter((a, k) => !a.startsWith("--") && k !== i + 1).at(-1) ?? "";

if (process.env.FAKE_RUN_EXIT) {
  console.error("resources: admissão recusada (memória disponível abaixo do mínimo)");
  process.exit(Number(process.env.FAKE_RUN_EXIT));
}

const dir = join(process.cwd(), ".ai", "runs", runId);
mkdirSync(dir, { recursive: true });
let seq = 0;
const emit = (kind: string, data: Record<string, unknown>) =>
  appendFileSync(
    join(dir, "events.jsonl"),
    `${JSON.stringify({ ts: Date.now() / 1000, runId, seq: seq++, kind, ...data })}\n`,
  );
const end = (outcome: string, code: number) => {
  const spend = { usd: 0.02, usdEquivalent: 0.02, tokens: 220, elapsedS: 1 };
  emit("run_end", { runId, outcome, spend });
  writeFileSync(join(dir, "report.json"), JSON.stringify({ runId, outcome, spend, task }));
  process.exit(code);
};

emit("run_start", { runId, task });
emit("llm_call", {
  agent: "implementer",
  model: "fake/coder",
  inTokens: 100,
  outTokens: 10,
  usd: 0.01,
  input: [{ role: "system", content: "PAYLOAD SECRETO DO PROMPT" }],
  output: "PAYLOAD DA RESPOSTA",
});
emit("tool_call", { agent: "implementer", tool: "run_command", result: "ERROR: falhou o teste x" });
process.on("SIGINT", () => {
  emit("run_interrupted", { signal: "SIGINT" });
  end("halted_user", 130);
});
setTimeout(
  () => {
    emit("llm_call", {
      agent: "implementer",
      model: "fake/coder",
      inTokens: 100,
      outTokens: 10,
      usd: 0.01,
    });
    end("completed", 0);
  },
  Number(process.env.FAKE_RUN_MS ?? 1500),
);
