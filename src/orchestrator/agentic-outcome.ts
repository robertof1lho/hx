// SPEC-0013 Q52 (trilha AG): desfecho honesto do `--agentic`. O gerente decide sozinho quando
// commitar e quando parar (ADR-0006), mas o desfecho do run é código: lido dos eventos do
// próprio run, não da última frase do modelo. Run real `20261005T170638-8b305b`: commit com
// "Author identity unknown" e duas delegações paradas por orçamento, e mesmo assim `completed`.
// ADR-0034: veredito negativo de um juiz delegado (e o juiz de conclusão do próprio
// orquestrador) também impede `completed` — `halted_incomplete`.
// decisão: ADR-0034
import type { FailureClass } from "../workflows/types.ts";

/** Desfecho de um run agêntico que um juiz não deu como concluído (ADR-0034). */
export const HALTED_INCOMPLETE = "halted_incomplete";

/** Vereditos de juiz que dizem "não está pronto" (`completion-judge` e `reviewer`). */
const NEGATIVE_VERDICTS = new Set(["INCOMPLETE", "BLOCKED", "REJECTED"]);

/** O que ficou por fazer — vai ao `report.json` e ao `agentic_run_end` como `incomplete`. */
export interface AgenticIncomplete {
  /** Última tentativa de commit que não entregou (motivo curto). */
  commit?: string;
  /** Delegações que falharam sem nova tentativa ok do mesmo agente, na ordem. */
  delegations?: { agent: string; reason: string }[];
  /** ADR-0034: juízes delegados cujo último veredito foi negativo. */
  verdicts?: { agent: string; verdict: string }[];
  /**
   * ADR-0034: juiz de conclusão do orquestrador. `FAILED` = o juiz não deu veredito (erro do
   * provedor, schema, iterações, família bloqueada).
   */
  judge?: { verdict: "INCOMPLETE" | "BLOCKED" | "FAILED"; missing?: string; reason?: string };
}

export interface AgenticVerdict {
  outcome: string;
  failureClass?: FailureClass;
  incomplete?: AgenticIncomplete;
}

/** Motivos de parada de um filho que são orçamento (gasto ou tempo), não escolha do modelo. */
const BUDGET_REASONS = new Set(["budget_exceeded", "time_limit"]);

/** Nome no livro de uma seleção best-of-N (`spawn_team` com `select: "best"`) que não aplicou. */
export const SELECTION_AGENT = "spawn_team:select";

type CommitState = { ok: true } | { ok: false; cause: "gates" | "git"; detail: string };

/**
 * Lê `commit_attempt`/`commit_failed`/`commit_done` (ferramenta `commit`), `delegate_done`/
 * `child_done` (`delegate`/`spawn_team`) e `selection` (best-of-N) e dá o desfecho de um
 * gerente que terminou bem (A40–A42): a ÚLTIMA tentativa de commit falhou →
 * `halted_commit_failed` (classe `env` se foi o git, `agent` se foram os portões); uma delegação
 * falhou e nenhuma posterior do mesmo agente deu certo → `halted_delegation_failed` (classe
 * `budget` se alguma parou por orçamento ou tempo, senão `agent`); um juiz delegado cujo último
 * veredito foi negativo (`REJECTED`/`INCOMPLETE`/`BLOCKED`) → `halted_incomplete` (ADR-0034), e
 * o commit posterior não o cobre. Um run sem nenhuma tentativa de commit segue com o desfecho
 * do gerente.
 */
export class AgenticLedger {
  private commit?: CommitState;
  private pending: { agent: string; reason: string }[] = [];
  private verdicts = new Map<string, string>();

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
      case "selection":
        this.settle(SELECTION_AGENT, rec.applied === true, String(rec.reason ?? "no_winner"));
        return;
      case "delegate_done":
      case "child_done": {
        // Candidato de best-of-N: o desfecho é o da seleção (`selection`), não o de cada um.
        if (rec.candidate === true) return;
        const agent = String(rec.agent ?? "");
        this.settle(agent, rec.ok === true, String(rec.reason ?? "failed"));
        if (typeof rec.verdict === "string") {
          if (NEGATIVE_VERDICTS.has(rec.verdict)) this.verdicts.set(agent, rec.verdict);
          else this.verdicts.delete(agent);
        }
        return;
      }
    }
  }

  private settle(agent: string, ok: boolean, reason: string): void {
    if (ok) this.pending = this.pending.filter((p) => p.agent !== agent);
    else this.pending.push({ agent, reason });
  }

  incomplete(): AgenticIncomplete | undefined {
    const out: AgenticIncomplete = {};
    if (this.commit && !this.commit.ok) out.commit = this.commit.detail;
    if (this.pending.length) out.delegations = this.pending.map((p) => ({ ...p }));
    if (this.verdicts.size) {
      out.verdicts = [...this.verdicts].map(([agent, verdict]) => ({ agent, verdict }));
    }
    return out.commit || out.delegations || out.verdicts ? out : undefined;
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
    if (this.verdicts.size) {
      return {
        outcome: HALTED_INCOMPLETE,
        failureClass: "agent",
        ...(incomplete ? { incomplete } : {}),
      };
    }
    return { outcome: "completed" };
  }
}
