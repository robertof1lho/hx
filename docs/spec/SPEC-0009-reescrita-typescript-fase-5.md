# SPEC-0009 — TypeScript rewrite, Phase 5: context compaction

- **Status:** implemented
- **Date:** 2026-09-04
- **Depends on:** SPEC-0005..0008 (Phases 1-4, `main` `936bfb5`), ADR-0007 (compaction), ADR-0015 (charter).
- **Ports:** `reference/harness/kernel/compaction.py` + `reference/tests/test_compaction.py`.
- **Closes:** the ADR-0015 charter (5 phases, SPEC-0005..0009). After this phase: delete
  `reference/`, resume the "Phases 6+" backlog ([Gaps and triggers](../concepts/lacunas-e-gatilhos.md)).

---

## 1. Goal

Today the `AgentLoop` has no protection at all against overflowing the model's context
window — a long enough task (many correction cycles in deterministic mode, or the
`manager` coordinating several rounds of `delegate`/`spawn_team` in agentic mode) simply
breaks against the limit, without warning. ADR-0007 already decided the design (comparing
with Pi/pi.dev); this phase only ports the Python implementation already in production —
same trigger, same cut, same summary prompt.

**The trigger is deterministic, the summary uses an LLM.** `LLMReply.usage.inputTokens`
already comes for free in every response — comparing it against a configurable ceiling
does not need a token-counting library. Deciding *what to discard without losing relevant
information* is the only point that requires semantic understanding.

**The cut only happens at a complete turn boundary.** A turn = one assistant message (with
or without `tool_calls`) plus its `tool_result`s. Cutting in the middle would separate a
`tool_call` from its result — the next API call would reject the request.

### What carries over from Phases 1-4 (contract does not change)

`AgentLoop.run()` — the whole iteration structure, hooks, cancel/steering/onChunk
(SPEC-0008), `mutated`, budget — untouched. `Spend.addLlm()` already exists and is reused
by the summary call. `EventLog.emit()` already exists. No assertion of Phases 1-4 changes —
compaction is additive.

### What changes

| Module | Change |
|---|---|
| `src/kernel/compaction.ts` | **new** — `CompactionConfig`, `needsCompaction()`, `turnBoundaries()`, `compact()` — ports `compaction.py` |
| `src/kernel/loop.ts` | `AgentLoop` `opts` gains `compaction?: CompactionConfig`; `run()` tracks `lastInputTokens` between iterations and calls `needsCompaction`/`compact()` right after `spend.check`, before the steering drain |
| `src/config/index.ts` | `Config` gains `compaction: CompactionConfig`, read from `[context]` in `config.toml` |
| `config.toml` | new `[context]` block with the documented defaults |
| `src/orchestrator/machine.ts` | `runnerFor()` and `openSession()`'s `loopFactory` pass `compaction: this.cfg.compaction` when building `AgentLoop` |
| `docs/adr/ADR-0007-compactacao-de-contexto.md` | status → "ported to TS in SPEC-0009" |

### Acceptance criteria (verifiable, 1:1 with `test_compaction.py`)

