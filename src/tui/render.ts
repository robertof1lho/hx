// paridade: reference/harness/tui/render.py
import type { SendResult } from "../orchestrator/session.ts";

export interface RenderLine {
  text: string;
  color?: "cyan" | "magenta" | "green" | "red" | "yellow";
  dim?: boolean;
  bold?: boolean;
}

const HIDDEN = new Set([
  "run_start",
  "run_end",
  "session_open",
  "agent_done",
  "agent_settled",
  "agentic_run_start",
  "agentic_run_end",
  "context_compacted",
]);

function short(v: unknown, n = 80): string {
  const s = String(v);
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`;
}

export function eventToLine(rec: Record<string, unknown>): RenderLine | null {
  const kind = String(rec.kind ?? "");
  if (HIDDEN.has(kind)) return null;

  if (kind === "tool_call") {
    return { text: `● ${rec.tool} ${short(rec.args)}`, dim: true };
  }
  if (kind === "agent_start") {
    if ((rec.depth ?? 0) === 0) return null;
    return { text: `↳ ${rec.agent}`, color: "cyan" };
  }
  if (kind === "llm_call") {
    return {
      text: `· ${rec.agent} · iteração ${rec.iteration} (${rec.model})`,
      dim: true,
    };
  }
  if (kind === "steering_injected") {
    return { text: `→ [steering] ${short(rec.text)}`, color: "magenta" };
  }
  if (kind === "validation") {
    return { text: `validação: ${rec.summary}`, color: rec.passed ? "green" : "red" };
  }
  if (kind === "budget_warning") {
    return {
      text: `⚠ ${rec.limit} — $${rec.usd} estimado, ${rec.tokens} tokens`,
      color: "yellow",
    };
  }
  if (kind === "budget_stop" || kind === "review_inconclusive") {
    return { text: `${kind}: ${short(rec.limit ?? rec.reason)}`, color: "yellow" };
  }
  if (kind === "review" || kind === "review_sem_veredito") {
    return { text: `revisor: ${rec.approved ? "APROVADO" : "REPROVADO"}`, bold: true };
  }
  if (kind === "interrupted") {
    return { text: "⏸ interrompido", color: "yellow" };
  }
  return { text: kind, dim: true };
}

export function resultSummary(res: SendResult): string {
  const parts: string[] = [res.outcome];
  if (res.gateSummary) parts.push(`gates: ${res.gateSummary}`);
  return parts.join("  ·  ");
}
