// SPEC-0004 §5.4 (C5, D8/D9): enricher de diagnóstico pós-escrita.
// Filtro AFTER_TOOL_CALL: depois de um write_file/edit_file bem-sucedido num
// arquivo com linter conhecido, roda o lint PELO `Operations` do projeto (ADR-0009:
// lint onde o arquivo foi escrito) e anexa até 10 linhas de erro ao resultado.
// Silencioso em arquivo limpo, linter ausente, timeout ou qualquer exceção — hook
// que quebra escrita seria pior que hook nenhum.
//
// Adaptação da spec (escrita no tempo do Python, com `ruff` para `.py`): o desenho
// fica genérico — um comando de diagnóstico por extensão. Para TS/JS usamos o
// `biome lint` do node_modules do projeto (rápido, por arquivo, offline); `tsc`
// ficou de fora porque checa o projeto inteiro, caro demais por escrita.
import type { Operations } from "../operations/local.ts";
import type { HookCtx } from "./registry.ts";

const MAX_LINES = 10;
const TIMEOUT_S = 15;
const WRITE_TOOLS = new Set(["write_file", "edit_file"]);
// exit 126/127 = shell não achou/não pôde executar o linter → "ausente".
const MISSING_EXIT = new Set([126, 127]);
// Rodapé/resumo do biome ("Checked 1 file…", "Found 2 errors.") não é diagnóstico.
const NOISE = /^(Checked \d+ files? in|Found \d+ (errors?|warnings?)|Skipped \d+)/;

function shQuote(s: string): string {
  return `'${s.replace(/'/g, "'\\''")}'`;
}

const biome = (path: string): string =>
  `node_modules/.bin/biome lint --colors=off ${shQuote(path)}`;

export const LINTERS: Record<string, (path: string) => string> = {
  ".ts": biome,
  ".tsx": biome,
  ".js": biome,
  ".jsx": biome,
  ".mts": biome,
  ".cts": biome,
};

function linterFor(
  path: string,
  linters: Record<string, (path: string) => string>,
): ((p: string) => string) | undefined {
  const dot = path.lastIndexOf(".");
  if (dot < 0) return undefined;
  return linters[path.slice(dot).toLowerCase()];
}

export function diagnosticsFilter(
  ops: Pick<Operations, "run">,
  linters: Record<string, (path: string) => string> = LINTERS,
): (payload: unknown, ctx: HookCtx) => Promise<unknown> {
  return async (payload, ctx) => {
    try {
      if (typeof payload !== "string" || !payload.startsWith("ok")) return undefined;
      if (!WRITE_TOOLS.has(String(ctx.tool ?? ""))) return undefined;
      const args = ctx.args;
      if (!args || typeof args !== "object") return undefined;
      const path = (args as Record<string, unknown>).path;
      if (typeof path !== "string" || !path) return undefined;
      const cmd = linterFor(path, linters);
      if (!cmd) return undefined;
      const r = await ops.run(cmd(path), TIMEOUT_S);
      if (r.timedOut || r.exitCode === 0 || MISSING_EXIT.has(r.exitCode)) return undefined;
      const lines = (r.stdout + r.stderr)
        .split("\n")
        .map((l) => l.trimEnd())
        .filter((l) => l.trim() !== "" && !NOISE.test(l))
        .slice(0, MAX_LINES);
      if (!lines.length) return undefined;
      return `${payload}\n\n[diagnóstico de lint em ${path} — corrija antes de seguir]\n${lines.join("\n")}`;
    } catch {
      return undefined;
    }
  };
}
