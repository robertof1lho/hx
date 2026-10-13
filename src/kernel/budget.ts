// paridade: reference/harness/kernel/budget.py
export interface Usage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
  /** Parte de `inputTokens` servida do cache do provedor (`cached_tokens`). */
  readonly cachedInputTokens?: number;
  /** Parte de `inputTokens` escrita no cache do provedor (criação de cache). */
  readonly cacheCreationInputTokens?: number;
  /** `false` quando o modelo não tem preço: `costUsd` 0 não é custo zero. */
  readonly costKnown?: boolean;
}

export interface Budget {
  readonly maxUsd: number;
  readonly maxTokens: number;
  readonly maxLlmCalls: number;
  readonly maxWallSeconds: number;
  /**
   * SPEC-0013 Q51: segundos sem NENHUM evento do run até pará-lo (`halted_idle`). 0 = desligado.
   * Vigiado pelo watchdog do run (`kernel/idle.ts`), não por `check()`.
   */
  readonly maxIdleSeconds: number;
  readonly maxToolCalls: number;
  readonly maxCorrectionLoops: number;
  readonly maxModelEscalations: number;
  /**
   * ADR-0043: teto de segurança das rodadas de correção do `implement` (`[budget]
   * max_review_rounds`). As rodadas por revisão seguem enquanto o conjunto de critérios que falha
   * encolhe; este teto vale para todas, inclusive as de portão.
   */
  readonly maxReviewRounds: number;
  readonly maxSubagentDepth: number;
  readonly maxSubscriptionCalls: Record<string, number>;
  // Limiares SUAVES: cruzar emite budget_warning no EventLog e SEGUE. 0 = desligado.
  readonly warnUsd: number;
  readonly warnTokens: number;
}

// Tetos RÍGIDOS (abortam o run): 0 = desligado — e é o default. A proteção
// padrão é SUAVE (warnUsd/warnTokens): emite budget_warning e SEGUE.
// maxCorrectionLoops/maxModelEscalations/maxSubagentDepth são guardas
// estruturais do fluxo, não tetos de gasto — seguem ligados.
const DEFAULTS: Omit<Budget, "maxSubscriptionCalls"> = {
  maxUsd: 0,
  maxTokens: 0,
  maxLlmCalls: 0,
  maxWallSeconds: 0,
  maxIdleSeconds: 0,
  maxToolCalls: 0,
  maxCorrectionLoops: 3,
  maxModelEscalations: 1,
  maxReviewRounds: 8,
  maxSubagentDepth: 2,
  warnUsd: 0,
  warnTokens: 0,
};

function normSubs(value: unknown): Record<string, number> {
  if (typeof value === "number") return { _default: value };
  if (value && typeof value === "object") return { ...(value as Record<string, number>) };
  return { _default: 0 }; // teto rígido desligado por padrão (0 = off, ver check())
}

export function defaultBudget(overrides: Partial<Budget> = {}): Budget {
  const { maxSubscriptionCalls, ...rest } = overrides;
  return {
    ...DEFAULTS,
    ...rest,
    maxSubscriptionCalls: normSubs(maxSubscriptionCalls),
  };
}

export function childBudget(b: Budget, fraction = 0.3): Budget {
  // Teto desligado (<= 0) no pai continua desligado no filho — nunca ressuscita
  // via piso mínimo.
  const scaledFloor = (v: number, floor: number) =>
    v <= 0 ? 0 : Math.max(floor, Math.floor(v * fraction));
  return {
    maxUsd: b.maxUsd <= 0 ? 0 : Math.round(b.maxUsd * fraction * 1e6) / 1e6,
    maxTokens: b.maxTokens <= 0 ? 0 : Math.floor(b.maxTokens * fraction),
    maxLlmCalls: scaledFloor(b.maxLlmCalls, 3),
    // SPEC-0013 Q51 (A38): o tempo de parede NÃO é fatiado — o filho que trabalha segue até
    // o teto do run (e o prazo herdado, Q20.3); quem para o filho parado é o watchdog ocioso.
    maxWallSeconds: b.maxWallSeconds,
    maxIdleSeconds: b.maxIdleSeconds,
    maxToolCalls: scaledFloor(b.maxToolCalls, 5),
    maxCorrectionLoops: 0,
    maxModelEscalations: 0,
    maxReviewRounds: 0,
    maxSubagentDepth: Math.max(0, b.maxSubagentDepth - 1),
    warnUsd: b.warnUsd <= 0 ? 0 : Math.round(b.warnUsd * fraction * 1e6) / 1e6,
    warnTokens: b.warnTokens <= 0 ? 0 : Math.floor(b.warnTokens * fraction),
    maxSubscriptionCalls: Object.fromEntries(
      Object.entries(b.maxSubscriptionCalls).map(([k, v]) => [
        k,
        v <= 0 ? 0 : Math.max(1, Math.floor(v / 2)),
      ]),
    ),
  };
}

