// paridade: reference/harness/kernel/loop.py (pós-SPEC-0003, com hooks, sem compaction)
// O loop do agente. É UM só: agente principal e sub-agentes usam este código.
import { createHash } from "node:crypto";
import {
  AFTER_LLM_REPLY,
  AFTER_TOOL_CALL,
  AGENT_DONE,
  AGENT_SETTLED,
  BEFORE_LLM_CALL,
  HookRegistry,
} from "../hooks/registry.ts";
import type { AgentProfile } from "../subagents/profiles.ts";
import { type ToolRegistry, effectOf } from "../tools/registry.ts";
import { type Budget, BudgetExceeded, type Spend } from "./budget.ts";
import {
  type CompactionConfig,
  DEFAULT_COMPACTION,
  compact,
  microcompact,
  needsCompaction,
  needsMicrocompaction,
} from "./compaction.ts";
import type { EventLog } from "./events.ts";
import { LLMError, type LLMReply, type Message, type TraceContext } from "./llm.ts";

export type CancelLike = { readonly aborted: boolean };
export type SteeringLike = { drain(): string[] };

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
    trace?: TraceContext,
  ): Promise<LLMReply>;
}

function trim(value: unknown, limit = 300): string {
  const s = typeof value === "string" ? value : JSON.stringify(value);
  return s.length <= limit ? s : `${s.slice(0, limit)}…`;
}

// Guard defensivo: needsCompaction() só é checado ANTES da PRÓXIMA chamada,
// comparando o inTokens da chamada anterior — reativo. Se uma ferramenta
// devolver um resultado sozinho já gigante (ex.: grep sem exclude adequado
// varrendo um log denso), ele entraria inteiro no histórico e só estouraria
// a chamada seguinte, tarde demais. Este teto corta o CONTEÚDO real enviado
// ao LLM (não só o que aparece no log de eventos, que já usa trim()).
// ~4 chars/token é a estimativa grosseira que o resto do kernel já usa
// (ver compaction.ts); 50k tokens de teto ~= 200k chars.
const MAX_TOOL_RESULT_CHARS = 200_000;

function capToolResult(result: string): string {
  if (result.length <= MAX_TOOL_RESULT_CHARS) return result;
  const kept = result.slice(0, MAX_TOOL_RESULT_CHARS);
  return `${kept}\n…(resultado truncado: ${result.length} chars originais, cortado em ${MAX_TOOL_RESULT_CHARS} para não estourar o contexto)`;
}

// Limite de exploração: ferramenta que não conta nem como leitura nem como escrita.
const NEUTRAL_TOOL = "note_append";

function explorationNudge(reads: number): string {
  return [
    `[exploração] Você fez ${reads} chamadas de leitura seguidas sem nenhuma escrita.`,
    "Pare de explorar: faça agora a alteração (write_file/edit_file) com o que já sabe,",
    "ou, se o código já cumpria a tarefa, responda sem chamar ferramentas declarando",
    '"já cumpria" com arquivo:linha como evidência. Se a exploração continuar, o run',
    "deste agente será encerrado.",
  ].join(" ");
}

/**
 * Remove tool_calls órfãs de mensagens assistant quando não há role:"tool"
 * correspondente. Previne erro 400 "unexpected tool_use_id" da API.
 *
 * Exemplo: se um loop falhou durante a coleta de tool results, pode deixar:
 *   [assistant(tool_calls=[{id:"A"}]), assistant(...)]  // "A" sem tool_result
 * Esta função remove a tool_call órfã.
 */
function sanitizeToolCalls(messages: Message[]): Message[] {
  const result: Message[] = [];
  const toolResultIds = new Set<string>();

  // Primeira passada: coletar IDs de tool_result presentes
  for (const msg of messages) {
    if (msg.role === "tool" && typeof msg.tool_call_id === "string") {
      toolResultIds.add(msg.tool_call_id);
    }
  }

  // Segunda passada: remover tool_calls órfãs
  for (const msg of messages) {
    if (msg.role === "assistant" && Array.isArray(msg.tool_calls)) {
      const filtered = (msg.tool_calls as Array<{ id: string }>).filter((tc) =>
        toolResultIds.has(tc.id),
      );
      if (filtered.length === 0) {
        // Se a mensagem perdeu TODAS as tool_calls, removê-la inteira
        // (era uma resposta parcial que não completou)
        continue;
      }
      result.push({
        ...msg,
        tool_calls: filtered,
      });
    } else {
      result.push(msg);
    }
  }

  return result;
}

