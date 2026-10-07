// Validação real (observatório): (1) um run que falhou na preparação (perfil `main` ausente)
// gravou run_start e nunca run_end/report.json — o painel o mostrava "em andamento" para
// sempre; (2) o evento `review` cortava as notas em 400 caracteres e o motivo da reprovação
// (no fim das notas) não aparecia no registro nem no Langfuse.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config/index.ts";
import type { LLMReply } from "../../src/kernel/llm.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

function projeto(perfis: Record<string, string>): string {
  const d = mkdtempSync(join(tmpdir(), "hx-runend-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  for (const [n, tools] of Object.entries(perfis)) {
    writeFileSync(
      join(d, ".ai", "agents", `${n}.md`),
      `---\nname: ${n}\ndescription: d\ntools: ${tools}\n---\nprompt de ${n}\n`,
    );
  }
  writeFileSync(
    join(d, "config.toml"),
    `[operations]\nbackend = "local"\n[models]\nmain = "fake/coder"\nreviewer = "fake/reviewer"\n[validation]\nreview_enabled = true\n[[validation.gates]]\nname = "testes"\ncmd = "test -f feito.txt"\n`,
  );
  Bun.spawnSync(["git", "init", "-q"], { cwd: d });
  return d;
}

const reply = (o: Partial<LLMReply>): LLMReply => ({
  content: null,
  toolCalls: [],
  raw: null,
  usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.0001 },
  provider: null,
  ...o,
});

class ScriptedLLM {
  defaultModel = "fake/coder";
  constructor(private readonly replies: LLMReply[]) {}
  async complete(): Promise<LLMReply> {
    const r = this.replies.shift();
    if (!r) throw new Error("roteiro esgotado");
    return r;
  }
}

async function orchWith(dir: string, llm: unknown): Promise<Orchestrator> {
  const orch = new Orchestrator(await loadConfig(dir), { echo: false });
  orch.llm = llm as never;
  orch.rebuildRegistry();
  return orch;
}

const eventos = (runDir: string) =>
  readFileSync(join(runDir, "events.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);

test("RE.1: falha na preparação (perfil main ausente) grava run_end e report.json", async () => {
  const dir = projeto({ reviewer: "read_file" });
  const orch = await orchWith(dir, new ScriptedLLM([]));
  await expect(orch.run("crie feito.txt")).rejects.toThrow(/main/);
  const kinds = eventos(orch.runDir).map((e) => e.kind);
  expect(kinds).toContain("run_start");
  expect(kinds).toContain("run_end");
  const report = JSON.parse(readFileSync(join(orch.runDir, "report.json"), "utf8"));
  expect(report.outcome).toBe("failed_exception");
  expect(String(report.error)).toMatch(/main/);
  expect(report.failureClass).toBe("config");
});

test("RE.2: o evento review guarda as notas inteiras (o motivo vem no fim)", async () => {
  const dir = projeto({ main: "write_file, read_file", reviewer: "read_file" });
  const longas = `REJECTED\n${"| 1 | critério | atendido | evidência |\n".repeat(40)}MOTIVO-NO-FIM: arquivo fora do escopo`;
  const llm = new ScriptedLLM([
    reply({
      toolCalls: [
        {
          id: "w",
          name: "write_file",
          arguments: JSON.stringify({ path: "feito.txt", content: "ok" }),
        },
      ],
    }),
    reply({ content: "pronto" }),
    reply({ content: longas }),
  ]);
  const orch = await orchWith(dir, llm);
  await orch.run("crie feito.txt").catch(() => undefined);
  const review = eventos(orch.runDir).find((e) => e.kind === "review");
  expect(review).toBeDefined();
  expect(String(review?.notes)).toContain("MOTIVO-NO-FIM");
  expect(existsSync(join(orch.runDir, "report.json"))).toBe(true);
});
