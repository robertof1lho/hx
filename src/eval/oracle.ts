// SPEC-0013 Q11.3: veredito determinístico — só o exit do `check.sh`, nunca LLM.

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
  const proc = Bun.spawn(["bash", checkPath], {
    cwd: workdir,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, exit] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exit, output: `${out}${err}`.trim() };
}
