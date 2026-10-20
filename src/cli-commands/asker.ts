// De onde vêm as respostas da pessoa no `hx onboard` e na cadeia guiada (`hx init`, `hx` sem
// argumentos), ADR-0037: o terminal, ou um arquivo de `--answers` para rodar sem TTY.

import { createInterface } from "node:readline";

/** Chaves das confirmações [S/n] que um arquivo de respostas pode responder. */
export type ConfirmKey =
  | "setup"
  | "onboard"
  | "model"
  | "start"
  | "claude"
  | "gates"
  | "statusline";

export interface Asker {
  /** Uma resposta de texto livre (vazia = aceita o padrão). */
  ask(prompt: string): Promise<string>;
  /** Uma confirmação [S/n]; `dflt` é o que vale com Enter vazio no terminal. */
  confirm(key: ConfirmKey, prompt: string, dflt: boolean): Promise<boolean>;
  /** A descrição do projeto novo, quando o arquivo de respostas a traz em `description`. */
  readonly description?: string;
  close?(): void;
  /**
   * Para de ler o terminal enquanto um processo filho o usa (o login do CLIProxy pode pedir que se
   * cole uma URL); `resume` volta a ler.
   */
  pause?(): void | Promise<void>;
  resume?(): void;
  /**
   * Escolha numa lista (a TUI do setup: setas, Enter, digitar filtra). Ausente = quem pergunta
   * numera as opções e usa `ask`. `allowCustom`: o texto digitado sem opção que case vale como
   * resposta (um id de modelo fora da lista).
   */
  select?(
    prompt: string,
    options: readonly SelectOption[],
    opts?: { initial?: number; allowCustom?: boolean },
  ): Promise<SelectAnswer>;
  /** Texto sem eco (uma chave). Ausente = quem pergunta usa o seu próprio jeito. */
  secret?(prompt: string): Promise<string>;
  /** Um quadro de instruções (o login do CLIProxy, o túnel SSH). Ausente = linhas comuns. */
  note?(title: string, lines: readonly string[]): void;
  /** Uma linha de saída na mesma tela dos prompts (a TUI do setup). Ausente = o stdout. */
  out?(line: string): void;
}

export interface SelectOption {
  label: string;
  /** Texto curto ao lado (o estado da conta, a família do modelo). */
  hint?: string;
}

export type SelectAnswer = { index: number } | { custom: string };

export interface ParsedAnswers {
  description?: string;
  answers: string[];
  confirm: Partial<Record<ConfirmKey, boolean>>;
}

const YES = /^(s|sim|y|yes|true|1)$/i;
const NO = /^(n|n[aã]o|no|false|0)$/i;

function asBool(v: unknown): boolean | undefined {
  if (typeof v === "boolean") return v;
  if (typeof v === "string")
    return YES.test(v.trim()) ? true : NO.test(v.trim()) ? false : undefined;
  return undefined;
}

/**
 * Formatos de `--answers`: JSON `{"description": "...", "answers": ["..."], "confirm": {"onboard":
 * true, "model": true, "claude": false}}`, um array JSON de strings, ou texto com uma resposta por
 * linha. No modo novo a descrição vem de `description` (ou é a primeira entrada). `start` (o antigo
 * "Começo agora?") ainda é aceito e não faz nada.
 */
export function parseAnswers(text: string): ParsedAnswers {
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const value = JSON.parse(trimmed) as unknown;
    if (Array.isArray(value)) return { answers: value.map(String), confirm: {} };
    const obj = value as { description?: unknown; answers?: unknown; confirm?: unknown };
    const confirm: Partial<Record<ConfirmKey, boolean>> = {};
    if (obj.confirm && typeof obj.confirm === "object") {
      for (const [k, v] of Object.entries(obj.confirm as Record<string, unknown>)) {
        const b = asBool(v);
        if (
          b !== undefined &&
          ["setup", "onboard", "model", "start", "claude", "gates", "statusline"].includes(k)
        )
          confirm[k as ConfirmKey] = b;
      }
    }
    return {
      ...(typeof obj.description === "string" ? { description: obj.description } : {}),
      answers: Array.isArray(obj.answers) ? obj.answers.map(String) : [],
      confirm,
    };
  }
  return {
    answers: text
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean),
    confirm: {},
  };
}

/**
 * Respostas do arquivo, em ordem; esgotadas, vazio (= padrão). Confirmação ausente do arquivo é
 * "não": um script nunca dispara por acaso um run que gasta.
 */
export function fileAsker(text: string): Asker {
  const parsed = parseAnswers(text);
  const queue = [...parsed.answers];
  return {
    ask: async () => queue.shift() ?? "",
    confirm: async (key) => parsed.confirm[key] ?? false,
    ...(parsed.description !== undefined ? { description: parsed.description } : {}),
  };
}

/** Terminal: uma linha por resposta; EOF responde vazio. */
export function stdinAsker(write: (s: string) => void = (s) => process.stdout.write(s)): Asker {
  const rl = createInterface({ input: process.stdin, terminal: false });
  const lines: string[] = [];
  const waiting: ((s: string) => void)[] = [];
  let ended = false;
  rl.on("line", (l) => {
    const w = waiting.shift();
    if (w) w(l);
    else lines.push(l);
  });
  rl.on("close", () => {
    ended = true;
    for (const w of waiting.splice(0)) w("");
  });
  const ask = (prompt: string): Promise<string> => {
    write(prompt);
    const l = lines.shift();
    if (l !== undefined) return Promise.resolve(l);
    if (ended) return Promise.resolve("");
    return new Promise((done) => waiting.push(done));
  };
  return {
    ask,
    confirm: async (_key, prompt, dflt) => {
      const a = (await ask(`${prompt} `)).trim();
      return a === "" ? dflt : (asBool(a) ?? dflt);
    },
    close: () => rl.close(),
    pause: () => {
      rl.pause();
    },
    resume: () => {
      rl.resume();
    },
  };
}

/** Terminal interativo dos dois lados (stdin e stdout). */
export function isInteractive(): boolean {
  return process.stdin.isTTY === true && process.stdout.isTTY === true;
}
