// SPEC-0013 Q51 (trilha IDLE): limite de inatividade, separado do tempo total do run.
// Atividade = qualquer evento do EventLog do run (llm_call, tool_call, phase_done, delegate,
// eventos de filhos e de workers — todos emitem no mesmo log). Sem evento por mais de
// `limitSeconds`, chama `onIdle` uma vez; quem chama decide como parar (o Orchestrator aborta
// pelo caminho do S1 com o motivo `IDLE_ABORT_REASON`).
// Q54: enquanto houver aprovação pendente (`approval_requested` sem `approval_granted`/
// `approval_denied` do mesmo `approvalId`), o relógio não corre — quem está parado é o
// operador, não o agente.
import type { EventLog } from "./events.ts";

/** Motivo do abort do run por inatividade; o runner o converte no desfecho `halted_idle`. */
export const IDLE_ABORT_REASON = "halted_idle";

export interface IdleInfo {
  idleSeconds: number;
  limitSeconds: number;
  lastEventKind: string | null;
}

/** Desfecho de um run abortado: `halted_idle` pelo watchdog, senão `halted_user` (S1). */
export function haltOutcome(signal: AbortSignal | undefined): string {
  return signal?.reason === IDLE_ABORT_REASON ? "halted_idle" : "halted_user";
}

/**
 * Arma o watchdog sobre `log` e devolve o desarme (idempotente). `limitSeconds <= 0` = desligado.
 * O relógio é injetável (`now`) e a checagem roda a cada `limit/5` (entre 20 ms e 5 s).
 */
export function watchIdle(
  log: EventLog,
  limitSeconds: number,
  onIdle: (info: IdleInfo) => void,
  opts: { now?: () => number } = {},
): () => void {
  if (!(limitSeconds > 0)) return () => {};
  const now = opts.now ?? Date.now;
  const limitMs = limitSeconds * 1000;
  let last = now();
  let lastKind: string | null = null;
  const waiting = new Set<unknown>();
  const unsubscribe = log.subscribe((rec) => {
    last = now();
    lastKind = typeof rec.kind === "string" ? rec.kind : lastKind;
    if (rec.kind === "approval_requested") waiting.add(rec.approvalId);
    if (rec.kind === "approval_granted" || rec.kind === "approval_denied") {
      waiting.delete(rec.approvalId);
    }
  });
  let timer: ReturnType<typeof setInterval> | undefined;
  const disarm = () => {
    if (timer === undefined) return;
    clearInterval(timer);
    timer = undefined;
    unsubscribe();
  };
  timer = setInterval(
    () => {
      if (waiting.size > 0) {
        last = now();
        return;
      }
      const idleMs = now() - last;
      if (idleMs <= limitMs) return;
      disarm();
      onIdle({
        idleSeconds: Math.round(idleMs / 100) / 10,
        limitSeconds,
        lastEventKind: lastKind,
      });
    },
    Math.min(5000, Math.max(20, limitMs / 5)),
  );
  timer.unref?.();
  return disarm;
}
