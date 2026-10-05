// SPEC-0013 Q54: canal do operador para o modo auto.
//   hx approvals [--run <id>] [--json]  — pendentes de todos os runs do projeto, do mais novo
//   hx approve <runId> <approvalId> [--deny] [--reason "..."]  — decide (atômico, só pendente)
// Com o hx numa VM: `ssh <vm> hx approvals --json` e `ssh <vm> hx approve …` (ADR-0024).
import { join } from "node:path";
import type { Config } from "../config.ts";
import { decideApproval, listPending } from "../permissions/approvals.ts";
import { assertRunId } from "../workflows/runner.ts";

function value(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

export function approvalsCommand(args: string[], cfg: Config): number {
  const run = value(args, "--run");
  if (run !== undefined) {
    try {
      assertRunId(run);
    } catch (e) {
      console.error((e as Error).message);
      return 2;
    }
  }
  const pending = listPending(cfg.runsDir, run);
  if (args.includes("--json")) {
    console.log(JSON.stringify(pending));
    return 0;
  }
  if (pending.length === 0) {
    console.log("nenhuma aprovação pendente");
    return 0;
  }
  for (const p of pending) {
    console.log(
      `${p.requestedAt}  ${p.runId} ${p.approvalId}  [${p.agent}] ${p.tool}: ${p.summary}`,
    );
    console.log(`  motivo: ${p.reason}`);
    console.log(`  hx approve ${p.runId} ${p.approvalId}   |   --deny --reason "..."`);
  }
  return 0;
}

export function approveCommand(args: string[], cfg: Config): number {
  const reason = value(args, "--reason");
  const positional = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--reason");
  const [runId, approvalId] = positional;
  if (runId === undefined || approvalId === undefined) {
    console.error('uso: hx approve <runId> <approvalId> [--deny] [--reason "..."]');
    return 2;
  }
  const deny = args.includes("--deny");
  try {
    assertRunId(runId);
    const rec = decideApproval(join(cfg.runsDir, runId), approvalId, {
      approved: !deny,
      ...(reason ? { reason } : {}),
    });
    console.log(`${rec.status}: ${rec.tool} ${rec.summary}`);
    return 0;
  } catch (e) {
    console.error(`Erro: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}
