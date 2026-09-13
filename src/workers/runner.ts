import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { EventLog } from "../kernel/events.ts";
import type { AgentResult } from "../kernel/loop.ts";
import type { Runner } from "../kernel/runners.ts";
import { JailOperations } from "../operations/jail.ts";
import type { Operations } from "../operations/local.ts";
import type { Skill } from "../skills/loader.ts";
import type { AgentProfile } from "../subagents/profiles.ts";
import { Sandbox, fsTools } from "../tools/fs.ts";
import { type Tool, ToolRegistry } from "../tools/registry.ts";
import { searchTools } from "../tools/search.ts";
import { shellTools } from "../tools/shell.ts";
import { type WorkerGrant, resolveWorkerCapabilities } from "./capabilities.ts";
import { loadWorkerPolicies } from "./config.ts";

export type WorkerRequest =
  | { kind: "context.read_file"; path: string; reason: string }
  | { kind: "context.search"; query: string; reason: string }
  | { kind: "capability.path"; access: "read" | "write"; path: string; reason: string }
  | { kind: "capability.command"; command: string; reason: string }
  | { kind: "capability.network"; target: string; reason: string };

export type OrchestratorResponse =
  | { status: "provided"; content: string; truncated: boolean }
  | { status: "granted"; grant: Record<string, unknown> }
  | { status: "denied"; reason: string }
  | { status: "delegated"; workerId: string };

export interface WorkerRunOptions {
  task: string;
  grant?: WorkerGrant;
}

export interface WorkerRunnerDeps {
  root: string;
  ops: Operations;
  log: EventLog;
  profiles: Record<string, AgentProfile>;
  skills: Record<string, Skill>;
  skillsTools: Tool[];
  runnerFor(profile: AgentProfile): Runner;
  extraContext: string;
}

function scopedSkillTool(skills: Record<string, Skill>, allowed: string[]): Tool {
  return {
    name: "skill_open",
    description: "Carrega uma skill permitida para este worker.",
    parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    fn(args): string {
      const name = String(args.name ?? "");
      if (!allowed.includes(name)) return "BLOQUEADO: skill não concedida a este worker.";
      const skill = skills[name];
      return skill
        ? `# SKILL: ${skill.name}\n\n${skill.body}`
        : `ERRO: skill '${name}' não existe.`;
    },
  };
}

function responseTool(workerId: string, sandbox: Sandbox, log: EventLog): Tool {
  return {
    name: "request_orchestrator",
    description: "Envia um pedido tipado e limitado ao Orchestrator.",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string" },
        path: { type: "string" },
        query: { type: "string" },
        access: { type: "string" },
        command: { type: "string" },
        target: { type: "string" },
        reason: { type: "string" },
      },
      required: ["kind", "reason"],
    },
    fn(args): string {
      const kind = String(args.kind ?? "");
      const reason = String(args.reason ?? "").slice(0, 500);
      const requestKind = [
        "context.read_file",
        "context.search",
        "capability.path",
        "capability.command",
        "capability.network",
      ].includes(kind)
        ? kind
        : "invalid";
      const target = String(args.path ?? args.query ?? args.command ?? args.target ?? "").slice(
        0,
        500,
      );
      log.emit("worker_message_requested", { workerId, requestKind, target, reason });
      let response: OrchestratorResponse;
      if (kind === "context.read_file" && typeof args.path === "string" && reason) {
        try {
          const text = readFileSync(sandbox.resolve(args.path), "utf8");
          const content = text.slice(0, 40_000);
          response = { status: "provided", content, truncated: content.length < text.length };
        } catch {
          response = {
            status: "denied",
            reason: "arquivo fora da capacidade efetiva ou indisponível",
          };
        }
      } else if (requestKind === "invalid" || !reason) {
        response = { status: "denied", reason: "pedido inválido" };
      } else {
        response = {
          status: "denied",
          reason: "ampliação de capacidade exige reiniciar worker com grant permitido",
        };
      }
      log.emit("orchestrator_message_responded", {
        workerId,
        status: response.status,
        responseKind: kind,
        reason,
      });
      if (response.status === "denied")
        log.emit("worker_capability_denied", {
          workerId,
          requestKind,
          policyReason: response.reason,
        });
      return JSON.stringify(response);
    },
  };
}

