// SPEC-0013 Q54: aprovação humana de ações no modo `auto`. A chamada que o classificador
// manda perguntar PAUSA: o pedido vira `.ai/runs/<runId>/approvals/<approvalId>.json`
// (`status: "pending"`), o evento `approval_requested` sai no events.jsonl, e o loop espera
// a decisão consultando o arquivo — barato, funciona entre máquinas (`ssh <vm> hx approve`)
// e sobrevive ao observatório ser reiniciado. O operador decide com `hx approve`; a decisão
// é exclusiva (marcador criado com O_EXCL) e atômica (temporário + rename).
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { EventLog } from "../kernel/events.ts";
import { type PolicyOptions, type Verdict, classifyToolCall } from "./policy.ts";

export type ApprovalStatus = "pending" | "approved" | "denied";

export interface ApprovalRecord {
  approvalId: string;
  runId: string;
  status: ApprovalStatus;
  agent: string;
  tool: string;
  /** O comando (run_command), o caminho (write/edit) ou os argumentos resumidos. */
  summary: string;
  reason: string;
  cwd: string;
  requestedAt: string;
  decidedAt?: string;
  /** Motivo da decisão (`timeout`, `interrupted`, ou o texto do operador). */
  decisionReason?: string;
  decidedBy?: "operator" | "timeout" | "interrupted" | "deadline";
}

export const APPROVALS_DIR = "approvals";
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function assertApprovalId(id: string): void {
  if (!ID_RE.test(id)) throw new Error(`id de aprovação inválido: '${id}'`);
}

const recordPath = (runDir: string, id: string) => join(runDir, APPROVALS_DIR, `${id}.json`);

export function readApproval(runDir: string, id: string): ApprovalRecord | null {
  assertApprovalId(id);
  const p = recordPath(runDir, id);
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, "utf8")) as ApprovalRecord;
}

