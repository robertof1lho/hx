// Trilha R8: `hx run`/`hx resume` headless — o 1º SIGINT/SIGTERM interrompe o run de forma
// ordeira (`halted_user`, report/state gravados, snapshot selado); o 2º força a saída.
// Saída 128+n (130/143). A TUI tem o próprio tratamento (src/tui/terminal.ts).
// Trilha S1: extraído de src/cli.ts; os handlers saem num `finally` (sem vazamento).
const SIGNAL_EXIT = { SIGINT: 130, SIGTERM: 143 } as const;
type StopSignal = keyof typeof SIGNAL_EXIT;

export interface Interruptible {
  interrupt(signal: string): void;
}

export interface InterruptTrap {
  /** Código de saída: o do sinal recebido (130/143), senão `normal`. */
  exitCode(normal: number): number;
}

/** Roda `body` com os handlers de SIGINT/SIGTERM instalados; remove-os ao fim, sempre. */
export async function withInterruptTrap<T>(
  target: Interruptible,
  body: (trap: InterruptTrap) => Promise<T>,
): Promise<T> {
  let received: StopSignal | null = null;
  const handlers = (Object.keys(SIGNAL_EXIT) as StopSignal[]).map((sig) => {
    const handler = () => {
      if (received) process.exit(SIGNAL_EXIT[sig]);
      received = sig;
      console.error(`\n${sig}: interrompendo o run (repita para forçar a saída)`);
      target.interrupt(sig);
    };
    process.on(sig, handler);
    return [sig, handler] as const;
  });
  try {
    return await body({ exitCode: (normal) => (received ? SIGNAL_EXIT[received] : normal) });
  } finally {
    for (const [sig, handler] of handlers) process.off(sig, handler);
  }
}
