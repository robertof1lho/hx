// SPEC-0013 Q11: roda `hx run` como subprocesso na cópia do repo e extrai a medição
// do resumo impresso (report.json) e do events.jsonl do run.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentResult, AgentRunner, ToolStat } from "./types.ts";

interface HxSummary {
  runId?: string;
  outcome?: string;
  failureClass?: string;
  runDir?: string;
  spend?: Record<string, unknown>;
}

/** O `hx run` imprime logs e, no fim, o resumo JSON indentado a partir de uma linha "{". */
export function parseHxSummary(stdout: string): HxSummary | null {
  const start = stdout.lastIndexOf("\n{\n");
  const text = start >= 0 ? stdout.slice(start + 1) : stdout.trimStart();
  try {
    const v: unknown = JSON.parse(text.trim());
    return typeof v === "object" && v !== null ? (v as HxSummary) : null;
  } catch {
    return null;
  }
}

/** Prefixos de resultado com falha / negado por política (PROMPTING.md), mais os legados pt-BR. */
const ERROR_PREFIXES = ["ERROR", "ERRO"];
const BLOCKED_PREFIXES = ["BLOCKED", "BLOQUEADO"];

/**
 * Conta chamadas por ferramenta e resultados que começam com `ERROR` / `BLOCKED` (ou os
 * legados `ERRO` / `BLOQUEADO`, de runs antigos). Os campos `erro` / `bloqueado` ficam.
 */
export function toolStatsFromEvents(jsonl: string): Record<string, ToolStat> {
  const out: Record<string, ToolStat> = {};
  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue;
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (ev.kind !== "tool_call" || typeof ev.tool !== "string") continue;
    const s = out[ev.tool] ?? { calls: 0, erro: 0, bloqueado: 0 };
    const result = typeof ev.result === "string" ? ev.result : "";
    s.calls += 1;
    if (ERROR_PREFIXES.some((p) => result.startsWith(p))) s.erro += 1;
    if (BLOCKED_PREFIXES.some((p) => result.startsWith(p))) s.bloqueado += 1;
    out[ev.tool] = s;
  }
  return out;
}

/** Q59/M2: `approved` do último evento `review` do events.jsonl; null sem revisão. */
export function reviewVerdictFromEvents(jsonl: string): boolean | null {
  let verdict: boolean | null = null;
  for (const line of jsonl.split("\n")) {
    if (!line.includes('"review"')) continue;
    try {
      const ev = JSON.parse(line) as Record<string, unknown>;
      if (ev.kind === "review" && typeof ev.approved === "boolean") verdict = ev.approved;
    } catch {
      // linha truncada: ignora
    }
  }
  return verdict;
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

export function agentResultFrom(summary: HxSummary | null, eventsJsonl: string): AgentResult {
  if (!summary) {
    return {
      outcome: "error",
      failureClass: "env",
      usdEquivalent: 0,
      tokens: 0,
      tokensCached: 0,
      inputTokens: 0,
      iterations: 0,
      tools: toolStatsFromEvents(eventsJsonl),
      runId: null,
      reviewApproved: reviewVerdictFromEvents(eventsJsonl),
    };
  }
  const sp = summary.spend ?? {};
  const outcome = summary.outcome ?? "error";
  return {
    outcome,
    failureClass: summary.failureClass ?? (outcome === "completed" ? null : "agent"),
    usdEquivalent: num(sp.usdEquivalent),
    tokens: num(sp.tokens),
    tokensCached: num(sp.tokensCached),
    inputTokens: num(sp.inputTokens),
    iterations: num(sp.llmCalls),
    tools: toolStatsFromEvents(eventsJsonl),
    runId: summary.runId ?? null,
    reviewApproved: reviewVerdictFromEvents(eventsJsonl),
  };
}

/** Runner real: `bun <hx>/src/cli.ts run [--ui] <tarefa> --root <workdir>`. */
/** `agentic`: cada caso roda `hx run --agentic` (manager), para medir o que só o modo agêntico exercita. */
export function hxAgent(
  hxCli: string,
  opts: { budgetUsd?: string; agentic?: boolean } = {},
): AgentRunner {
  return async (task, workdir, { ui, env }) => {
    const args = ["bun", hxCli, "run", task, "--root", workdir];
    if (ui) args.push("--ui");
    if (opts.budgetUsd) args.push("--budget-usd", opts.budgetUsd);
    if (opts.agentic) args.push("--agentic");
    // Q59/A70: `env` explícito. O `hx eval` governado grava HX_RUN_TOKEN no process.env (Q48) e o
    // Bun.spawn sem `env` não vê essa mutação: o filho tentava a trava da máquina e era recusado.
    const proc = Bun.spawn(args, {
      cwd: workdir,
      env: { ...process.env, ...(env ?? {}) },
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    const summary = parseHxSummary(stdout);
    const events =
      summary?.runDir && existsSync(join(summary.runDir, "events.jsonl"))
        ? readFileSync(join(summary.runDir, "events.jsonl"), "utf8")
        : "";
    const r = agentResultFrom(summary, events);
    return summary ? r : { ...r, stderrTail: stderr.trim().split("\n").slice(-20).join("\n") };
  };
}