export class AgentLoop {
  readonly llm: AgentLike;
  readonly log: EventLog;
  readonly spend: Spend;
  readonly budget: Budget;
  readonly depth: number;
  readonly hooks: HookRegistry;
  readonly cancel?: CancelLike;
  readonly onChunk: ((delta: string) => void) | null;
  readonly steering?: SteeringLike;
  readonly compaction: CompactionConfig;
  readonly sessionId?: string;
  messages: Message[] = [];
  mutated = false;
  /** Leituras executadas seguidas desde a última escrita (limite de exploração). */
  readStreak = 0;
  private nudged = false;

  constructor(
    llm: AgentLike,
    log: EventLog,
    spend: Spend,
    budget: Budget,
    opts: {
      depth?: number;
      hooks?: HookRegistry;
      cancel?: CancelLike;
      onChunk?: ((delta: string) => void) | null;
      steering?: SteeringLike;
      compaction?: CompactionConfig;
      /** Id da sessão interativa — vai no TraceContext de cada chamada. */
      sessionId?: string;
    } = {},
  ) {
    this.llm = llm;
    this.log = log;
    this.spend = spend;
    this.budget = budget;
    this.depth = opts.depth ?? 0;
    this.hooks = opts.hooks ?? new HookRegistry();
    this.cancel = opts.cancel;
    this.onChunk = opts.onChunk ?? null;
    this.steering = opts.steering;
    this.compaction = opts.compaction ?? DEFAULT_COMPACTION;
    this.sessionId = opts.sessionId;
  }

