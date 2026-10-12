// Leitura incremental de um JSONL com numeração de linhas: guarda offset (bytes), tamanho, mtime e
// quantas linhas já foram entregues. Arquivo igual (tamanho + mtime) → nenhuma leitura; cresceu →
// lê só os bytes novos; encolheu ou foi reescrito com o mesmo tamanho → recomeça do zero.
// A linha final sem `\n` nunca é consumida: sai em `tail` para o chamador avaliar de forma
// provisória (pode ser um evento ainda sendo escrito).
import type { FileReader } from "../aggregates/reader.ts";

export interface TailCursor {
  size: number;
  mtimeMs: number;
  /** Bytes já consumidos (sempre numa fronteira de linha). */
  offset: number;
  /** Linhas já consumidas, contando as vazias (a próxima é `lines + 1`). */
  lines: number;
  /** Texto depois do último `\n` na última leitura. */
  tail: string;
}

export function freshCursor(): TailCursor {
  return { size: -1, mtimeMs: -1, offset: 0, lines: 0, tail: "" };
}

export interface TailStep {
  /** Arquivo ausente. */
  missing: boolean;
  /** O estado acumulado do chamador não vale mais (arquivo reescrito ou encolheu): recomeçar. */
  reset: boolean;
  /** Arquivo igual ao da última leitura: nada lido. */
  unchanged: boolean;
  /** Linhas completas novas, com o número (1-based) de cada uma no arquivo. */
  lines: { text: string; lineNo: number }[];
}

/** Avança `cursor` (mutado) até o fim atual de `path`. */
export function tailJsonl(path: string, cursor: TailCursor, reader: FileReader): TailStep {
  const stat = reader.stat(path);
  if (stat === null) {
    Object.assign(cursor, freshCursor());
    return { missing: true, reset: true, unchanged: false, lines: [] };
  }
  if (stat.size === cursor.size && stat.mtimeMs === cursor.mtimeMs) {
    return { missing: false, reset: false, unchanged: true, lines: [] };
  }
  // Menor que o já consumido, ou mesmo tamanho com mtime nova (reescrito): relê do começo.
  const reset = cursor.size >= 0 && (stat.size < cursor.offset || stat.size === cursor.size);
  if (reset) Object.assign(cursor, freshCursor());
  const chunk = reader.readFrom(path, cursor.offset);
  const lastNl = chunk.lastIndexOf("\n");
  const complete = lastNl >= 0 ? chunk.slice(0, lastNl) : null;
  const lines: { text: string; lineNo: number }[] = [];
  if (complete !== null) {
    for (const text of complete.split("\n")) {
      cursor.lines++;
      lines.push({ text, lineNo: cursor.lines });
    }
    // `complete` termina antes do `\n`; o `\n` (1 byte) também foi consumido.
    cursor.offset += Buffer.byteLength(complete) + 1;
  }
  cursor.tail = chunk.slice(lastNl + 1);
  cursor.size = stat.size;
  cursor.mtimeMs = stat.mtimeMs;
  return { missing: false, reset, unchanged: false, lines };
}