function writeAtomic(path: string, rec: ApprovalRecord): void {
  const tmp = `${path}.tmp-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  writeFileSync(tmp, `${JSON.stringify(rec, null, 2)}\n`, "utf8");
  renameSync(tmp, path);
}

/** Grava um pedido novo (`pending`). */
export function writeRequest(runDir: string, rec: ApprovalRecord): void {
  assertApprovalId(rec.approvalId);
  mkdirSync(join(runDir, APPROVALS_DIR), { recursive: true });
  writeAtomic(recordPath(runDir, rec.approvalId), rec);
}

/**
 * Decide um pedido pendente. Lança se o id não existe ou se já foi decidido — inclusive na
 * corrida entre o operador e o timeout do hx: o marcador `<id>.decided` é criado com `wx`
 * (O_EXCL), então só o primeiro decide; o registro é reescrito por temporário + rename.
 */
export function decideApproval(
  runDir: string,
  id: string,
  decision: { approved: boolean; reason?: string; by?: ApprovalRecord["decidedBy"] },
  now: () => number = Date.now,
): ApprovalRecord {
  const rec = readApproval(runDir, id);
  if (rec === null) throw new Error(`aprovação '${id}' não existe neste run`);
  if (rec.status !== "pending") throw new Error(`aprovação '${id}' já decidida (${rec.status})`);
  try {
    writeFileSync(join(runDir, APPROVALS_DIR, `${id}.decided`), "", { flag: "wx" });
  } catch {
    throw new Error(`aprovação '${id}' já decidida`);
  }
  const out: ApprovalRecord = {
    ...rec,
    status: decision.approved ? "approved" : "denied",
    decidedAt: new Date(now()).toISOString(),
    decidedBy: decision.by ?? "operator",
    ...(decision.reason ? { decisionReason: decision.reason } : {}),
  };
  writeAtomic(recordPath(runDir, id), out);
  return out;
}

/** Pedidos pendentes de todos os runs em `runsDir`, do mais novo ao mais antigo. */
export function listPending(runsDir: string, runId?: string): ApprovalRecord[] {
  if (!existsSync(runsDir)) return [];
  const runs = runId !== undefined ? [runId] : readdirSync(runsDir);
  const out: ApprovalRecord[] = [];
  for (const run of runs) {
    const dir = join(runsDir, run, APPROVALS_DIR);
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      if (!f.endsWith(".json")) continue;
      try {
        const rec = JSON.parse(readFileSync(join(dir, f), "utf8")) as ApprovalRecord;
        if (rec.status === "pending") out.push(rec);
      } catch {
        // registro ilegível não derruba a listagem
      }
    }
  }
  return out.sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
}

// ---------- o lado do run ----------

export interface ApprovalOutcome {
  approved: boolean;
  /** Motivo da negação (operador, `timeout`, `interrupted`, `run deadline`). */
  reason?: string;
}

export interface ApprovalAsk {
  agent: string;
  tool: string;
  args: Record<string, unknown>;
  reason: string;
}

/** O que o loop usa no modo auto: classificar e, quando preciso, pedir e esperar. */
export interface PermissionGate {
  classify(tool: string, args: Record<string, unknown>): Verdict;
  request(
    ask: ApprovalAsk,
    opts?: { signal?: AbortSignal; deadline?: number },
  ): Promise<ApprovalOutcome>;
}

export type Notifier = (rec: ApprovalRecord) => void;

/**
 * Notificação de desktop quando o hx roda na máquina do operador (sessão gráfica, sem
 * SSH): `notify-send` se existir. Nunca derruba o run.
 */
export const desktopNotifier: Notifier = (rec) => {
  try {
    if (process.env.SSH_CONNECTION) return;
    if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return;
    const bin = Bun.which("notify-send");
    if (bin === null) return;
    const proc = Bun.spawn(
      [
        bin,
        "-a",
        "hx",
        `hx: aprovação pendente (${rec.tool})`,
        `${rec.summary}\n${rec.reason}\nhx approve ${rec.runId} ${rec.approvalId} [--deny]`,
      ],
      { stdout: "ignore", stderr: "ignore" },
    );
    proc.unref();
  } catch {
    // sem notificação: o pedido segue no events.jsonl e em `hx approvals`
  }
};

function summarize(tool: string, args: Record<string, unknown>): string {
  if (tool === "run_command") return String(args.command ?? "");
  if (typeof args.path === "string") return args.path;
  const s = JSON.stringify(args);
  return s.length <= 300 ? s : `${s.slice(0, 300)}…`;
}

export interface ApproverOptions {
  policy: PolicyOptions;
  /** Teto da espera (s); estourou → negado com motivo `timeout`. */
  timeoutS: number;
  pollMs?: number;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  notify?: Notifier;
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((done) => {
    if (signal?.aborted) return done();
    const timer = setTimeout(finish, ms);
    function finish() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      done();
    }
    signal?.addEventListener("abort", finish, { once: true });
  });
}

/** Política do modo auto + canal de aprovação por arquivo, ligado ao run (`log.runDir`). */
export class Approver implements PermissionGate {
  private readonly pollMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly notify: Notifier;
  private seq = 0;

  constructor(
    private readonly log: EventLog,
    private readonly opts: ApproverOptions,
  ) {
    this.pollMs = opts.pollMs ?? 1000;
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? abortableSleep;
    this.notify = opts.notify ?? desktopNotifier;
  }

  classify(tool: string, args: Record<string, unknown>): Verdict {
    return classifyToolCall(tool, args, this.opts.policy);
  }

  private newId(): string {
    this.seq += 1;
    const rand = crypto.randomUUID().replace(/-/g, "").slice(0, 6);
    return `${this.now().toString(36)}-${this.seq}-${rand}`;
  }

  async request(
    ask: ApprovalAsk,
    opts: { signal?: AbortSignal; deadline?: number } = {},
  ): Promise<ApprovalOutcome> {
    const runDir = this.log.runDir;
    const rec: ApprovalRecord = {
      approvalId: this.newId(),
      runId: this.log.runId,
      status: "pending",
      agent: ask.agent,
      tool: ask.tool,
      summary: summarize(ask.tool, ask.args),
      reason: ask.reason,
      cwd: this.opts.policy.projectRoot,
      requestedAt: new Date(this.now()).toISOString(),
    };
    writeRequest(runDir, rec);
    const { approvalId, agent, tool, summary, reason, cwd } = rec;
    this.log.emit("approval_requested", { approvalId, agent, tool, summary, reason, cwd });
    this.notify(rec);

    const start = this.now();
    const limitMs = this.opts.timeoutS * 1000;
    for (;;) {
      const cur = readApproval(runDir, approvalId);
      if (cur !== null && cur.status !== "pending") return this.finish(cur);
      let by: ApprovalRecord["decidedBy"] | null = null;
      if (opts.signal?.aborted) by = "interrupted";
      else if (opts.deadline !== undefined && this.now() >= opts.deadline) by = "deadline";
      else if (this.now() - start >= limitMs) by = "timeout";
      if (by !== null) {
        const why = by === "deadline" ? "run deadline" : by;
        try {
          return this.finish(
            decideApproval(runDir, approvalId, { approved: false, reason: why, by }, this.now),
          );
        } catch {
          // o operador decidiu no mesmo instante: vale a decisão dele
          const again = readApproval(runDir, approvalId);
          if (again !== null && again.status !== "pending") return this.finish(again);
          this.log.emit("approval_denied", { approvalId, agent, tool, by, reason: why });
          return { approved: false, reason: why };
        }
      }
      await this.sleep(this.pollMs, opts.signal);
    }
  }

  private finish(rec: ApprovalRecord): ApprovalOutcome {
    const fields = {
      approvalId: rec.approvalId,
      agent: rec.agent,
      tool: rec.tool,
      by: rec.decidedBy ?? "operator",
      ...(rec.decisionReason ? { reason: rec.decisionReason } : {}),
    };
    if (rec.status === "approved") {
      this.log.emit("approval_granted", fields);
      return { approved: true };
    }
    this.log.emit("approval_denied", fields);
    return { approved: false, reason: rec.decisionReason ?? "no reason given" };
  }
}
