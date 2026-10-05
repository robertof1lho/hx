// TUI dos runs (Ink): projetos → runs → linha do tempo. Dados direto do disco.
import { useRef, useState } from "react";
import { Box, Text, useApp, useInput, useStdin, useStdout } from "ink";
import type { RunSummary } from "../sources/runs.ts";
import type { TimelineEvent } from "../sources/timeline.ts";
import {
  formatDateTime,
  formatDuration,
  formatTime,
  formatTokens,
  formatUsd,
  isAlertEvent,
  outcomeClass,
  outcomeLabel,
} from "../../public/format.js";
import { loadRunTimeline, loadTuiData, truncate, windowStart, type TuiData } from "./data.ts";

type Screen = "projects" | "runs" | "timeline";

interface State {
  data: TuiData;
  screen: Screen;
  projectIdx: number;
  runIdx: number;
  eventIdx: number;
  timeline: TimelineEvent[];
}

type Action = "up" | "down" | "enter" | "back" | "reload";

const DEFAULT_WIDTH = 80;
const DEFAULT_HEIGHT = 24;

export const SETUP_MESSAGE = [
  "Nenhum projeto configurado.",
  "Crie um observatorio.toml com os projetos a observar, por exemplo:",
  "",
  "  [[projects]]",
  '  name = "meu-projeto"',
  '  root = "/caminho/do/projeto"',
  "",
  "Depois rode: bun src/cli.ts tui observatorio.toml",
];

const HELP: Record<Screen, string> = {
  projects: "↑/↓ ou k/j mover · Enter abrir · r recarregar · q sair",
  runs: "↑/↓ ou k/j mover · Enter abrir · Esc voltar · r recarregar · q sair",
  timeline: "↑/↓ ou k/j mover · Esc voltar · r recarregar · q sair",
};

const OUTCOME_COLOR = {
  completed: "green",
  failed: "red",
  running: "yellow",
  empty: "gray",
  unknown: "white",
} as const;

function clamp(n: number, total: number): number {
  return Math.max(0, Math.min(n, Math.max(0, total - 1)));
}

function labelOf(outcome: string): string {
  const label = outcomeLabel(outcome);
  return outcomeClass(outcome) === "unknown" ? label : label.toLowerCase();
}

function currentRuns(s: State): RunSummary[] {
  return s.data.projects[s.projectIdx]?.runs ?? [];
}

function currentRun(s: State): RunSummary | undefined {
  return currentRuns(s)[s.runIdx];
}

function loadTimelineFor(s: State): TimelineEvent[] {
  const project = s.data.projects[s.projectIdx];
  const run = currentRun(s);
  return project && run ? loadRunTimeline(project.root, run.runId) : [];
}

function listLength(s: State): number {
  if (s.screen === "projects") return s.data.projects.length;
  if (s.screen === "runs") return currentRuns(s).length;
  return s.timeline.length;
}

function selectedIndex(s: State): number {
  return s.screen === "projects" ? s.projectIdx : s.screen === "runs" ? s.runIdx : s.eventIdx;
}

function withSelected(s: State, idx: number): State {
  const i = clamp(idx, listLength(s));
  if (s.screen === "projects") return { ...s, projectIdx: i };
  if (s.screen === "runs") return { ...s, runIdx: i };
  return { ...s, eventIdx: i };
}

// Transição pura de estado; a única E/S é recarregar o disco em `reload`/`enter`.
function step(s: State, action: Action, configPath: string): State {
  switch (action) {
    case "up":
      return withSelected(s, selectedIndex(s) - 1);
    case "down":
      return withSelected(s, selectedIndex(s) + 1);
    case "enter":
      if (s.screen === "projects" && s.data.projects.length > 0) return { ...s, screen: "runs", runIdx: 0 };
      if (s.screen === "runs" && currentRun(s)) {
        const next: State = { ...s, screen: "timeline", eventIdx: 0 };
        return { ...next, timeline: loadTimelineFor(next) };
      }
      return s;
    case "back":
      if (s.screen === "timeline") return { ...s, screen: "runs", timeline: [] };
      if (s.screen === "runs") return { ...s, screen: "projects" };
      return s;
    case "reload": {
      const data = loadTuiData(configPath);
      const projectIdx = clamp(s.projectIdx, data.projects.length);
      const reloaded: State = { ...s, data, projectIdx };
      const runIdx = clamp(s.runIdx, currentRuns(reloaded).length);
      const withRun: State = { ...reloaded, runIdx };
      if (s.screen === "timeline") {
        const timeline = loadTimelineFor(withRun);
        return { ...withRun, timeline, eventIdx: clamp(s.eventIdx, timeline.length) };
      }
      return withRun;
    }
  }
}

// Marcador da linha selecionada: "▸" (U+25B8) + espaço = 2 colunas, a largura do recuo das
// outras linhas. Não usar "▶" (U+25B6): é de largura ambígua — o Ink (string-width) conta 2 e
// o terminal desenha 1, então a linha selecionada desalinharia no terminal real.
export const MARKER = "▸";
const marker = (selected: boolean): string => (selected ? `${MARKER} ` : "  ");

function Row({ selected, children }: { selected: boolean; children: React.ReactNode }) {
  return (
    <Box>
      <Text color="cyan" bold={selected}>{marker(selected)}</Text>
      <Text bold={selected} inverse={selected} wrap="truncate">{children}</Text>
    </Box>
  );
}

