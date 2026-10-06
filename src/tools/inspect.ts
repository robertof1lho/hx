// `run_inspect`: o orquestrador lê o trace do próprio run (filhos, falhas, custo) sem LLM.
import { formatInspection, inspectRun } from "../observability/run-inspect.ts";
import type { Tool } from "./registry.ts";

export function inspectTools(runDir: string): Tool[] {
  return [
    {
      name: "run_inspect",
      description:
        "Read this run's trace without spending tokens on a model: per-agent LLM calls, tool calls " +
        "and failures, cost, every delegated or team child with its outcome, failed tool calls " +
        "and the most recent events. Use it after a child returns, when a child report looks " +
        "thin or wrong, and before deciding to retry, re-delegate or commit.",
      parameters: {
        type: "object",
        properties: {
          agent: {
            type: "string",
            description: "Profile name to focus failures and recent events on (e.g. implementer).",
          },
          last: {
            type: "number",
            description: "How many recent events to show (default 15, max 50).",
          },
        },
      },
      mutates: false,
      fn: (args) =>
        formatInspection(
          inspectRun(runDir, {
            ...(typeof args.agent === "string" && args.agent ? { agent: args.agent } : {}),
            ...(typeof args.last === "number" ? { last: args.last } : {}),
          }),
        ),
    },
  ];
}
