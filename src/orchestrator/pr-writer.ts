// decisão: ADR-0044 (emenda 2026-10-21)
// O `pr-writer` escreve título e corpo da entrega (PR ou corpo do merge `--no-ff`) a partir de
// fatos lidos por código: a tarefa, o resumo do report, o diff --stat, os commits do run e os
// assuntos recentes do alvo. Só lê; não decide nada da entrega. Falha aqui lança: quem chama
// (`writeOrFallback`) cai no texto do report e entrega do mesmo jeito.
import type { PrText, PrWriterInput } from "../github/pr-text.ts";
import { taskBlock } from "../prompts/run-context.ts";
import { runStructured } from "../subagents/structured.ts";
import type { OrchestratorWiring } from "./types.ts";

export const PR_WRITER = "pr-writer";

export type PrWriterHost = Pick<
  OrchestratorWiring,
  "log" | "profiles" | "withEagerSkills" | "toolsOf" | "runnerFor" | "budgetFor" | "runContextFor"
>;

const fence = (text: string): string => `\`\`\`\n${text.trim() || "(empty)"}\n\`\`\``;

/** Mensagem ao `pr-writer` (inglês: texto para modelo); os fatos vão literais, em blocos. */
export function prWriterRequest(input: PrWriterInput): string {
  const what =
    input.mode === "pr"
      ? "Write the title and body of the pull request that delivers this run."
      : "Write the title and body that go under the subject of the `--no-ff` merge commit that delivers this run.";
  return [
    ...(input.task ? [taskBlock(input.task)] : []),
    "## Context",
    what,
    "Every fact below was read by hx code; use only these facts and the files you read.",
    `## Run report\n\n${input.report.trim() || "(empty)"}`,
    `## Diff stat (base...run)\n\n${fence(input.diffStat)}`,
    `## Commits of the run\n\n${fence(input.commits)}`,
    `## Recent commit subjects on the target\n\n${fence(input.recentSubjects)}`,
    ...(input.issue
      ? [
          `## Linked issue\n\nEnd the body with the line \`${input.issue.close ? "Closes" : "Refs"} #${input.issue.number}\`.`,
        ]
      : []),
  ].join("\n\n");
}

/** Roda o `pr-writer`; lança quando não há perfil, o run falha ou o JSON não serve. */
export async function writePrText(host: PrWriterHost, input: PrWriterInput): Promise<PrText> {
  const base = host.profiles()[PR_WRITER];
  if (!base) throw new Error("no pr-writer profile");
  const profile = host.withEagerSkills(base);
  const budget = host.budgetFor({ fraction: 0.1 });
  const child = host.runnerFor(profile, 1, { budget });
  const tools = host.toolsOf(profile);
  const runContext = host.runContextFor({
    workflow: "delivery",
    phase: input.mode === "pr" ? "PULL_REQUEST" : "MERGE_MESSAGE",
    profile,
    tools,
    budget,
    position: {
      now: "the run is approved and hx is delivering it; you write the delivery text",
      next: "hx code uses your title and body verbatim; if you fail, hx uses the run report instead",
      expects: "only the JSON your output_schema describes, through complete_task",
    },
  });
  const res = await runStructured(child, profile, tools, prWriterRequest(input), host.log, {
    extraContext: runContext,
  });
  if (!res.ok) throw new Error(`pr-writer: ${res.reason || "not_ok"}`);
  const parsed = JSON.parse(res.output) as { title?: unknown; body?: unknown };
  if (typeof parsed.title !== "string" || typeof parsed.body !== "string")
    throw new Error("pr-writer: output_schema");
  host.log.emit("pr_writer", { mode: input.mode, title: parsed.title.slice(0, 200) });
  return { title: parsed.title, body: parsed.body };
}
