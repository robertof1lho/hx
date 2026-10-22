import { existsSync } from "node:fs";
import { join } from "node:path";
import { Box, Text, useApp, useInput, useStdin, useStdout } from "ink";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";
import type { Config } from "../config/index.ts";
import type { Orchestrator } from "../orchestrator/machine.ts";
import {
  type AgentSession,
  type Channel,
  type SendResult,
  runtimeFailureMessage,
} from "../orchestrator/session.ts";
import {
  type AgentSnapshot,
  type ContextMetricsSnapshot,
  type MetricsOverview,
  type SessionRecord,
  type SessionStatus,
  providersFor,
} from "./providers.ts";
import { type RenderLine, eventToLine } from "./render.ts";
import { settleInFlight } from "./terminal.ts";
import {
  Divider,
  FooterHints,
  Panel,
  ProgressBar,
  Sparkline,
  StatusBadge,
  formatNumber,
  relativeTime,
  truncate,
} from "./widgets.tsx";

type Screen = "sessions" | "session" | "metrics";
type Mode = "auto" | "assisted" | "manual";
const WORKING_FRAMES = ["✻", "✽", "✶", "✳"] as const;

interface LiveSession {
  record: SessionRecord;
  session: AgentSession;
  channel: Channel;
  lines: RenderLine[];
  stream: string;
  agents: AgentSnapshot[];
  /** Solta a assinatura do Channel e o forwarder do EventLog desta sessão. */
  dispose: () => void;
}

