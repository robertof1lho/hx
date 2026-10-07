// SPEC-0015 H1/H2 (D9): hooks declarativos — `[[hooks]] event = "<evento>"` com `command`
// (shell pelas operações do run, JSON do evento no stdin) ou `url` (POST JSON), mais `timeout_s`.
// Diferente dos hooks interceptivos (ADR-0008, `.ai/hooks/*.ts`), estes só OBSERVAM: são um
// assinante do EventLog, rodam em segundo plano (nunca seguram o loop) e a falha ou o timeout
// vira o evento `hook_failed` — nunca derruba o run.
import type { EventLog } from "../kernel/events.ts";
import type { Operations } from "../operations/local.ts";

export const HOOK_EVENTS = [
  "session_start",
  "session_end",
  "pre_compact",
  "post_compact",
  "subagent_start",
  "subagent_stop",
  "run_end",
] as const;

export type HookEvent = (typeof HOOK_EVENTS)[number];

export interface DeclarativeHook {
  event: HookEvent;
  /** Comando de shell; recebe o JSON do evento no stdin. Exclusivo com `url`. */
  command?: string;
  /** Endpoint HTTP que recebe o JSON do evento por POST. Exclusivo com `command`. */
  url?: string;
  /** Teto de cada execução, em segundos (padrão 10). */
  timeoutS: number;
}

export const DEFAULT_HOOK_TIMEOUT_S = 10;

/** SPEC-0015 H2: evento do EventLog (kind) → evento de hook. */
const SOURCE_KINDS: Record<string, HookEvent> = {
  session_start: "session_start",
  session_open: "session_start",
  interactive_session_start: "session_start",
  session_end: "session_end",
  session_close: "session_end",
  pre_compact: "pre_compact",
  context_compacted: "post_compact",
  child_start: "subagent_start",
  delegate: "subagent_start",
  child_done: "subagent_stop",
  delegate_done: "subagent_stop",
  run_end: "run_end",
  agentic_run_end: "run_end",
};

export function hookEventOf(kind: string): HookEvent | undefined {
  return Object.hasOwn(SOURCE_KINDS, kind) ? SOURCE_KINDS[kind] : undefined;
}

// O JSON vai por argumento de shell (printf | comando), porque `Operations.run` não tem stdin
// e precisa funcionar igual no local, jail, ssh e contêiner. Acima do teto do argumento, vai
// só o cabeçalho do evento.
const MAX_STDIN_CHARS = 100_000;
const MAX_DETAIL_CHARS = 500;

const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

function payloadOf(event: HookEvent, rec: Record<string, unknown>): string {
  const full = JSON.stringify({ hook_event: event, ...rec });
  if (full.length <= MAX_STDIN_CHARS) return full;
  const { ts, runId, seq, kind } = rec;
  return JSON.stringify({ hook_event: event, ts, runId, seq, kind, truncated: true });
}

export interface DeclarativeHooksOptions {
  /** Operações do run (jail quando houver); criadas na primeira execução de um `command`. */
  operations: () => Operations;
  fetch?: typeof fetch;
}

export interface DeclarativeHooksHandle {
  unsubscribe(): void;
  /** Espera as execuções em curso (para quem precisa delas antes de sair). */
  waitForPending(): Promise<void>;
}

// Execuções em curso de todos os runs do processo: a saída do CLI pode esperá-las.
const inFlight = new Set<Promise<void>>();

/** Espera os hooks declarativos em curso, com teto (melhor esforço antes de `process.exit`). */
export async function waitForDeclarativeHooks(maxMs = 15_000): Promise<void> {
  if (inFlight.size === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.allSettled([...inFlight]),
    new Promise<void>((done) => {
      timer = setTimeout(done, maxMs);
    }),
  ]);
  clearTimeout(timer);
}

/**
 * Liga os hooks declarativos ao EventLog do run. Sem hook configurado, não assina nada e
 * devolve `null`.
 */
export function attachDeclarativeHooks(
  log: EventLog,
  hooks: DeclarativeHook[],
  opts: DeclarativeHooksOptions,
): DeclarativeHooksHandle | null {
  if (hooks.length === 0) return null;
  const doFetch = opts.fetch ?? fetch;
  let ops: Operations | undefined;
  const mine = new Set<Promise<void>>();

  const failed = (hook: DeclarativeHook, kind: string, reason: string, detail = ""): void => {
    try {
      emitFailed(hook, kind, reason, detail);
    } catch (e) {
      process.stderr.write(`[hooks] hook_failed não gravado: ${String(e)}\n`);
    }
  };
  const emitFailed = (hook: DeclarativeHook, kind: string, reason: string, detail: string) => {
    log.emit("hook_failed", {
      hookEvent: hook.event,
      sourceKind: kind,
      target: hook.command !== undefined ? "command" : "url",
      ...(hook.command !== undefined ? { command: hook.command } : { url: hook.url }),
      reason,
      ...(detail ? { detail: detail.slice(0, MAX_DETAIL_CHARS) } : {}),
    });
  };

  const runCommand = async (hook: DeclarativeHook, command: string, body: string, kind: string) => {
    ops ??= opts.operations();
    const r = await ops.run(`printf '%s' ${shQuote(body)} | (\n${command}\n)`, hook.timeoutS);
    if (r.timedOut) failed(hook, kind, "timeout", r.stderr.trim());
    else if (r.exitCode !== 0) failed(hook, kind, `exit ${r.exitCode}`, r.stderr.trim());
  };

  const postUrl = async (hook: DeclarativeHook, url: string, body: string, kind: string) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), hook.timeoutS * 1000);
    try {
      const res = await doFetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal: controller.signal,
      });
      if (!res.ok) failed(hook, kind, `http ${res.status}`, await res.text().catch(() => ""));
    } catch (e) {
      if (controller.signal.aborted) failed(hook, kind, "timeout");
      else throw e;
    } finally {
      clearTimeout(timer);
    }
  };

  const fire = (hook: DeclarativeHook, event: HookEvent, rec: Record<string, unknown>): void => {
    const kind = String(rec.kind ?? "");
    const body = payloadOf(event, rec);
    const job = (async () => {
      try {
        if (hook.command !== undefined) await runCommand(hook, hook.command, body, kind);
        else if (hook.url !== undefined) await postUrl(hook, hook.url, body, kind);
      } catch (e) {
        failed(hook, kind, "error", e instanceof Error ? e.message : String(e));
      }
    })();
    mine.add(job);
    inFlight.add(job);
    void job.finally(() => {
      mine.delete(job);
      inFlight.delete(job);
    });
  };

  const unsubscribe = log.subscribe((rec) => {
    const event = hookEventOf(String(rec.kind ?? ""));
    if (event === undefined) return;
    for (const hook of hooks) if (hook.event === event) fire(hook, event, rec);
  });

  return {
    unsubscribe,
    waitForPending: async () => {
      await Promise.allSettled([...mine]);
    },
  };
}
