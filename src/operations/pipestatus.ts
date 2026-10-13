// Tarefa H: o código de saída de cada estágio do último pipe, só como informação. Um
// `bun test 2>&1 | grep … | head` saía `exit=0` com `(fail)` na saída e o agente encerrava;
// `set -o pipefail` foi recusado (um `grep` sem casar ou o SIGPIPE do `head` virariam falha).
//
// O invólucro é um prefixo POSIX numa linha só (os números de linha do comando não mudam):
// no bash arma um trap EXIT que lê `PIPESTATUS` e `$?` no mesmo comando, escreve um marcador
// no fim do stderr só se o pipe tem ≥ 2 estágios e algum ≠ 0, e sai com o `$?` original.
// Em shell sem bash (dash do Ubuntu, ash) o `if` é falso e nada muda — o shell do backend
// (`sh -c` no jail, ssh e container) não é trocado. O `set +x` com stderr nulo esconde o trap
// de um `set -x` do comando.
const MARK = "[hx:pipestatus ";

const TRAP = [
  `{ __hx_rc=$? __hx_ps="\${PIPESTATUS[*]}"; set +x; } 2>/dev/null;`,
  `case "$__hx_ps" in *" "*) case "$__hx_ps" in *[1-9]*)`,
  `printf '\\n${MARK}%s]\\n' "$__hx_ps" >&2;; esac;; esac; exit $__hx_rc`,
].join(" ");

/** Texto posto antes do comando. Exportado para teste. */
export const PIPESTATUS_PREFIX = `if [ -n "\${BASH_VERSION-}" ]; then trap '${TRAP.replace(/'/g, `'\\''`)}' EXIT; fi; `;

/** O comando com o invólucro (só para shell POSIX; cmd.exe não entende). */
export function withPipestatus(cmd: string): string {
  return PIPESTATUS_PREFIX + cmd;
}

/**
 * Separa do stderr o marcador do invólucro e devolve o stderr como o comando sem invólucro o
 * produziria — também sem o eco do prefixo que o bash faz num erro de sintaxe na linha 1.
 * `pipestatus` só vem com ≥ 2 estágios e algum ≠ 0.
 */
export function splitPipestatus(stderr: string): { stderr: string; pipestatus: number[] | null } {
  let err = stderr.split(PIPESTATUS_PREFIX).join("");
  const at = err.lastIndexOf(`\n${MARK}`);
  if (at < 0) return { stderr: err, pipestatus: null };
  const end = err.indexOf("]\n", at);
  if (end < 0) return { stderr: err, pipestatus: null };
  const body = err.slice(at + MARK.length + 1, end);
  if (!/^\d+( \d+)+$/.test(body)) return { stderr: err, pipestatus: null };
  err = err.slice(0, at) + err.slice(end + 2);
  const codes = body.split(" ").map(Number);
  return { stderr: err, pipestatus: codes.some((c) => c !== 0) ? codes : null };
}
