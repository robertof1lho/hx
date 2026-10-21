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
  /** Avisos que não mudam o desfecho e vão ao `report.json` (delegação superada, D2). */
  warnings?: string[];
}

/** Perfil do juiz de conclusão (o mesmo nome que `completion.ts` usa). */
const COMPLETION_JUDGE_AGENT = "completion-judge";

/** Motivos de parada de um filho que são orçamento (gasto ou tempo), não escolha do modelo. */
const BUDGET_REASONS = new Set(["budget_exceeded", "time_limit"]);

/** Nome no livro de uma seleção best-of-N (`spawn_team` com `select: "best"`) que não aplicou. */
export const SELECTION_AGENT = "spawn_team:select";

type CommitState = { ok: true } | { ok: false; cause: "gates" | "git"; detail: string };

/** Delegação que falhou; `at` = posição do evento no run (ordem relativa a commit e juiz). */
type PendingFailure = { agent: string; reason: string; at: number };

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
 *
 * Auditoria de desfechos (D2, run `5cccab`): uma delegação que falhou e DEPOIS da qual o run teve
 * um `commit_done` e um `COMPLETE` do juiz de conclusão (o do orquestrador, `completion_judge`,
 * ou um `completion-judge` delegado) não segura o run: vira aviso no report. O trabalho foi
 * entregue e julgado completo por outro caminho; a falha fica registrada, não decide.
 */
export class AgenticLedger {
  private commit?: CommitState;
  private pending: PendingFailure[] = [];
  private verdicts = new Map<string, string>();
  /** Contador de eventos observados: ordena falha, commit e veredito. */
  private seq = 0;
  /** Posição do último `commit_done` e do último `COMPLETE` do juiz de conclusão. */
  private committedAt = 0;
  private completeAt = 0;
  /** D3: último `wiki_gate` (do `commit`/`run_validation`) — evidência para o juiz. */
  private wikiGate?: { passed: boolean; output: string; source: string };

  observe(rec: Record<string, unknown>): void {
    this.seq += 1;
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
        this.committedAt = this.seq;
        return;
      case "wiki_gate":
        this.wikiGate = {
          passed: rec.passed === true,
          output: String(rec.output ?? ""),
          source: String(rec.source ?? "validation"),
        };
        return;
      case "completion_judge":
        if (rec.verdict === "COMPLETE") this.completeAt = this.seq;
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
          if (agent === COMPLETION_JUDGE_AGENT && rec.ok === true && rec.verdict === "COMPLETE")
            this.completeAt = this.seq;
        }
        return;
      }
    }
  }

  private settle(agent: string, ok: boolean, reason: string): void {
    if (ok) this.pending = this.pending.filter((p) => p.agent !== agent);
    else this.pending.push({ agent, reason, at: this.seq });
  }

  /** D2: depois da falha vieram um commit entregue e um `COMPLETE` do juiz de conclusão. */
  private superseded(p: PendingFailure): boolean {
    return this.committedAt > p.at && this.completeAt > p.at;
  }

  /** Delegações que ainda seguram o run (as superadas viram aviso). */
  private blocking(): PendingFailure[] {
    return this.pending.filter((p) => !this.superseded(p));
  }

  /**
   * D2: o run só está parado por delegações que já têm um commit entregue depois delas — falta
   * só o `COMPLETE` do juiz de conclusão para superá-las. Quem chama roda o juiz nesse caso.
   */
  delegationsAwaitJudge(): boolean {
    if (!this.commit?.ok || this.verdicts.size) return false;
    const blocking = this.blocking();
    return blocking.length > 0 && blocking.every((p) => this.committedAt > p.at);
  }

  /**
   * D3: evidência produzida por código para o juiz de conclusão (texto para o modelo, em
   * inglês). Hoje, o último portão da wiki; `undefined` quando nenhum rodou.
   */
  evidence(): string | undefined {
    const g = this.wikiGate;
    if (!g) return undefined;
    const result = g.passed ? "passed" : `failed:\n${g.output.trim()}`;
    return [
      "## Harness evidence",
      "Produced by the harness code, not by an agent: cite it as evidence for the criteria it covers.",
      `- Wiki gate (the \`hx wiki lint\` findings introduced by this run, plus the target spec's status), last run by the \`${g.source}\` tool: ${result}`,
    ].join("\n");
  }

  /** Avisos do report: as delegações que falharam mas foram superadas (D2). */
  warnings(): string[] {
    return this.pending
      .filter((p) => this.superseded(p))
      .map(
        (p) =>
          `delegation_failed_superseded: ${p.agent} (${p.reason}); a commit and a completion-judge COMPLETE came after it`,
      );
  }

  incomplete(): AgenticIncomplete | undefined {
    const out: AgenticIncomplete = {};
    if (this.commit && !this.commit.ok) out.commit = this.commit.detail;
    const blocking = this.blocking();
    if (blocking.length) out.delegations = blocking.map(({ agent, reason }) => ({ agent, reason }));
    if (this.verdicts.size) {
      out.verdicts = [...this.verdicts].map(([agent, verdict]) => ({ agent, verdict }));
    }
    return out.commit || out.delegations || out.verdicts ? out : undefined;
  }

  /** Desfecho de um gerente que terminou `ok`; os demais casos não passam por aqui. */
  verdict(): AgenticVerdict {
    const incomplete = this.incomplete();
    const blocking = this.blocking();
    const warnings = this.warnings();
    if (this.commit && !this.commit.ok) {
      return {
        outcome: "halted_commit_failed",
        failureClass: this.commit.cause === "git" ? "env" : "agent",
        ...(incomplete ? { incomplete } : {}),
      };
    }
    if (blocking.length) {
      const budget = blocking.some((p) => BUDGET_REASONS.has(p.reason));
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
    return { outcome: "completed", ...(warnings.length ? { warnings } : {}) };
  }
}
