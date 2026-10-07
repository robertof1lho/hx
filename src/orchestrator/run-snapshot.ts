// SPEC-0013 Q25 / SPEC-0015 C1: o repositório sombra do run (`<runDir>/snapshot.git`) —
// snapshot antes de qualquer mutação, um checkpoint por fase concluída e o selo no fim.
import { join } from "node:path";
import type { Config } from "../config/index.ts";
import type { EventLog } from "../kernel/events.ts";
import {
  SNAPSHOT_DIR,
  checkpointSnapshot,
  sealSnapshot,
  takeSnapshot,
} from "../kernel/snapshot.ts";

export class RunSnapshot {
  /** Repositório sombra do snapshot deste run (para o selo final). */
  private gitDir?: string;
  /** SPEC-0015 C1: cancela o assinante do `phase_done` que grava o checkpoint de cada fase. */
  private stopCheckpoints?: () => void;

  constructor(
    private readonly cfg: Config,
    private readonly runDir: string,
    private readonly log: EventLog,
  ) {}

  /**
   * SPEC-0013 Q25: snapshot com `--git-dir` separado em `<runDir>/snapshot.git`.
   * Só com ops no mesmo sistema de arquivos; falha vira evento, não aborta o run.
   */
  take(): void {
    const backend = this.cfg.operations.backend;
    if (backend !== "local" && backend !== "jail") return;
    try {
      const snap = takeSnapshot(this.cfg.projectRoot, join(this.runDir, SNAPSHOT_DIR));
      this.gitDir = snap.gitDir;
      this.log.emit("snapshot", { commit: snap.commit });
      // SPEC-0015 C1: cada fase concluída grava `refs/hx/cp/<n>-<fase>` no sombra.
      const gitDir = snap.gitDir;
      this.stopCheckpoints = this.log.subscribe((rec) => {
        if (rec.kind !== "phase_done" || typeof rec.phase !== "string") return;
        try {
          const cp = checkpointSnapshot(this.cfg.projectRoot, gitDir, rec.phase);
          this.log.emit("checkpoint", { n: cp.n, phase: cp.phase, changed: cp.changed });
        } catch (e) {
          this.log.emit("checkpoint_failed", {
            phase: rec.phase,
            message: e instanceof Error ? e.message : String(e),
          });
        }
      });
    } catch (e) {
      this.log.emit("snapshot_failed", { message: e instanceof Error ? e.message : String(e) });
    }
  }

  /** SPEC-0013 Q25: sela o estado do fim do run; o revert só desfaz snapshot → selo. */
  seal(): void {
    this.stopCheckpoints?.();
    this.stopCheckpoints = undefined;
    if (!this.gitDir) return;
    try {
      const commit = sealSnapshot(this.cfg.projectRoot, this.gitDir);
      this.log.emit("snapshot_sealed", { commit });
    } catch (e) {
      this.log.emit("snapshot_failed", { message: e instanceof Error ? e.message : String(e) });
    }
  }
}
