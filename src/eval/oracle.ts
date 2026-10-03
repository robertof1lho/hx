// SPEC-0013 Q11.3: veredito determinístico — só o exit do `check.sh`, nunca LLM.

export interface OracleVerdict {
  exit: number;
  output: string;
}

export async function runOracle(checkPath: string, workdir: string): Promise<OracleVerdict> {
  const proc = Bun.spawn(["bash", checkPath], {
    cwd: workdir,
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
