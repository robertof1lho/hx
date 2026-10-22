// decisão: ADR-0031 (limite de exploração só para quem escreve arquivo; turno final no limite)
import { createHash } from "node:crypto";
import {
  AFTER_LLM_REPLY,
  AFTER_TOOL_CALL,
  AGENT_DONE,
  AGENT_SETTLED,
  BEFORE_LLM_CALL,
  HookRegistry,
} from "../hooks/registry.ts";
import type { PermissionGate, ShellGuard } from "../permissions/auto.ts";
import type { AgentProfile } from "../subagents/profiles.ts";
import { type ToolContext, type ToolRegistry, aliasNote, effectOf } from "../tools/registry.ts";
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
// paridade: reference/harness/kernel/loop.py (pós-SPEC-0003, com hooks, sem compaction)
// O loop do agente. É UM só: agente principal e sub-agentes usam este código.
import { type ImageAttachment, payloadMessages, userContent } from "./images.ts";
import { LLMError, type LLMReply, type Message, type TraceContext } from "./llm.ts";
import { logPayloadsEnabled } from "./redact.ts";
import { DEFAULT_REPETITION, RepetitionDetector, repetitionWarning } from "./repetition.ts";

export type CancelLike = { readonly aborted: boolean };

/** Q17.2: truncamentos seguidos tolerados antes de encerrar com `truncated`. */
const MAX_TRUNCATIONS = 3;
const TRUNCATED_RESULT =
  "ERROR: your reply was cut off (finish_reason=length) before the tool call was complete; nothing was executed. Resend it in smaller parts (e.g. split a large write_file into several edit_file calls).";
const COMPLETE_TASK = "complete_task";
const COMPLETE_TASK_SCHEMA = {
  type: "function",
  function: {
    name: COMPLETE_TASK,
    description:
      "Finish the task. This is the only way to end your run: call it once the work is done, with a summary of what was done.",
    parameters: {
      type: "object",
      properties: {
        summary: {
          type: "string",
          description: "What was done; this text is your final output.",
        },
      },
      required: ["summary"],
    },
  },
};
/**
 * Cutucadas (`completion_nudge`) seguidas toleradas num perfil que exige `complete_task`; a
 * resposta seguinte sem ferramenta encerra com `stalled_no_tool_calls`. Um modelo que não chama
 * ferramenta depois de dois avisos não vai chamar no décimo (run 20261009T002344-b53543).
 */
export const MAX_STALLED_NUDGES = 2;
const STALLED = "stalled_no_tool_calls";
const COMPLETION_NUDGE =
  "[completion] A reply without tool calls does not end your run; only complete_task{summary} does. If the work is done, call complete_task now with the summary; otherwise continue with the next tool call.";

/** Limite que abriu o turno final, como o modelo o lê. */
function limitLabel(reason: string): string {
  if (reason === STALLED) {
    return "the stall limit (several replies in a row without any tool call or complete_task)";
  }
  return reason === "exploration_limit"
    ? "the exploration limit (too many reads in a row without a write)"
    : "your iteration limit";
}

/**
 * Q61 / ADR-0031: último turno do revisor no limite (sem ferramentas). Sem evidência vista = não
 * atendido, como no perfil do revisor: o turno final não pode virar aprovação por falta de leitura.
 */
function finalVerdictPrompt(reason: string): string {
  return [
    `[final verdict] You have reached ${limitLabel(reason)}; tools are no longer available.`,
    "Give your verdict now from what you have already seen in this run.",
    "A criterion is met only when you already saw the file:line that delivers it in this run;",
    "a criterion with no file:line evidence seen in this run is not met, and the verdict is then REJECTED.",
    "The first line is exactly APPROVED or REJECTED, with nothing else on it; below it, the reasons in Brazilian Portuguese, naming each criterion you could not verify.",
    // ADR-0043: o ledger por critério também sai no turno final (sem ele vale só a 1ª linha).
    "When the request asked for a criteria ledger, end with it, marking each criterion you could not verify as unmet with the file:line you were checking.",
  ].join(" ");
}

/**
 * ADR-0031: último turno de um perfil com `final_report: true` no limite. O pai recebe o relatório
 * (com o inacabado marcado) em vez de só "iteration limit reached"; perfil com `output_schema`
 * entrega o JSON do schema dizendo que não terminou, nunca um sucesso.
 */
function finalReportPrompt(reason: string, schema: boolean): string {
  const lines = [
    `[final report] You have reached ${limitLabel(reason)}; tools are no longer available and this reply ends your run.`,
    "Write your final report now, in the format your instructions ask for, from what you have already done and seen in this run.",
    "Mark every unfinished item as unfinished, with what remains and the next step; a step you did not verify counts as unfinished.",
  ];
  if (schema) {
    lines.push(
      "Reply with ONLY the JSON object your output_schema asks for (plain text, no code fences), filled to say the work is not done: never report success, a pass or an approval for work you did not finish or verify.",
    );
  }
  return lines.join(" ");
}

