// A tela do `hx setup` e do `hx proxy login` no terminal (ink): o que já aconteceu fica num
// <Static> (✓ verde, ✗ vermelho, ⚠ amarelo, quadros de instrução), e embaixo o prompt da vez —
// lista com setas e filtro, texto, chave mascarada, s/N — ou um spinner enquanto o hx trabalha.
// Implementa o `Asker` de sempre: a lógica do setup não sabe que há uma TUI. `pause` desmonta o
// ink para um processo filho usar o terminal (o login do CLIProxy) e `resume` remonta; o <Static>
// remontado começa depois do que já foi impresso, então nada sai duas vezes.
import { Box, Static, Text, render, useInput } from "ink";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { ReactElement } from "react";
import type { Asker, ConfirmKey, SelectAnswer, SelectOption } from "../cli-commands/asker.ts";

export type LogItem =
  | { kind: "line"; text: string }
  | { kind: "note"; title: string; lines: readonly string[] };

export type Prompt =
  | {
      kind: "select";
      label: string;
      options: readonly SelectOption[];
      initial: number;
      allowCustom: boolean;
      resolve: (a: SelectAnswer) => void;
    }
  | {
      kind: "text";
      label: string;
      dflt: string;
      mask: boolean;
      resolve: (v: string) => void;
    }
  | { kind: "confirm"; label: string; dflt: boolean; resolve: (v: boolean) => void };

/** Estado da tela: o log que só cresce e o prompt da vez. */
export class SetupStore {
  log: LogItem[] = [];
  prompt: Prompt | null = null;
  /** Muda a cada prompt novo: a `key` do componente (o cursor não se perde num emit qualquer). */
  promptId = 0;
  /** O terminal vai para outro processo: só o log, sem spinner (senão ele fica congelado na tela). */
  handoff = false;
  #version = 0;
  #listeners = new Set<() => void>();
  subscribe = (fn: () => void): (() => void) => {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  };
  version = (): number => this.#version;
  emit(): void {
    this.#version++;
    for (const fn of this.#listeners) fn();
  }
  push(item: LogItem): void {
    this.log.push(item);
    this.emit();
  }
  ask<T>(make: (resolve: (v: T) => void) => Prompt): Promise<T> {
    return new Promise<T>((resolve) => {
      this.promptId++;
      this.prompt = make((v) => {
        this.prompt = null;
        resolve(v);
        this.emit();
      });
      this.emit();
    });
  }
}

/** Tira o `[padrão]` e o `: ` do fim dos rótulos que o setup escreve para o modo de linhas. */
export function cleanLabel(prompt: string): { label: string; dflt: string } {
  const m = /^(.*?)\s*(?:\[([^\]]*)\])?\s*:?\s*$/s.exec(prompt.trim());
  return { label: (m?.[1] ?? prompt).trim(), dflt: m?.[2] ?? "" };
}

const YES = /^(s|sim|y|yes)$/i;

/** O `Asker` sobre o store (sem desenhar nada: quem monta o ink é o `inkAsker`). */
export function storeAsker(store: SetupStore): Asker {
  const answered = (label: string, value: string) =>
    store.push({ kind: "line", text: `◇ ${label} · ${value}` });
  return {
    ask: async (prompt) => {
      const { label, dflt } = cleanLabel(prompt);
      const v = await store.ask<string>((resolve) => ({
        kind: "text",
        label,
        dflt,
        mask: false,
        resolve,
      }));
      answered(label, v || dflt || "—");
      return v;
    },
    secret: async (prompt) => {
      const { label } = cleanLabel(prompt);
      const v = await store.ask<string>((resolve) => ({
        kind: "text",
        label,
        dflt: "",
        mask: true,
        resolve,
      }));
      answered(label, v ? "••••••••" : "—");
      return v;
    },
    confirm: async (_key: ConfirmKey, prompt, dflt) => {
      const label = prompt.replace(/\s*\[[sSnN]\/[sSnN]\]\s*$/, "").trim();
      const v = await store.ask<boolean>((resolve) => ({ kind: "confirm", label, dflt, resolve }));
      answered(label, v ? "sim" : "não");
      return v;
    },
    select: async (prompt, options, opts = {}) => {
      const label = cleanLabel(prompt).label;
      const a = await store.ask<SelectAnswer>((resolve) => ({
        kind: "select",
        label,
        options,
        initial: Math.min(Math.max(opts.initial ?? 0, 0), Math.max(options.length - 1, 0)),
        allowCustom: opts.allowCustom === true,
        resolve,
      }));
      answered(label, "custom" in a ? a.custom : (options[a.index]?.label ?? ""));
      return a;
    },
    note: (title, lines) => store.push({ kind: "note", title, lines }),
    out: (line) => store.push({ kind: "line", text: line }),
  };
}

