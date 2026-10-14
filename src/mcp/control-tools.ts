// decisão: ADR-0025 (ferramentas hx_start/status/wait/report/runs/interrupt)
// SPEC-0013 Q56: as ferramentas de controle assíncrono do MCP (texto para o modelo, em inglês —
// .ai/PROMPTING.md). Cada chamada responde em segundos: o run roda destacado e é consultado aos poucos.
import type { RunControl, RunRef, StartArgs } from "./control.ts";

const runRefProps = {
  run_id: {
    type: "string",
    description: "Run id returned by hx_start (e.g. 20261005T230000-abc123).",
  },
  project_dir: {
    type: "string",
    description: "Absolute path of the project (or git worktree) where the run was started.",
  },
} as const;

export const CONTROL_TOOLS = [
  {
    name: "hx_start",
    description:
      "Start an hx run in the background and return its run_id at once. The run is a detached process: it keeps going if this MCP session ends, applies the project's own sandbox, resource limits and permission mode, and is followed with hx_status / hx_wait / hx_report. Use mode 'agentic' (default) for a manager that delegates to workers, or 'workflow' for the implement/validate/review workflow.",
    inputSchema: {
      type: "object",
      properties: {
        project_dir: {
          type: "string",
          description: "Absolute path of a git repository (or one of its worktrees) to run in.",
        },
        task: { type: "string", description: "Task text. Give this or task_file." },
        task_file: {
          type: "string",
          description:
            "Path of a task file (relative to project_dir), e.g. docs/tarefas/F4-evals.md.",
        },
        mode: { type: "string", enum: ["agentic", "workflow"], default: "agentic" },
        workflow: {
          type: "string",
          description: "Workflow name when mode is 'workflow' (default: implement).",
        },
        permission_mode: { type: "string", enum: ["strict", "auto"] },
        images: {
          type: "array",
          items: { type: "string" },
          description:
            "Image files (PNG, JPEG, WebP or GIF; paths relative to project_dir) attached to the task, e.g. a screenshot of the bug.",
        },
      },
      required: ["project_dir"],
    },
  },
  {
    name: "hx_status",
    description:
      "Report a run's short name and state (running, paused, finished, stopped; `pausing: true` while a cooperative pause is requested but the run has not reached its next boundary yet), outcome, failure class, elapsed time, age of the last event, cost and tokens so far, and its last events in short form (never prompts or model outputs).",
    inputSchema: { type: "object", properties: runRefProps, required: ["run_id", "project_dir"] },
  },
  {
    name: "hx_wait",
    description:
      "Wait until a run finishes or timeout_s passes (max 300), then return its status. Waiting never holds or stops the run; call again to keep waiting.",
    inputSchema: {
      type: "object",
      properties: { ...runRefProps, timeout_s: { type: "number", default: 120, maximum: 300 } },
      required: ["run_id", "project_dir"],
    },
  },
  {
    name: "hx_report",
    description:
      "Return a finished run's report.json and, for agentic runs, the manager's final message (the criteria table). Returns finished=false while the run is still going.",
    inputSchema: { type: "object", properties: runRefProps, required: ["run_id", "project_dir"] },
  },
  {
    name: "hx_inspect",
    description:
      "Read a run's trace (running or finished) summarised for an orchestrator: per-agent LLM calls, tool calls and failures, cost, every delegated or team child with its outcome, the failed tool calls and the most recent events. Never returns prompts or model outputs. Use it when hx_status shows a run stalling, failing or spending more than expected.",
    inputSchema: {
      type: "object",
      properties: {
        ...runRefProps,
        agent: {
          type: "string",
          description: "Profile name to focus failures and recent events on.",
        },
        last: { type: "number", default: 15, maximum: 50 },
      },
      required: ["run_id", "project_dir"],
    },
  },
  {
    name: "hx_runs",
    description:
      "List the project's recent runs, including runs in its git worktrees, newest first, with a short name, state, outcome, task and cost.",
    inputSchema: {
      type: "object",
      properties: {
        project_dir: { type: "string", description: "Absolute path of the project." },
        include_worktrees: { type: "boolean", default: true },
        limit: { type: "number", default: 20 },
      },
      required: ["project_dir"],
    },
  },
  {
    name: "hx_interrupt",
    description:
      "Stop a running run cleanly (same path as Ctrl+C: it ends as halted_user with its report written and can be resumed with `hx resume`). Safe to repeat: a finished run is left untouched.",
    inputSchema: { type: "object", properties: runRefProps, required: ["run_id", "project_dir"] },
  },
  {
    name: "hx_pause",
    description:
      "Freeze a running run so it uses no CPU, model calls or wall time until hx_continue. The run's processes are frozen in place (cgroup freezer, or SIGSTOP when the run has no scope of its own); paused time does not count toward its wall-clock or idle limits. Runs hosted inside another process (in-process MCP workflows, the interactive session) are never frozen: the pause is cooperative and takes effect at the next iteration or tool boundary, after any model call or command already in flight finishes; hx_status shows pausing until then. Safe to repeat. Returns a plain message.",
    inputSchema: { type: "object", properties: runRefProps, required: ["run_id", "project_dir"] },
  },
  {
    name: "hx_continue",
    description:
      "Resume a run paused with hx_pause. A model request that was in flight when the run froze may time out and is retried once. Returns a plain message.",
    inputSchema: { type: "object", properties: runRefProps, required: ["run_id", "project_dir"] },
  },
  {
    name: "hx_delete_run",
    description:
      "Delete a run's directory (.ai/runs/<run_id>, trace, report and snapshot) and mark it deleted in hx's run index. A running or paused run is refused unless force is true, which interrupts it first. Cannot be undone. Returns a plain message.",
    inputSchema: {
      type: "object",
      properties: {
        ...runRefProps,
        force: {
          type: "boolean",
          default: false,
          description: "Interrupt a running or paused run, then delete it.",
        },
      },
      required: ["run_id", "project_dir"],
    },
  },
  {
    name: "hx_forget_project",
    description:
      "Forget a project in hx's run index and the observatório, so it stops being listed; its runs stay on disk unless delete_runs is true, which first deletes every run directory (.ai/runs/<run_id>) of the project and its git worktrees. Project files, .git and docs are never touched. A running or paused run is refused unless force is true, and then nothing is forgotten. A newer run in the project brings it back. Returns a plain message.",
    inputSchema: {
      type: "object",
      properties: {
        project_dir: {
          type: "string",
          description: "Absolute path of the project root to forget.",
        },
        delete_runs: {
          type: "boolean",
          default: false,
          description: "Also delete the project's run directories (cannot be undone).",
        },
        force: {
          type: "boolean",
          default: false,
          description: "With delete_runs, interrupt running or paused runs, then delete them.",
        },
      },
      required: ["project_dir"],
    },
  },
] as const;