function packageVersion(): string {
  try {
    return (require("../../package.json") as { version?: string }).version ?? "0.1.0";
  } catch {
    return "0.1.0";
  }
}
async function gitBranch(root: string): Promise<string | null> {
  try {
    if (!existsSync(join(root, ".git"))) return null;
    const p = Bun.spawn(["git", "branch", "--show-current"], {
      cwd: root,
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const [exitCode, output] = await Promise.all([
      p.exited,
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
    ]);
    return exitCode === 0 ? output.trim() || null : null;
  } catch {
    return null;
  }
}
function sessionStatus(result: SendResult): SessionStatus {
  return result.outcome === "settled"
    ? "awaiting-input"
    : result.outcome === "interrupted"
      ? "paused"
      : "failed";
}

function modelCommand(text: string): {
  model: string | null;
  hasArgument: boolean;
  isCommand: boolean;
} {
  const match = text.trim().match(/^\/model(?:\s+(.+))?$/i);
  return {
    model: match?.[1]?.trim() || null,
    hasArgument: Boolean(match?.[1]?.trim()),
    isCommand: Boolean(match),
  };
}
function Header({
  cfg,
  rows,
  width,
}: { cfg: Config; rows: SessionRecord[]; width: number }): ReactElement {
  const summary: Record<string, number> = {};
  for (const row of rows) summary[row.status] = (summary[row.status] ?? 0) + 1;
  return (
    <Box flexDirection="column" marginBottom={1}>
      <Text bold color="cyan">
        meu-harness v{packageVersion()}
      </Text>
      <Text>
        {truncate(`${cfg.models.main || "modelo não configurado"} · ${cfg.projectRoot}`, width)}
      </Text>
      <Text dimColor>
        {summary["awaiting-input"] ?? 0} aguardando input · {summary.working ?? 0} executando ·{" "}
        {summary.completed ?? 0} concluídas
      </Text>
    </Box>
  );
}
function SessionRow({
  row,
  selected,
  width,
  confirm,
}: { row: SessionRecord; selected: boolean; width: number; confirm: boolean }): ReactElement {
  const nameWidth = width < 90 ? 18 : 24;
  const detailWidth = Math.max(12, width - nameWidth - 30);
  return (
    <Box>
      <Text color={selected ? "cyan" : undefined} bold={selected}>
        {selected ? "› " : "  "}
      </Text>
      <StatusBadge status={row.status} />
      <Text>
        {" "}
        {truncate(row.name, nameWidth).padEnd(nameWidth)}{" "}
        {confirm ? (
          <Text color="red">ctrl+x again</Text>
        ) : (
          truncate(row.description.replace(/\s+/g, " "), detailWidth)
        )}{" "}
        {row.agentCount ? `← ${row.agentCount} ` : ""}
        {relativeTime(row.updatedAt)}
      </Text>
    </Box>
  );
}
function CommandInput({ value, focused }: { value: string; focused: boolean }): ReactElement {
  return (
    <Text color={focused ? "cyan" : undefined}>
      {focused ? "❯ " : "  "}
      {value || "descreva uma tarefa para uma nova sessão"}
    </Text>
  );
}
function Dashboard({
  cfg,
  rows,
  selected,
  input,
  focus,
  width,
  height,
  confirm,
  commandNotice,
}: {
  cfg: Config;
  rows: SessionRecord[];
  selected: number;
  input: string;
  focus: "list" | "input" | "metrics";
  width: number;
  height: number;
  confirm: string | null;
  commandNotice: string | null;
}): ReactElement {
  const groups: { title: string; statuses: SessionStatus[] }[] = [
    { title: "Aguardando input", statuses: ["awaiting-input"] },
    { title: "Executando", statuses: ["working"] },
    { title: "Concluídas", statuses: ["completed", "failed", "paused"] },
  ];
  const listCapacity = Math.max(1, height - 13);
  const windowStart = Math.max(
    0,
    Math.min(selected - Math.floor(listCapacity / 2), rows.length - listCapacity),
  );
  const visibleRows = rows.slice(windowStart, windowStart + listCapacity);
  const hiddenCount = Math.max(0, rows.length - visibleRows.length);
  return (
    <Box flexDirection="column" height={height}>
      <Header cfg={cfg} rows={rows} width={width} />
      <Box flexDirection="column" flexGrow={1}>
        {groups.map((group) => {
          const items = visibleRows.filter((row) => group.statuses.includes(row.status));
          if (!items.length) return null;
          return (
            <Box key={group.title} flexDirection="column">
              <Text bold>{group.title}</Text>
              {items.map((row) => {
                const original = rows.indexOf(row);
                return (
                  <SessionRow
                    key={row.id}
                    row={row}
                    selected={focus === "list" && original === selected}
                    width={width}
                    confirm={confirm === row.id}
                  />
                );
              })}
            </Box>
          );
        })}
        {hiddenCount > 0 ? (
          <Text dimColor>
            {windowStart > 0 ? "↑ " : ""}
            {hiddenCount} sessões fora da janela
            {windowStart + visibleRows.length < rows.length ? " ↓" : ""}
          </Text>
        ) : null}
      </Box>
      <Box flexDirection="column" flexShrink={0}>
        {commandNotice ? <Text color="cyan">{commandNotice}</Text> : null}
        <Divider width={width} />
        <Box>
          <CommandInput value={input} focused={focus === "input"} />
        </Box>
        <Divider width={width} />
        <Box>
          <Text color={focus === "metrics" ? "cyan" : undefined} bold={focus === "metrics"}>
            {focus === "metrics" ? "❯ " : "  "}[dashboard-metrics]
          </Text>
          {width >= 80 ? (
            <Text dimColor> · Enter abre · ↑↓ navegar · Ctrl+X excluir · ? ajuda</Text>
          ) : null}
        </Box>
      </Box>
    </Box>
  );
}
function HelpOverlay(): ReactElement {
  return (
    <Panel title="Atalhos de teclado">
      <Text>↑ ↓ navegar entre sessões e controles</Text>
      <Text>Enter abrir / confirmar</Text>
      <Text>Esc voltar</Text>
      <Text>Shift+Tab alternar modo de execução</Text>
      <Text>PgUp/PgDn rolar histórico da sessão</Text>
      <Text>Ctrl+X ×2 excluir sessão</Text>
      <Text>? ajuda</Text>
      <Text>Ctrl+C sair</Text>
    </Panel>
  );
}
function wrapText(value: string, width: number): string[] {
  const wrapped: string[] = [];
  for (const paragraph of value.replaceAll("\r", "").split("\n")) {
    if (!paragraph) {
      wrapped.push("");
      continue;
    }
    let remaining = paragraph;
    while (remaining.length > width) {
      const candidate = remaining.lastIndexOf(" ", width);
      const splitAt = candidate > 0 ? candidate : width;
      wrapped.push(remaining.slice(0, splitAt));
      remaining = remaining.slice(splitAt + (candidate > 0 ? 1 : 0));
    }
    wrapped.push(remaining);
  }
  return wrapped;
}
function WorkingIndicator(): ReactElement {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    const timer = setInterval(
      () => setFrame((current) => (current + 1) % WORKING_FRAMES.length),
      120,
    );
    return () => clearInterval(timer);
  }, []);
  return <Text color="yellow">{WORKING_FRAMES[frame]} Working…</Text>;
}
function SlashCommandMenu({ input, model }: { input: string; model: string }): ReactElement | null {
  if (!input.startsWith("/")) return null;
  const query = input.toLowerCase();
  if (!"/model".startsWith(query) && query !== "/") return null;
  return (
    <Box flexDirection="column" borderStyle="single" borderColor="gray" paddingX={1}>
      <Text color="cyan" bold>
        /model
      </Text>
      <Text dimColor> command · define o modelo desta sessão</Text>
      <Text dimColor> modelo desta sessão: {model}</Text>
    </Box>
  );
}
function SessionView({
  row,
  live,
  mode,
  input,
  branch,
  width,
  height,
  timelineOffset,
}: {
  row: SessionRecord;
  live: LiveSession | null;
  mode: Mode;
  input: string;
  branch: string | null;
  width: number;
  height: number;
  timelineOffset: number;
}): ReactElement {
  const events = live ? live.record.events : row.events;
  const lines = live
    ? live.lines
    : events.map(eventToLine).filter((x): x is RenderLine => x !== null);
  const spend = live ? live.record.spend : row.spend;
  const contextCap = 200_000;
  const used = spend.inputTokens;
  const agents = live?.agents ?? [];
  const timelineLimit = Math.max(3, height - 12 - Math.max(1, agents.length));
  const visualLines = lines.flatMap((line, lineIndex) =>
    wrapText(line.text, Math.max(12, width - 1)).map((text, fragmentIndex) => ({
      ...line,
      text,
      key: `${lineIndex}:${fragmentIndex}`,
    })),
  );
  const working = live?.record.status === "working";
  const maxOffset = Math.max(0, visualLines.length - timelineLimit);
  const offset = Math.min(timelineOffset, maxOffset);
  const contentLimit = Math.max(1, timelineLimit - (maxOffset > 0 ? 1 : 0) - (working ? 1 : 0));
  const end = Math.max(0, visualLines.length - offset);
  const visibleLines = visualLines.slice(Math.max(0, end - contentLimit), end);
  return (
    <Box flexDirection="column" height={height}>
      <Text bold color="cyan">
        ──────────────── meu-harness ────────────────
      </Text>
      <Text>
        sessão: {row.name} · branch: {branch ?? "—"}
      </Text>
      <Text dimColor>worktree: {truncate(row.runDir, Math.max(12, width - 10))}</Text>
      <Divider width={width} />
      <Text>
        {"model: "}
        {live?.agents[0]?.model ?? "não registrado"} · contexto
      </Text>
      <Text>
        <ProgressBar value={contextCap ? used / contextCap : 0} />{" "}
        {formatNumber(Math.max(0, contextCap - used))}/{formatNumber(contextCap)} restantes
      </Text>
      <Text dimColor>5h / 7d: indisponível no provider local (não estimado)</Text>
      <Divider title="Timeline" width={width} />
      <Box flexDirection="column" flexGrow={1}>
        {visibleLines.map((line) => (
          <Text key={line.key} color={line.color} dimColor={line.dim} bold={line.bold}>
            {line.text || " "}
          </Text>
        ))}
        {working ? <WorkingIndicator /> : null}
        {maxOffset > 0 ? (
          <Text dimColor>
            histórico {Math.max(1, end - contentLimit + 1)}–{end}/{visualLines.length} · PgUp/PgDn
          </Text>
        ) : null}
      </Box>
      <Divider title="Agentes" width={width} />
      {agents.length ? (
        agents.map((agent) => (
          <Text key={agent.id} color={agent.status === "working" ? "cyan" : undefined}>
            ∙ {agent.name.padEnd(14)} {agent.status} · {truncate(agent.currentTask, 48)}
          </Text>
        ))
      ) : (
        <Text dimColor>sem agentes ativos nesta sessão arquivada</Text>
      )}
      <Divider width={width} />
      <SlashCommandMenu
        input={input}
        model={live?.session.model ?? live?.agents[0]?.model ?? "padrão"}
      />
      <Text color="cyan">❯ {input || "envie uma instrução para esta sessão"}</Text>
      <FooterHints
        text={
          width < 100
            ? `${mode === "auto" ? "⏵⏵" : mode === "assisted" ? "⏸" : "●"} ${mode} · PgUp/PgDn · Esc volta · ? ajuda`
            : `${mode === "auto" ? "⏵⏵" : mode === "assisted" ? "⏸" : "●"} modo ${mode} · PgUp/PgDn histórico · Shift+Tab alterna · Esc volta · ? ajuda`
        }
      />
    </Box>
  );
}
function MetricsDashboard({
  overview,
  limits,
  context,
  width,
  height,
}: {
  overview: MetricsOverview | null;
  limits: { window: "5h" | "7d"; usedPercentage: number; resetAt: Date }[];
  context: ContextMetricsSnapshot | null;
  width: number;
  height: number;
}): ReactElement {
  if (!overview) return <Text>Carregando métricas locais…</Text>;
  if (width < 100 || height < 32) {
    return (
      <Box flexDirection="column" height={height}>
        <Divider title="Metrics Dashboard" width={width} />
        <Text bold>VISÃO GERAL</Text>
        <Text>
          sessões {overview.totalSessions} · ativas {overview.sessions.working} · concluídas{" "}
          {overview.sessions.completed} · erros {overview.errors}
        </Text>
        <Text>
          tokens {formatNumber(overview.inputTokens + overview.outputTokens)} · entrada{" "}
          {formatNumber(overview.inputTokens)} · saída {formatNumber(overview.outputTokens)}
        </Text>
        <Text>
          requests {formatNumber(overview.requests)} · custo US$ {overview.costUsd.toFixed(4)}
        </Text>
        <Divider width={width} />
        <Text bold>MODELOS</Text>
        {overview.models.slice(0, 3).map((model) => (
          <Text key={model.model}>
            {truncate(model.model, 30).padEnd(31)} {model.requests} req ·{" "}
            {formatNumber(model.inputTokens + model.outputTokens)} tokens
          </Text>
        ))}
        {!overview.models.length ? <Text dimColor>sem chamadas registradas</Text> : null}
        <Divider width={width} />
        <Text bold>ATIVIDADE (12h)</Text>
        <Text>
          requests <Sparkline values={overview.requestsSeries} />
        </Text>
        <Text>
          input <Sparkline values={overview.inputSeries} />
        </Text>
        <Text>
          output <Sparkline values={overview.outputSeries} />
        </Text>
        <Divider width={width} />
        <Text bold>LIMITES E OBSERVABILIDADE</Text>
        <Text>
          {limits.length
            ? limits.map((l) => `${l.window}: ${Math.round(l.usedPercentage)}% usado`).join(" · ")
            : "5h / 7d indisponíveis"}
        </Text>
        <Text>eventos locais · {overview.requests} generations em .ai/runs/</Text>
        <Text>
          contexto{" "}
          {context
            ? `última ${formatNumber(context.lastEstimatedTokensBefore ?? 0)} → ${formatNumber(context.lastEstimatedTokensAfter ?? 0)} · pico ${formatNumber(context.peakEstimatedTokensBefore ?? 0)}`
            : "sem métricas do shim"}
        </Text>
        {context ? (
          <Text>
            memória {context.memoryHits}/{context.memoryQueries} · tokenizer real{" "}
            {context.exactTokenCounts ?? 0} · cache {context.cacheHits ?? 0} hit ·{" "}
            {formatNumber(context.cacheReadTokens ?? 0)} lidos /{" "}
            {formatNumber(context.cacheWriteTokens ?? 0)} escritos
          </Text>
        ) : null}
        {context ? (
          <Text>
            real entrada {formatNumber(context.lastActualInputTokens ?? 0)} · saída{" "}
            {formatNumber(context.lastOutputTokens ?? 0)}
          </Text>
        ) : null}
        <Box flexGrow={1} />
        <Divider width={width} />
        <FooterHints text="Esc volta · r atualiza · ? ajuda" />
      </Box>
    );
  }
  return (
    <Box flexDirection="column" height={height}>
      <Divider title="Metrics Dashboard" width={width} />
      <Box gap={1}>
        <Panel title="SESSÕES">
          <Text>
            {overview.totalSessions} totais · {overview.sessions.working} ativas
          </Text>
          <Text>
            {overview.sessions.completed} concluídas · {overview.errors} com erro
          </Text>
        </Panel>
        <Panel title="TOKENS">
          <Text>entrada {formatNumber(overview.inputTokens)}</Text>
          <Text>saída {formatNumber(overview.outputTokens)}</Text>
          <Text>requests {formatNumber(overview.requests)}</Text>
        </Panel>
      </Box>
      <Box marginTop={1}>
        <Panel title="MODEL USAGE">
          {overview.models.length ? (
            overview.models.map((m) => (
              <Text key={m.model}>
                {truncate(m.model, 28).padEnd(29)} {m.requests} req ·{" "}
                {formatNumber(m.inputTokens + m.outputTokens)} tokens
              </Text>
            ))
          ) : (
            <Text dimColor>ainda não há chamadas registradas</Text>
          )}
        </Panel>
      </Box>
      <Box marginTop={1}>
        <Panel title="REQUESTS (últimas 12h)">
          <Sparkline values={overview.requestsSeries} />
        </Panel>
        <Panel title="TOKENS">
          <Text>
            input <Sparkline values={overview.inputSeries} />
          </Text>
          <Text>
            output <Sparkline values={overview.outputSeries} />
          </Text>
        </Panel>
      </Box>
      <Box marginTop={1}>
        <Panel title="SESSION LIMITS">
          {limits.length ? (
            limits.map((l) => (
              <Text key={l.window}>
                {l.window}: {Math.round(l.usedPercentage)}% usado · reset{" "}
                {l.resetAt.toLocaleTimeString()}
              </Text>
            ))
          ) : (
            <Text dimColor>
              Monitore assinaturas pelo Omarchy; este painel mostra só dados locais.
            </Text>
          )}
        </Panel>
      </Box>
      <Box marginTop={1}>
        <Panel title="CONTEXT ENGINE">
          {context ? (
            <>
              <Text>
                última {formatNumber(context.lastEstimatedTokensBefore ?? 0)} →{" "}
                {formatNumber(context.lastEstimatedTokensAfter ?? 0)} · poupados{" "}
                {formatNumber(context.lastEstimatedTokensSaved ?? 0)} · pico{" "}
                {formatNumber(context.peakEstimatedTokensBefore ?? 0)}
              </Text>
              <Text>
                acumulado antes {formatNumber(context.estimatedTokensBefore)} · depois{" "}
                {formatNumber(context.estimatedTokensAfter)} · poupados{" "}
                {formatNumber(context.estimatedTokensSaved)}
              </Text>
              <Text>
                micro {context.microcompactions} · full {context.fullcompactions} · tools elididas{" "}
                {context.toolOutputsElided}
              </Text>
              <Text>
                memória {context.memoryHits}/{context.memoryQueries} hits · injetados{" "}
                {formatNumber(context.memoryTokensInjected)} tokens
              </Text>
              <Text>
                tokenizer real {context.exactTokenCounts ?? 0} · fallback{" "}
                {context.tokenCountFallbacks ?? 0} · cache hits {context.cacheHits ?? 0} · lidos{" "}
                {formatNumber(context.cacheReadTokens ?? 0)} · escritos{" "}
                {formatNumber(context.cacheWriteTokens ?? 0)} tokens
              </Text>
              <Text>
                tokens reais entrada {formatNumber(context.actualInputTokens ?? 0)} · saída{" "}
                {formatNumber(context.outputTokens ?? 0)}
              </Text>
            </>
          ) : (
            <Text dimColor>métricas de contexto do shim indisponíveis</Text>
          )}
        </Panel>
      </Box>
      <Box marginTop={1}>
        <Panel title="EVENTOS LOCAIS">
          <Text>
            {overview.requests} generations locais · custo estimado US${" "}
            {overview.costUsd.toFixed(4)}
          </Text>
          <Text dimColor>Contagem a partir de .ai/runs/ — sem integração Langfuse ainda.</Text>
        </Panel>
      </Box>
      <Box flexGrow={1} />
      <Divider width={width} />
      <FooterHints text="Esc volta · r atualiza · ? ajuda" />
    </Box>
  );
}

