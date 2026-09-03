// paridade: reference/harness/kernel/loop.py (pós-SPEC-0003, sem hooks/compaction)
// O loop do agente. É UM só: agente principal e sub-agentes usam este código.
import type { AgentProfile } from "../subagents/profiles.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import { type Budget, BudgetExceeded, type Spend } from "./budget.ts";
import type { EventLog } from "./events.ts";
import type { LLMReply, Message } from "./llm.ts";

export interface AgentResult {
  ok: boolean;
  output: string;
  iterations: number;
  reason: string;
}

export interface AgentLike {
  defaultModel?: string;
  complete(
    messages: Message[],
    tools?: unknown,
    model?: string | null,
    onChunk?: ((delta: string) => void) | null,
  ): Promise<LLMReply>;
}

function trim(value: unknown, limit = 300): string {
  const s = typeof value === "string" ? value : JSON.stringify(value);
  return s.length <= limit ? s : `${s.slice(0, limit)}…`;
}

export class AgentLoop {
  readonly llm: AgentLike;
  readonly log: EventLog;
  readonly spend: Spend;
  readonly budget: Budget;
  readonly depth: number;
  messages: Message[] = [];

  constructor(
    llm: AgentLike,
    log: EventLog,
    spend: Spend,
    budget: Budget,
    opts: { depth?: number } = {},
  ) {
    this.llm = llm;
    this.log = log;
    this.spend = spend;
    this.budget = budget;
    this.depth = opts.depth ?? 0;
  }

  async run(
    profile: AgentProfile,
    tools: ToolRegistry,
    task: string,
    opts: { extraContext?: string; continueFrom?: Message[] } = {},
  ): Promise<AgentResult> {
    const messages: Message[] = opts.continueFrom ?? [
      { role: "system", content: profile.systemPrompt },
      { role: "user", content: (opts.extraContext ? `${opts.extraContext}\n\n` : "") + task },
    ];
    this.messages = messages;
    const schemas = tools.schemas();
    const model = profile.model || this.llm.defaultModel || null; // `or` do Python: '' → default
    const warned = new Set<string>();
    this.log.emit("agent_start", {
      agent: profile.name,
      depth: this.depth,
      model,
      tools: tools.names(),
    });

    for (let i = 1; i <= profile.maxIterations; i++) {
      try {
        this.spend.check(this.budget);
      } catch (e) {
        if (e instanceof BudgetExceeded) {
          this.log.emit("budget_stop", { agent: profile.name, limit: e.limit });
          return {
            ok: false,
            output: `parado por orçamento: ${e.message}`,
            iterations: i,
            reason: "budget_exceeded",
          };
        }
        throw e;
      }

      const rep = await this.llm.complete(messages, schemas, profile.model || null);
      this.spend.addLlm(rep.usage);
      if (rep.provider) this.spend.bumpSubscription(rep.provider);
      for (const w of this.spend.warnings(this.budget)) {
        if (!warned.has(w)) {
          warned.add(w);
          this.log.emit("budget_warning", {
            limit: w,
            usd: Math.round(this.spend.usd * 1e4) / 1e4,
            tokens: this.spend.tokens,
          });
        }
      }
      this.log.emit("llm_call", {
        agent: profile.name,
        iteration: i,
        model,
        provider: rep.provider,
        inTokens: rep.usage.inputTokens,
        outTokens: rep.usage.outputTokens,
        usd: Math.round(rep.usage.costUsd * 1e6) / 1e6,
        toolCalls: rep.toolCalls.map((c) => c.name),
      });

      if (rep.toolCalls.length === 0) {
        this.log.emit("agent_done", { agent: profile.name, iterations: i });
        return { ok: true, output: rep.content ?? "", iterations: i, reason: "completed" };
      }

      messages.push({
        role: "assistant",
        content: rep.content,
        tool_calls: rep.toolCalls.map((c) => ({
          id: c.id,
          type: "function",
          function: { name: c.name, arguments: c.arguments },
        })),
      });
      for (const call of rep.toolCalls) {
        this.spend.bump("toolCalls");
        const result = await tools.call(call.name, call.arguments);
        this.log.emit("tool_call", {
          agent: profile.name,
          tool: call.name,
          args: trim(call.arguments),
          result: trim(result),
        });
        messages.push({ role: "tool", tool_call_id: call.id, name: call.name, content: result });
      }
    }
    this.log.emit("agent_max_iterations", { agent: profile.name });
    return {
      ok: false,
      output: "limite de iterações atingido",
      iterations: profile.maxIterations,
      reason: "max_iterations",
    };
  }
}
