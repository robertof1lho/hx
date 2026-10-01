// paridade: reference/harness/tui/app.py
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Box, Static, Text, render, useApp, useInput, useStdin } from "ink";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactElement } from "react";
import type { Orchestrator } from "../orchestrator/machine.ts";
import type { AgentSession, Channel } from "../orchestrator/session.ts";
import { ControlCenter } from "./control-center.tsx";
import { type RenderLine, eventToLine, resultSummary } from "./render.ts";
import type { MountApp } from "./run.ts";
import { installTerminalRestore } from "./terminal.ts";

export const HISTORY_FILE = join(homedir(), ".hx", "history");

function loadHistory(): string[] {
  try {
    return existsSync(HISTORY_FILE)
      ? readFileSync(HISTORY_FILE, "utf8").split("\n").filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

function appendHistory(text: string): void {
  try {
    mkdirSync(dirname(HISTORY_FILE), { recursive: true });
    appendFileSync(HISTORY_FILE, `${text}\n`, "utf8");
  } catch {
    /* disco cheio / sem permissão — a TUI segue */
  }
}

export function App(props: {
  session: AgentSession;
  channel: Channel;
  seed?: string;
  onExit: () => void;
}): ReactElement {
  const { session, channel } = props;
  const { exit } = useApp();
  // sem TTY (pipe/redirecionamento) o Ink não suporta raw mode; useInput lançaria
  // no mount. Deixe o handler de EOF do stdin encerrar limpo nesse caso.
  const { isRawModeSupported } = useStdin();
  const [lines, setLines] = useState<RenderLine[]>([]);
  const [streaming, setStreaming] = useState("");
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState("");
  const inputRef = useRef("");
  const setInputBoth = useCallback((v: string) => {
    inputRef.current = v;
    setInput(v);
  }, []);
  const [history] = useState<string[]>(loadHistory);
  const histIdx = useRef<number | null>(null);
  const lastCtrlC = useRef(0);
  const busyRef = useRef(false);
  const seededRef = useRef(false);

  const submit = useCallback(
    (raw: string) => {
      const t = raw.trim();
      if (!t) return;
      if (busyRef.current) {
        session.steering.push(t);
        setLines((l) => [...l, { text: `⏳ na fila: ${t}`, color: "magenta" }]);
        return;
      }
      busyRef.current = true;
      setBusy(true);
      history.push(t);
      appendHistory(t);
      session.send(t).catch((e: unknown) => {
        setLines((l) => [
          ...l,
          { text: `erro: ${e instanceof Error ? e.message : String(e)}`, color: "red" },
        ]);
        busyRef.current = false;
        setBusy(false);
      });
    },
    [session, history],
  );

  useEffect(() => {
    const off = channel.subscribe((it) => {
      if (it.kind === "event") {
        const line = eventToLine(it.rec);
        if (line) setLines((l) => [...l, line]);
      } else if (it.kind === "chunk") {
        setStreaming((s) => s + it.text);
      } else if (it.kind === "send_result") {
        setStreaming((s) => {
          if (s) setLines((l) => [...l, { text: s }]);
          return "";
        });
        setLines((l) => [...l, { text: resultSummary(it.res), bold: true }]);
        busyRef.current = false;
        setBusy(false);
      }
    });
    return off;
  }, [channel]);

  useEffect(() => {
    if (props.seed && !seededRef.current) {
      seededRef.current = true;
      submit(props.seed);
    }
  }, [props.seed, submit]);

  // RULING 2 — espelha `except EOFError: break` do run_tui: encerra na EOF do stdin.
  // biome-ignore lint/correctness/useExhaustiveDependencies: mount-only, espelha run_tui
  useEffect(() => {
    const onEnd = () => {
      props.onExit();
      exit();
    };
    process.stdin.on("end", onEnd);
    // sem raw mode ninguém consome o stdin; force o fluxo p/ receber o EOF.
    if (isRawModeSupported !== true) process.stdin.resume();
    return () => {
      process.stdin.off("end", onEnd);
    };
  }, []);

  useInput(
    (ch, key) => {
      if (key.return) {
        submit(inputRef.current);
        setInputBoth("");
        histIdx.current = null;
        return;
      }
      if (key.ctrl && ch === "c") {
        const now = Date.now();
        if (!busyRef.current || now - lastCtrlC.current < 1000) {
          props.onExit();
          exit();
        } else {
          lastCtrlC.current = now;
          session.cancel.abort();
          setLines((l) => [
            ...l,
            { text: "⏸ interrompendo… (Ctrl+C de novo p/ sair)", color: "yellow" },
          ]);
        }
        return;
      }
      if (key.ctrl && ch === "d" && inputRef.current === "") {
        props.onExit();
        exit();
        return;
      }
      if (key.ctrl && ch === "l") {
        setLines([]);
        setStreaming("");
        return;
      }
      if (key.upArrow) {
        if (!history.length) return;
        const idx =
          histIdx.current === null ? history.length - 1 : Math.max(0, histIdx.current - 1);
        histIdx.current = idx;
        setInputBoth(history[idx] ?? "");
        return;
      }
      if (key.downArrow) {
        if (histIdx.current === null) return;
        const idx = histIdx.current + 1;
        if (idx >= history.length) {
          histIdx.current = null;
          setInputBoth("");
        } else {
          histIdx.current = idx;
          setInputBoth(history[idx] ?? "");
        }
        return;
      }
      if (key.backspace || key.delete) {
        setInputBoth(inputRef.current.slice(0, -1));
        return;
      }
      if (ch && !key.ctrl && !key.meta) setInputBoth(inputRef.current + ch);
    },
    { isActive: isRawModeSupported === true },
  );

  return (
    <Box flexDirection="column">
      <Static items={lines}>
        {(line, i) => (
          <Text key={i} color={line.color} dimColor={line.dim} bold={line.bold}>
            {line.text}
          </Text>
        )}
      </Static>
      {streaming ? <Text>{streaming}</Text> : null}
      {busy ? <Text dimColor>⠋ …</Text> : null}
      <Box>
        <Text>hx› </Text>
        <Text>{input}</Text>
      </Box>
    </Box>
  );
}

export const mountApp: MountApp = async (orch: Orchestrator, seed: string | undefined) => {
  const fullscreen = process.stdout.isTTY === true;
  if (fullscreen) process.stdout.write("\u001B[?1049h\u001B[2J\u001B[H");
  // Morte anormal (sinal, exceção não tratada) não deixa o terminal em SGR/alt-screen (#8).
  const uninstallRestore = fullscreen
    ? installTerminalRestore((s) => process.stdout.write(s), process)
    : () => {};
  try {
    const { waitUntilExit } = render(
      <ControlCenter cfg={orch.cfg} orch={orch} seed={seed} onExit={() => {}} />,
      { exitOnCtrlC: false },
    );
    await waitUntilExit();
    return 0;
  } finally {
    uninstallRestore();
    if (fullscreen) process.stdout.write("\u001B[?1049l");
  }
};
