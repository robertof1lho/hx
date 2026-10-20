// Saúde do banco do ai-memory desta máquina (ADR-0022 do hx, emenda de 2026-10-19). Só leitura:
// o banco é aberto com `{ readonly: true }` e só saem contagens e tamanhos, nunca o conteúdo de
// uma linha. O banco é grande (centenas de MB): as contagens ficam em cache por CONTAGEM_MS e o
// volume por tipo (soma dos bytes, ~0,3 s) por VOLUME_MS.
import { Database } from "bun:sqlite";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const CONTAGEM_MS = 60_000;
export const VOLUME_MS = 10 * 60_000;
// ADR-0022: WAL acima disto pede checkpoint; post-tool-use acima da metade do volume pede o corte na fonte.
export const WAL_LIMITE = 50 * 1024 * 1024;
export const POST_TOOL_LIMITE = 50;

export interface MemoriaSaude {
  dbBytes: number;
  walBytes: number;
  observacoes: number;
  // Fatia do `post-tool-use` no volume (bytes do corpo) das observações, 0–100; null = sem volume.
  postToolUsePct: number | null;
  alerta: boolean;
  motivos: string[];
}

/** Pasta de dados do ai-memory: `$AI_MEMORY_DATA_DIR` ou `~/.local/share/ai-memory`. */
export function memoriaDataDir(env: Record<string, string | undefined>, home: string = homedir()): string {
  const d = env.AI_MEMORY_DATA_DIR;
  return d !== undefined && d.trim() !== "" ? d : join(home, ".local", "share", "ai-memory");
}

const tamanho = (p: string): number => {
  try {
    return statSync(p).size;
  } catch {
    return 0;
  }
};

export function avaliar(dbBytes: number, walBytes: number, observacoes: number, postToolUsePct: number | null): MemoriaSaude {
  const motivos: string[] = [];
  if (walBytes > WAL_LIMITE) motivos.push("WAL acima de 50 MB");
  if (postToolUsePct !== null && postToolUsePct > POST_TOOL_LIMITE) motivos.push("post-tool-use acima de 50% do volume");
  return { dbBytes, walBytes, observacoes, postToolUsePct, alerta: motivos.length > 0, motivos };
}

export type MemoriaReader = () => MemoriaSaude | null;

/**
 * Leitor com cache. null = banco ausente ou ilegível (o painel só não mostra a linha).
 * Os tamanhos de arquivo vêm do `stat` a cada consulta das contagens; nada é escrito no banco.
 */
export function createMemoriaReader(dataDir: string, now: () => number): MemoriaReader {
  const path = join(dataDir, "db", "memory.sqlite");
  let contagem: { at: number; valor: MemoriaSaude | null } | null = null;
  let volume: { at: number; pct: number | null } | null = null;
  return () => {
    const t = now();
    if (contagem !== null && t - contagem.at < CONTAGEM_MS) return contagem.valor;
    let valor: MemoriaSaude | null = null;
    if (existsSync(path)) {
      try {
        const db = new Database(path, { readonly: true });
        try {
          const n = (db.query("select count(*) as n from observations").get() as { n: number } | null)?.n ?? 0;
          if (volume === null || t - volume.at >= VOLUME_MS) {
            const rows = db
              .query(
                "select coalesce(kind, '?') as kind, coalesce(sum(octet_length(body)), 0) as bytes from observations group by kind",
              )
              .all() as { kind: string; bytes: number }[];
            const total = rows.reduce((s, r) => s + r.bytes, 0);
            const post = rows.find((r) => r.kind === "post-tool-use")?.bytes ?? 0;
            volume = { at: t, pct: total > 0 ? (post / total) * 100 : null };
          }
          valor = avaliar(tamanho(path), tamanho(`${path}-wal`), n, volume.pct);
        } finally {
          db.close();
        }
      } catch {
        valor = null;
      }
    }
    contagem = { at: t, valor };
    return valor;
  };
}