function LogLine({ item }: { item: LogItem }): ReactElement {
  if (item.kind === "note")
    return (
      <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1} marginY={1}>
        <Text bold color="cyan">
          {item.title}
        </Text>
        <Text>{item.lines.join("\n")}</Text>
      </Box>
    );
  const t = item.text.replace(/^\n+/, "");
  const lead = item.text.startsWith("\n") ? "\n" : "";
  const color = t.startsWith("✓")
    ? "green"
    : t.startsWith("✗")
      ? "red"
      : t.startsWith("⚠")
        ? "yellow"
        : t.startsWith("→")
          ? "cyan"
          : undefined;
  if (t.startsWith("◇")) return <Text dimColor>{`${lead}${t}`}</Text>;
  if (t.startsWith("◆")) return <Text bold color="cyan">{`${lead}${t}`}</Text>;
  return color ? <Text color={color}>{`${lead}${t}`}</Text> : <Text>{`${lead}${t}`}</Text>;
}

const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

function Spinner(): ReactElement {
  const [i, setI] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setI((n) => (n + 1) % FRAMES.length), 80);
    return () => clearInterval(t);
  }, []);
  return <Text color="cyan">{`${FRAMES[i]} trabalhando…`}</Text>;
}

/** Quantas opções aparecem de uma vez; o resto rola com as setas. */
export const SELECT_WINDOW = 10;

export function SelectView({
  prompt,
  onCancel,
}: {
  prompt: Extract<Prompt, { kind: "select" }>;
  onCancel: () => void;
}): ReactElement {
  const [filter, setFilter] = useState("");
  const [cursor, setCursor] = useState(prompt.initial);
  const filterable = prompt.allowCustom || prompt.options.length > 8;
  const shown = prompt.options
    .map((o, index) => ({ ...o, index }))
    .filter((o) => !filter || o.label.toLowerCase().includes(filter.toLowerCase()));
  const at = Math.min(cursor, Math.max(shown.length - 1, 0));
  const len = Math.max(shown.length, 1);
  useInput((ch, key) => {
    if (key.ctrl && ch === "c") return onCancel();
    if (key.upArrow) return setCursor((at - 1 + len) % len);
    if (key.downArrow) return setCursor((at + 1) % len);
    if (key.return) {
      const pick = shown[at];
      if (pick) return prompt.resolve({ index: pick.index });
      if (prompt.allowCustom && filter.trim()) return prompt.resolve({ custom: filter.trim() });
      return;
    }
    if (key.escape) {
      setFilter("");
      return;
    }
    if (!filterable) {
      const n = Number(ch);
      if (Number.isInteger(n) && n >= 1 && n <= prompt.options.length)
        return prompt.resolve({ index: n - 1 });
      return;
    }
    if (key.backspace || key.delete) {
      setFilter((f) => f.slice(0, -1));
      setCursor(0);
      return;
    }
    if (ch && !key.ctrl && !key.meta && ch >= " ") {
      setFilter((f) => f + ch);
      setCursor(0);
    }
  });
  const start = Math.max(
    0,
    Math.min(at - Math.floor(SELECT_WINDOW / 2), shown.length - SELECT_WINDOW),
  );
  const visible = shown.slice(start, start + SELECT_WINDOW);
  const help = filterable
    ? `↑↓ escolhe · Enter confirma · digite para filtrar${prompt.allowCustom ? " (ou um id fora da lista)" : ""}`
    : "↑↓ escolhe · Enter confirma";
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text bold>{prompt.label}</Text>
      <Text dimColor>{help}</Text>
      {filterable && filter ? <Text color="cyan">{`filtro: ${filter}`}</Text> : null}
      {start > 0 ? <Text dimColor>{`  ↑ mais ${start}`}</Text> : null}
      {visible.map((o) => {
        const on = o.index === shown[at]?.index;
        return (
          <Text key={o.index}>
            <Text color={on ? "cyan" : undefined} bold={on}>{`${on ? "›" : " "} ${o.label}`}</Text>
            {o.hint ? <Text dimColor>{`   ${o.hint}`}</Text> : null}
          </Text>
        );
      })}
      {start + SELECT_WINDOW < shown.length ? (
        <Text dimColor>{`  ↓ mais ${shown.length - start - SELECT_WINDOW}`}</Text>
      ) : null}
      {!shown.length ? (
        <Text dimColor>
          {prompt.allowCustom ? "  nenhuma opção: Enter usa o texto digitado" : "  nenhuma opção"}
        </Text>
      ) : null}
    </Box>
  );
}