| # | Criterion | How to verify |
|---|---|---|
| E1 | Below the ceiling it does not fire | `needsCompaction(50_000, cfg)` with `thresholdTokens: 200_000` → `false` |
| E2 | Above the ceiling it fires | `needsCompaction(250_000, cfg)` → `true` |
| E3 | `enabled: false` never fires, even with a tiny ceiling | `needsCompaction(999_999, { enabled: false, thresholdTokens: 1 })` → `false` |
| E4 | `turnBoundaries` points at each `assistant` message | 3 turns → 3 indices |
| E5 | `compact()` keeps the head (`system` + original task) intact | `out[0] === messages[0]`, `out[1] === messages[1]` |
| E6 | Keeps the last `keepLastTurns` turns verbatim in the tail | with `keepLastTurns: 3`, the last 6 elements (3 turns × 2 msgs) match the original exactly |
| E7 | Never separates a `tool_call` from its `tool_result` (structural property) | a validator that walks the whole output and confirms the pairing — not a specific case |
| E8 | Shrinks the list when there is enough middle | `out.length < messages.length`, and some element contains `"resumo de"` |
| E9 | Accounts for the summary call in `Spend` | `spend.llmCalls === 1`, `spend.inputTokens === 1000` (from the fake summarizer's usage) |
| E10 | Does nothing — does not even call the summarizer — if everything already fits in the tail | `out === messages` (same reference/content), `fake.calls === 0` |
| E11 | End to end: `AgentLoop` compacts on its own when it exceeds the ceiling, with no external request | `ScriptedLLM` forces a high `inputTokens` on the first 3 calls; a following call sent fewer messages than the peak — emits `context_compacted` |
| D-carry | Phases 1-4 do not regress | the ~172 existing tests pass without assertion changes; `AgentLoop` with `opts.compaction` absent uses the default `CompactionConfig` (`enabled: true, thresholdTokens: 200_000`) — no current test gets near that ceiling, so no observed behavior changes |
| T1 | Zero runtime dependencies | no token-counting lib; `compaction.ts` only uses the `usage.inputTokens` the API already returns |
| T2 | Strict, no implicit `any` | `tsc --noEmit` clean |
| T3 | Parity | `// paridade:` in `compaction.ts` and in the test |

---

## 2. Contracts of the modules

### `src/kernel/compaction.ts` (new — ports `compaction.py`)

```ts
// paridade: reference/harness/kernel/compaction.py
export interface CompactionConfig {
  enabled: boolean;
  thresholdTokens: number;
  keepLastTurns: number;
  summarizerModel: string | null; // null = usa o modelo do próprio agente
}

export const DEFAULT_COMPACTION: CompactionConfig = {
  enabled: true,
  thresholdTokens: 200_000,
  keepLastTurns: 6,
  summarizerModel: null,
};

export function needsCompaction(lastInputTokens: number, cfg: CompactionConfig): boolean {
  return cfg.enabled && lastInputTokens >= cfg.thresholdTokens;
}

// Índices de `messages` onde cada turno começa (uma mensagem `assistant`, com ou
// sem tool_calls). Cortar exatamente nesses pontos nunca separa um tool_call do
// seu tool_result, porque todo tool_result vem sempre depois do assistant que o
// pediu e antes do próximo assistant.
export function turnBoundaries(messages: Message[]): number[] {
  const out: number[] = [];
  messages.forEach((m, i) => {
    if (m.role === "assistant") out.push(i);
  });
  return out;
}

export async function compact(
  messages: Message[],
  llm: AgentLike,
  spend: Spend,
  cfg: CompactionConfig,
  log: EventLog,
  defaultModel: string | null,
): Promise<Message[]>;
```

**`compact()`** — ports `compaction.py::compact` line by line:
1. `messages.length < 2` → returns `messages` untouched.
2. `head = messages.slice(0, 2)` (system + original task — never compacted); `rest = messages.slice(2)`.
3. `boundaries = turnBoundaries(rest)`. `boundaries.length <= cfg.keepLastTurns` → `log.emit("compaction_skipped", { reason: "poucos_turnos", turns: boundaries.length })` and returns `messages` **without calling the LLM**.
4. `cut = boundaries[boundaries.length - cfg.keepLastTurns]`; `middle = rest.slice(0, cut)`, `tail = rest.slice(cut)`. `middle.length === 0` → returns `messages`.
5. `rep = await llm.complete([{role:"system", content: SUMMARIZER_SYSTEM}, {role:"user", content: render(middle)}], undefined, cfg.summarizerModel ?? defaultModel)`.
6. `spend.addLlm(rep.usage)`.
7. `summaryText = (rep.content ?? "").trim().slice(0, MAX_SUMMARY_CHARS)` (`MAX_SUMMARY_CHARS = 4_000`).
8. `summaryMsg = { role: "user", content: \`[resumo de ${middle.length} mensagens anteriores, compactadas automaticamente]\n${summaryText}\` }`.
9. `log.emit("compaction", { droppedMessages: middle.length, keptTurns: cfg.keepLastTurns, summaryTokens: rep.usage.outputTokens })`.
10. Returns `[...head, summaryMsg, ...tail]`.

`render(messages)` (private) — ports `_render`: `MAX_RENDER_CHARS_PER_MSG = 500`. For each
message: `assistant` with `tool_calls` → `[assistant chamou ferramentas: <nomes separados por vírgula>]` + (if it has `content`) `assistant: <content truncado>`; `tool` → `[resultado de <name>]: <content truncado>`; otherwise → `<role>: <content truncado>`. Joins with `\n`.

`SUMMARIZER_SYSTEM` (private, constant string) — the same instruction as the Python version
(translated, already in pt-BR in the original): summarizes the history to REPLACE the raw
one, as the agent's own working memory, not for human reading; preserves decisions and
why, errors and how they were solved, files/modules touched, facts so as not to repeat
work; discards tool outputs that have already served their purpose and exploration
without results; dense, no preamble.

### `src/kernel/loop.ts` (additive)

The `AgentLoop` constructor `opts` gains `compaction?: CompactionConfig`. Field
`readonly compaction: CompactionConfig` (default `DEFAULT_COMPACTION` when absent).

In `run()`: local variable `lastInputTokens = 0` at the top (reset on each `run()`,
together with `this.mutated = false`). Inside the `for`, **right after** the
`try { this.spend.check(this.budget); } catch (...) { ... }` block and **before** the
steering drain (`if (this.steering) { ... }`):

```ts
      if (needsCompaction(lastInputTokens, this.compaction)) {
        const before = messages.length;
        messages = await compact(
          messages, this.llm, this.spend, this.compaction, this.log,
          profile.model || this.llm.defaultModel || null,
        );
        if (messages.length < before) {
          this.log.emit("context_compacted", {
            agent: profile.name, before, after: messages.length,
          });
        }
        lastInputTokens = 0; // evita recompactar em loop se ainda ficou grande
      }
```

And right after `this.spend.addLlm(rep.usage);` (the same line where it already reads
`rep.usage` today): `lastInputTokens = rep.usage.inputTokens;`.

`this.messages = messages;` keeps being re-pointed after the `BEFORE_LLM_CALL` filter
(Phase 4) — compaction happens BEFORE that filter, so the list the filter receives is
already the post-compaction one; no change at the point where `this.messages` is
resynchronized.

**Byte-identical when `opts.compaction` is absent and no test gets near the ceiling:**
`DEFAULT_COMPACTION.thresholdTokens = 200_000`; the test `FakeLLM`s use
`usage.inputTokens` in the tens — `needsCompaction` never returns `true` in the ~172
current tests, `compact()` is never called, `lastInputTokens` is written but never read in
an observable way outside that guard.

### `src/config/index.ts` (additive)

```ts
export interface Config {
  // ... campos existentes ...
  compaction: CompactionConfig;
}
```

`loadConfig()`: `compaction: compactionFromToml(raw.context ?? {})`, where
`compactionFromToml` follows the same pattern as `budgetFromToml` (snake_case →
camelCase, applied over `DEFAULT_COMPACTION`). `RawConfig` gains
`context?: { enabled?: boolean; threshold_tokens?: number; keep_last_turns?: number; summarizer_model?: string }`.

### `config.toml` (additive)

```toml
[context]
# Compactação de contexto (ADR-0007). Gatilho determinístico: compara
# input_tokens da última resposta contra threshold_tokens. O que descartar usa
# o próprio LLM do agente (ou summarizer_model, se definido) — resumo denso,
# não para leitura humana.
enabled          = true
threshold_tokens = 200000
keep_last_turns  = 6
# summarizer_model = "gpt-5.5"   # comentado = usa o modelo do próprio agente
```

### `src/orchestrator/machine.ts` (additive, 2 points)

`runnerFor()`: `new AgentLoop(this.llm, this.log, this.spend, budget, { depth, hooks: this.hooks, compaction: this.cfg.compaction })`.

`openSession()`'s `loopFactory`: `new AgentLoop(this.llm, this.log, this.spend, this.cfg.budgetAgentic, { depth: 0, hooks: this.hooks, cancel, onChunk, steering, compaction: this.cfg.compaction })`.

---

## 3. Tests

| File | Ports | Covers |
|---|---|---|
| `test/kernel/compaction.test.ts` | `test_compaction.py` (all cases except the end-to-end one) | E1-E10 |
| `test/kernel/loop.test.ts` (addition) | `test_compaction.py::test_loop_compacta_sozinho...` | E11 — `AgentLoop` with `compaction` configured and a `ScriptedLLM` that forces a high `inputTokens` on the first 3 responses; confirms that a later call sent fewer messages than the peak and that `context_compacted` was emitted |
| `test/config.test.ts` (addition) | — | `[context]` read from the TOML with `snake_case`; defaults when the section is missing |

`bun run check` green at the end. No test of Phases 1-4 changes an assertion.

---

## 4. Known risks (inherited from ADR-0007, no change in the port)

1. **It is not a savings measure.** `[budget].maxUsd`/`maxTokens` remain cumulative —
   compacting reduces the size of ONE request, not the total spend; the summary call is an
   extra call, accounted for.
2. **Generic `threshold_tokens`.** The default (200k) is conservative; a model with a 1M
   window may compact too early. Detecting the real window per model stays as a future
   trigger (not implemented now, same as the Python version).
3. **Accepted risk of the summary.** It is generated by an LLM; it may, in theory, discard
   something relevant that was not captured by the summary prompt. Existing mitigation:
   the `note_append` (scratchpad) discipline for important decisions.
4. **Interaction with Phase 4 (live session).** Compaction makes long interactive sessions
   more robust (risk #4 of SPEC-0008 §4), but it is not automatic just by existing — if
   `[context].enabled = false` in a project, the old risk remains. Changing that default is
   not a requirement of this phase.

---

## 5. First step

```bash
git switch -c ts-fase-5
```

Then: `writing-plans` from this spec.
