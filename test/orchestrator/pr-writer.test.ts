// ADR-0044 (emenda 2026-10-21): o `pr-writer` do repo (perfil + skill `escrita-de-pr` eager)
// recebe os fatos lidos por código e devolve `{title, body}`; saída inválida lança, e quem
// entrega (`writeOrFallback`) cai no texto do report.
import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { PrWriterInput } from "../../src/github/pr-text.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

const REPO = join(import.meta.dir, "..", "..");

function projeto(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-pr-writer-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  mkdirSync(join(d, ".ai", "skills"), { recursive: true });
  cpSync(join(REPO, ".ai", "agents", "pr-writer.md"), join(d, ".ai", "agents", "pr-writer.md"));
  cpSync(join(REPO, ".ai", "skills", "escrita-de-pr"), join(d, ".ai", "skills", "escrita-de-pr"), {
    recursive: true,
  });
  writeFileSync(
    join(d, "config.toml"),
    `[operations]\nbackend = "local"\n[models]\nmain = "fake/m"\n[models.profiles]\npr-writer = "fake/m"\n`,
  );
  return d;
}

const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.001 },
  provider: null,
  ...o,
});
let seq = 0;
const finish = (summary: string): LLMReply =>
  reply({
    toolCalls: [{ id: `c${++seq}`, name: "complete_task", arguments: JSON.stringify({ summary }) }],
  });

async function orchestrator(script: LLMReply[]) {
  const orch = await Orchestrator.create(await loadConfig(projeto()), { echo: false });
  const calls: Message[][] = [];
  orch.llm = {
    defaultModel: "fake/m",
    complete: async (m: Message[]) => {
      calls.push(m.map((x) => ({ ...x })));
      const next = script.shift();
      if (!next) throw new Error("roteiro acabou");
      return next;
    },
  } as never;
  orch.rebuildRegistry();
  return { orch, calls };
}

const INPUT: PrWriterInput = {
  mode: "pr",
  task: "## Goal\nAdd delivery by PR",
  report: "| C1 | feito | src/x.ts:10 |",
  diffStat: " src/x.ts | 3 ++-\n 1 file changed",
  commits: "abc123 feat(x): add delivery",
  recentSubjects: "feat(config): preços do catálogo\nfix(integração p1): revisão",
  issue: { number: 7, close: true },
};

test("pr-writer devolve {title, body}; a skill eager e os fatos chegam ao modelo", async () => {
  const out = {
    title: "feat(integrate): entrega por PR",
    body: "## Resumo\nEntrega.\n\nCloses #7",
  };
  const { orch, calls } = await orchestrator([finish(JSON.stringify(out))]);
  expect(await orch.writePr(INPUT)).toEqual(out);
  const all = JSON.stringify(calls[0]);
  expect(all).toContain("Writing a PR");
  expect(all).toContain("src/x.ts | 3");
  expect(all).toContain("abc123 feat(x): add delivery");
  expect(all).toContain("Closes #7");
  expect(all).toContain("PULL_REQUEST");
});

test("pr-writer com saída fora do schema (duas vezes) lança", async () => {
  const { orch } = await orchestrator([finish("não é json"), finish('{"title":""}')]);
  await expect(orch.writePr(INPUT)).rejects.toThrow("pr-writer");
});
