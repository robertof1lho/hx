// decisão: ADR-0024 (modo de permissão auto: autoridade, autorização e auditoria)
// SPEC-0013 Q55: o modo `auto` no run. Nenhum humano no caminho (decisão do operador,
// 2026-10-05): o classificador (`policy.ts`) decide; agente com autoridade roda o destrutivo;
// os outros pedem ao gerente, que autoriza com a ferramenta `authorize` — determinística e
// auditável (A52). Cada autorização e cada comando fora da allowlist vira evento
// (`authorization_granted`, `auto_command`, `auto_blocked`) e as autorizações ficam em
// `.ai/runs/<runId>/authorizations.jsonl`.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { EventLog } from "../kernel/events.ts";
import type { Tool } from "../tools/registry.ts";
import {
  type Caller,
  type Grant,
  type PolicyOptions,
  type Verdict,
  classifyCall,
  floorReason,
  pathGrant,
  secretPath,
} from "./policy.ts";
import { restoreProtected, snapshotProtected } from "./shell-guard.ts";

export const AUTHORIZATIONS_FILE = "authorizations.jsonl";

export type GateResult = { allow: true } | { allow: false; result: string };

/** O que o loop usa no modo auto. */
export interface PermissionGate {
  check(tool: string, args: Record<string, unknown>, who: Caller): GateResult;
  /**
   * Emenda 2026-10-13: chamado logo antes de um `run_command` liberado; fotografa os caminhos
   * protegidos e devolve o guarda que, depois do comando, desfaz o que ele mudou neles. `null`
   * quando não se aplica (autoridade, backend sem a mesma árvore de arquivos).
   */
  guardShell?(who: Caller): ShellGuard | null;
}

/** Um caminho protegido que o shell mudou e o guarda desfez: vira um `tool_call_blocked`. */
export interface ShellBlock {
  target: string;
  reason: string;
}

export interface ShellGuard {
  /** Compara depois do comando e desfaz; `null` quando nada protegido mudou. */
  settle(command: string): { blocks: ShellBlock[]; result: string } | null;
}

const subject = (tool: string, args: Record<string, unknown>): Record<string, unknown> =>
  tool === "run_command" ? { command: String(args.command ?? "") } : { path: args.path };

/** Texto do bloqueio para o modelo (inglês, .ai/PROMPTING.md). */
export function blockedText(v: Extract<Verdict, { kind: "deny" }>, agentic: boolean): string {
  if (v.floor) {
    return `BLOCKED: hard floor of auto mode: ${v.reason}. Nobody can authorize this during a run, not even the manager; do not retry it in another form. If it is really needed, say in your final report that the operator must do it.`;
  }
  if (agentic) {
    return `BLOCKED: needs authorization from the manager: ${v.reason}. Do not retry it in another form. Stop working on this point and put the exact command (or path) and why it is needed in your final report; the manager can authorize it for your next delegation.`;
  }
  return `BLOCKED: ${v.reason}. In auto mode only an agent with authority runs this, and this run has no manager to authorize it. Reach the goal another way, or say in your final report that the operator must do it.`;
}

/** Texto do bloqueio pós-comando (inglês, .ai/PROMPTING.md); a saída do comando vem depois. */
export function shellBlockedText(
  undone: { path: string; pattern: string; restored: boolean }[],
  agentic: boolean,
): string {
  const list = undone.map((u) => (u.pattern ? `${u.path} (${u.pattern})` : u.path)).join(", ");
  const stuck = undone.filter((u) => !u.restored).map((u) => u.path);
  const undo = stuck.length
    ? `the change was undone, except for ${stuck.join(", ")}, which could not be restored`
    : "the change was undone";
  const next = agentic
    ? " Do not retry it in another form; put the path and why it is needed in your final report, and the manager can authorize it (`path:<glob>`) for your next delegation."
    : " Do not retry it in another form; if it is really needed, say so in your final report.";
  return `BLOCKED: the command changed protected path(s) ${list}; ${undo}. In auto mode only an agent with authority changes these paths.${next}`;
}

export class AutoPolicy implements PermissionGate {
  private readonly grants: Grant[];
  /** `--agentic`: há um gerente que autoriza; muda o texto do bloqueio. */
  agentic = false;

  constructor(
    private readonly log: EventLog,
    private readonly opts: PolicyOptions,
    grants?: Grant[],
  ) {
    this.grants = grants ?? [];
  }

  /** Mesma política e mesmas autorizações, com outra allowlist (worker, ADR-0016). */
  withAllowlist(allowPrefixes: readonly string[]): AutoPolicy {
    const view = new AutoPolicy(this.log, { ...this.opts, allowPrefixes }, this.grants);
    view.agentic = false;
    return view;
  }

  check(tool: string, args: Record<string, unknown>, who: Caller): GateResult {
    const v = classifyCall(tool, args, who, this.opts, this.grants);
    if (v.kind === "deny") {
      this.log.emit("auto_blocked", {
        agent: who.agent,
        tool,
        ...subject(tool, args),
        classification: v.classification,
        reason: v.reason,
        floor: v.floor,
      });
      return { allow: false, result: blockedText(v, this.agentic) };
    }
    if (v.classification !== "allowlisted" && v.classification !== "ordinary") {
      this.log.emit("auto_command", {
        agent: who.agent,
        tool,
        ...subject(tool, args),
        classification: v.classification,
        authorizedBy: v.authorizedBy ?? "auto",
      });
    }
    return { allow: true };
  }