/** Desfecho de um turno de tools que encerra o agente (Q16/Q17/Q20). */
interface TurnStop {
  reason: string;
  output: string;
  ok: boolean;
}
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
    signal?: AbortSignal,
  ): Promise<LLMReply>;
  /** ADR-0043: modelo lembrado sem cota ou não servido (o `LLMClient` responde; falsos, não). */
  unavailable?(model: string): boolean;
}

/**
 * Skills eager que de fato entraram no prompt de sistema: os blocos `<skill name="X">` que
 * `withEagerSkills` (orquestrador e workers) acrescenta. Vão no `agent_start` para o observatório
 * contar carga eager separada de `skill_open`; uma eager ausente do catálogo não vira bloco.
 */
export function eagerSkillsIn(systemPrompt: string): string[] {
  const out: string[] = [];
  for (const m of systemPrompt.matchAll(/^<skill name="([^"\n]+)">$/gm)) {
    const name = m[1];
    if (name !== undefined && !out.includes(name)) out.push(name);
  }
  return out;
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
  return `${kept}\n…[truncated: original result had ${result.length} chars; only the first ${MAX_TOOL_RESULT_CHARS} are shown. Narrow the call (smaller range, more specific pattern) to see the rest.]`;
}

// Limite de exploração: ferramenta que não conta nem como leitura nem como escrita.
const NEUTRAL_TOOL = "note_append";

/**
 * Aviso de exploração. `scope` = caminhos da fase confinada (PLAN, SPEC-0013 Q36): lá não há
 * "edição" a fazer, o que se cobra é o arquivo de plano.
 */
function explorationNudge(reads: number, stopAt: number, scope: readonly string[] | null): string {
  const ending =
    stopAt > 0
      ? `If you keep reading, your run ends with exploration_limit at ${stopAt} reads without a write.`
      : "If you keep reading without writing, your run may be ended.";
  if (scope) {
    return [
      `[exploration] You made ${reads} read calls in a row without a write.`,
      `Stop exploring: write the plan file (${scope.join(", ") || "nothing"}) now with write_file/edit_file using what you already know.`,
      ending,
    ].join(" ");
  }
  return [
    `[exploration] You made ${reads} read calls in a row without a write.`,
    "Stop exploring: make the edit now with write_file/edit_file using what you already know,",
    "or, if the code already satisfies the task, answer without tool calls stating",
    '"already satisfied" with file:line evidence.',
    ending,
  ].join(" ");
}

/**
 * Auditoria de desfechos D1: a última chamada de um IMPLEMENT/CORRECT que bateu no limite de
 * exploração sem ter escrito nada (9 runs morreram assim entre 40 s e 5 min; relançadas no
 * `--agentic`, concluíram). Um turno a mais, com as mesmas ferramentas.
 */
function explorationLastCallPrompt(reads: number): string {
  return [
    `[exploration] Last call: you made ${reads} read calls in a row and nothing has been changed yet.`,
    "In this reply, make the change the task asks for with your file-editing tools (write_file/edit_file), using what you already know.",
    "If something blocks the change, reply without tool calls and state what blocks it, with file:line evidence.",
    "A reply that writes no file ends your run with exploration_limit.",
  ].join(" ");
}

/**
 * Aviso de exploração no modo `tool_result`: uma linha curta no fim do resultado da leitura que
 * cruza o limiar — o modelo a vê no mesmo turno, sem mensagem `user` extra.
 */
function explorationNudgeLine(
  reads: number,
  stopAt: number,
  scope: readonly string[] | null,
): string {
  const ending = stopAt > 0 ? `at ${stopAt} the run stops.` : "keep reading and the run may end.";
  const action = scope
    ? `write the plan file (${scope.join(", ") || "nothing"}) now with write_file/edit_file`
    : 'make the edit now with write_file/edit_file, or answer "already satisfied" with file:line evidence';
  return `\n\n[exploration] ${reads} reads without a write — ${action}; ${ending}`;
}

/**
 * Ferramentas que escrevem arquivo (`writesFiles`) e, quando TODAS estão confinadas, a união dos
 * seus escopos. `null` em `writers` = agente sem escrita de arquivo: fora do limite de exploração.
 */