export function ControlCenter(props: {
  cfg: Config;
  orch: Orchestrator;
  onExit: () => void;
  seed?: string;
  /** Teto para esperar o turno em voo ao sair (débito #7). */
  exitTimeoutMs?: number;
}): ReactElement {
  const { exit } = useApp();
  const { isRawModeSupported, stdin } = useStdin();
  const { stdout } = useStdout();
  const [width, setWidth] = useState(() => Math.max(40, (stdout.columns || 80) - 1));
  const [height, setHeight] = useState(() => Math.max(12, (stdout.rows || 24) - 1));
  const services = useMemo(() => providersFor(props.cfg), [props.cfg]);
  const [screen, setScreen] = useState<Screen>("sessions");
  const [rows, setRows] = useState<SessionRecord[]>([]);
  const [selected, setSelected] = useState(0);
  const [input, setInput] = useState(props.seed ?? "");
  const inputRef = useRef(props.seed ?? "");
  const [focus, setFocus] = useState<"list" | "input" | "metrics">("input");
  const focusRef = useRef<"list" | "input" | "metrics">("input");
  const [help, setHelp] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<MetricsOverview | null>(null);
  const [limits, setLimits] = useState<
    { window: "5h" | "7d"; usedPercentage: number; resetAt: Date }[]
  >([]);
  const [contextMetrics, setContextMetrics] = useState<ContextMetricsSnapshot | null>(null);
  const [mode, setMode] = useState<Mode>("auto");
  const [live, setLive] = useState<LiveSession | null>(null);
  const liveRef = useRef<LiveSession | null>(live);
  useEffect(() => {
    liveRef.current = live;
  }, [live]);
  const [opened, setOpened] = useState<SessionRecord | null>(null);
  const [branch, setBranch] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [timelineOffset, setTimelineOffset] = useState(0);
  const [exitNotice, setExitNotice] = useState<string | null>(null);
  const [commandNotice, setCommandNotice] = useState<string | null>(null);
  const exitArmed = useRef(false);
  const exitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seeded = useRef(false);
  // Turno em voo: a saída aborta e espera ele assentar (com teto) antes de
  // desmontar, para nenhuma tool call aterrissar depois da UI sumir (#7).
  const inFlight = useRef<Promise<unknown> | null>(null);
  const leaving = useRef(false);
  const exitTimeoutMs = props.exitTimeoutMs ?? 5_000;
  const { onExit } = props;
  const track = useCallback((p: Promise<unknown>) => {
    inFlight.current = p;
    void p.finally(() => {
      if (inFlight.current === p) inFlight.current = null;
    });
  }, []);
  const leave = useCallback(async () => {
    if (leaving.current) return;
    leaving.current = true;
    if (inFlight.current) setExitNotice("Encerrando — aguardando o turno em andamento…");
    await settleInFlight(inFlight.current, liveRef.current?.session.cancel ?? null, exitTimeoutMs);
    // Solta a sessão viva (o unsubscribe do openSession fecha/flush a trace)
    // antes de desmontar; dispose é idempotente, o cleanup do unmount não repete.
    liveRef.current?.dispose();
    onExit();
    exit();
  }, [exit, exitTimeoutMs, onExit]);
  const refreshGeneration = useRef(0);
  const refresh = useCallback(async () => {
    const generation = ++refreshGeneration.current;
    setError(null);
    try {
      // Sessões e métricas locais formam o primeiro frame. Providers opcionais
      // (usagebar/shim) são carregados em paralelo e nunca seguram a TUI.
      const [next, overview] = await Promise.all([
        services.sessions.list(),
        services.metrics.getOverview(),
      ]);
      if (generation !== refreshGeneration.current) return;
      setRows(next);
      setMetrics(overview);
      setReady(true);
      void services.usage.getLimits().then((nextLimits) => {
        if (generation === refreshGeneration.current) setLimits(nextLimits);
      });
      void services.context.getOverview().then((nextContext) => {
        if (generation === refreshGeneration.current) setContextMetrics(nextContext);
      });
    } catch (e) {
      if (generation !== refreshGeneration.current) return;
      setError(e instanceof Error ? e.message : String(e));
      setReady(true);
    }
  }, [services]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (isRawModeSupported !== true) {
      const end = () => {
        void leave();
      };
      process.stdin.on("end", end);
      process.stdin.resume();
      return () => {
        process.stdin.off("end", end);
      };
    }
    return;
  }, [isRawModeSupported, leave]);
  useEffect(() => {
    const update = () => {
      setWidth(Math.max(40, (stdout.columns || 80) - 1));
      setHeight(Math.max(12, (stdout.rows || 24) - 1));
    };
    stdout.on("resize", update);
    return () => {
      stdout.off("resize", update);
    };
  }, [stdout]);
  const mouseEnabled = isRawModeSupported === true && stdout.isTTY === true;
  useEffect(() => {
    if (!mouseEnabled) return;
    // Ink não possui eventos de mouse. Ativamos o modo SGR do terminal só ao
    // ligar/desligar — o handler abaixo muda com o estado, este effect não (#8).
    stdout.write("\u001b[?1000h\u001b[?1006h");
    return () => {
      stdout.write("\u001b[?1000l\u001b[?1006l");
    };
  }, [mouseEnabled, stdout]);
  useEffect(() => {
    if (!mouseEnabled) return;
    // Tratamos cliques esquerdos para os controles principais da TUI.
    const onData = (chunk: Buffer | string) => {
      const value = String(chunk);
      const match = value.match(
        new RegExp(`${String.fromCharCode(27)}\\[<([0-9]+);([0-9]+);([0-9]+)([mM])`),
      );
      if (!match || match[1] !== "0" || match[4] !== "M") return;
      const y = Number(match[3]);
      if (screen === "sessions") {
        if (y >= height - 2) {
          focusRef.current = "metrics";
          setFocus("metrics");
        } else if (y >= 4 && y < height - 7 && rows.length) {
          setSelected(Math.min(rows.length - 1, Math.max(0, y - 4)));
          focusRef.current = "list";
          setFocus("list");
        }
      }
    };
    stdin.on("data", onData);
    return () => {
      stdin.off("data", onData);
    };
  }, [height, mouseEnabled, rows.length, screen, stdin]);
  useEffect(() => {
    let active = true;
    void gitBranch(props.cfg.projectRoot).then((value) => {
      if (active) setBranch(value);
    });
    return () => {
      active = false;
    };
  }, [props.cfg.projectRoot]);
  useEffect(() => {
    setSelected((current) => Math.min(Math.max(0, rows.length - 1), current));
  }, [rows.length]);
  const handleRejectedSend = useCallback(
    (target: LiveSession, error: unknown) => {
      const message = runtimeFailureMessage(error);
      target.record.status = "failed";
      target.stream = "";
      target.agents[0]!.status = "failed";
      setLive({
        ...target,
        lines: [...target.lines],
        record: { ...target.record },
        agents: [...target.agents],
      });
      props.orch.log.emit("interactive_session_state", {
        status: "failed",
        outcome: "failed",
      });
      props.orch.log.emit("interactive_session_error", { text: message });
    },
    [props.orch.log],
  );
  const start = useCallback(() => {
    const task = inputRef.current.trim();
    if (!task) return;
    // Solta canal/forwarder da sessão anterior antes de abrir a próxima, senão
    // o assinante antigo continua chamando setLive com um record obsoleto.
    liveRef.current?.dispose();
    const { session, channel, unsubscribe } = props.orch.openSession();
    // runId é o mesmo para toda sessão do processo — dá um id distinto por
    // start() para dois LiveSession não colidirem em `.id`/`.name`.
    const sessionId = `${props.orch.runId}-${Date.now().toString(36)}`;
    let channelUnsub: () => void = () => {};
    let disposed = false;
    const record: SessionRecord = {
      id: sessionId,
      name: sessionId,
      description: task,
      status: "working",
      startedAt: new Date(),
      updatedAt: new Date(),
      agentCount: 1,
      events: [],
      spend: { inputTokens: 0, outputTokens: 0, tokens: 0, llmCalls: 0, usd: 0 },
      runDir: props.orch.runDir,
    };
    const current: LiveSession = {
      record,
      session,
      channel,
      lines: [],
      stream: "",
      agents: [
        {
          id: "manager",
          name: "manager",
          status: "working",
          model: session.model ?? props.cfg.models.main ?? null,
          startedAt: new Date(),
          tokens: 0,
          currentTask: task,
        },
      ],
      dispose: () => {
        if (disposed) return;
        disposed = true;
        channelUnsub();
        unsubscribe();
      },
    };
    channelUnsub = channel.subscribe((item) => {
      if (item.kind === "event") {
        current.record.events.push(item.rec);
        current.record.updatedAt = new Date();
        if (item.rec.kind === "llm_call") {
          const inputTokens = Number(item.rec.inTokens) || 0;
          const outputTokens = Number(item.rec.outTokens) || 0;
          current.record.spend.inputTokens += inputTokens;
          current.record.spend.outputTokens += outputTokens;
          current.record.spend.tokens += inputTokens + outputTokens;
          current.record.spend.llmCalls += 1;
          current.record.spend.usd += Number(item.rec.usd) || 0;
          current.agents[0]!.tokens += inputTokens + outputTokens;
        }
        const line = eventToLine(item.rec);
        if (line) current.lines.push(line);
        setLive({
          ...current,
          lines: [...current.lines],
          record: { ...current.record },
          agents: [...current.agents],
        });
      } else if (item.kind === "chunk") {
        current.stream += item.text;
      } else {
        current.record.status = sessionStatus(item.res);
        current.agents[0]!.status =
          current.record.status === "awaiting-input"
            ? "waiting"
            : current.record.status === "failed"
              ? "failed"
              : current.record.status === "paused"
                ? "cancelled"
                : "completed";
        current.stream = "";
        setLive({
          ...current,
          lines: [...current.lines],
          record: { ...current.record },
          agents: [...current.agents],
        });
        props.orch.log.emit("interactive_session_state", {
          status: current.record.status,
          outcome: item.res.outcome,
        });
        props.orch.log.emit(
          item.res.outcome === "failed"
            ? "interactive_session_error"
            : "interactive_session_response",
          { text: item.res.text || item.res.outcome },
        );
      }
    });
    props.orch.log.emit("interactive_session_start", { task });
    setLive(current);
    setOpened(record);
    setTimelineOffset(0);
    inputRef.current = "";
    setInput("");
    setScreen("session");
    track(session.send(task).catch((error: unknown) => handleRejectedSend(current, error)));
  }, [props.orch, props.cfg.models.main, handleRejectedSend, track]);
  useEffect(() => {
    if (props.seed && !seeded.current) {
      seeded.current = true;
      start();
    }
  }, [props.seed, start]);
  useEffect(
    () => () => {
      liveRef.current?.dispose();
      if (exitTimer.current) clearTimeout(exitTimer.current);
    },
    [],
  );
  // A sessão viva é mesclada em tempo de render (não dentro de refresh), para
  // um evento streamado não disparar um novo scan de filesystem.
  const displayRows = live ? [live.record, ...rows.filter((r) => r.id !== live.record.id)] : rows;
  useInput(
    (ch, key) => {
      // Windows/ConPTY pode não emitir resize ao maximizar. Uma tecla força a
      // releitura sem polling contínuo e recupera imediatamente o viewport.
      setWidth(Math.max(40, (stdout.columns || 80) - 1));
      setHeight(Math.max(12, (stdout.rows || 24) - 1));
      if (key.ctrl && ch === "c") {
        if (exitArmed.current) {
          if (exitTimer.current) clearTimeout(exitTimer.current);
          void leave();
          return;
        }
        exitArmed.current = true;
        setExitNotice("Ctrl+C novamente para sair");
        exitTimer.current = setTimeout(() => {
          exitArmed.current = false;
          setExitNotice(null);
        }, 5_000);
        if (live?.record.status === "working") {
          live.session.cancel.abort();
          // D10: o abort descarta o steering já enfileirado (o `send` seguinte
          // também drena; aqui drenamos já para a tela refletir o descarte).
          const dropped = live.session.steering.drain();
          if (dropped.length) {
            live.lines.push({ text: `• steering descartado (${dropped.length})`, dim: true });
            setLive({ ...live, lines: [...live.lines] });
          }
        }
        return;
      }
      if (error !== null) {
        if (ch === "r") void refresh();
        return;
      }
      if (help) {
        if (key.escape || ch === "?") setHelp(false);
        return;
      }
      if (confirm) {
        if (key.ctrl && ch === "x") {
          void services.sessions.delete(confirm).then(refresh);
          setConfirm(null);
        }
        if (key.escape) setConfirm(null);
        return;
      }
      if (ch === "?") {
        setHelp(true);
        return;
      }
      if (key.escape) {
        if (screen !== "sessions") {
          setScreen("sessions");
          setOpened(null);
        }
        return;
      }
      if (key.shift && key.tab) {
        setMode((m) => (m === "auto" ? "assisted" : m === "assisted" ? "manual" : "auto"));
        return;
      }
      if (screen === "sessions") {
        const activeFocus = focusRef.current;
        const moveFocus = (next: "list" | "input" | "metrics") => {
          focusRef.current = next;
          setFocus(next);
        };
        if (ch === "r" && activeFocus !== "input") {
          void refresh();
          return;
        }
        if (key.upArrow) {
          if (activeFocus === "metrics") moveFocus("input");
          else if (activeFocus === "input" && displayRows.length > 0) {
            moveFocus("list");
            setSelected(displayRows.length - 1);
          } else if (activeFocus === "list") setSelected((n) => Math.max(0, n - 1));
        } else if (key.downArrow) {
          if (activeFocus === "input") moveFocus("metrics");
          else if (activeFocus === "list") {
            if (selected >= displayRows.length - 1) moveFocus("input");
            else setSelected((n) => n + 1);
          }
        } else if (key.tab) {
          moveFocus(
            activeFocus === "input" ? "metrics" : activeFocus === "metrics" ? "list" : "input",
          );
        } else if (key.return) {
          if (activeFocus === "metrics") {
            setScreen("metrics");
          } else if (activeFocus === "list" && displayRows[selected]) {
            setOpened(displayRows[selected]!);
            setTimelineOffset(0);
            setScreen("session");
          } else {
            const command = modelCommand(inputRef.current.trim());
            if (command.isCommand) {
              // `/model` é sempre escopo de sessão. No dashboard ainda não há
              // sessão viva — então não há o que configurar.
              const target = liveRef.current;
              if (!target) {
                setCommandNotice("/model só vale dentro de uma sessão — abra uma primeiro");
              } else if (command.model) {
                target.session.setModel(command.model);
                target.agents[0]!.model = command.model;
                setCommandNotice(`Modelo desta sessão alterado para ${command.model}`);
              } else {
                setCommandNotice(
                  `Modelo desta sessão: ${target.session.model ?? props.cfg.models.main ?? "padrão"}`,
                );
              }
              inputRef.current = "";
              setInput("");
            } else start();
          }
        } else if (key.ctrl && ch === "x" && activeFocus === "list" && displayRows[selected])
          setConfirm(displayRows[selected]!.id);
        else if (activeFocus === "input") {
          if (key.backspace || key.delete) {
            inputRef.current = inputRef.current.slice(0, -1);
            setInput(inputRef.current);
          } else if (ch && !key.ctrl && !key.meta) {
            inputRef.current += ch;
            setInput(inputRef.current);
          }
        }
      } else if (screen === "session") {
        if (key.pageUp) {
          setTimelineOffset((current) => current + Math.max(3, height - 20));
        } else if (key.pageDown) {
          setTimelineOffset((current) => Math.max(0, current - Math.max(3, height - 20)));
        } else if (key.return && inputRef.current.trim()) {
          const task = inputRef.current.trim();
          inputRef.current = "";
          setInput("");
          const command = modelCommand(task);
          if (command.isCommand) {
            if (!live) return;
            const configured = [...new Set(Object.values(props.cfg.models).filter(Boolean))];
            const currentModel = live.session.model ?? props.cfg.models.main ?? "padrão";
            if (command.hasArgument) {
              const nextModel = command.model!;
              live.session.setModel(nextModel);
              live.agents[0]!.model = nextModel;
              live.lines.push({ text: `• Modelo alterado para ${nextModel}`, color: "green" });
            } else {
              live.lines.push({
                text: "• Buscando modelos disponíveis…",
                color: "cyan",
              });
              const discover = props.orch.availableModels?.();
              if (discover) {
                void discover.then((models) => {
                  const available = models.length
                    ? models
                    : configured.length
                      ? configured
                      : [currentModel];
                  const index = live.lines.findIndex(
                    (line) => line.text === "• Buscando modelos disponíveis…",
                  );
                  if (index >= 0) {
                    live.lines[index] = {
                      text: `• Modelos disponíveis (atual: ${currentModel})\n${available
                        .map((model) => `  └ ${model}${model === currentModel ? "  ← atual" : ""}`)
                        .join("\n")}`,
                      color: "cyan",
                    };
                  }
                  setLive({ ...live, lines: [...live.lines], agents: [...live.agents] });
                });
              }
            }
            setLive({ ...live, lines: [...live.lines], agents: [...live.agents] });
            setTimelineOffset(0);
            return;
          }
          if (!live) return;
          if (live.record.status === "working") {
            // #11: turno em voo — o texto vira steering, drenado pelo AgentLoop
            // na próxima iteração, em vez de abrir um segundo `send`.
            live.session.steering.push(task);
            live.lines.push({ text: `↳ steering enfileirado: ${task}`, color: "yellow" });
            setLive({ ...live, lines: [...live.lines] });
            setTimelineOffset(0);
            return;
          }
          live.record.status = "working";
          live.agents[0]!.status = "working";
          live.agents[0]!.currentTask = task;
          live.lines.push({ text: `❯ ${task}`, color: "cyan", bold: true });
          setLive({ ...live });
          setTimelineOffset(0);
          track(live.session.send(task).catch((error: unknown) => handleRejectedSend(live, error)));
        } else if (key.backspace || key.delete) {
          inputRef.current = inputRef.current.slice(0, -1);
          setInput(inputRef.current);
        } else if (ch && !key.ctrl && !key.meta) {
          inputRef.current += ch;
          setInput(inputRef.current);
        }
      } else if (screen === "metrics" && (ch === "r" || key.return)) void refresh();
    },
    { isActive: isRawModeSupported === true },
  );
  const shown = opened ?? displayRows[selected] ?? live?.record;
  return (
    <Box flexDirection="column">
      {!ready ? null : error !== null ? (
        <Box flexDirection="column">
          <Text color="red">erro ao carregar sessões: {error}</Text>
          <Text dimColor>r para tentar de novo · Ctrl+C sai</Text>
        </Box>
      ) : screen === "sessions" ? (
        <Dashboard
          cfg={props.cfg}
          rows={displayRows}
          selected={selected}
          input={input}
          focus={focus}
          width={width}
          height={height}
          confirm={confirm}
          commandNotice={commandNotice}
        />
      ) : screen === "metrics" ? (
        <MetricsDashboard
          overview={metrics}
          limits={limits}
          context={contextMetrics}
          width={width}
          height={height}
        />
      ) : shown ? (
        <SessionView
          row={shown}
          live={live?.record.id === shown.id ? live : null}
          mode={mode}
          input={input}
          branch={branch}
          width={width}
          height={height}
          timelineOffset={timelineOffset}
        />
      ) : (
        <Text>Nenhuma sessão selecionada.</Text>
      )}
      {exitNotice ? <Text color="yellow">{exitNotice}</Text> : null}
      {help ? <HelpOverlay /> : null}
    </Box>
  );
}