export const CONTROL_TOOL_NAMES: ReadonlySet<string> = new Set(CONTROL_TOOLS.map((t) => t.name));

function requireString(args: Record<string, unknown>, key: string): string {
  const v = args[key];
  if (typeof v !== "string" || !v.trim()) throw new Error(`argument '${key}' is required (string)`);
  return v;
}

function ref(args: Record<string, unknown>): RunRef {
  return { run_id: requireString(args, "run_id"), project_dir: requireString(args, "project_dir") };
}

/** Resultado em texto simples, nunca exceção (`ok: false` com o motivo). */
async function plain(
  fn: () => { ok: boolean; message: string } | Promise<{ ok: boolean; message: string }>,
): Promise<Record<string, unknown>> {
  try {
    return { ...(await fn()) };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

/** Executa uma ferramenta de controle; erros de argumento viram exceção (o servidor marca isError). */
export async function callControlTool(
  control: RunControl,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  switch (name) {
    case "hx_start": {
      const start: StartArgs = { project_dir: requireString(args, "project_dir") };
      if (typeof args.task === "string") start.task = args.task;
      if (typeof args.task_file === "string") start.task_file = args.task_file;
      if (args.mode === "agentic" || args.mode === "workflow") start.mode = args.mode;
      if (typeof args.workflow === "string") start.workflow = args.workflow;
      if (typeof args.permission_mode === "string") start.permission_mode = args.permission_mode;
      // SPEC-0015 I2
      if (args.images !== undefined) {
        if (!Array.isArray(args.images) || !args.images.every((p) => typeof p === "string"))
          throw new Error("argument 'images' must be an array of strings");
        start.images = args.images;
      }
      return { ...(await control.start(start)) };
    }
    case "hx_status":
      return { ...control.status(ref(args)) };
    case "hx_wait":
      return {
        ...(await control.wait(
          ref(args),
          typeof args.timeout_s === "number" ? args.timeout_s : 120,
        )),
      };
    case "hx_report":
      return { ...control.report(ref(args)) };
    case "hx_inspect":
      return {
        ...control.inspect(ref(args), {
          ...(typeof args.agent === "string" && args.agent ? { agent: args.agent } : {}),
          ...(typeof args.last === "number" ? { last: args.last } : {}),
        }),
      };
    case "hx_runs":
      return {
        runs: control.runs({
          project_dir: requireString(args, "project_dir"),
          ...(typeof args.include_worktrees === "boolean"
            ? { include_worktrees: args.include_worktrees }
            : {}),
          ...(typeof args.limit === "number" ? { limit: args.limit } : {}),
        }),
      };
    case "hx_interrupt":
      return { ...control.interrupt(ref(args)) };
    // Pausa, continuação e remoção nunca lançam: argumento ruim ou falha vira mensagem.
    case "hx_pause":
      return plain(() => control.pause(ref(args)));
    case "hx_continue":
      return plain(() => control.resume(ref(args)));
    case "hx_delete_run":
      return plain(() => control.deleteRun(ref(args), args.force === true));
    case "hx_forget_project":
      return plain(() =>
        control.forgetProject(requireString(args, "project_dir"), {
          deleteRuns: args.delete_runs === true,
          force: args.force === true,
        }),
      );
    default:
      throw new Error(`unknown control tool: ${name}`);
  }
}
