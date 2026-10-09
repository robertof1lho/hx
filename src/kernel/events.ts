// paridade: reference/harness/kernel/events.py
import { appendFileSync, closeSync, mkdirSync, openSync, readSync, statSync } from "node:fs";
import { basename } from "node:path";
import { redactDeep } from "./redact.ts";

export type EventSubscriber = (rec: Record<string, unknown>) => void;

export class EventLog {
  readonly runDir: string;
  readonly runId: string;
  readonly path: string;
  echo: boolean;
  subscribers: EventSubscriber[];
  private sequence = 0;
  private dirReady = false;
  /** Bytes do arquivo depois da última escrita deste log; -1 antes da primeira. */
  private size = -1;

  constructor(runDir: string, opts: { echo?: boolean; subscribers?: EventSubscriber[] } = {}) {
    this.runDir = runDir;
    this.runId = basename(runDir);
    this.path = `${runDir}/events.jsonl`;
    this.echo = opts.echo ?? true;
    this.subscribers = opts.subscribers ?? [];
  }

  /** Diretório nasce no primeiro emit (Q09.6): run sem evento não deixa pasta vazia. */
  private ensureDir(): void {
    if (this.dirReady) return;
    mkdirSync(this.runDir, { recursive: true });
    this.dirReady = true;
  }

  /** Assina eventos emitidos daqui em diante; devolve o unsubscribe (idempotente). */
  subscribe(fn: EventSubscriber): () => void {
    this.subscribers.push(fn);
    return () => {
      const at = this.subscribers.indexOf(fn);
      if (at >= 0) this.subscribers.splice(at, 1);
    };
  }

  /**
   * Outro processo acrescentou linhas (`run_paused`/`run_continued`, gravadas por quem pausa o
   * run congelado — src/observability/run-admin.ts)? A numeração segue depois do maior `seq`
   * delas, sem repetir. Um `stat` por evento; o arquivo só é relido quando cresceu por fora.
   */
  private syncForeign(): void {
    if (this.size < 0) return;
    let now: number;
    try {
      now = statSync(this.path).size;
    } catch {
      return;
    }
    if (now === this.size) return;
    const len = Math.min(now - this.size > 0 ? now - this.size : now, 64 * 1024);
    try {
      const fd = openSync(this.path, "r");
      const buf = Buffer.alloc(len);
      try {
        readSync(fd, buf, 0, len, now - len);
      } finally {
        closeSync(fd);
      }
      for (const line of buf.toString("utf8").split("\n")) {
        if (!line.trim()) continue;
        try {
          const seq = (JSON.parse(line) as { seq?: unknown }).seq;
          if (typeof seq === "number") this.sequence = Math.max(this.sequence, seq);
        } catch {
          // linha cortada no início da janela lida
        }
      }
    } catch {
      // ilegível: segue a numeração própria
    }
    this.size = now;
  }

  emit(kind: string, fields: Record<string, unknown> = {}): void {
    this.syncForeign();
    this.sequence += 1;
    // Redação central (Q09.2): todo evento, para arquivo, eco e assinantes.
    const safe = redactDeep(fields);
    const rec: Record<string, unknown> = {
      ts: Math.round(Date.now() / 10) / 100,
      runId: this.runId,
      seq: this.sequence,
      kind,
      ...safe,
    };
    this.ensureDir();
    const line = `${JSON.stringify(rec)}\n`;
    if (this.size < 0) {
      try {
        this.size = statSync(this.path).size;
      } catch {
        this.size = 0;
      }
    }
    appendFileSync(this.path, line, "utf8");
    this.size += Buffer.byteLength(line, "utf8");
    if (this.echo) {
      const short = JSON.stringify(safe);
      process.stdout.write(
        `  · ${kind}: ${short.length <= 160 ? short : `${short.slice(0, 159)}…`}\n`,
      );
    }
    for (const sub of this.subscribers) {
      try {
        sub(rec);
      } catch (e) {
        process.stderr.write(`[observability] assinante falhou em '${kind}': ${String(e)}\n`);
      }
    }
  }
}
