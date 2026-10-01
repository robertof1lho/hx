// Ciclo de vida do terminal da TUI: restauração em morte anormal e espera do
// turno em voo na saída (débitos #7 e #8 de 2026-09-04).

/** Desliga mouse SGR, sai do alt-screen e reexibe o cursor. */
export const RESTORE_SEQUENCE = "\u001b[?1000l\u001b[?1006l\u001b[?1049l\u001b[?25h";

export interface TerminalProcess {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  off(event: string, listener: (...args: unknown[]) => void): unknown;
  exit(code?: number): void;
}

/**
 * Garante que o terminal volta ao normal se o processo morrer por `exit`,
 * `SIGINT`, `SIGTERM` ou exceção/rejeição não tratada. Escreve uma vez só.
 * Devolve a função que remove os handlers (saída normal).
 */
export function installTerminalRestore(
  write: (s: string) => void,
  proc: TerminalProcess,
  stderr: (s: string) => void = (s) => process.stderr.write(s),
): () => void {
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    try {
      write(RESTORE_SEQUENCE);
    } catch {
      // terminal já fechado — nada a restaurar
    }
  };
  const onExit = () => restore();
  const onSigint = () => {
    restore();
    proc.exit(130);
  };
  const onSigterm = () => {
    restore();
    proc.exit(143);
  };
  const onFatal = (error: unknown) => {
    restore();
    stderr(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    proc.exit(1);
  };
  const handlers: [string, (...args: unknown[]) => void][] = [
    ["exit", onExit],
    ["SIGINT", onSigint],
    ["SIGTERM", onSigterm],
    ["uncaughtException", onFatal],
    ["unhandledRejection", onFatal],
  ];
  for (const [event, fn] of handlers) proc.on(event, fn);
  return () => {
    for (const [event, fn] of handlers) proc.off(event, fn);
  };
}

/**
 * Aborta o turno em voo e espera ele assentar, com teto de tempo para a saída
 * nunca travar. "idle" quando não há turno.
 */
export async function settleInFlight(
  inFlight: Promise<unknown> | null,
  cancel: { abort(): void } | null,
  timeoutMs: number,
): Promise<"idle" | "settled" | "timeout"> {
  if (!inFlight) return "idle";
  cancel?.abort();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  try {
    return await Promise.race([
      inFlight.then(
        () => "settled" as const,
        () => "settled" as const,
      ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}
