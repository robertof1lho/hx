// SPEC-0013 Q11.3: veredito determinístico — só o exit do `check.sh`, nunca LLM.
import { bashPath } from "../operations/local.ts";

export interface OracleVerdict {
  exit: number;
  output: string;
}

/** `env` soma-se ao ambiente (ex.: `HX_ORACLE_FAST=1` nos testes do próprio oráculo). */
export async function runOracle(
  checkPath: string,
  workdir: string,
  env: Record<string, string> = {},
): Promise<OracleVerdict> {
  // ADR-0027 / SPEC-0014 W4: no Windows, o bash do Git for Windows (não o lançador do WSL).
  const proc = Bun.spawn([bashPath(), checkPath], {
    cwd: workdir,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [out, err, exit] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exit, output: `${out}${err}`.trim() };
}

const MAX_FAIL_LINES = 40;
const MAX_LINE = 240;

/**
 * Validação real pós-auditoria: as linhas `FALHA …` do `check.sh` (e os detalhes indentados
 * logo abaixo), para o JSONL dizer QUAL critério reprovou — antes só o exit era gravado.
 * Limitado em linhas e largura para não inchar o resultado.
 */
export function oracleFailures(output: string): string[] {
  const out: string[] = [];
  let inFail = false;
  for (const line of output.split("\n")) {
    if (line.startsWith("FALHA")) inFail = true;
    else if (!/^\s+\S/.test(line)) inFail = false;
    if (!inFail) continue;
    out.push(line.length > MAX_LINE ? `${line.slice(0, MAX_LINE - 1)}…` : line);
    if (out.length >= MAX_FAIL_LINES) break;
  }
  return out;
}