// O `Spend` é compartilhado entre pai e filhos e cumulativo desde o início do run,
// então o teto do filho precisa ser ABSOLUTO no mesmo eixo: gasto atual + a fatia
// do filho, nunca acima do teto do pai (rede de segurança global). `childBudget`
// sozinho dá um teto absoluto pequeno (80 * 0.5 = 40) que um pai que já gastou 40
// esgota antes de o filho fazer uma única chamada.
export function childBudgetFrom(b: Budget, spend: Spend, fraction = 0.3): Budget {
  const c = childBudget(b, fraction);
  const from = (parentCap: number, share: number, spent: number) =>
    parentCap <= 0 ? 0 : Math.min(parentCap, spent + share);
  return {
    ...c,
    maxUsd: from(b.maxUsd, c.maxUsd, spend.usd),
    maxTokens: from(b.maxTokens, c.maxTokens, spend.tokens),
    maxLlmCalls: from(b.maxLlmCalls, c.maxLlmCalls, spend.llmCalls),
    maxToolCalls: from(b.maxToolCalls, c.maxToolCalls, spend.toolCalls),
    warnUsd: from(b.warnUsd, c.warnUsd, spend.usd),
    warnTokens: from(b.warnTokens, c.warnTokens, spend.tokens),
    maxSubscriptionCalls: Object.fromEntries(
      Object.entries(c.maxSubscriptionCalls).map(([k, v]) => {
        const parent = b.maxSubscriptionCalls[k] ?? 0;
        const spent = k === "_default" ? 0 : spend.subscriptionFor(k);
        return [k, k === "_default" ? v : from(parent, v, spent)];
      }),
    ),
  };
}

export function capFor(b: Budget, provider: string): number | undefined {
  return b.maxSubscriptionCalls[provider] ?? b.maxSubscriptionCalls._default;
}

export class BudgetExceeded extends Error {
  constructor(
    readonly limit: string,
    readonly spent: number,
    readonly cap: number,
  ) {
    super(`budget_exceeded: ${limit} (gasto=${spent} teto=${cap})`);
    this.name = "BudgetExceeded";
  }
}

export class Spend {
  usd = 0;
  inputTokens = 0;
  outputTokens = 0;
  llmCalls = 0;
  toolCalls = 0;
  correctionLoops = 0;
  escalations = 0;
  subscriptionCalls: Record<string, number> = {};
  /**
   * Estimativa de custo (preço de API) das chamadas `claude -p` sobre ASSINATURA
   * (`total_cost_usd` do cliente). Fica fora de `usd` e, portanto, do `maxUsd`:
   * a cota da assinatura é o recurso escasso e já tem teto próprio
   * (`maxSubscriptionCalls`). Ver ADR-0011, emenda de custo.
   */
  usdSubscription = 0;
  /** Tokens de entrada servidos do cache (subconjunto de `inputTokens`). */
  cachedInputTokens = 0;
  /** Tokens de entrada escritos no cache (subconjunto de `inputTokens`). */
  cacheCreationInputTokens = 0;
  /** Cai para `false` na primeira chamada de modelo sem preço (SPEC-0013 Q06). */
  usdKnown = true;
  private readonly startedAt = Date.now();
  /** Relógio de pausa do run (`kernel/pause.ts`): ms pausados; o tempo de parede o desconta. */
  private pauseClock: () => number = () => 0;
  private pauseBase = 0;

  /**
   * Liga o relógio de pausa (`hx pause`/`hx continue`). Só conta o que for pausado daqui em
   * diante: um `hx resume` que reabre a pasta não desconta pausas da sessão anterior.
   */
  setPauseClock(clock: () => number): void {
    this.pauseClock = clock;
    this.pauseBase = clock();
  }

  private gate: { checkpoint(agent?: string): Promise<void> } | null = null;

  /** Liga a pausa cooperativa (`kernel/pause-gate.ts`) deste run. */
  setGate(gate: { checkpoint(agent?: string): Promise<void> } | null): void {
    this.gate = gate;
  }

  /**
   * Fronteira do laço do agente: bloqueia enquanto o run está em pausa cooperativa (sem chamar o
   * modelo nem gastar orçamento). Sem gate (run governado, congelado de fora), não faz nada.
   */
  async checkpoint(agent?: string): Promise<void> {
    if (this.gate) await this.gate.checkpoint(agent);
  }

  /** Milissegundos pausados desde que o relógio foi ligado. */
  pausedMs(): number {
    return Math.max(0, this.pauseClock() - this.pauseBase);
  }

  /**
   * Custo EQUIVALENTE DE API do run inteiro (SPEC-0013 D1): `usd` (chamadas de
   * modelo medidas por token, com cache) + `usdSubscription` (estimativa de
   * `claude -p`). É o campo que `hx stats`/`hx eval` leem. Com `usdKnown: false`
   * é um PISO — chamadas de modelo sem preço entram como 0.
   */
  get usdEquivalent(): number {
    return this.usd + this.usdSubscription;
  }

