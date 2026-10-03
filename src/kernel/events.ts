// paridade: reference/harness/kernel/events.py
import { appendFileSync, mkdirSync } from "node:fs";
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

  emit(kind: string, fields: Record<string, unknown> = {}): void {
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
    appendFileSync(this.path, `${JSON.stringify(rec)}\n`, "utf8");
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