function isTransientError(error: unknown): boolean {
  if (error instanceof Error) {
    const msg = error.message.toLowerCase();
    return (
      msg.includes("timeout") ||
      msg.includes("econnreset") ||
      msg.includes("etimedout") ||
      msg.includes("econnrefused") ||
      msg.includes("temporary failure") ||
      msg.includes("service unavailable") ||
      msg.includes("rate limit")
    );
  }
  return false;
}

export async function runWorker(
  name: string,
  options: WorkerRunOptions,
  deps: WorkerRunnerDeps,
): Promise<AgentResult> {
  const policies = await loadWorkerPolicies(deps.root);
  const policy = policies[name];
  if (!policy) throw new Error(`worker '${name}' não encontrado na política do projeto`);
  const capability = resolveWorkerCapabilities(policy, options.grant);
  const workerId = crypto.randomUUID();
  const profileBase = deps.profiles[name] ?? deps.profiles[policy.base] ?? deps.profiles.main;
  if (!profileBase) throw new Error(`perfil de agente ausente para worker '${name}'`);
  const profile = { ...profileBase, name, maxIterations: capability.maxIterations };
  if (deps.ops instanceof JailOperations && capability.network.length > 0) {
    throw new Error(
      `rede solicitada para worker '${name}', mas ai-jail só suporta --network irrestrito`,
    );
  }
  const workerOps =
    deps.ops instanceof JailOperations
      ? deps.ops.forWorker({
          readPaths: capability.readPaths,
          writePaths: capability.writePaths,
          mounts: capability.mounts,
          envAllowlist: capability.envAllowlist,
        })
      : deps.ops;
  const sandbox = new Sandbox(workerOps, {
    readPaths: capability.readPaths,
    writePaths: capability.writePaths,
  });
  const tools = new ToolRegistry([
    ...fsTools(sandbox),
    ...searchTools(sandbox),
    ...shellTools(sandbox, capability.allowCommands),
    scopedSkillTool(deps.skills, capability.skills),
    responseTool(workerId, sandbox, deps.log),
  ]);
  const names = [...capability.tools, "request_orchestrator"];
  const registry = tools.subset(names);
  deps.log.emit("worker_spawned", {
    workerId,
    name,
    task: options.task,
    profile: capability.profile,
    phase: "worker",
    capabilitySummary: {
      tools: capability.tools,
      readPaths: capability.readPaths,
      writePaths: capability.writePaths,
    },
    grantSummary: options.grant ?? {},
  });
  const maxAttempts = Math.min(policy.maxRetries + 1, 2);
  let lastError: Error | null = null;
  const startedAt = Date.now();
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    deps.log.emit("worker_started", {
      workerId,
      profile: capability.profile,
      phase: "worker",
      runtime: profile.runtime,
      attempt,
    });
    try {
      const result = await deps
        .runnerFor(profile)
        .run(profile, registry, options.task, { extraContext: deps.extraContext });
      deps.log.emit("worker_completed", {
        workerId,
        profile: capability.profile,
        phase: "worker",
        outcome: result.reason,
        spend: {},
        iterations: result.iterations,
        attempt,
      });
      return result;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      const cause = lastError.message;
      const retryable = isTransientError(lastError);
      deps.log.emit("worker_failed", {
        workerId,
        profile: capability.profile,
        phase: "worker",
        cause,
        attempt,
        retryable,
      });
      if (attempt === maxAttempts || !retryable) {
        break;
      }
      deps.log.emit("worker_retry_scheduled", {
        workerId,
        profile: capability.profile,
        phase: "worker",
        attempt: attempt + 1,
        reason: cause,
      });
    }
  }
  throw lastError;
}