function ProjectsList({ s, size }: { s: State; size: number }) {
  const start = windowStart(s.projectIdx, s.data.projects.length, size);
  return (
    <>
      {s.data.projects.slice(start, start + size).map((p, i) => (
        <Row key={p.name + String(start + i)} selected={start + i === s.projectIdx}>
          {`${p.name}  (${p.runs.length} ${p.runs.length === 1 ? "run" : "runs"})`}
        </Row>
      ))}
    </>
  );
}

function RunsList({ s, size, width }: { s: State; size: number; width: number }) {
  const runs = currentRuns(s);
  if (runs.length === 0) return <Text dimColor>Nenhum run neste projeto.</Text>;
  const start = windowStart(s.runIdx, runs.length, size);
  return (
    <>
      {runs.slice(start, start + size).map((r, i) => {
        const fixed = `${formatDateTime(r.startedAt)}  `;
        const label = labelOf(r.outcome).padEnd(12);
        const metrics = `  ${formatUsd(r.usdEquivalent)}  ${formatTokens(r.tokens)} tok  ${formatDuration(r.elapsedS)}  `;
        const room = width - 2 - fixed.length - label.length - metrics.length;
        const color = OUTCOME_COLOR[outcomeClass(r.outcome)];
        const selected = start + i === s.runIdx;
        return (
          <Box key={r.runId}>
            <Text color="cyan" bold={selected}>{marker(selected)}</Text>
            <Text inverse={selected}>{fixed}</Text>
            <Text color={color} bold inverse={selected}>{label}</Text>
            <Text inverse={selected} wrap="truncate">{metrics + truncate(r.task, room)}</Text>
          </Box>
        );
      })}
    </>
  );
}

function TimelineList({ s, size, width }: { s: State; size: number; width: number }) {
  if (s.timeline.length === 0) return <Text dimColor>Nenhum evento neste run.</Text>;
  const start = windowStart(s.eventIdx, s.timeline.length, size);
  return (
    <>
      {s.timeline.slice(start, start + size).map((e, i) => {
        const alert = isAlertEvent(e);
        const selected = start + i === s.eventIdx;
        const kind = e.kind.padEnd(12);
        const prefix = `${alert ? "!" : " "} ${formatTime(e.ts)}  `;
        const room = width - 2 - prefix.length - kind.length - 2;
        return (
          <Box key={`${e.seq}-${start + i}`}>
            <Text color="cyan" bold={selected}>{marker(selected)}</Text>
            <Text color={alert ? "red" : undefined} bold={alert} inverse={selected} wrap="truncate">
              {`${prefix}${kind}  ${truncate(e.detail, room)}`}
            </Text>
          </Box>
        );
      })}
    </>
  );
}

export interface AppProps {
  configPath: string;
  // Dimensões do terminal; por omissão vêm do stdout do Ink.
  width?: number;
  height?: number;
}

export function App({ configPath, width, height }: AppProps) {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const { isRawModeSupported } = useStdin();
  const cols = width ?? stdout.columns ?? DEFAULT_WIDTH;
  const rows = height ?? stdout.rows ?? DEFAULT_HEIGHT;

  const initial = useRef<State | null>(null);
  if (initial.current === null) {
    initial.current = { data: loadTuiData(configPath), screen: "projects", projectIdx: 0, runIdx: 0, eventIdx: 0, timeline: [] };
  }
  // O espelho em ref evita estado velho quando várias teclas chegam antes do próximo quadro.
  const ref = useRef<State>(initial.current);
  const [state, setState] = useState<State>(initial.current);
  const dispatch = (action: Action): void => {
    ref.current = step(ref.current, action, configPath);
    setState(ref.current);
  };

  useInput(
    (input, key) => {
      if (input === "q") exit();
      else if (key.upArrow || input === "k") dispatch("up");
      else if (key.downArrow || input === "j") dispatch("down");
      else if (key.return) dispatch("enter");
      else if (key.escape || key.backspace || key.delete) dispatch("back");
      else if (input === "r") dispatch("reload");
    },
    // Sem TTY (pipe) `isTTY` é undefined: sem modo cru o Ink lançaria erro.
    { isActive: isRawModeSupported === true },
  );

  const helpLine = <Text dimColor wrap="truncate">{HELP[state.screen]}</Text>;

  if (state.data.projects.length === 0) {
    return (
      <Box flexDirection="column">
        <Text bold>Observatório</Text>
        {state.data.warnings.map((w) => (
          <Text key={w} color="yellow">⚠ {w}</Text>
        ))}
        {SETUP_MESSAGE.map((line, i) => (
          <Text key={i}>{line === "" ? " " : line}</Text>
        ))}
        <Text dimColor>r recarregar · q sair</Text>
      </Box>
    );
  }

  const project = state.data.projects[state.projectIdx];
  const run = currentRun(state);
  const warnings = state.screen === "timeline" && run ? run.warnings : [];
  const title =
    state.screen === "projects"
      ? "Observatório — projetos"
      : state.screen === "runs"
        ? `Observatório — ${project?.name ?? ""} — runs`
        : `Observatório — ${project?.name ?? ""} — ${run?.runId ?? ""}`;
  const size = Math.max(1, rows - 2 - warnings.length);

  return (
    <Box flexDirection="column">
      <Text bold color="cyan" wrap="truncate">{title}</Text>
      {warnings.map((w) => (
        <Text key={w} color="yellow" wrap="truncate">⚠ {w}</Text>
      ))}
      {state.screen === "projects" && <ProjectsList s={state} size={size} />}
      {state.screen === "runs" && <RunsList s={state} size={size} width={cols} />}
      {state.screen === "timeline" && <TimelineList s={state} size={size} width={cols} />}
      {helpLine}
    </Box>
  );
}