  get tokens(): number {
    return this.inputTokens + this.outputTokens;
  }

  /** Tempo de parede do run SEM o tempo pausado (o que `maxWallSeconds` limita). */
  get elapsedSeconds(): number {
    return (Date.now() - this.startedAt - this.pausedMs()) / 1000;
  }

  addLlm(u: Usage): void {
    this.usd += u.costUsd;
    this.inputTokens += u.inputTokens;
    this.outputTokens += u.outputTokens;
    this.cachedInputTokens += u.cachedInputTokens ?? 0;
    this.cacheCreationInputTokens += u.cacheCreationInputTokens ?? 0;
    if (u.costKnown === false) this.usdKnown = false;
    this.llmCalls += 1;
  }

  bump(field: "toolCalls" | "correctionLoops" | "escalations", amount = 1): void {
    this[field] += amount;
  }

  bumpSubscription(provider: string, amount = 1): void {
    this.subscriptionCalls[provider] = (this.subscriptionCalls[provider] ?? 0) + amount;
  }

  subscriptionFor(provider: string): number {
    return this.subscriptionCalls[provider] ?? 0;
  }

  // Todo teto rígido: 0 (ou negativo) = desligado. Cruzar um teto ligado LANÇA
  // BudgetExceeded e aborta o run. Os limiares SUAVES vivem em warnings().
  check(b: Budget): void {
    if (b.maxUsd > 0 && this.usd >= b.maxUsd) {
      throw new BudgetExceeded("maxUsd", Math.round(this.usd * 1e4) / 1e4, b.maxUsd);
    }
    if (b.maxTokens > 0 && this.tokens >= b.maxTokens) {
      throw new BudgetExceeded("maxTokens", this.tokens, b.maxTokens);
    }
    if (b.maxLlmCalls > 0 && this.llmCalls >= b.maxLlmCalls) {
      throw new BudgetExceeded("maxLlmCalls", this.llmCalls, b.maxLlmCalls);
    }
    if (b.maxToolCalls > 0 && this.toolCalls >= b.maxToolCalls) {
      throw new BudgetExceeded("maxToolCalls", this.toolCalls, b.maxToolCalls);
    }
    if (b.maxWallSeconds > 0 && this.elapsedSeconds >= b.maxWallSeconds) {
      throw new BudgetExceeded(
        "maxWallSeconds",
        Math.round(this.elapsedSeconds * 10) / 10,
        b.maxWallSeconds,
      );
    }
    for (const [provider, used] of Object.entries(this.subscriptionCalls)) {
      const cap = capFor(b, provider);
      if (cap !== undefined && cap > 0 && used >= cap) {
        throw new BudgetExceeded(`maxSubscriptionCalls[${provider}]`, used, cap);
      }
    }
  }

  warnings(b: Budget): string[] {
    const out: string[] = [];
    if (b.warnUsd > 0 && this.usd >= b.warnUsd) out.push("warnUsd");
    if (b.warnTokens > 0 && this.tokens >= b.warnTokens) out.push("warnTokens");
    return out;
  }

  toJSON(): Record<string, unknown> {
    return {
      // Contrato estável de custo (ADR-0011, emenda): `usd` = medido por token (base do
      // maxUsd); `usdSubscription` = estimativa de `claude -p` fora do maxUsd;
      // `usdEquivalent` = usd + usdSubscription (o número a reportar/comparar).
      usd: Math.round(this.usd * 1e6) / 1e6,
      usdSubscription: Math.round(this.usdSubscription * 1e6) / 1e6,
      usdEquivalent: Math.round(this.usdEquivalent * 1e6) / 1e6,
      usdKnown: this.usdKnown,
      tokensCached: this.cachedInputTokens,
      tokensCacheCreation: this.cacheCreationInputTokens,
      tokensUncached: this.inputTokens - this.cachedInputTokens,
      // SPEC-0013 Q12.1: fração da entrada servida do cache; 0 sem entrada.
      cacheHitRate: this.inputTokens > 0 ? this.cachedInputTokens / this.inputTokens : 0,
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      tokens: this.tokens,
      llmCalls: this.llmCalls,
      toolCalls: this.toolCalls,
      subscriptionCalls: this.subscriptionCalls,
      correctionLoops: this.correctionLoops,
      escalations: this.escalations,
      elapsedS: Math.round(this.elapsedSeconds * 100) / 100,
      // `hx pause`: tempo congelado, fora do `elapsedS` (só aparece em run que foi pausado).
      ...(this.pausedMs() > 0 ? { pausedS: Math.round(this.pausedMs() / 100) / 10 } : {}),
    };
  }
}
