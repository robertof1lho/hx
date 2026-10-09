// decisão: ADR-0039 (emenda 2026-10-09: pausa cooperativa e parada de runs em processo hospedeiro)
// Pausa cooperativa: o run que vive num processo que hospeda outras coisas (servidor MCP em
// processo, sessão interativa) não pode ser congelado, porque levaria o servidor e os outros runs
// junto. `hx pause` só escreve `paused` no `pause.json`; o laço do agente chama `checkpoint()`
// entre iterações e entre ferramentas, e aqui espera sem chamar o modelo nem gastar orçamento até
// o `hx continue` limpar a pausa. Uma chamada de modelo ou um comando em voo termina primeiro: a
// pausa vale na próxima fronteira. O run avisa com `run_pause_ack`.
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  INTERRUPT_FILE,
  PAUSE_FILE,
  type PauseState,
  emptyPause,
  readPause,
  statKey,
} from "./pause.ts";

export interface PauseGateOptions {
  runDir: string;
  log: { emit(kind: string, fields?: Record<string, unknown>): void };
  /** Parada ordeira pedida de fora (`interrupt.json`): o mesmo caminho do Ctrl+C. */
  onInterrupt: () => void;
  /** O run já foi abortado: a espera acaba. */
  aborted: () => boolean;
  pollMs?: number;
  now?: () => number;
}

export class PauseGate {
  private readonly o: PauseGateOptions;
  private mtime = "";
  private state: PauseState = emptyPause();
  private ackedSince: number | null = null;
  private interrupted = false;

  constructor(opts: PauseGateOptions) {
    this.o = opts;
  }

  private read(): PauseState {
    let m = "";
    try {
      m = statKey(join(this.o.runDir, PAUSE_FILE));
    } catch {
      this.mtime = "";
      this.state = emptyPause();
      return this.state;
    }
    if (m !== this.mtime) {
      this.mtime = m;
      this.state = readPause(this.o.runDir);
    }
    return this.state;
  }

  /** Dispara `onInterrupt` uma vez quando `interrupt.json` aparece. */
  pollInterrupt(): void {
    if (this.interrupted || !existsSync(join(this.o.runDir, INTERRUPT_FILE))) return;
    this.interrupted = true;
    this.o.onInterrupt();
  }

  /** Vigia o pedido de parada enquanto uma chamada longa está em voo. Devolve o desarme. */
  watch(intervalMs = 300): () => void {
    const t = setInterval(() => this.pollInterrupt(), intervalMs);
    t.unref?.();
    return () => clearInterval(t);
  }

  /** Fronteira do laço: bloqueia enquanto o `pause.json` pedir pausa cooperativa. */
  async checkpoint(agent?: string): Promise<void> {
    this.pollInterrupt();
    let st = this.read();
    if (!st.paused || st.method !== "cooperative" || this.o.aborted()) return;
    const since = st.since;
    const now = this.o.now ?? Date.now;
    if (this.ackedSince !== since) {
      this.ackedSince = since;
      this.o.log.emit("run_paused", { method: "cooperative", by: "hx pause", agent });
      this.o.log.emit("run_pause_ack", { since, agent });
    }
    for (;;) {
      await Bun.sleep(this.o.pollMs ?? 100);
      this.pollInterrupt();
      if (this.o.aborted()) return;
      st = this.read();
      if (!st.paused || st.since !== since) break;
    }
    this.o.log.emit("run_continued", {
      pausedS: Math.round((now() - (since ?? now())) / 100) / 10,
      by: "hx continue",
    });
  }
}
