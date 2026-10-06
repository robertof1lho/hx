import { closeSync, fstatSync, openSync, readSync, statSync } from "node:fs";

/** Acesso a arquivos injetável (os testes usam um leitor espião). */
export interface FileReader {
  stat(path: string): { size: number; mtimeMs: number } | null;
  /** Texto do arquivo a partir do byte `offset` até o fim. */
  readFrom(path: string, offset: number): string;
}

export const fsReader: FileReader = {
  stat(path) {
    try {
      const s = statSync(path);
      return s.isFile() ? { size: s.size, mtimeMs: s.mtimeMs } : null;
    } catch {
      return null;
    }
  },
  readFrom(path, offset) {
    let fd: number;
    try {
      fd = openSync(path, "r");
    } catch {
      return "";
    }
    try {
      const size = fstatSync(fd).size;
      if (offset >= size) return "";
      const buf = Buffer.alloc(size - offset);
      let got = 0;
      while (got < buf.length) {
        const n = readSync(fd, buf, got, buf.length - got, offset + got);
        if (n <= 0) break;
        got += n;
      }
      return buf.subarray(0, got).toString("utf8");
    } finally {
      closeSync(fd);
    }
  },
};
