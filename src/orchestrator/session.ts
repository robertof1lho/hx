// paridade: reference/harness/orchestrator/session.py
import type { Message } from "../kernel/llm.ts";
import type { AgentResult } from "../kernel/loop.ts";
import type { Operations } from "../operations/local.ts";
import type { AgentProfile } from "../subagents/profiles.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import { type GateSpec, runGates } from "../validation/gates.ts";
import type { SetupOutcome } from "../validation/setup.ts";

/**
 * Cancelamento do turno. SPEC-0013 Q20.1: apoiado num AbortController para que
 * o `signal` chegue às ferramentas (o comando em curso morre com o grupo).
 * `reset` troca o controller — um sinal abortado não "desaborta".
 */
export class Cancel {
  private ctl = new AbortController();
  get aborted(): boolean {
    return this.ctl.signal.aborted;
  }
  get signal(): AbortSignal {
    return this.ctl.signal;
  }
  abort(): void {
    this.ctl.abort();
  }
  reset(): void {
    if (this.ctl.signal.aborted) this.ctl = new AbortController();
  }
}

export class Steering {
  private q: string[] = [];
  push(text: string): void {
    this.q.push(text);
  }
  drain(): string[] {
    return this.q.splice(0);
  }
  get length(): number {
    return this.q.length;
  }
}

export interface SendResult {
  outcome: "settled" | "interrupted" | "halted_budget" | "halted_max_corrections" | "failed";
  gateSummary: string | null;
  text: string;
}

export function runtimeFailureMessage(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  if (/HTTP 429|rate_limit_error|model_cooldown/i.test(detail)) {
    const model = detail.match(/"model"\s*:\s*"([^"]+)"/)?.[1];
    const reset = detail.match(/"reset_time"\s*:\s*"([^"]+)"/)?.[1];
    return `Sem créditos disponíveis${model ? ` para ${model}` : ""}.${reset ? ` Tente novamente em ${reset}.` : " Tente novamente mais tarde."}`;
  }
  return `O runtime não conseguiu concluir a solicitação: ${detail.slice(0, 300)}`;
}

export type ChannelItem =
  | { kind: "event"; rec: Record<string, unknown> }
  | { kind: "chunk"; text: string }
  | { kind: "send_result"; res: SendResult };

export class Channel {
  private buffer: ChannelItem[] = [];
  private subs = new Set<(item: ChannelItem) => void>();

  private emit(item: ChannelItem): void {
    this.buffer.push(item);
    for (const fn of this.subs) {
      try {
        fn(item);
      } catch (e) {
        process.stderr.write(`[tui] assinante do Channel falhou: ${String(e)}\n`);
      }
    }
  }

  putEvent(rec: Record<string, unknown>): void {
    this.emit({ kind: "event", rec });
  }
  putChunk(text: string): void {
    this.emit({ kind: "chunk", text });
  }
  putResult(res: SendResult): void {
    this.emit({ kind: "send_result", res });
  }

  subscribe(fn: (item: ChannelItem) => void): () => void {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }

  drain(): ChannelItem[] {
    return this.buffer.splice(0);
  }
}

export interface LoopLike {
  run(
    profile: AgentProfile,
    tools: ToolRegistry,
    task: string,
    opts?: { extraContext?: string; continueFrom?: Message[] },
  ): Promise<{ ok: boolean; output: string; iterations: number; reason: string }>;
  messages: Message[];
  mutated: boolean;
}

export type LoopFactory = (
  cancel: Cancel,
  onChunk: (t: string) => void,
  steering: Steering,
) => LoopLike;

export interface AgentSessionDeps {
  loopFactory: LoopFactory;
  gates: GateSpec[];
  projectRoot: string;
  /** Backend dos portões (SPEC-0004 D11, ADR-0009). Ausente → shell local. */
  ops?: Pick<Operations, "run">;
  /** ADR-0038: setup das dependências (com rede) antes dos portões. */
  setup?: { ensure(): Promise<SetupOutcome> };
  channel: Channel;
  profile: AgentProfile;
  tools: ToolRegistry;
  systemPrompt?: string;
  context?: string;
  maxCorrections?: number;
}

