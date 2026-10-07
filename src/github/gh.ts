// SPEC-0015 D1 / §5: `gh` ausente ou não autenticado falha com a dica, nunca em silêncio.
import { NOT_FOUND, type ProcResult, type Runner } from "./runner.ts";

/** Erro de entrega pelo GitHub: a mensagem é UMA linha acionável para o operador. */
export class GithubError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GithubError";
  }
}

/** Primeira linha não vazia de uma saída (o erro de uma linha do CLI). */
export function firstLine(text: string): string {
  return (
    text
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l !== "") ?? ""
  );
}

/** SPEC-0015 (critério "—"): verifica que o `gh` existe e está autenticado. */
export async function ensureGh(run: Runner): Promise<void> {
  const r = await run(["gh", "auth", "status"]);
  if (r.code === NOT_FOUND) {
    throw new GithubError(
      "gh não encontrado: instale o GitHub CLI (https://cli.github.com) e rode `gh auth login`",
    );
  }
  if (r.code !== 0) {
    const why = firstLine(r.stderr || r.stdout);
    throw new GithubError(
      `gh não autenticado: rode \`gh auth login\`${why ? ` (gh disse: ${why})` : ""}`,
    );
  }
}

/** Roda e exige código 0; senão `GithubError` com o comando e a primeira linha do erro. */
export async function must(
  run: Runner,
  argv: string[],
  opts?: { stdin?: string },
): Promise<ProcResult> {
  const r = await run(argv, opts);
  if (r.code !== 0) {
    const why = firstLine(r.stderr || r.stdout) || `saiu ${r.code}`;
    throw new GithubError(`\`${argv.slice(0, 3).join(" ")}\` falhou: ${why}`);
  }
  return r;
}

/** `gh … --json` → objeto; JSON inválido vira `GithubError`. */
export async function ghJson<T>(run: Runner, argv: string[]): Promise<T> {
  const r = await must(run, argv);
  try {
    return JSON.parse(r.stdout) as T;
  } catch {
    throw new GithubError(`\`${argv.slice(0, 3).join(" ")}\` devolveu JSON inválido`);
  }
}
