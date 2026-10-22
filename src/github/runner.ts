// SPEC-0015 D1: toda operação de GitHub passa pelo CLI `gh` (e o push pelo `git`), por um
// executor injetável. Os testes trocam o executor (ou o `gh` do PATH) por um falso; nenhum
// teste cria PR, issue ou comentário real.

/** Resultado de um processo: código de saída e as duas saídas como texto. */
export interface ProcResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Executor de `gh`/`git`: argv completo (`["gh", "pr", "create", …]`), stdin opcional. */
export type Runner = (argv: string[], opts?: { stdin?: string }) => Promise<ProcResult>;

/** Código convencional de "comando não encontrado" (como no shell). */
export const NOT_FOUND = 127;

/**
 * Executor real, com `cwd` fixo. Remove `GIT_DIR`/`GIT_WORK_TREE`/… herdados (hook de git ou
 * worktree do chamador) para o git operar sobre `cwd`. Binário ausente vira código 127.
 */
export function spawnRunner(cwd: string): Runner {
  return async (argv, opts = {}) => {
    const env = { ...process.env };
    for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"]) {
      delete env[k];
    }
    let proc: ReturnType<typeof Bun.spawn>;
    try {
      proc = Bun.spawn(argv, {
        cwd,
        env,
        stdin: opts.stdin === undefined ? "ignore" : new TextEncoder().encode(opts.stdin),
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
    } catch (e) {
      return { code: NOT_FOUND, stdout: "", stderr: e instanceof Error ? e.message : String(e) };
    }
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout as ReadableStream).text(),
      new Response(proc.stderr as ReadableStream).text(),
      proc.exited,
    ]);
    return { code, stdout, stderr };
  };
}
