// Sessão interativa (SPEC-0008): o loop do 'manager' fica vivo entre os inputs do usuário.
// Reaproveita registry, withEagerSkills e o mesmo Budget agêntico do runAgentic; cada turno
// vira `session_turn_start`/`session_turn_end` no EventLog.
import { AgentLoop } from "../kernel/loop.ts";
import { contextWindowsOf } from "../kernel/models.ts";
import { buildOperations } from "../operations/factory.ts";
import type { AgentProfile } from "../subagents/profiles.ts";
import { AgentSession, type Cancel, Channel, type Steering } from "./session.ts";
import { type OrchestratorWiring, withRunContext } from "./types.ts";

export type SessionWiring = Pick<
  OrchestratorWiring,
  | "cfg"
  | "log"
  | "spend"
  | "hooks"
  | "runId"
  | "autoPolicy"
  | "llm"
  | "budget"
  | "withEagerSkills"
  | "toolsOf"
  | "contextBlock"
  | "runContextFor"
  | "envSetup"
>;

export interface ManagerSession {
  session: AgentSession;
  channel: Channel;
  unsubscribe: () => void;
}

export function openManagerSession(
  w: SessionWiring,
  base: AgentProfile,
  sessionId: string,
): ManagerSession {
  // Q55: a sessão tem gerente — os filhos pedem autorização a ele.
  if (w.autoPolicy) w.autoPolicy.agentic = true;
  const manager = w.withEagerSkills(base);
  const tools = w.toolsOf(manager);
  const channel = new Channel();
  const forward = (rec: Record<string, unknown>) => channel.putEvent(rec);
  w.log.subscribers.push(forward);
  let turns = 0;
  let closed = false;
  const unsubscribe = () => {
    if (!closed) {
      closed = true;
      w.log.emit("session_close", { sessionId, turns });
    }
    const at = w.log.subscribers.indexOf(forward);
    if (at >= 0) w.log.subscribers.splice(at, 1);
  };

  const session = new AgentSession({
    loopFactory: (cancel: Cancel, onChunk: (t: string) => void, steering: Steering) =>
      new AgentLoop(w.llm(), w.log, w.spend, w.cfg.budgetAgentic, {
        depth: 0,
        hooks: w.hooks,
        cancel,
        signal: cancel.signal,
        onChunk,
        steering,
        compaction: w.cfg.compaction,
        contextWindows: contextWindowsOf(w.cfg.modelCatalog),
        sessionId,
        ...(w.autoPolicy ? { permissions: w.autoPolicy } : {}),
      }),
    gates: w.cfg.gates,
    ops: buildOperations(w.cfg.projectRoot, w.cfg.operations),
    ...(w.envSetup ? { setup: w.envSetup } : {}),
    projectRoot: w.cfg.projectRoot,
    channel,
    profile: manager,
    tools,
    systemPrompt: manager.systemPrompt,
    context: withRunContext(
      w.contextBlock(undefined, undefined, undefined, manager),
      w.runContextFor({
        workflow: "session",
        phase: "TURN",
        profile: manager,
        tools,
        budget: w.cfg.budgetAgentic,
      }),
    ),
    maxCorrections: w.budget().maxCorrectionLoops,
  });
  // Envolve send() aqui (e não em session.ts) para marcar o turno no EventLog.
  const send = session.send.bind(session);
  session.send = async (text: string) => {
    turns += 1;
    const turn = turns;
    w.log.emit("session_turn_start", { sessionId, turn, input: text });
    let res: Awaited<ReturnType<AgentSession["send"]>>;
    try {
      res = await send(text);
    } catch (e) {
      w.log.emit("session_turn_end", { sessionId, turn, outcome: "failed", output: "" });
      throw e;
    }
    w.log.emit("session_turn_end", {
      sessionId,
      turn,
      outcome: res.outcome,
      output: res.text,
      gateSummary: res.gateSummary,
    });
    return res;
  };
  w.log.emit("session_open", { runId: w.runId, sessionId, manager: manager.name });
  return { session, channel, unsubscribe };
}
