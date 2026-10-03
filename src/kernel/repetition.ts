// SPEC-0013 Q16 — detector de chamada idêntica repetida (H09).
// Conta chamadas CONSECUTIVAS com mesmo nome+argumentos (argumentos
// canonizados: ordem de chaves e espaços não importam). Ao atingir `warnAfter`
// pede um aviso; ao atingir `stopAfter`, o corte `repetition_limit`. 0 desliga.

export interface RepetitionConfig {
  readonly warnAfter: number;
  readonly stopAfter: number;
}

export const DEFAULT_REPETITION: RepetitionConfig = { warnAfter: 3, stopAfter: 5 };

export type RepetitionVerdict = "ok" | "warn" | "stop";

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(obj)
        .sort()
        .map((k) => [k, canonical(obj[k])]),
    );
  }
  return value;
}

export function callKey(name: string, args: string): string {
  try {
    return `${name}\u0000${JSON.stringify(canonical(JSON.parse(args)))}`;
  } catch {
    return `${name}\u0000${args}`;
  }
}

export class RepetitionDetector {
  private last: string | null = null;
  count = 0;

  constructor(readonly config: RepetitionConfig = DEFAULT_REPETITION) {}

  observe(name: string, args: string): RepetitionVerdict {
    const key = callKey(name, args);
    this.count = key === this.last ? this.count + 1 : 1;
    this.last = key;
    const { warnAfter, stopAfter } = this.config;
    if (stopAfter > 0 && this.count >= stopAfter) return "stop";
    if (warnAfter > 0 && this.count === warnAfter) return "warn";
    return "ok";
  }
}

export function repetitionWarning(name: string, count: number): string {
  return [
    `[repetição] Você chamou '${name}' ${count} vezes seguidas com os mesmos argumentos.`,
    "Repetir não muda o resultado: mude a abordagem (outros argumentos, outra ferramenta)",
    "ou encerre. Se a repetição continuar, o run deste agente será encerrado.",
  ].join(" ");
}
