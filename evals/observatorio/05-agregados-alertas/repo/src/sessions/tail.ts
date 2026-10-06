// Leitura incremental de arquivos JSONL: guarda o offset em bytes por arquivo e lê só o acrescentado.
import type { SessionFs } from "./types.ts";

export interface TailResult {
  /** Linhas completas novas (sem o `\n`). */
  lines: string[];
  /** O arquivo encolheu (ou foi recriado): o chamador deve descartar o estado acumulado. */
  reset: boolean;
}

interface TailState {
  offset: number;
  size: number;
  mtimeMs: number;
}

export interface Tailer {
  /** null = arquivo inexistente. */
  read(path: string): TailResult | null;
  forget(path: string): void;
}

const NL = 0x0a;
const decoder = new TextDecoder();

export function createTailer(fs: SessionFs): Tailer {
  const states = new Map<string, TailState>();
  return {
    forget: (path) => void states.delete(path),
    read(path) {
      const st = fs.stat(path);
      if (st === null) {
        states.delete(path);
        return null;
      }
      let state = states.get(path);
      let reset = false;
      if (state !== undefined && st.size < state.offset) {
        reset = true;
        state = undefined;
      }
      if (state !== undefined && st.size === state.size && st.mtimeMs === state.mtimeMs) {
        return { lines: [], reset: false };
      }
      const offset = state?.offset ?? 0;
      const bytes = fs.readFrom(path, offset);
      if (bytes === null) {
        states.delete(path);
        return null;
      }
      const lastNl = bytes.lastIndexOf(NL);
      const complete = lastNl < 0 ? 0 : lastNl + 1;
      const text = decoder.decode(bytes.subarray(0, complete));
      const lines = text.split("\n").filter((l) => l.trim() !== "");
      // Linha parcial no fim fica para a próxima coleta (offset só avança até o último `\n`).
      states.set(path, { offset: offset + complete, size: st.size, mtimeMs: st.mtimeMs });
      return { lines, reset };
    },
  };
}