function fileWriters(tools: ToolRegistry): { writers: boolean; scope: readonly string[] | null } {
  const writers = tools
    .names()
    .map((n) => tools.get(n))
    .filter((t) => t?.writesFiles === true);
  if (writers.length === 0) return { writers: false, scope: null };
  const confined = writers.every((t) => t?.writeScope !== undefined);
  const scope = confined ? [...new Set(writers.flatMap((t) => t?.writeScope ?? []))] : null;
  return { writers: true, scope };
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
  /** Janela de contexto por id de modelo (só os declarados em `[model_catalog]`). */
  readonly contextWindows: Readonly<Record<string, number>>;
  readonly sessionId?: string;
  messages: Message[] = [];
  mutated = false;
  /** Leituras executadas seguidas desde a última escrita (limite de exploração). */
  readStreak = 0;
  private nudged = false;
  /** Leituras desde que o aviso chegou ao modelo; `null` = sem aviso em aberto (medição). */
  private readsAfterNudge: number | null = null;
  /** Modo `tool_result`: o aviso foi entregue no turno em curso (o modelo ainda não o viu). */
  private nudgedThisTurn = false;
  /** Do `run()` em curso: o limite de exploração vale (agente escreve arquivo) e o escopo. */
  private explores = false;
  private writeScope: readonly string[] | null = null;
  readonly signal?: AbortSignal;
  readonly deadline?: number;
  /** Pausa (`hx pause`) já contada quando o prazo herdado foi dado. */
  private readonly pausedAtStart: number;
  /** SPEC-0013 Q55: modo `auto` — a política decide cada chamada (nenhum humano no caminho). */
  readonly permissions?: PermissionGate;
  private repetition = new RepetitionDetector();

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
      /** Janela de contexto por modelo; vai no `llm_call` para o observatório medir o uso. */
      contextWindows?: Readonly<Record<string, number>>;
      /** Id da sessão interativa — vai no TraceContext de cada chamada. */
      sessionId?: string;
      /** Q20: sinal repassado às tools; default = `cancel` quando ele é um AbortSignal. */
      signal?: AbortSignal;
      /** Q20: prazo absoluto (epoch ms); default = derivado de `budget.maxWallSeconds`. */
      deadline?: number;
      /** Q55: política do modo auto; ausente = modo strict (`ask` de hook vira BLOCKED). */
      permissions?: PermissionGate;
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
    this.contextWindows = opts.contextWindows ?? {};
    this.sessionId = opts.sessionId;
    this.signal = opts.signal ?? (opts.cancel instanceof AbortSignal ? opts.cancel : undefined);
    this.deadline = opts.deadline;
    this.permissions = opts.permissions;
    this.pausedAtStart = spend.pausedMs();
  }

  /** Q20: prazo efetivo — o dado, ou o que resta de `maxWallSeconds`. */
  private effectiveDeadline(): number | undefined {
    // `hx pause`: o prazo herdado do pai (absoluto) anda junto com a pausa ocorrida desde então.
    if (this.deadline !== undefined)
      return this.deadline + (this.spend.pausedMs() - this.pausedAtStart);
    const wall = this.budget.maxWallSeconds;
    if (wall > 0) return Date.now() + (wall - this.spend.elapsedSeconds) * 1000;
    return undefined;
  }

  private settle(agent: string, res: AgentResult): AgentResult {
    if (res.ok) this.hooks.notify(AGENT_DONE, res, { agent });
    this.hooks.notify(AGENT_SETTLED, res, { agent });
    return res;
  }

  async run(
    profile: AgentProfile,
    tools: ToolRegistry,
    task: string,
    opts: {
      extraContext?: string;
      continueFrom?: Message[];
      images?: ImageAttachment[];
      /**
       * D1: no limite de exploração SEM nenhuma escrita neste run, um turno a mais com
       * `explorationLastCallPrompt` antes de encerrar (IMPLEMENT/CORRECT do workflow).
       */
      explorationLastCall?: boolean;
    } = {},
  ): Promise<AgentResult> {
    let messages: Message[] = opts.continueFrom ?? [
      { role: "system", content: profile.systemPrompt },
      {
        role: "user",
        // SPEC-0015 I1: imagens anexadas viram partes `image_url` da 1ª mensagem.
        content: userContent(
          (opts.extraContext ? `${opts.extraContext}\n\n` : "") + task,
          opts.images,
        ),
      },
    ];
    this.messages = messages;
    this.mutated = false;
    this.readStreak = 0;
    this.nudged = false;
    this.readsAfterNudge = null;
    this.nudgedThisTurn = false;
    this.repetition = new RepetitionDetector(profile.repetition ?? DEFAULT_REPETITION);
    let truncations = 0;
    /** D1: `available` = o turno extra ainda pode ser dado; `pending` = é o turno em curso. */
    let lastCall: "available" | "pending" | "spent" =
      opts.explorationLastCall === true ? "available" : "spent";
    /** Respostas seguidas sem ferramenta num perfil que exige complete_task. */
    let stalled = 0;
    const requireCompletion = profile.requireCompletion === true;
    // Agente sem ferramenta que escreve arquivo (reviewer, reader, test-runner) não tem "a edição"
    // a fazer — o limite de exploração não se aplica a ele, mesmo com `run_command` (ADR-0031).
    const { writers: canWrite, scope: writeScope } = fileWriters(tools);
    this.explores = canWrite;
    this.writeScope = writeScope;
    let lastInputTokens = 0;
    const schemas: unknown[] = tools.schemas();
    if (requireCompletion && !tools.get(COMPLETE_TASK)) schemas.push(COMPLETE_TASK_SCHEMA);
    const model = profile.model || this.llm.defaultModel || null; // `or` do Python: '' → default
    const warned = new Set<string>();
    const eager = eagerSkillsIn(profile.systemPrompt);
    this.log.emit("agent_start", {
      agent: profile.name,
      depth: this.depth,
      model,
      tools: tools.names(),
      ...(eager.length ? { eagerSkills: eager } : {}),
    });

    for (let i = 1; i <= profile.maxIterations; i++) {
      // `hx pause` cooperativo: espera aqui, antes de qualquer chamada ao modelo.
      await this.spend.checkpoint(profile.name);
      if (this.cancel?.aborted) {
        this.log.emit("interrupted", { agent: profile.name, iteration: i });
        const res: AgentResult = {
          ok: false,
          output: "interrupted by the user",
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
            output: `stopped by budget: ${e.message}`,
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

      // Q18: orçamento visível a partir de 50% — anexado ao FIM (prefixo intacto).
      if (2 * i >= profile.maxIterations) {
        messages.push({
          role: "user",
          content: `<budget>${i}/${profile.maxIterations} iterations</budget>`,
        });
      }

      messages = this.hooks.runFilter(BEFORE_LLM_CALL, messages, {
        agent: profile.name,
        depth: this.depth,
      });
      // BEFORE_LLM_CALL pode devolver uma lista NOVA; re-aponta this.messages
      // para a que o loop de fato continua a .push()-ar (contrato de resume da TUI).
      this.messages = messages;

      // Chamada em voo: sem este marco, uma espera longa (372 s no run de6685) parecia travamento.
      // O observatório pareia com o llm_call/llm_error seguinte do mesmo agente.
      this.log.emit("llm_start", { agent: profile.name, iteration: i, model });
      let rep: LLMReply;
      try {
        rep = await this.llm.complete(
          messages,
          schemas,
          profile.model || null,
          this.onChunk,
          {
            runId: this.log.runId,
            ...(this.sessionId ? { sessionId: this.sessionId } : {}),
            agent: profile.name,
            iteration: i,
          },
          // Trilha S1: o abort cancela a requisição em curso (não espera o llm.timeoutS).
          this.signal,
        );
      } catch (error) {
        // Trilha S1: requisição cancelada pelo abort → o agente para como interrompido.
        if (this.cancel?.aborted || this.signal?.aborted) {
          this.log.emit("interrupted", { agent: profile.name, iteration: i });
          const res: AgentResult = {
            ok: false,
            output: "interrupted by the user",
            iterations: i,
            reason: "interrupted",
          };
          this.hooks.notify(AGENT_SETTLED, res, { agent: profile.name });
          return res;
        }
        if (error instanceof LLMError) {
          this.log.emit("llm_error", {
            agent: profile.name,
            iteration: i,
            model,
            ...payloadFields(messages),
            message: error.operatorMessage,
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
      const served = rep.model ?? model;
      const contextWindow = served ? this.contextWindows[served] : undefined;
      this.log.emit("llm_call", {
        agent: profile.name,
        iteration: i,
        // O que respondeu de fato: com fallback por 429 difere do pedido.
        model: served,
        // Q54: pedido × servido, duração e cache por chamada (antes só no agregado do run_end).
        requestedModel: rep.requestedModel ?? model,
        ...(rep.durationMs !== undefined ? { durationMs: rep.durationMs } : {}),
        provider: rep.provider,
        inTokens: rep.usage.inputTokens,
        outTokens: rep.usage.outputTokens,
        ...(rep.usage.cachedInputTokens ? { cachedTokens: rep.usage.cachedInputTokens } : {}),
        ...(rep.usage.cacheCreationInputTokens
          ? { cacheCreationTokens: rep.usage.cacheCreationInputTokens }
          : {}),
        // Uso do contexto no observatório: o teto da compactação (só com ela ligada) e a
        // janela do modelo (só quando declarada no catálogo).
        ...(this.compaction.enabled ? { compactAtTokens: this.compaction.thresholdTokens } : {}),
        ...(contextWindow !== undefined ? { contextWindow } : {}),
        usd: Math.round(rep.usage.costUsd * 1e6) / 1e6,
        toolCalls: rep.toolCalls.map((c) => c.name),
        toolCallDetails: rep.toolCalls.map((c) => ({
          id: c.id,
          name: c.name,
          arguments: c.arguments,
        })),
        // ADR-0042: esforço enviado ao modelo que respondeu; null = padrão do provedor.
        effort: rep.effort ?? null,
        // `stop`, `length`, `tool_calls`… do provedor; null se ausente (Q17).
        finishReason: rep.finishReason ?? null,
        ...payloadFields(messages, rep.content),
      });

      const finishReason = rep.finishReason ?? null;
      if (finishReason === "length") {
        // Q17.2: turno cortado — nenhuma tool executa; cada uma recebe erro sintético.
        truncations += 1;
        this.log.emit("tool_call_truncated", {
          agent: profile.name,
          iteration: i,
          tools: rep.toolCalls.map((c) => c.name),
        });
        if (rep.toolCalls.length > 0) {
          messages.push(assistantTurn(rep));
          for (const c of rep.toolCalls) {
            messages.push({
              role: "tool",
              tool_call_id: c.id,
              name: c.name,
              content: TRUNCATED_RESULT,
            });
          }
        } else {
          messages.push({ role: "assistant", content: rep.content ?? "" });
          messages.push({ role: "user", content: TRUNCATED_RESULT });
        }
        if (truncations >= MAX_TRUNCATIONS) {
          return this.settle(profile.name, {
            ok: false,
            output: `reply cut off ${truncations} times in a row (finish_reason=length)`,
            iterations: i,
            reason: "truncated",
          });
        }
        continue;
      }
      truncations = 0;

      if (lastCall === "pending" && rep.toolCalls.length === 0) {
        // D1: a última chamada respondeu sem escrever — encerra como antes, com o que o modelo
        // disse (o bloqueio, se nomeou um) no lugar da frase genérica.
        const text = rep.content ?? "";
        messages.push({ role: "assistant", content: text });
        this.log.emit("exploration_limit", {
          agent: profile.name,
          reads: this.readStreak,
          lastCall: true,
        });
        return this.endAtLimit(profile, messages, {
          ok: false,
          output: text.trim()
            ? `exploration limit: no write after the last call. Agent: ${text.trim()}`
            : `exploration limit: ${this.readStreak} reads in a row without a write`,
          iterations: i,
          reason: "exploration_limit",
        });
      }

      if (rep.toolCalls.length === 0 && requireCompletion) {
        // Q17.3: perfil exige complete_task — texto sem tool não encerra.
        messages.push({ role: "assistant", content: rep.content ?? "" });
        stalled += 1;
        if (stalled > MAX_STALLED_NUDGES) {
          // Modelo que não age (run 20261009T002344-b53543: 14 respostas sem ferramenta): para,
          // sem concluir. Só o final_report ganha o turno final; o final_verdict não — um juiz
          // que travou não pode virar veredito (ADR-0034: juiz que não decide não conclui).
          this.log.emit("agent_stalled", {
            agent: profile.name,
            model: rep.model ?? model,
            turns: stalled,
            iteration: i,
          });
          const res: AgentResult = {
            ok: false,
            output: `stalled: ${stalled} replies in a row without a tool call or complete_task`,
            iterations: i,
            reason: STALLED,
          };
          if (profile.finalReport === true) return this.endAtLimit(profile, messages, res);
          this.hooks.notify(AGENT_SETTLED, res, { agent: profile.name });
          return res;
        }
        messages.push({ role: "user", content: COMPLETION_NUDGE });
        this.log.emit("completion_nudge", { agent: profile.name, iteration: i });
        continue;
      }

      if (rep.toolCalls.length > 0) stalled = 0;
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

      messages.push(assistantTurn(rep));
      let stop: TurnStop | null;
      try {
        stop = await this.runToolCalls(
          rep,
          tools,
          messages,
          profile.name,
          requireCompletion,
          profile.authority === true,
        );
      } catch (error) {
        // Débito #10: o assistant com tool_calls já está no histórico; se algo
        // (hook, ferramenta) lançar antes de todos os role:"tool", fecha o turno
        // com resultados sintéticos — senão loop.messages (que a sessão reusa como
        // continueFrom) leva tool_calls órfãos e a próxima chamada dá 400.
        closePartialTurn(messages, rep, error);
        throw error;
      }
      if (stop) {
        closePartialTurn(messages, rep, stop.reason);
        if (stop.ok) this.log.emit("agent_done", { agent: profile.name, iterations: i });
        return this.settle(profile.name, { ...stop, iterations: i });
      }
      // Aviso entregue no resultado de uma leitura deste turno: a contagem "depois do aviso"
      // começa agora, quando o modelo passa a vê-lo.
      if (this.nudgedThisTurn) {
        this.nudgedThisTurn = false;
        if (this.readsAfterNudge !== null) this.readsAfterNudge = 0;
      }
      // D1: o turno da última chamada passou; com escrita, `readStreak` zerou e o run segue.
      if (lastCall === "pending") lastCall = "spent";
      // Limite de exploração (emenda ADR-0007). Checado depois do turno fechar
      // (todos os role:"tool" no histórico), então encerrar aqui não deixa órfão.
      if (canWrite) {
        const {
          explorationNudgeAfter: nudgeAt,
          explorationStopAfter: stopAt,
          explorationNudge: mode,
        } = this.compaction;
        if (stopAt > 0 && this.readStreak >= stopAt && lastCall === "available" && !this.mutated) {
          // D1: nada escrito ainda — uma última chamada antes de encerrar (só uma por run).
          lastCall = "pending";
          messages.push({ role: "user", content: explorationLastCallPrompt(this.readStreak) });
          this.log.emit("exploration_last_call", {
            agent: profile.name,
            reads: this.readStreak,
            iteration: i,
          });
          continue;
        }
        if (stopAt > 0 && this.readStreak >= stopAt) {
          this.log.emit("exploration_limit", { agent: profile.name, reads: this.readStreak });
          const res: AgentResult = {
            ok: false,
            output: `exploration limit: ${this.readStreak} reads in a row without a write`,
            iterations: i,
            reason: "exploration_limit",
          };
          return this.endAtLimit(profile, messages, res);
        }
        if (mode === "user_message" && nudgeAt > 0 && this.readStreak >= nudgeAt && !this.nudged) {
          this.nudged = true;
          this.readsAfterNudge = 0;
          messages.push({
            role: "user",
            content: explorationNudge(this.readStreak, stopAt, writeScope),
          });
          this.log.emit("exploration_nudge", {
            agent: profile.name,
            mode,
            reads: this.readStreak,
            threshold: nudgeAt,
          });
        }
      }
    }
    this.log.emit("agent_max_iterations", { agent: profile.name });
    return this.endAtLimit(profile, messages, {
      ok: false,
      output: "iteration limit reached",
      iterations: profile.maxIterations,
      reason: "max_iterations",
    });
  }

  /**
   * Fim por limite (iterações ou exploração). Perfil com `final_verdict`/`final_report` ganha um
   * último turno sem ferramentas; os demais (e um run cancelado) saem com `limit` como está.
   */
  private async endAtLimit(
    profile: AgentProfile,
    messages: Message[],
    limit: AgentResult,
  ): Promise<AgentResult> {
    const wantsTurn = profile.finalVerdict === true || profile.finalReport === true;
    if (wantsTurn && !this.cancel?.aborted && !this.signal?.aborted) {
      return this.finalTurn(profile, messages, limit);
    }
    this.hooks.notify(AGENT_SETTLED, limit, { agent: profile.name });
    return limit;
  }

  /**
   * Q61 / ADR-0031: último turno SEM ferramentas no limite. Com `final_verdict` (o revisor) pede o
   * veredito do que já viu e sai `ok` com `final_verdict` — antes, o revisor que gastava as
   * iterações lendo saía sem veredito; o veredito ainda passa pelo `parseVerdict` de quem chamou.
   * Com `final_report` pede o relatório com o inacabado marcado e sai `ok: false` com o motivo do
   * limite: o pai recebe o trabalho, e quem trata o motivo (NO_PROGRESS, SALVAGEABLE, o schema do
   * `runStructured`) continua vendo um agente que não concluiu.
   */
  private async finalTurn(
    profile: AgentProfile,
    messages: Message[],
    limit: AgentResult,
  ): Promise<AgentResult> {
    const verdict = profile.finalVerdict === true;
    messages.push({
      role: "user",
      content: verdict
        ? finalVerdictPrompt(limit.reason)
        : finalReportPrompt(limit.reason, profile.outputSchema !== undefined),
    });
    const iterations = limit.iterations + 1;
    const rep = await this.llm.complete(
      messages,
      null,
      profile.model || null,
      this.onChunk,
      {
        runId: this.log.runId,
        ...(this.sessionId ? { sessionId: this.sessionId } : {}),
        agent: profile.name,
        iteration: iterations,
      },
      this.signal,
    );
    this.spend.addLlm(rep.usage);
    if (rep.provider) this.spend.bumpSubscription(rep.provider);
    const text = rep.content ?? "";
    messages.push({ role: "assistant", content: text });
    let res: AgentResult;
    if (verdict) {
      this.log.emit("agent_final_verdict", { agent: profile.name, limit: limit.reason });
      res = { ok: true, output: text, iterations, reason: "final_verdict" };
    } else {
      this.log.emit("agent_final_report", { agent: profile.name, limit: limit.reason });
      res = { ...limit, output: text.trim() ? text : limit.output, iterations };
    }
    this.hooks.notify(AGENT_SETTLED, res, { agent: profile.name });
    return res;
  }

  /**
   * Classifica uma chamada que DE FATO executou (bloqueada por portão não conta)
   * pelo seu efeito (SPEC-0013 Q03): `write` marca `mutated`, zera a sequência
   * de leituras e rearma o aviso; `read` conta; `neutral` não faz nada.
   * Devolve o sufixo do resultado: a linha de aviso no modo `tool_result` quando esta leitura
   * cruza o limiar, senão `""`.
   * `note_append` é neutro: é anotação de processo, não avanço no código;
   * contar como leitura puniria a disciplina de anotar que o perfil pede, e
   * zerar deixaria o agente driblar o limite anotando entre leituras.
   */
  private countExecuted(
    name: string,
    tools: ToolRegistry,
    args: Record<string, unknown>,
    result: string,
    agent: string,
  ): string {
    if (name === NEUTRAL_TOOL) return "";
    const effect = effectOf(tools.get(name), args, result);
    const {
      explorationNudgeAfter: nudgeAt,
      explorationStopAfter: stopAt,
      explorationNudge: mode,
    } = this.compaction;
    if (effect === "write") {
      if (this.readsAfterNudge !== null) {
        // Medição: leituras entre o aviso (visto pelo modelo) e a escrita que o atende.
        this.log.emit("exploration_nudge_resolved", {
          agent,
          mode,
          readsAfterNudge: this.nudgedThisTurn ? 0 : this.readsAfterNudge,
        });
      }
      this.mutated = true;
      this.readStreak = 0;
      this.nudged = false;
      this.readsAfterNudge = null;
      this.nudgedThisTurn = false;
      return "";
    }
    if (effect !== "read") return "";
    this.readStreak += 1;
    if (this.readsAfterNudge !== null) this.readsAfterNudge += 1;
    const crosses =
      mode === "tool_result" &&
      this.explores &&
      nudgeAt > 0 &&
      this.readStreak >= nudgeAt &&
      !this.nudged &&
      // como no modo `user_message`: a leitura que já atinge o corte não ganha aviso
      !(stopAt > 0 && this.readStreak >= stopAt);
    if (!crosses) return "";
    this.nudged = true;
    this.nudgedThisTurn = true;
    this.readsAfterNudge = 0;
    this.log.emit("exploration_nudge", {
      agent,
      mode,
      reads: this.readStreak,
      threshold: nudgeAt,
    });
    return explorationNudgeLine(this.readStreak, stopAt, this.writeScope);
  }

  private async runToolCalls(
    rep: LLMReply,
    tools: ToolRegistry,
    messages: Message[],
    agent: string,
    requireCompletion = false,
    /** Q55: perfil com `authority: true`. */
    authority = false,
  ): Promise<TurnStop | null> {
    let warn: { tool: string; count: number } | null = null;
    let completed: string | null = null;
    for (const raw of rep.toolCalls) {
      await this.spend.checkpoint(agent);
      // SPEC-0013 Q54.4 (2026-10-12): alias do CLIProxy com candidato único vira o nome real
      // ANTES de repetição, complete_task, hooks e permissão — um alias não contorna gate. A
      // mensagem `tool` mantém o nome do turno do assistente (`raw`) e leva a nota do nome real.
      const real = tools.resolveAlias(raw.name, requireCompletion ? [COMPLETE_TASK] : []);
      const call = real === undefined ? raw : { ...raw, name: real };
      const note = real === undefined ? "" : aliasNote(raw.name, real);
      if (real !== undefined) {
        this.log.emit("tool_alias_resolved", { agent, alias: raw.name, tool: real });
      }
      let result: string;
      // Q16: repetição idêntica consecutiva — a chamada do corte não executa.
      const verdict = this.repetition.observe(call.name, call.arguments);
      if (verdict === "stop") {
        const count = this.repetition.count;
        this.log.emit("repetition_limit", { agent, tool: call.name, count });
        return {
          ok: false,
          reason: "repetition_limit",
          output: `repetition limit: '${call.name}' called ${count} times in a row with the same arguments`,
        };
      }
      if (verdict === "warn") warn = { tool: call.name, count: this.repetition.count };
      if (requireCompletion && call.name === COMPLETE_TASK) {
        // Q17.3: o loop atende complete_task; o resumo é a saída do agente.
        const args = asArgs(safeParse(call.arguments));
        completed = typeof args.summary === "string" ? args.summary : "";
        pushTool(messages, raw, `ok${note}`);
        this.log.emit("tool_call", {
          agent,
          tool: call.name,
          args: trim(call.arguments),
          result: "ok",
        });
        continue;
      }
      const ctx: ToolContext = { agent };
      if (this.signal) ctx.signal = this.signal;
      const deadline = this.effectiveDeadline();
      if (deadline !== undefined) ctx.deadline = deadline;
      // SPEC-0004 §4: os args finais vão no ctx do AFTER_TOOL_CALL (o enricher
      // de lint precisa saber QUAL arquivo foi escrito).
      let finalArgs: unknown = call.arguments;
      let invalidJson: string | null = null;
      let parsed: Record<string, unknown> = {};
      const gated = this.hooks.hasGates() || this.permissions !== undefined;
      if (gated) {
        // Q19.2: JSON inválido NÃO vira `{}` diante do gate — devolve o mesmo
        // ERROR do ToolRegistry e o gate não é chamado.
        try {
          parsed = JSON.parse(call.arguments) as Record<string, unknown>;
        } catch (e) {
          invalidJson = `ERROR: arguments are not valid JSON (${String(e)})`;
        }
      }
      // paridade loop.py::_execute_tool_call — o aviso de bloqueio é early-return: NÃO
      // passa pelo filtro AFTER_TOOL_CALL (que poderia apagar/anotar o motivo que o
      // modelo precisa ver).
      const refuse = (blocked: string, reason: string | undefined) => {
        // `target`: o caminho ou comando bloqueado — o laço de correção o lista no próximo
        // handoff e decide se a rodada pode progredir (src/workflows/authority.ts).
        const target = blockedTarget(parsed);
        this.log.emit("tool_call_blocked", {
          agent,
          tool: call.name,
          reason,
          ...(target ? { target } : {}),
        });
        this.log.emit("tool_call", {
          agent,
          tool: call.name,
          args: trim(call.arguments),
          result: trim(blocked),
        });
        pushTool(messages, raw, blocked + note);
      };
      if (invalidJson !== null) {
        this.spend.bump("toolCalls");
        finalArgs = {};
        result = invalidJson;
      } else if (gated) {
        const decision = this.hooks.hasGates()
          ? this.hooks.checkToolCall(
              call.name,
              parsed,
              { agent, depth: this.depth },
              { collectAsk: this.permissions !== undefined },
            )
          : { allow: true, arguments: parsed };
        // Q55: `ask` de hook (destrutivo) só segue no modo auto, e lá a política decide.
        if (!decision.allow && !(decision.ask === true && this.permissions)) {
          refuse(blockedResult(decision.reason), decision.reason);
          continue;
        }
        const runArgs = decision.arguments ?? parsed;
        let guard: ShellGuard | null = null;
        if (this.permissions) {
          const gate = this.permissions.check(call.name, asArgs(runArgs), {
            agent,
            authority,
            ...(decision.allow
              ? {}
              : {
                  escalated:
                    decision.reason?.replace(/^BLOCKED:\s*/, "").trim() || "a hook flagged it",
                }),
          });
          if (!gate.allow) {
            refuse(gate.result, gate.result);
            continue;
          }
          ctx.permitted = true;
          // Emenda ADR-0024 (2026-10-13): o shell não contorna os caminhos protegidos — foto
          // antes, e o que o comando mudou neles é desfeito e volta BLOCKED.
          if (call.name === "run_command") {
            guard = this.permissions.guardShell?.({ agent, authority }) ?? null;
          }
        }
        // paridade loop.py:175 — só conta a chamada que de fato executa
        this.spend.bump("toolCalls");
        finalArgs = runArgs;
        result = await tools.call(call.name, runArgs, ctx);
        const undone = guard?.settle(String(asArgs(runArgs).command ?? "")) ?? null;
        if (undone !== null) {
          for (const b of undone.blocks) {
            this.log.emit("tool_call_blocked", {
              agent,
              tool: call.name,
              reason: b.reason,
              target: b.target,
            });
          }
          result = `${undone.result}\n\n[command output]\n${result}`;
        }
      } else {
        this.spend.bump("toolCalls");
        result = await tools.call(call.name, call.arguments, ctx);
      }
      // Q20: cancelamento ou prazo durante a tool encerram o agente; o turno é
      // fechado pelo chamador (closePartialTurn) para não deixar órfão.
      if (this.cancel?.aborted || this.signal?.aborted) {
        pushTool(messages, raw, capToolResult(result) + note);
        this.log.emit("tool_aborted", { agent, tool: call.name });
        return { ok: false, reason: "interrupted", output: "interrupted by the user" };
      }
      if (deadline !== undefined && Date.now() >= deadline) {
        pushTool(messages, raw, capToolResult(result) + note);
        this.log.emit("time_limit", { agent, tool: call.name });
        return {
          ok: false,
          reason: "time_limit",
          output: "run deadline (max_wall_seconds) exceeded",
        };
      }
      if (typeof finalArgs === "string") {
        try {
          finalArgs = JSON.parse(finalArgs);
        } catch {
          finalArgs = {};
        }
      }
      // efeito sobre o resultado cru, antes de filtros que o anotem
      const nudge = this.countExecuted(call.name, tools, asArgs(finalArgs), result, agent);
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
      pushTool(messages, raw, result + note + nudge);
    }
    if (completed !== null) return { ok: true, reason: "completed", output: completed };
    if (warn) {
      messages.push({
        role: "user",
        content: repetitionWarning(warn.tool, warn.count, this.repetition.config.stopAfter),
      });
      this.log.emit("repetition_warning", { agent, ...warn });
    }
    return null;
  }
}

/**
 * Resultado de uma chamada vetada por hook (PROMPTING.md: prefixo `BLOCKED:`).
 * Motivo que já começa com `BLOCKED:` vai verbatim — sem prefixo dobrado.
 */
export function blockedResult(reason: string | undefined): string {
  const why = reason?.trim() || "no reason given";
  return why.startsWith("BLOCKED:") ? why : `BLOCKED: hook: ${why}`;
}

function pushTool(messages: Message[], call: { id: string; name: string }, content: string): void {
  messages.push({ role: "tool", tool_call_id: call.id, name: call.name, content });
}

function assistantTurn(rep: LLMReply): Message {
  return {
    role: "assistant",
    content: rep.content,
    tool_calls: rep.toolCalls.map((c) => ({
      id: c.id,
      type: "function",
      function: { name: c.name, arguments: c.arguments },
    })),
  };
}

function safeParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}

/** Alvo de uma chamada bloqueada: `path` (ou `file_path`) das escritas, `command` do shell. */
function blockedTarget(args: Record<string, unknown>): string | undefined {
  for (const key of ["path", "file_path", "command"]) {
    const v = args[key];
    if (typeof v === "string" && v.trim() !== "") return v.trim();
  }
  return undefined;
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
  if (logPayloadsEnabled()) {
    // SPEC-0015 I1: imagem vai como {mime, bytes, sha256}, nunca os dados.
    fields.input = payloadMessages(messages);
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
      content: `ERROR: the turn was interrupted before this tool ran (${why}); nothing was executed.`,
    });
  }
}
