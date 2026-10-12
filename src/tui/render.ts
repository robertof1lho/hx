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
  "interactive_session_state",
  "llm_call",
  "llm_start",
  "usage_estimated",
]);

function short(v: unknown, n = 80): string {
  const s = String(v);
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`;
}

export function withoutAnsi(value: string): string {
  let result = "";
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) === 27 && value[index + 1] === "[") {
      index += 2;
      while (index < value.length) {
        const code = value.charCodeAt(index);
        if (code >= 64 && code <= 126) break;
        index += 1;
      }
    } else if (value.charCodeAt(index) === 27 && value[index + 1] === "]") {
      // OSC (título, hyperlink): termina em BEL ou ST (ESC \); sem terminador
      // consome até o fim.
      index += 2;
      while (index < value.length) {
        if (value.charCodeAt(index) === 7) break;
        if (value.charCodeAt(index) === 27 && value[index + 1] === "\\") {
          index += 1;
          break;
        }
        index += 1;
      }
    } else {
      result += value[index];
    }
  }
  return result;
}

function argsOf(value: unknown): Record<string, unknown> {
  try {
    const parsed = JSON.parse(String(value));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function outputSummary(value: unknown): string {
  const lines = withoutAnsi(String(value ?? ""))
    .replaceAll("\r", "")
    .split("\n")
    .filter(Boolean);
  if (!lines.length) return "";
  const shown = lines.slice(0, 2);
  const body = shown.map((line, index) => `${index === 0 ? "  └ " : "    "}${short(line, 140)}`);
  if (lines.length > shown.length) body.push(`    … +${lines.length - shown.length} linhas`);
  return `\n${body.join("\n")}`;
}

function toolActivity(rec: Record<string, unknown>): RenderLine | null {
  const tool = String(rec.tool ?? "ferramenta");
  const args = argsOf(rec.args);
  const result = String(rec.result ?? "");
  const failed = /(?:^|\n)(?:ERRO|ERROR|FALHOU|FAILED)\b/i.test(withoutAnsi(result));
  if (tool === "delegate") {
    return {
      text: `• Agent ${String(args.agent ?? "subagente")} ${failed ? "failed" : "finished"}${outputSummary(result)}`,
      color: failed ? "red" : "green",
    };
  }
  const labels: Record<string, string> = {
    run_command: `Ran ${String(args.command ?? "comando")}`,
    read_file: `Read ${String(args.path ?? "arquivo")}`,
    write_file: `Edited ${String(args.path ?? "arquivo")}`,
    edit_file: `Edited ${String(args.path ?? "arquivo")}`,
    find_files: `Searched ${String(args.glob ?? "arquivos")}`,
    grep: `Searched ${String(args.pattern ?? args.query ?? "texto")}`,
    list_dir: `Listed ${String(args.path ?? ".")}`,
    spawn_team: "Started agent team",
  };
  return {
    text: `• ${labels[tool] ?? `${tool} ${short(rec.args, 100)}`}${outputSummary(result)}`,
    color: failed ? "red" : undefined,
    dim: !failed,
  };
}

export function eventToLine(rec: Record<string, unknown>): RenderLine | null {
  const kind = String(rec.kind ?? "");
  if (kind === "interactive_session_start") {
    return { text: `❯ ${String(rec.task ?? "")}`, color: "cyan", bold: true };
  }
  if (kind === "interactive_session_response") {
    return { text: String(rec.text ?? "") };
  }
  if (kind === "interactive_session_error") {
    return { text: `⚠ ${String(rec.text ?? "Falha no runtime")}`, color: "yellow", bold: true };
  }
  if (HIDDEN.has(kind)) return null;

  if (kind === "tool_call") {
    return toolActivity(rec);
  }
  if (kind === "delegate") {
    return {
      text: `• Delegated to ${String(rec.agent ?? "subagente")}\n  └ ${short(rec.task, 160)}`,
      color: "cyan",
    };
  }
  if (kind === "spawn_team") {
    return { text: `• Started ${Number(rec.n) || 0} workers`, color: "cyan" };
  }
  if (kind === "agent_start") {
    if ((rec.depth ?? 0) === 0) return null;
    return { text: `  ↳ ${rec.agent} working…`, color: "cyan" };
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
  if (res.outcome === "failed" && res.text) parts.push(res.text);
  return parts.join("  ·  ");
}