export function TextView({
  prompt,
  onCancel,
}: {
  prompt: Extract<Prompt, { kind: "text" }>;
  onCancel: () => void;
}): ReactElement {
  const [value, setValue] = useState("");
  useInput((ch, key) => {
    if (key.ctrl && ch === "c") return onCancel();
    if (key.return) return prompt.resolve(value);
    if (key.backspace || key.delete) return setValue((v) => v.slice(0, -1));
    if (ch && !key.ctrl && !key.meta && !key.upArrow && !key.downArrow) setValue((v) => v + ch);
  });
  const shown = prompt.mask ? "•".repeat(value.length) : value;
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text bold>{prompt.label}</Text>
      <Text>
        <Text color="cyan">{"› "}</Text>
        {shown || (prompt.dflt ? <Text dimColor>{prompt.dflt}</Text> : null)}
        <Text inverse> </Text>
      </Text>
      <Text dimColor>{prompt.dflt ? "Enter aceita o padrão" : "Enter confirma"}</Text>
    </Box>
  );
}

export function ConfirmView({
  prompt,
  onCancel,
}: {
  prompt: Extract<Prompt, { kind: "confirm" }>;
  onCancel: () => void;
}): ReactElement {
  useInput((ch, key) => {
    if (key.ctrl && ch === "c") return onCancel();
    if (key.return) return prompt.resolve(prompt.dflt);
    if (YES.test(ch)) return prompt.resolve(true);
    if (/^n$/i.test(ch)) return prompt.resolve(false);
  });
  return (
    <Box marginTop={1}>
      <Text bold>{`${prompt.label} `}</Text>
      <Text dimColor>{prompt.dflt ? "(S/n)" : "(s/N)"}</Text>
    </Box>
  );
}

/** A tela: o log a partir de `from` (o que esta montagem ainda não imprimiu) e o prompt. */
export function SetupApp({
  store,
  from,
  onCancel,
}: {
  store: SetupStore;
  from: number;
  onCancel: () => void;
}): ReactElement {
  useSyncExternalStore(store.subscribe, store.version);
  const p = store.prompt;
  return (
    <>
      <Static items={store.log.slice(from)}>
        {(item, i) => <LogLine key={from + i} item={item} />}
      </Static>
      {p?.kind === "select" ? (
        <SelectView key={store.promptId} prompt={p} onCancel={onCancel} />
      ) : p?.kind === "text" ? (
        <TextView key={store.promptId} prompt={p} onCancel={onCancel} />
      ) : p?.kind === "confirm" ? (
        <ConfirmView key={store.promptId} prompt={p} onCancel={onCancel} />
      ) : store.handoff ? null : (
        <Spinner />
      )}
    </>
  );
}

/**
 * O `Asker` com a TUI de verdade no terminal. Ctrl+C em qualquer prompt desmonta (o ink devolve o
 * terminal) e sai com 130, como o Ctrl+C de um prompt de linha.
 */
export function inkAsker(title = "hx setup"): Asker {
  const store = new SetupStore();
  const base = storeAsker(store);
  let instance: ReturnType<typeof render> | null = null;
  /** Quantos itens do log as montagens anteriores já imprimiram. */
  let printed = 0;
  const cancel = () => {
    instance?.unmount();
    instance = null;
    process.exit(130);
  };
  const mount = () => {
    instance = render(<SetupApp store={store} from={printed} onCancel={cancel} />, {
      exitOnCtrlC: false,
      patchConsole: false,
    });
  };
  const unmount = () => {
    instance?.unmount();
    instance = null;
    printed = store.log.length;
  };
  store.push({ kind: "line", text: `◆ ${title}` });
  mount();
  return {
    ...base,
    // Um instante antes de desmontar: o ink desenha o que acabou de entrar (o quadro do login).
    pause: async () => {
      store.handoff = true;
      store.emit();
      await new Promise((r) => setTimeout(r, 60));
      unmount();
    },
    resume: () => {
      store.handoff = false;
      if (!instance) mount();
    },
    close: unmount,
  };
}
