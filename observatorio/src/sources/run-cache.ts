// Cache de resumos e linhas do tempo de runs, por pasta de run. A TUI consulta a lista e o detalhe a
// cada ~2 s; sem cache cada consulta relia e reparseava (síncrono) o events.jsonl inteiro de todos os
// runs (centenas de MB num projeto grande) e o laço de eventos do Bun não esvaziava a fila.
// Regras: arquivo com o mesmo tamanho e mtime não é relido; o que cresceu é lido só a partir do
// último offset (run em andamento); encolheu ou foi reescrito → relê do começo. Os arquivos pequenos
// (report.json, pause.json, cc-session.json) são relidos só quando o carimbo (tamanho:mtime) muda.
import { fsReader, type FileReader } from "../aggregates/reader.ts";
import { ccSessionIdFromText } from "./cc-sessions.ts";
import { applyCriteriaLine, type CriteriaState, finishCriteria, freshCriteriaState, type RunCriteria } from "./criteria.ts";
import { freshCursor, tailJsonl, type TailCursor } from "./jsonl-tail.ts";
import {
  applyRunLine,
  cloneEventsState,
  freshEventsState,
  parseReport,
  pausedFromText,
  summarizeRun,
  type ReportJson,
  type RunEventsState,
  type RunSummary,
} from "./runs.ts";
import { statePhaseFromText } from "./stage.ts";
import { applyStepLine, finishSteps, freshStepsState, type RunStep, type StepsState } from "./steps.ts";
import { sortTimeline, timelineEventOf, type TimelineEvent } from "./timeline.ts";

/** Linhas do tempo guardadas ao mesmo tempo (o detalhe aberto e os últimos vistos). */
export const TIMELINE_MAX = 8;

export interface RunCache {
  /** Mesmo resultado de `readRun(runDir)`. */
  summary(runDir: string): RunSummary;
  /** Mesmo resultado de `readTimeline(runDir)`. */
  timeline(runDir: string): TimelineEvent[];
  /** Mesmo resultado de `readSteps(runDir, opts)`; anda junto com o cursor da linha do tempo. */
  steps(runDir: string, opts: { running: boolean; currentPhase?: string | null }): RunStep[];
  /** Mesmo resultado de `readCriteria(runDir)`; anda junto com o cursor da linha do tempo. */
  criteria(runDir: string): RunCriteria | null;
}

export interface RunCacheOpts {
  timelineMax?: number;
}

interface Small<T> {
  stamp: string | null;
  value: T;
}

interface SummaryEntry {
  cursor: TailCursor;
  events: RunEventsState;
  report: Small<{ report: ReportJson | null; warnings: string[] }>;
  pause: Small<boolean>;
  cc: Small<string | null>;
  /** `.phase` do state.json, para a etapa atual; só é lido enquanto o run não tem fim gravado. */
  state: Small<string | null>;
  /** Carimbo de tudo o que entrou em `summary`. */
  key: string;
  summary: RunSummary | null;
}

interface TimelineEntry {
  cursor: TailCursor;
  items: { event: TimelineEvent; lineNo: number }[];
  /** As etapas (aba "etapas" da TUI), das mesmas linhas completas. */
  steps: StepsState;
  /** Os critérios da revisão (aba "critérios" da TUI), das mesmas linhas completas. */
  criteria: CriteriaState;
}

const join2 = (dir: string, name: string): string => `${dir.replace(/\/+$/, "")}/${name}`;