  async run(
    profile: AgentProfile,
    tools: ToolRegistry,
    task: string,
    opts: { extraContext?: string; continueFrom?: Message[] } = {},
  ): Promise<AgentResult> {
    let messages: Message[] = opts.continueFrom ?? [
      { role: "system", content: profile.systemPrompt },
      { role: "user", content: (opts.extraContext ? `${opts.extraContext}\n\n` : "") + task },
    ];
    this.messages = messages;
    this.mutated = false;
    this.readStreak = 0;
    this.nudged = false;
    // Agente sem nenhuma ferramenta de escrita (reviewer, researcher) só lê por
    // definição — o limite de exploração não se aplica a ele.
    const canWrite = tools.names().some((n) => tools.get(n)?.mutates === true);
    let lastInputTokens = 0;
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
      if (this.cancel?.aborted) {
        this.log.emit("interrupted", { agent: profile.name, iteration: i });
        const res: AgentResult = {
          ok: false,
          output: "interrompido pelo usuário",
          iterations: i,
          reason: "interrupted",
        };
        this.hooks.notify(AGENT_SETTLED, res, { agent: profile.name });
        return res;
      }
      try {
        this.spend.check(this.budget);
      } catch (e) {
        if (e instanceof BudgetExceeded) {
          this.log.emit("budget_stop", { agent: profile.name, limit: e.limit });
          const res: AgentResult = {
            ok: false,
            output: `parado por orçamento: ${e.message}`,
            iterations: i,
            reason: "budget_exceeded",
          };
          this.hooks.notify(AGENT_SETTLED, res, { agent: profile.name });
          return res;
        }
        throw e;
      }

      // Sanitizar: remover tool_calls órfãs (sem tool_result correspondente)
      // Se um loop.run() falhou no meio da coleta de resultados, pode deixar
      // assistant com tool_calls mas sem os role:"tool" correspondentes.
      messages = sanitizeToolCalls(messages);

      if (needsCompaction(lastInputTokens, this.compaction)) {
        const before = messages.length;
        messages = await compact(
          messages,
          this.llm,
          this.spend,
          this.compaction,
          this.log,
          profile.model || this.llm.defaultModel || null,
        );
        if (messages.length < before) {
          this.log.emit("context_compacted", {
            agent: profile.name,
            before,
            after: messages.length,
          });
        }
        lastInputTokens = 0; // evita recompactar em loop se ainda ficou grande
      } else if (needsMicrocompaction(lastInputTokens, this.compaction)) {
        // SPEC-0004 §4: cheia primeiro; a micro (sem LLM) só no ramo else.
        const micro = microcompact(messages, this.compaction);
        if (micro !== messages) {
          const elided = micro.filter((m, k) => m !== messages[k]).length;
          this.log.emit("context_microcompacted", {
            agent: profile.name,
            elided,
            before: messages.length,
            after: micro.length,
          });
          messages = micro;
        }
      }

      if (this.steering) {
        for (const q of this.steering.drain()) {
          messages.push({ role: "user", content: `[steering] ${q}` });
          this.log.emit("steering_injected", { agent: profile.name, text: q.slice(0, 200) });
        }
      }

      messages = this.hooks.runFilter(BEFORE_LLM_CALL, messages, {
        agent: profile.name,
        depth: this.depth,
      });
      // BEFORE_LLM_CALL pode devolver uma lista NOVA; re-aponta this.messages
      // para a que o loop de fato continua a .push()-ar (contrato de resume da TUI).
      this.messages = messages;

      let rep: LLMReply;
      try {
        rep = await this.llm.complete(messages, schemas, profile.model || null, this.onChunk, {
          runId: this.log.runId,
          ...(this.sessionId ? { sessionId: this.sessionId } : {}),
          agent: profile.name,
          iteration: i,
        });
      } catch (error) {
        if (error instanceof LLMError) {
          this.log.emit("llm_error", {
            agent: profile.name,
            iteration: i,
            model,
            ...payloadFields(messages),
            message: error.message,
          });
        }
        throw error;
      }
      rep = this.hooks.runFilter(AFTER_LLM_REPLY, rep, {
        agent: profile.name,
        depth: this.depth,
      });
      if (
        rep.raw &&
        typeof rep.raw === "object" &&
        (rep.raw as { usageEstimated?: boolean }).usageEstimated
      ) {
        this.log.emit("usage_estimated", {
          agent: profile.name,
          iteration: i,
          outTokens: rep.usage.outputTokens,
        });
      }
      this.spend.addLlm(rep.usage);
      lastInputTokens = rep.usage.inputTokens;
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
        // O que respondeu de fato: com fallback por 429 difere do pedido.
        model: rep.model ?? model,
        provider: rep.provider,
        inTokens: rep.usage.inputTokens,
        outTokens: rep.usage.outputTokens,
        usd: Math.round(rep.usage.costUsd * 1e6) / 1e6,
        toolCalls: rep.toolCalls.map((c) => c.name),
        toolCallDetails: rep.toolCalls.map((c) => ({
          id: c.id,
          name: c.name,
          arguments: c.arguments,
        })),
        ...payloadFields(messages, rep.content),
      });

      if (rep.toolCalls.length === 0) {
        this.log.emit("agent_done", { agent: profile.name, iterations: i });
        const res: AgentResult = {
          ok: true,
          output: rep.content ?? "",
          iterations: i,
          reason: "completed",
        };
        this.hooks.notify(AGENT_DONE, res, { agent: profile.name });
        this.hooks.notify(AGENT_SETTLED, res, { agent: profile.name });
        return res;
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
      try {
        await this.runToolCalls(rep, tools, messages, profile.name);
      } catch (error) {
        // Débito #10: o assistant com tool_calls já está no histórico; se algo
        // (hook, ferramenta) lançar antes de todos os role:"tool", fecha o turno
        // com resultados sintéticos — senão loop.messages (que a sessão reusa como
        // continueFrom) leva tool_calls órfãos e a próxima chamada dá 400.
        closePartialTurn(messages, rep, error);
        throw error;
      }
      // Limite de exploração (emenda ADR-0007). Checado depois do turno fechar
      // (todos os role:"tool" no histórico), então encerrar aqui não deixa órfão.
      if (canWrite) {
        const { explorationNudgeAfter: nudgeAt, explorationStopAfter: stopAt } = this.compaction;
        if (stopAt > 0 && this.readStreak >= stopAt) {
          this.log.emit("exploration_limit", { agent: profile.name, reads: this.readStreak });
          const res: AgentResult = {
            ok: false,
            output: `limite de exploração: ${this.readStreak} leituras seguidas sem escrita`,
            iterations: i,
            reason: "exploration_limit",
          };
          this.hooks.notify(AGENT_SETTLED, res, { agent: profile.name });
          return res;
        }
        if (nudgeAt > 0 && this.readStreak >= nudgeAt && !this.nudged) {
          this.nudged = true;
          messages.push({ role: "user", content: explorationNudge(this.readStreak) });
          this.log.emit("exploration_nudge", { agent: profile.name, reads: this.readStreak });
        }
      }
    }
    this.log.emit("agent_max_iterations", { agent: profile.name });
    const res: AgentResult = {
      ok: false,
      output: "limite de iterações atingido",
      iterations: profile.maxIterations,
      reason: "max_iterations",
    };
    this.hooks.notify(AGENT_SETTLED, res, { agent: profile.name });
    return res;
  }

  /**
   * Classifica uma chamada que DE FATO executou (bloqueada por portão não conta)
   * pelo seu efeito (SPEC-0013 Q03): `write` marca `mutated`, zera a sequência
   * de leituras e rearma o aviso; `read` conta; `neutral` não faz nada.
   * `note_append` é neutro: é anotação de processo, não avanço no código;
   * contar como leitura puniria a disciplina de anotar que o perfil pede, e
   * zerar deixaria o agente driblar o limite anotando entre leituras.
   */
  private countExecuted(
    name: string,
    tools: ToolRegistry,
    args: Record<string, unknown>,
    result: string,
  ): void {
    if (name === NEUTRAL_TOOL) return;
    const effect = effectOf(tools.get(name), args, result);
    if (effect === "write") {
      this.mutated = true;
      this.readStreak = 0;
      this.nudged = false;
    } else if (effect === "read") {
      this.readStreak += 1;
    }
  }

  private async runToolCalls(
    rep: LLMReply,
    tools: ToolRegistry,
    messages: Message[],
    agent: string,
  ): Promise<void> {
    for (const call of rep.toolCalls) {
      let result: string;
      // SPEC-0004 §4: os args finais vão no ctx do AFTER_TOOL_CALL (o enricher
      // de lint precisa saber QUAL arquivo foi escrito).
      let finalArgs: unknown = call.arguments;
      if (this.hooks.hasGates()) {
        let parsed: Record<string, unknown> = {};
        try {
          parsed = JSON.parse(call.arguments) as Record<string, unknown>;
        } catch {
          parsed = {};
        }
        const decision = this.hooks.checkToolCall(call.name, parsed, {
          agent,
          depth: this.depth,
        });
        if (!decision.allow) {
          this.log.emit("tool_call_blocked", {
            agent,
            tool: call.name,
            reason: decision.reason,
          });
          // paridade loop.py::_execute_tool_call — o aviso de bloqueio é
          // early-return: NÃO passa pelo filtro AFTER_TOOL_CALL (que poderia
          // apagar/anotar o motivo que o modelo precisa ver).
          result = `BLOQUEADO por hook: ${decision.reason || "sem motivo informado"}`;
          this.log.emit("tool_call", {
            agent,
            tool: call.name,
            args: trim(call.arguments),
            result: trim(result),
          });
          messages.push({
            role: "tool",
            tool_call_id: call.id,
            name: call.name,
            content: result,
          });
          continue;
        }
        // paridade loop.py:175 — só conta a chamada que de fato executa
        this.spend.bump("toolCalls");
        finalArgs = decision.arguments ?? parsed;
        result = await tools.call(call.name, decision.arguments ?? parsed);
      } else {
        this.spend.bump("toolCalls");
        result = await tools.call(call.name, call.arguments);
      }
      if (typeof finalArgs === "string") {
        try {
          finalArgs = JSON.parse(finalArgs);
        } catch {
          finalArgs = {};
        }
      }
      // efeito sobre o resultado cru, antes de filtros que o anotem
      this.countExecuted(call.name, tools, asArgs(finalArgs), result);
      result = await this.hooks.runFilterAsync(AFTER_TOOL_CALL, result, {
        agent,
        tool: call.name,
        args: finalArgs,
      });
      result = capToolResult(result);
      this.log.emit("tool_call", {
        agent,
        tool: call.name,
        args: trim(call.arguments),
        result: trim(result),
      });
      messages.push({ role: "tool", tool_call_id: call.id, name: call.name, content: result });
    }
  }
}

