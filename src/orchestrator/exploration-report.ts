// Medição do aviso de exploração (emenda ADR-0007): o que o `report.json` guarda por run para
// comparar os modos `[context] exploration_nudge` entre runs. Lê só eventos do kernel
// (`exploration_nudge`, `exploration_nudge_resolved`, `exploration_limit`).
import type { ExplorationNudgeMode } from "../kernel/compaction.ts";

export interface ExplorationReport {
  /** `[context] exploration_nudge` do run. */
  mode: ExplorationNudgeMode;
  /** Avisos entregues no run (todos os agentes). */
  nudges: number;
  /** Algum agente encerrou com `exploration_limit`. */
  limitReached: boolean;
  /**
   * Leituras que o agente do PRIMEIRO aviso fez depois de vê-lo, até a escrita seguinte. `null`
   * quando o run não teve aviso ou quando a sequência acabou sem escrita (limite, fim do agente).
   */
  readsAfterFirstNudge: number | null;
}

/** Contagem incremental a partir dos eventos do run. */
export class ExplorationTally {
  private nudges = 0;
  private limitReached = false;
  /** Agente do primeiro aviso enquanto a sequência dele está aberta. */
  private firstOpen: string | null = null;
  private firstSeen = false;
  private readsAfterFirst: number | null = null;

  observe(rec: Record<string, unknown>): void {
    const agent = String(rec.agent ?? "");
    switch (rec.kind) {
      case "exploration_nudge":
        this.nudges += 1;
        if (!this.firstSeen) {
          this.firstSeen = true;
          this.firstOpen = agent;
        } else if (this.firstOpen === agent) {
          // Um aviso por sequência: outro aviso do mesmo agente = a primeira acabou sem escrita.
          this.firstOpen = null;
        }
        return;
      case "exploration_nudge_resolved":
        if (this.firstOpen === agent) {
          const n = Number(rec.readsAfterNudge);
          this.readsAfterFirst = Number.isFinite(n) ? n : null;
          this.firstOpen = null;
        }
        return;
      case "exploration_limit":
        this.limitReached = true;
        if (this.firstOpen === agent) this.firstOpen = null;
        return;
    }
  }

  report(mode: ExplorationNudgeMode): ExplorationReport {
    return {
      mode,
      nudges: this.nudges,
      limitReached: this.limitReached,
      readsAfterFirstNudge: this.readsAfterFirst,
    };
  }
}
