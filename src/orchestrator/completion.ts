// Fase de conclusão do `--agentic` (R1/R7/R8 do desenho dos juízes): antes de um run terminar
// `completed`, o próprio orquestrador roda o `completion-judge` sobre o workspace final. O juiz
// recebe só a tarefa original, o commit base, o diff e a checagem de adulteração feita em código;
// nunca o relato nem o transcript do gerente ou dos filhos (a narrativa do executor é alegação,
// não evidência). Juiz que não decide (erro, schema, iterações, família bloqueada) não conclui.
// decisão: ADR-0032
import { LLMError } from "../kernel/llm.ts";
import { buildOperations } from "../operations/factory.ts";
import { taskBlock } from "../prompts/run-context.ts";
import { runStructured } from "../subagents/structured.ts";
import { tamperBlock, tamperCheck } from "../validation/tamper.ts";
import { type FailureClass, llmFailureClass } from "../workflows/types.ts";
import { type RepoDiff, type Shell, changedFiles, formatDiff, repoDiff } from "./handoff.ts";
import type { OrchestratorWiring } from "./types.ts";

export const COMPLETION_JUDGE = "completion-judge";

export type CompletionHost = Pick<
  OrchestratorWiring,
  | "cfg"
  | "log"
  | "profiles"
  | "withEagerSkills"
  | "toolsOf"
  | "runnerFor"
  | "budgetFor"
  | "runContextFor"
>;

export interface CompletionJudgement {
  verdict: "COMPLETE" | "INCOMPLETE" | "BLOCKED" | "FAILED";
  /** `missing` do juiz (inglês, imperativo); vazio em `COMPLETE` e em `FAILED`. */
  missing: string;
  /** `FAILED`: por que o juiz não deu veredito. */
  reason?: string;
  /** `FAILED` por erro do provedor: a classe do erro HTTP (senão o run fica em `agent`). */
  failureClass?: FailureClass;
}

/** Ligado por padrão quando existe o perfil; `[agentic] completion_judge = false` desliga. */
export function completionJudgeEnabled(host: Pick<CompletionHost, "cfg" | "profiles">): boolean {
  return host.cfg.agentic.completionJudge && Boolean(host.profiles()[COMPLETION_JUDGE]);
}

/** HEAD no início do run, pelo `Operations` (vale em ssh/container); undefined sem commit. */
export async function headSha(sh: Shell): Promise<string | undefined> {
  try {
    const r = await sh("git rev-parse --verify -q 'HEAD^{commit}'");
    const sha = r.stdout.trim().toLowerCase();
    return r.exitCode === 0 && /^[0-9a-f]{40}$/.test(sha) ? sha : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Mensagem ao juiz: `<task>` com a tarefa ORIGINAL do operador, `Base:`, a checagem de
 * adulteração e o diff desde a base. Nenhum relatório de agente entra aqui (R8).
 */
export function completionRequest(
  task: string,
  base: string | undefined,
  diff: RepoDiff,
  integrity: string,
): string {
  const baseLine = base
    ? `Base: ${base}`
    : "Base: unknown (the run did not start from a git commit); use `git status` and `git diff`.";
  const changes = formatDiff(diff) || "## Current repository diff\n\n(no change since Base)";
  return [
    taskBlock(task),
    "## Context (from the orchestrator)",
    baseLine,
    "Other agents did this work. Their reports and transcripts are withheld on purpose: judge only what you read and run yourself in the workspace.",
    integrity,
    changes,
  ].join("\n\n");
}

/** Roda o `completion-judge` no workspace atual; nunca lança (falha vira `FAILED`). */
export async function judgeCompletion(
  host: CompletionHost,
  run: { task: string; base: string | undefined },
): Promise<CompletionJudgement> {
  const base = host.profiles()[COMPLETION_JUDGE];
  if (!base) return { verdict: "FAILED", missing: "", reason: "no completion-judge profile" };
  const ops = buildOperations(host.cfg.projectRoot, host.cfg.operations);
  const sh: Shell = (cmd) => ops.run(cmd, host.cfg.operations.timeout);
  const diff = await repoDiff(sh, run.base);
  const files = await changedFiles(sh, run.base);
  const available = !diff.error && files !== null;
  // R7: a lista sai do diff, em código; o evento a registra mesmo que o juiz falhe depois.
  const tamper = tamperCheck(files ?? [], diff.diff);
  host.log.emit("completion_tamper_check", {
    base: run.base ?? null,
    available,
    files: tamper.files,
    skips: tamper.skips,
  });
  const profile = host.withEagerSkills(base);
  const budget = host.budgetFor({ fraction: 0.3 });
  const child = host.runnerFor(profile, 1, { budget });
  const tools = host.toolsOf(profile);
  const runContext = host.runContextFor({
    workflow: "agentic",
    phase: "COMPLETION",
    profile,
    tools,
    budget,
    position: {
      now: "the orchestrator's completion phase of an --agentic run: decide whether <task> is done in the workspace as it is now",
      next: "COMPLETE lets the run end as completed; INCOMPLETE sends `missing` to the manager for another round while rounds remain; otherwise, and on BLOCKED, the run ends as not completed",
      expects: "only the JSON your output_schema describes, through complete_task",
    },
  });
  const message = completionRequest(run.task, run.base, diff, tamperBlock(tamper, available));
  const failed = (reason: string): CompletionJudgement => {
    host.log.emit("completion_judge", { verdict: "FAILED", reason: reason.slice(0, 300) });
    return { verdict: "FAILED", missing: "", reason: reason.slice(0, 300) };
  };
  let res: Awaited<ReturnType<typeof runStructured>>;
  try {
    res = await runStructured(child, profile, tools, message, host.log, {
      extraContext: runContext,
    });
  } catch (e) {
    // ADR-0030: sem modelo de outra família o cliente lança `BLOCKED: …`; aqui não conclui.
    const out = failed(e instanceof Error ? e.message : String(e));
    return e instanceof LLMError ? { ...out, failureClass: llmFailureClass(e.status) } : out;
  }
  if (!res.ok) return failed(res.reason || "not_ok");
  let parsed: { verdict?: unknown; missing?: unknown; integrity?: { status?: unknown } };
  try {
    parsed = JSON.parse(res.output);
  } catch {
    return failed("output_schema");
  }
  const verdict = parsed.verdict;
  if (verdict !== "COMPLETE" && verdict !== "INCOMPLETE" && verdict !== "BLOCKED") {
    return failed("output_schema");
  }
  const missing = typeof parsed.missing === "string" ? parsed.missing : "";
  host.log.emit("completion_judge", {
    verdict,
    missing: missing.slice(0, 2000),
    integrity: String(parsed.integrity?.status ?? ""),
  });
  return { verdict, missing };
}

/** Turno de follow-up do gerente com o `missing` do juiz (inglês: texto entre agentes). */
export function completionFollowUp(missing: string): string {
  return [
    "[completion_judge] An independent completion judge checked the workspace: the task is NOT complete (verdict INCOMPLETE). The run cannot end as completed yet.",
    "Do what is missing below, verify it, commit, and then finish again:",
    missing.trim() || "(the judge gave no detail; re-check every criterion of the task)",
  ].join("\n\n");
}
