// SPEC-0013 Q34 em todos os caminhos: um perfil com `output_schema` chamado por `ctx.agent` (fase
// de workflow) ou por `ctx.worker` (`runWorker`) é validado como no `delegate`/`spawn_team`:
// no máximo 1 nudge na mesma conversa e, se ainda violar, `ok=false` com `reason: "output_schema"`.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import type { AgentResult } from "../../src/kernel/loop.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import type { Workflow } from "../../src/workflows/types.ts";

const SCHEMA =
  '{"type":"object","additionalProperties":false,"required":["verdict"],"properties":{"verdict":{"enum":["COMPLETE","INCOMPLETE","BLOCKED"]}}}';

let seq = 0;
const complete = (summary: string): LLMReply => ({
  content: null,
  toolCalls: [{ id: `c${++seq}`, name: "complete_task", arguments: JSON.stringify({ summary }) }],
  raw: null,
  usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.0001 },
  provider: null,
});

function projeto(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-structured-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  mkdirSync(join(d, "src"));
  writeFileSync(
    join(d, ".ai", "agents", "main.md"),
    "---\nname: main\ndescription: d\ntools: read_file\n---\nprompt\n",
  );
  writeFileSync(
    join(d, ".ai", "agents", "judge.md"),
    `---\nname: judge\ndescription: juiz\ntools: read_file\noutput_schema: ${SCHEMA}\n---\njulgue\n`,
  );
  writeFileSync(
    join(d, ".ai", "workers.toml"),
    '[workers.judge]\nbase = "reader"\nagent = "judge"\nread_paths = ["src/**"]\ntools = ["read_file"]\n',
  );
  writeFileSync(
    join(d, "config.toml"),
    '[operations]\nbackend = "local"\n[models]\nmain = "fake/m"\n',
  );
  return d;
}

async function rodar(script: LLMReply[], via: "agent" | "worker") {
  const d = projeto();
  const seen: Message[][] = [];
  const fake = {
    defaultModel: "fake/m",
    async complete(m: Message[]): Promise<LLMReply> {
      seen.push([...m]);
      const next = script.shift();
      if (!next) throw new Error("roteiro do LLM falso acabou");
      return next;
    },
  };
  const orch = new Orchestrator(await loadConfig(d), {
    echo: false,
    workerDeps: { sandboxFor: (ops) => ops, retryDelayMs: 0 },
  });
  orch.llm = fake as never;
  orch.rebuildRegistry();
  let result: AgentResult | undefined;
  const wf: Workflow = {
    name: "julga",
    describe: "chama o juiz",
    input: { type: "object", properties: {}, additionalProperties: true },
    initial: "JUDGE",
    phases: {
      JUDGE: {
        async run(ctx) {
          result =
            via === "agent"
              ? await ctx.agent("judge", "julgue a tarefa")
              : await ctx.worker("judge", "julgue a tarefa");
          return { ok: result.ok };
        },
        next: () => "DONE",
      },
    },
  };
  orch.workflows.register(wf);
  await orch.runWorkflow("julga", {});
  const kinds = readFileSync(join(orch.runDir, "events.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => String((JSON.parse(l) as Record<string, unknown>).kind));
  return { result: result as AgentResult, seen, kinds };
}

for (const via of ["agent", "worker"] as const) {
  test(`Q34 via ${via}: o schema chega ao prompt e a saída conforme é normalizada`, async () => {
    const { result, seen } = await rodar([complete('{"verdict": "COMPLETE"}')], via);
    expect(result).toMatchObject({ ok: true, output: '{"verdict":"COMPLETE"}' });
    expect(String(seen[0]?.[0]?.content)).toContain("[structured_output]");
  });

  test(`Q34 via ${via}: erro de schema gera 1 nudge e o conserto é aceito`, async () => {
    const { result, kinds, seen } = await rodar(
      [complete('{"verdict":"MAYBE"}'), complete('{"verdict":"INCOMPLETE"}')],
      via,
    );
    expect(result).toMatchObject({ ok: true, output: '{"verdict":"INCOMPLETE"}' });
    expect(kinds.filter((k) => k === "structured_nudge")).toHaveLength(1);
    expect(String(seen[1]?.at(-1)?.content)).toContain("$.verdict");
  });

  test(`Q34 via ${via}: segundo erro falha fechado com reason output_schema`, async () => {
    const { result, kinds } = await rodar([complete("não é json"), complete("{}")], via);
    expect(result).toMatchObject({ ok: false, reason: "output_schema" });
    expect(kinds).toContain("structured_invalid");
  });
}