  guardShell(who: Caller): ShellGuard | null {
    const root = this.opts.localRoot;
    if (who.authority || root === undefined) return null;
    const before = snapshotProtected(root);
    return {
      settle: (command) => {
        const undone = restoreProtected(
          root,
          before,
          (rel) => pathGrant(rel, this.grants, who.agent) !== undefined,
        );
        if (undone.length === 0) return null;
        const result = shellBlockedText(undone, this.agentic);
        this.log.emit("auto_blocked", {
          agent: who.agent,
          tool: "run_command",
          command,
          classification: "destructive",
          reason: "the command changed protected paths",
          floor: false,
          undone: undone.map((u) => u.path),
        });
        return {
          result,
          blocks: undone.map((u) => ({
            target: u.path,
            // estável por caminho: a memória de bloqueios (authority.ts) compara entre rodadas
            reason: `BLOCKED: the command changed protected path '${u.path}' (${u.pattern}); the change was undone.`,
          })),
        };
      },
    };
  }

  /** Registra uma autorização; devolve o erro (string) quando recusa. */
  authorize(by: string, req: { agent: string; pattern: string; reason: string }): Grant | string {
    const agent = req.agent.trim();
    const pattern = req.pattern.trim();
    const reason = req.reason.trim();
    if (!agent || !pattern || !reason) return "agent, pattern and reason are required";
    if (pattern.startsWith("path:")) {
      const glob = pattern.slice(5).trim();
      if (!glob || glob.startsWith("/") || glob.startsWith("~") || glob.split("/").includes("..")) {
        return "a path pattern must be a glob relative to the project root";
      }
      const secret = secretPath(glob);
      if (secret !== null) return `hard floor: ${secret}`;
    } else {
      const floor = floorReason("run_command", { command: pattern }, this.opts);
      if (floor !== null) return `hard floor: ${floor}`;
    }
    const grant: Grant = {
      id: `g${this.grants.length + 1}`,
      agent,
      pattern,
      reason,
      by,
    };
    this.grants.push(grant);
    mkdirSync(this.log.runDir, { recursive: true });
    appendFileSync(
      join(this.log.runDir, AUTHORIZATIONS_FILE),
      `${JSON.stringify({ ...grant, runId: this.log.runId, at: new Date().toISOString() })}\n`,
    );
    this.log.emit("authorization_granted", { ...grant, grantId: grant.id });
    return grant;
  }
}

/** Ferramenta `authorize`, só para perfil com autoridade no modo auto. */
export function authorizeTool(policy: AutoPolicy, by: string): Tool {
  return {
    name: "authorize",
    description:
      "Auto mode only. Allow another agent to run an action that was BLOCKED with `needs authorization from the manager`, for the rest of this run; the next delegation to that agent honors it. `pattern` is the exact command part (e.g. `rm -rf build`; a final `*` token allows any rest, e.g. `git push origin *`), or `path:<glob>` for a protected path (e.g. `path:docs/adr/ADR-0099*.md`). The hard floor (outside the project root, secrets, sudo, disk/system commands, force push or push to main/master) cannot be authorized. Authorize only what the task needs, as narrowly as possible; every authorization is logged.",
    parameters: {
      type: "object",
      properties: {
        agent: {
          type: "string",
          description: "Profile name of the agent (e.g. implementer), or `*`.",
        },
        pattern: {
          type: "string",
          description: "Exact command (final `*` = any rest) or `path:<glob>`.",
        },
        reason: { type: "string", description: "Why the task needs it." },
      },
      required: ["agent", "pattern", "reason"],
    },
    mutates: false,
    fn: (args) => {
      const out = policy.authorize(by, {
        agent: String(args.agent ?? ""),
        pattern: String(args.pattern ?? ""),
        reason: String(args.reason ?? ""),
      });
      if (typeof out === "string") return `ERROR: authorization refused: ${out}`;
      return `ok: ${out.id} — ${out.agent} may run '${out.pattern}' for the rest of this run. Delegate the work again to use it.`;
    },
    effect: () => "neutral",
  };
}

export interface AuthorizationRecord extends Grant {
  runId: string;
  at: string;
}

/** Autorizações registradas nos runs de `runsDir` (auditoria), da mais nova à mais antiga. */
export function listAuthorizations(runsDir: string, runId?: string): AuthorizationRecord[] {
  if (!existsSync(runsDir)) return [];
  const out: AuthorizationRecord[] = [];
  for (const run of runId !== undefined ? [runId] : readdirSync(runsDir)) {
    const f = join(runsDir, run, AUTHORIZATIONS_FILE);
    if (!existsSync(f)) continue;
    for (const line of readFileSync(f, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line) as AuthorizationRecord);
      } catch {
        // linha ilegível não derruba a auditoria
      }
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}