export function createRunCache(reader: FileReader = fsReader, opts: RunCacheOpts = {}): RunCache {
  const max = Math.max(1, opts.timelineMax ?? TIMELINE_MAX);
  const summaries = new Map<string, SummaryEntry>();
  // Map em ordem de uso: o primeiro é o menos recente (LRU).
  const timelines = new Map<string, TimelineEntry>();

  const stampOf = (path: string): string | null => {
    const st = reader.stat(path);
    return st === null ? null : `${st.size}:${st.mtimeMs}`;
  };

  /** Relê um arquivo pequeno só quando o carimbo muda; ausente → `missing`. */
  function small<T>(slot: Small<T>, path: string, parse: (text: string) => T, missing: T): Small<T> {
    const stamp = stampOf(path);
    if (stamp === slot.stamp) return slot;
    return { stamp, value: stamp === null ? missing : parse(reader.readFrom(path, 0)) };
  }

  function summary(runDir: string): RunSummary {
    let e = summaries.get(runDir);
    if (e === undefined) {
      e = {
        cursor: freshCursor(),
        events: freshEventsState(),
        report: { stamp: null, value: { report: null, warnings: [] } },
        pause: { stamp: null, value: false },
        cc: { stamp: null, value: null },
        state: { stamp: null, value: null },
        key: "",
        summary: null,
      };
      summaries.set(runDir, e);
    }
    const step = tailJsonl(join2(runDir, "events.jsonl"), e.cursor, reader);
    if (step.reset) e.events = freshEventsState();
    for (const l of step.lines) applyRunLine(e.events, l.text, l.lineNo);
    e.report = small(
      e.report,
      join2(runDir, "report.json"),
      (text) => {
        const warnings: string[] = [];
        return { report: parseReport(text, warnings), warnings };
      },
      { report: null, warnings: [] },
    );
    e.pause = small(e.pause, join2(runDir, "pause.json"), (t) => pausedFromText(t), false);
    e.cc = small(e.cc, join2(runDir, "cc-session.json"), ccSessionIdFromText, null);
    // state.json é reescrito a cada fase e pode ser grande: run terminado não precisa dele.
    if (e.events.runEnd === undefined && e.report.stamp === null) {
      e.state = small(e.state, join2(runDir, "state.json"), statePhaseFromText, null);
    }
    if (step.missing && e.report.stamp === null) {
      // Pasta sem nada (ou apagada): não guarda estado para ela.
      summaries.delete(runDir);
    }

    const key = `${e.cursor.size}:${e.cursor.mtimeMs}|${e.report.stamp}|${e.pause.stamp}|${e.cc.stamp}|${e.state.stamp}`;
    if (e.summary !== null && key === e.key) return e.summary;
    // Linha final sem `\n`: avaliada numa cópia, sem consumir (pode estar sendo escrita).
    let events = e.events;
    if (e.cursor.tail.trim() !== "") {
      events = cloneEventsState(e.events);
      applyRunLine(events, e.cursor.tail, e.cursor.lines + 1);
    }
    e.summary = summarizeRun(runDir, {
      events,
      hasEvents: !step.missing,
      hasReport: e.report.stamp !== null,
      report: e.report.value.report,
      reportWarnings: e.report.value.warnings,
      paused: e.pause.value,
      ccSessionId: e.cc.value,
      statePhase: e.report.stamp === null ? e.state.value : null,
    });
    e.key = key;
    return e.summary;
  }

  function timeline(runDir: string): TimelineEvent[] {
    let e = timelines.get(runDir);
    if (e === undefined) {
      e = { cursor: freshCursor(), items: [], steps: freshStepsState(), criteria: freshCriteriaState() };
    } else {
      timelines.delete(runDir);
    }
    timelines.set(runDir, e);
    while (timelines.size > max) {
      const oldest = timelines.keys().next().value;
      if (oldest === undefined) break;
      timelines.delete(oldest);
    }
    const step = tailJsonl(join2(runDir, "events.jsonl"), e.cursor, reader);
    if (step.missing) {
      timelines.delete(runDir);
      return [];
    }
    if (step.reset) {
      e.items = [];
      e.steps = freshStepsState();
      e.criteria = freshCriteriaState();
    }
    for (const l of step.lines) {
      applyStepLine(e.steps, l.text);
      applyCriteriaLine(e.criteria, l.text);
      const event = timelineEventOf(l.text, l.lineNo);
      if (event !== null) e.items.push({ event, lineNo: l.lineNo });
    }
    const items = [...e.items];
    const last = e.cursor.tail.trim() !== "" ? timelineEventOf(e.cursor.tail, e.cursor.lines + 1) : null;
    if (last !== null) items.push({ event: last, lineNo: e.cursor.lines + 1 });
    return sortTimeline(items);
  }

  function steps(runDir: string, opts: { running: boolean; currentPhase?: string | null }): RunStep[] {
    timeline(runDir);
    const e = timelines.get(runDir);
    return e === undefined ? [] : finishSteps(e.steps, opts);
  }

  function criteria(runDir: string): RunCriteria | null {
    timeline(runDir);
    const e = timelines.get(runDir);
    return e === undefined ? null : finishCriteria(e.criteria);
  }

  return { summary, timeline, steps, criteria };
}
