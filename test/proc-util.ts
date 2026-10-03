// Utilitários dos testes que matam processos filhos (Q05.1/Q05.2, Q20.1).
//
// Causa da instabilidade sob carga: vários `bun test` (agentes/worktrees em
// paralelo) rodavam `sleep 37`, `sleep 61`… com o MESMO argv, e `pgrep -f "sleep 37"`
// enxergava o sleep de OUTRA execução. Além disso, `pgrep` logo após um `Bun.sleep(100)`
// fixo corria com o término do processo. Aqui: marcador único por chamada e espera
// por condição (poll com teto) em vez de sleep fixo.

let seq = 0;

/** Sufixo único por processo de teste + chamada: pid, tempo e contador. */
function unico(): string {
  seq += 1;
  return `${process.pid}${Date.now() % 100_000}${seq}`;
}

/**
 * Comando `sleep` cujo argv é único (`sleep 31.<dígitos>`): serve de marcador para
 * `pgrep -f` sem colidir com outras execuções da suíte. Dura ~`base` s se ninguém matar.
 */
export function sleepUnico(base: number): string {
  return `sleep ${base}.${unico()}`;
}

/** PIDs cujo argv contém `cmd` literal (regex escapada), excluindo o próprio pgrep. */
export function pids(cmd: string): number[] {
  const re = cmd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const out = Bun.spawnSync(["pgrep", "-f", re]).stdout.toString().trim();
  return out === "" ? [] : out.split("\n").map(Number);
}

/**
 * Repete `cond` a cada `passoMs` até ser verdadeira ou estourar `tetoMs`.
 * Devolve o último valor de `cond()` (true = condição atingida).
 */
export async function esperar(
  cond: () => boolean | Promise<boolean>,
  tetoMs = 5000,
  passoMs = 25,
): Promise<boolean> {
  const fim = performance.now() + tetoMs;
  for (;;) {
    if (await cond()) return true;
    if (performance.now() >= fim) return false;
    await Bun.sleep(passoMs);
  }
}

/** Espera algum processo com `cmd` no argv aparecer (processo filho realmente de pé). */
export function esperarProcesso(cmd: string, tetoMs = 5000): Promise<boolean> {
  return esperar(() => pids(cmd).length > 0, tetoMs);
}

/** Espera nenhum processo com `cmd` no argv restar (morte do grupo concluída). */
export function esperarSemProcesso(cmd: string, tetoMs = 5000): Promise<boolean> {
  return esperar(() => pids(cmd).length === 0, tetoMs);
}