function asArgs(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

/**
 * Campos de payload dos eventos `llm_call`/`llm_error` (SPEC-0013 Q09/D4):
 * por padrão só medidas e hash; o conteúdo vai apenas com `HX_LOG_PAYLOADS=1`
 * (a redação é do `EventLog`).
 */
function payloadFields(messages: Message[], output?: string | null): Record<string, unknown> {
  const serialized = JSON.stringify(messages);
  const fields: Record<string, unknown> = {
    inputMessages: messages.length,
    inputSha256: createHash("sha256").update(serialized).digest("hex"),
    inputChars: serialized.length,
  };
  if (output !== undefined) fields.outputChars = output?.length ?? 0;
  if (process.env.HX_LOG_PAYLOADS === "1") {
    fields.input = messages;
    if (output !== undefined) fields.output = output;
  }
  return fields;
}

function closePartialTurn(messages: Message[], rep: LLMReply, error: unknown): void {
  const answered = new Set(
    messages.filter((m) => m.role === "tool").map((m) => String(m.tool_call_id)),
  );
  const why = error instanceof Error ? error.message : String(error);
  for (const call of rep.toolCalls) {
    if (answered.has(call.id)) continue;
    messages.push({
      role: "tool",
      tool_call_id: call.id,
      name: call.name,
      content: `ERRO: turno interrompido antes deste resultado (${why})`,
    });
  }
}