export class AgentSession {
  messages: Message[] = [];
  readonly cancel = new Cancel();
  readonly steering = new Steering();
  private readonly deps: AgentSessionDeps;
  private readonly profile: AgentProfile;
  private readonly maxCorrections: number;
  private hadUserTurn = false;

  constructor(deps: AgentSessionDeps) {
    this.deps = deps;
    // Keep the interactive profile local to this session so `/model` does not
    // mutate the global profile registry or affect other sessions.
    this.profile = { ...deps.profile };
    this.maxCorrections = deps.maxCorrections ?? 3;
  }

  get model(): string | null {
    return this.profile.model;
  }

  setModel(model: string | null): void {
    this.profile.model = model;
  }

  async send(text: string): Promise<SendResult> {
    // paridade: SPEC-0004 §5.5.1 (D10) — abort limpa: steering enfileirado antes
    // de um Ctrl+C não reaparece no turno seguinte.
    if (this.cancel.aborted) this.steering.drain();
    this.cancel.reset();
    const restoreLen = this.messages.length;
    let advanced = false;
    const { systemPrompt, context } = this.deps;
    if (this.messages.length === 0 && systemPrompt) {
      this.messages.push({ role: "system", content: systemPrompt });
    }
    const wasFirstTurn = !this.hadUserTurn;
    const firstUser = wasFirstTurn && context ? `${context}\n\n${text}` : text;
    this.messages.push({ role: "user", content: firstUser });
    this.hadUserTurn = true;

    let corrections = 0;
    let gateSummary: string | null = null;

    for (;;) {
      const loop = this.deps.loopFactory(
        this.cancel,
        (t) => this.deps.channel.putChunk(t),
        this.steering,
      );
      let res: AgentResult;
      try {
        res = await loop.run(this.profile, this.deps.tools, "", {
          continueFrom: this.messages,
        });
      } catch (error) {
        if (!advanced) {
          // Nada rodou com sucesso ainda: this.messages é a lista original + só o
          // que ESTE send() empurrou (system?, turno do usuário). Trunca de volta.
          this.messages.length = restoreLen;
          if (wasFirstTurn) this.hadUserTurn = false;
        }
        // Se `advanced`: uma iteração já rodou e mutou/compactou o histórico —
        // deixar como está (trabalho real aconteceu; a lista pode ser a compactada,
        // cujo length não se relaciona mais com restoreLen).
        return this.finish({
          outcome: "failed",
          gateSummary,
          text: runtimeFailureMessage(error),
        });
      }
      advanced = true;
      this.messages = loop.messages;

      if (res.reason === "interrupted") {
        return this.finish({ outcome: "interrupted", gateSummary, text: "" });
      }
      if (res.reason === "budget_exceeded") {
        return this.finish({ outcome: "halted_budget", gateSummary, text: "" });
      }
      if (!loop.mutated) {
        return this.finish({ outcome: "settled", gateSummary, text: res.output });
      }

      const report = await runGates(this.deps.gates, this.deps.projectRoot, {
        ops: this.deps.ops,
        ...(this.deps.setup ? { setup: this.deps.setup } : {}),
      });
      gateSummary = report.summary();
      if (report.passed) {
        return this.finish({ outcome: "settled", gateSummary, text: res.output });
      }
      if (corrections >= this.maxCorrections) {
        return this.finish({ outcome: "halted_max_corrections", gateSummary, text: "" });
      }
      corrections += 1;
      this.messages.push({
        role: "user",
        content: `[validation failed] The gates ran after your changes and one failed (attempt ${corrections} of ${this.maxCorrections}). Fix it, then reply to the operator; the gates run again after your next change.\n\n${report.feedback()}`,
      });
    }
  }

  private finish(res: SendResult): SendResult {
    this.deps.channel.putResult(res);
    return res;
  }
}
