// `docs/log.md`: registro cronológico só de acréscimos (ADR-0019). Uma entrada por linha,
// `## [yyyy-mm-dd] op | mensagem`, para ser lida por `grep "^## \["` e por `hx wiki orient`.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const LOG_PATH = "docs/log.md";
export const LOG_OPS = ["ingest", "query", "lint", "edit", "decision", "spec"] as const;
export type LogOp = (typeof LOG_OPS)[number];

export const LOG_HEADER = `# Log da wiki

Registro cronológico, só de acréscimos. Cada entrada: \`## [data] operação | mensagem\`.
Escreva com \`hx wiki log <operação> "<mensagem>"\`; não edite entradas antigas.

`;

const ENTRY = /^## \[(\d{4}-\d{2}-\d{2})\] ([a-z]+) \| (.+)$/;

export interface LogEntry {
  date: string;
  op: string;
  message: string;
}

export function parseLog(text: string): { entries: LogEntry[]; invalid: number[] } {
  const entries: LogEntry[] = [];
  const invalid: number[] = [];
  text.split("\n").forEach((line, i) => {
    if (!line.startsWith("## [")) return;
    const m = ENTRY.exec(line);
    if (m?.[1] && m[2] && m[3] && (LOG_OPS as readonly string[]).includes(m[2])) {
      entries.push({ date: m[1], op: m[2], message: m[3] });
    } else {
      invalid.push(i + 1);
    }
  });
  return { entries, invalid };
}

export function appendLog(root: string, op: string, message: string, now = new Date()): void {
  if (!(LOG_OPS as readonly string[]).includes(op)) {
    throw new Error(`operação inválida '${op}'. Use: ${LOG_OPS.join(", ")}`);
  }
  const msg = message.replace(/\s+/g, " ").trim();
  if (msg === "") throw new Error("mensagem vazia");
  const abs = join(root, LOG_PATH);
  mkdirSync(dirname(abs), { recursive: true });
  const current = existsSync(abs) ? readFileSync(abs, "utf-8") : LOG_HEADER;
  const sep = current.endsWith("\n") ? "" : "\n";
  const day = now.toISOString().slice(0, 10);
  writeFileSync(abs, `${current}${sep}## [${day}] ${op} | ${msg}\n`);
}

export function readLogTail(root: string, n: number): LogEntry[] {
  const abs = join(root, LOG_PATH);
  if (!existsSync(abs)) return [];
  return parseLog(readFileSync(abs, "utf-8")).entries.slice(-n);
}
