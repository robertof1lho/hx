// SPEC-0013 Q52 (trilha AG): desfecho honesto do `--agentic`. O gerente decide sozinho quando
// commitar e quando parar (ADR-0006), mas o desfecho do run é código: lido dos eventos do
// próprio run, não da última frase do modelo. Run real `20261005T170638-8b305b`: commit com
// "Author identity unknown" e duas delegações paradas por orçamento, e mesmo assim `completed`.
import type { FailureClass } from "../workflows/types.ts";

/** O que ficou por fazer — vai ao `report.json` e ao `agentic_run_end` como `incomplete`. */
export interface AgenticIncomplete {
  /** Última tentativa de commit que não entregou (motivo curto). */
  commit?: string;
  /** Delegações que falharam sem nova tentativa ok do mesmo agente, na ordem. */
  delegations?: { agent: string; reason: string }[];
}

export interface AgenticVerdict {
  outcome: string;
  failureClass?: FailureClass;
  incomplete?: AgenticIncomplete;
}

/** Motivos de parada de um filho que são orçamento (gasto ou tempo), não escolha do modelo. */
const BUDGET_REASONS = new Set(["budget_exceeded", "time_limit"]);

type CommitState = { ok: true } | { ok: false; cause: "gates" | "git"; detail: string };

/**
 * Lê `commit_attempt`/`commit_failed`/`commit_done` (ferramenta `commit`) e `delegate_done`/
 * `child_done` (`delegate`/`spawn_team`) e dá o desfecho de um gerente que terminou bem
 * (A40–A42): a ÚLTIMA tentativa de commit falhou → `halted_commit_failed` (classe `env` se foi o
 * git, `agent` se foram os portões); uma delegação falhou e nenhuma posterior do mesmo agente deu
 * certo → `halted_delegation_failed` (classe `budget` se alguma parou por orçamento ou tempo, senão
 * `agent`). Um run sem nenhuma tentativa de commit segue com o desfecho do gerente.
 */
export class AgenticLedger {
  private commit?: CommitState;
  private pending: { agent: string; reason: string }[] = [];

  observe(rec: Record<string, unknown>): void {
    switch (rec.kind) {
      case "commit_attempt":
        if (rec.passed === false) {
          this.commit = {
            ok: false,
            cause: "gates",
            detail: `validation failed: ${String(rec.summary ?? "")}`,
          };
        }
        return;
      case "commit_failed":
        this.commit = { ok: false, cause: "git", detail: String(rec.error ?? "").slice(0, 300) };
        return;
      case "commit_done":
        this.commit = { ok: true };
        return;
      case "delegate_done":
      case "child_done": {
        const agent = String(rec.agent ?? "");
        if (rec.ok === true) this.pending = this.pending.filter((p) => p.agent !== agent);
        else this.pending.push({ agent, reason: String(rec.reason ?? "failed") });
        return;
      }
    }
  }

  incomplete(): AgenticIncomplete | undefined {
    const out: AgenticIncomplete = {};
    if (this.commit && !this.commit.ok) out.commit = this.commit.detail;
    if (this.pending.length) out.delegations = this.pending.map((p) => ({ ...p }));
    return out.commit || out.delegations ? out : undefined;
  }

  /** Desfecho de um gerente que terminou `ok`; os demais casos não passam por aqui. */
  verdict(): AgenticVerdict {
    const incomplete = this.incomplete();
    if (this.commit && !this.commit.ok) {
      return {
        outcome: "halted_commit_failed",
        failureClass: this.commit.cause === "git" ? "env" : "agent",
        ...(incomplete ? { incomplete } : {}),
      };
    }
    if (this.pending.length) {
      const budget = this.pending.some((p) => BUDGET_REASONS.has(p.reason));
      return {
        outcome: "halted_delegation_failed",
        failureClass: budget ? "budget" : "agent",
        ...(incomplete ? { incomplete } : {}),
      };
    }
    return { outcome: "completed" };
  }
}
