# SPEC-0005 — TypeScript rewrite, Phase 1: core and deterministic orchestrator

- **Status:** implemented
- **Date:** 2026-09-02
- **Scope:** reimplement in TypeScript (Bun runtime) the slice of SPEC-0001 — an
  `AgentLoop`, budget, `LLMClient`, `EventLog`, tools, gates and the deterministic state
  machine — passing the same acceptance criteria (A1–A9). It is the first of five phases;
  the others port SPEC-0002/0003/0004 and ADRs 0006/0008/0009.
- **Prior decision:** brainstorm of 2026-09-02. Clean cut: the Python is frozen as a
  reading reference, it does not run in parallel.

---

## 1. Goal

`hx` proved its value in its *design*, not in its language: 13 ADRs of settled decisions,
4 specs, 151 tests. The bet of this rewrite is about the ecosystem — TS/Node is where
Claude Code, Codex CLI, Anthropic's SDK and Ink live. Phase 1 rebuilds the core keeping
each ADR as an executable specification.

### What carries over (the real asset)

ADRs 0001–0011 and 0013 are **architectural** and carry over with no change of intent:
a single loop, deterministic orchestrator, skills with progressive disclosure, pluggable
`Operations`, CLIProxy as the model source, compaction, two budgets. The acceptance
criteria of SPEC-0001..0004 become the TS test targets.

### What changes

| Python | TypeScript (Bun) |
|---|---|
| `urllib.request` | `fetch` (native) |
| `tomllib` | `import cfg from "./config.toml"` (Bun native) |
| `subprocess` | `Bun.spawn` |
| `threading` + `ThreadPoolExecutor` | `async`/`await` + `Promise.all` |
| `pytest` | `bun test` (native) |
| `ruff` | `biome` (lint + format, single binary) |
| `mypy` | `tsc --noEmit` |
| "stdlib-only core" | **core with ZERO runtime dependencies** (Bun covers toml/fetch/spawn/test) |

### The ADR that dies

**ADR-0012 (threads vs asyncio) → status `substituído por SPEC-0005`.** It chose threads
*only* to avoid rewriting `AgentLoop`/`LLMClient`/`compaction` in async. In Bun, async is
the model — `spawn_team`, streaming and the concurrent TUI use `Promise.all` and
`AsyncIterable`, without the distinction. The underlying decision (do not block the main
thread while the worker runs) remains; the mechanism becomes trivial.

### Acceptance criteria (verifiable)

| # | Criterion | How to verify |
|---|---|---|
| A1 | A task runs end to end | `hx run "..."` returns `outcome: "completed"` |
| A2 | The flow is deterministic | `orchestrator/machine.ts` does not call `LLMClient` to transition state |
| A3 | Deterministic validation before any LLM reviewer | order of the states; `test/orchestrator/e2e-fake-llm.test.ts` |
| A4 | The budget cuts the run | `test/kernel/budget.test.ts`: exceeds `maxUsd` → `outcome: "halted_budget"`, `llmCalls <= 5` |
| A5 | Sub-agent with isolated context and reduced tools | `ToolRegistry.subset()` + `Budget.child()` |
| A6 | Skills cost no tokens until opened | `test/skills/loader.test.ts`: the catalog exposes only `name`+`description` |
| A7 | Reviewer from a different family than the coder | `e2e-fake-llm.test.ts` checks `modelsUsed` |
| A8 | Core testable without network and without a key | `bun test` passes offline |
| A9 | The harness validates itself | `bun run check` (= `bun test` + `tsc --noEmit` + `biome check`) green on its own repo |
| T1 | Zero runtime dependencies in Phase 1 | `package.json` `dependencies` empty; only `devDependencies` (`typescript`, `@biomejs/biome`) |
| T2 | `strict: true` in `tsconfig` and no implicit `any` | `tsc --noEmit` clean with `strict` |
| T3 | Behavior parity with the Python in the ported cases | each TS test references the equivalent Python test in `reference/tests/` |

### Out of scope in this phase

Advanced CLIProxy (per-provider prices/quota, soft warnings — Phase 2), Langfuse
observability (Phase 2), agentic mode + `spawn_team` + hooks + SSH/container `Operations`
(Phase 3), Ink TUI (Phase 4), microcompaction + context hygiene (Phase 5). The Phase 1
`LLMClient` already talks to CLIProxy and already does SSE streaming (it comes for free
with `fetch`), but without quota accounting — that is Phase 2.

---

## 2. Migration charter (spans the 5 phases)

**Runtime:** Bun (TS + test runner + bundler + `Bun.spawn` + `fetch` + `.toml` import, all
native). Node as a compatibility target is not a goal — the harness runs under Bun.

**Layout:** a single package. One `package.json`, everything in `src/`. It becomes a
monorepo only when there is a real second consumer (a published web frontend, a library)
— today there is a CLI and a TUI that share the core in the same process.

**The Python:** `git tag v0-python` on the current state (recoverable forever), then
`git mv harness/ reference/harness/` and `git mv tests/ reference/tests/`. One commit. The
TS starts clean in `src/`. `reference/` is deleted when the TS passes A1–A9 of all five
phases. `pyproject.toml` becomes `reference/pyproject.toml`.

**Modules (mirror the Python 1:1 — the ADRs map directly):**

```
src/
  kernel/
    loop.ts          AgentLoop (async)
    budget.ts        Budget, Spend, BudgetExceeded
    llm.ts           LLMClient (fetch → CLIProxy), Usage, LLMReply, LLMError
    events.ts        EventLog (JSONL append-only + subscribers)
  orchestrator/
    machine.ts       Orchestrator, RunState — máquina de estados
  tools/
    registry.ts      Tool, ToolRegistry (schemas, subset, call)
    fs.ts            Sandbox, read/write/edit/list
    search.ts        grep, findFiles
    shell.ts         runCommand (allowlist por prefixo)
    notes.ts         noteAppend, noteRead
    subagent.ts      delegate
  subagents/
    profiles.ts      AgentProfile, loadProfiles (.ai/agents/*.md)
  skills/
    loader.ts        Skill, loadSkills, catalog, skillOpen
  validation/
    gates.ts         GateResult, ValidationReport, runGates
  config.ts          Config.load (import de config.toml)
  cli.ts             hx run | check | doctor
test/                espelha src/; FakeLLM; alvo A1-A9 + T1-T3
reference/            harness/ + tests/ Python, read-only
```

**Phase queue** (each one: spec + plan + implementation):

| Phase | Ports | Target |
|---|---|---|
| **1 (this one)** | SPEC-0001 | A1–A9 |
| 2 | SPEC-0002 + ADR-0011 | B1–B12 (per-provider prices/quota, warnings, Langfuse) |
| 3 | ADR-0006/0008/0009 | agentic mode, `spawn_team`, hooks, `Operations` |
| 4 | SPEC-0003 + ADR-0012 | C1–C12 (Ink TUI, `AgentSession`, `Channel`, steering) |
| 5 | SPEC-0004 | D1–D12 (microcompaction, 6-section summary, skill manifest, diagnostics hook) |

**ADR-0015** (new, written in this phase): records the migration — the clean cut, Bun, the
death of ADR-0012, `reference/` + tag, and the rule that each phase only closes when the
criteria of the source spec pass in TS.

---

## 3. Contracts of the Phase 1 modules

TS signatures equivalent to the Python. `readonly` where the Python uses `@dataclass(frozen=True)`.

### `kernel/llm.ts`

```ts
export class LLMError extends Error {}

export interface Usage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number;
}

export interface LLMReply {
  content: string | null;
  toolCalls: { id: string; name: string; arguments: string }[];
  raw: unknown;
  usage: Usage;
  provider: string | null;
}

export interface LLMClientOpts {
  baseUrl?: string;          // default "http://127.0.0.1:8317/v1"
  apiKey?: string;
  defaultModel?: string;     // default "gpt-5.5"
  prices?: Record<string, { input: number; output: number }>;
  quotaMap?: Record<string, string>;
  temperature?: number;
  timeout?: number;          // ms
}

export class LLMClient {
  constructor(opts?: LLMClientOpts);
  complete(
    messages: Message[],
    tools?: ToolSchema[] | null,
    model?: string | null,
    onChunk?: ((delta: string) => void) | null,
  ): Promise<LLMReply>;
}
```

`fetch` with `AbortSignal.timeout(this.timeout)`. `onChunk` present → `stream: true` +
`stream_options: { include_usage: true }`, reads the body's `ReadableStream`, parses SSE
(`data: {json}\n\n`, ends with `data: [DONE]`), accumulates `content` and assembles
fragmented `toolCalls` by index. `costUsd` from `prices[model]` (default 0). HTTP != 2xx
or network failure → `throw new LLMError(...)`.

### `kernel/budget.ts`

```ts
export interface Budget {
  readonly maxUsd: number;
  readonly maxTokens: number;
  readonly maxLlmCalls: number;
  readonly maxWallSeconds: number;
  readonly maxToolCalls: number;
  readonly maxCorrectionLoops: number;
  readonly maxModelEscalations: number;
  readonly maxSubagentDepth: number;
  readonly maxSubscriptionCalls: Record<string, number>;   // { _default: 6 } por padrão
}

export function childBudget(b: Budget, fraction?: number): Budget;   // default 0.3

export class BudgetExceeded extends Error {
  constructor(readonly limit: string, readonly spent: number, readonly cap: number);
}

export class Spend {
  usd = 0; inputTokens = 0; outputTokens = 0; llmCalls = 0; toolCalls = 0;
  subscriptionCalls: Record<string, number> = {};
  correctionLoops = 0; escalations = 0;
  get tokens(): number;
  get elapsedSeconds(): number;
  addLlm(u: Usage): void;
  bumpSubscription(provider: string, amount?: number): void;
  check(b: Budget): void;   // lança BudgetExceeded
  toJSON(): Record<string, unknown>;
}
```

No `_lock` — Bun is single-threaded; `spawn_team` (Phase 3) uses `Promise.all` and each
child has its own `Spend` aggregated at the end. The Python's concurrency (which required a
lock) disappears.

### `kernel/events.ts`

```ts
export type EventSubscriber = (rec: Record<string, unknown>) => void;

export class EventLog {
  constructor(runDir: string, opts?: { echo?: boolean; subscribers?: EventSubscriber[] });
  readonly runId: string;   // = basename(runDir)
  subscribers: EventSubscriber[];
  emit(kind: string, fields?: Record<string, unknown>): void;
}
```

`emit` writes a JSON line to `events.jsonl` (`Bun.write` with append via `FileSink`),
includes `ts` and `runId` in every record (the lesson from the SPEC-0003 fix), and calls
each subscriber. A subscriber's exception → a line in `stderr`, never propagates.

### `kernel/loop.ts`

```ts
export interface AgentResult {
  ok: boolean;
  output: string;
  iterations: number;
  reason: string;   // "completed" | "budget_exceeded" | "max_iterations" | ...
}

export class AgentLoop {
  constructor(
    llm: LLMClient, log: EventLog, spend: Spend, budget: Budget,
    opts?: { depth?: number },
  );
  run(
    profile: AgentProfile, tools: ToolRegistry, task: string,
    opts?: { extraContext?: string; continueFrom?: Message[] },
  ): Promise<AgentResult>;
}
```

`continueFrom` explicit from the start (the Critical of SPEC-0003 is born resolved). Loop:
for each iteration up to `profile.maxIterations` — `spend.check(budget)`;
`llm.complete(...)`; `spend.addLlm`; if no `toolCalls` → return; otherwise run each tool via
`tools.call(...)`, append `role: "tool"`, carry on. A tool error is a return string, never
an exception that brings down the loop.

### `tools/registry.ts`

```ts
export interface Tool {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;   // JSON Schema
  readonly fn: (args: Record<string, unknown>) => string | Promise<string>;
  readonly mutates?: boolean;
  readonly dangerous?: boolean;
}

export class ToolRegistry {
  add(t: Tool): void;
  get(name: string): Tool | undefined;
  subset(names: string[]): ToolRegistry;   // lança se algum nome não existe
  names(): string[];
  schemas(): ToolSchema[];
  call(name: string, args: string | Record<string, unknown>): Promise<string>;
}
```

`call` does `JSON.parse` of a string, validates against the schema (minimum: required keys
present), runs, catches any throw and returns `"ERRO ...: <msg>"`.

### `config.ts`

```ts
export interface Config {
  projectRoot: string;
  models: Record<string, string>;
  budget: Budget;
  llm: { baseUrl: string; apiKeyEnv: string };
  prices: Record<string, { input: number; output: number }>;
  quota: Record<string, string>;
  gates: { name: string; cmd: string; enabled?: boolean }[];
  allowCommands: string[];
  reviewEnabled: boolean;
  // agentsDir, skillsDirs, runsDir, projectInstructions com defaults
}

export function loadConfig(root?: string): Config;   // import de <root>/config.toml
```

### `validation/gates.ts`, `orchestrator/machine.ts`, `skills/loader.ts`, `subagents/profiles.ts`

Direct ports. `runGates(gates, cwd, opts?)` runs each `cmd` via `Bun.spawn(["bash",
"-c", cmd])` (the POSIX `run_shell` of the ADR-0009 addendum — Git Bash on Windows), and
stops at the first one that fails. `Orchestrator.run(task)` implements `IMPLEMENT → VALIDATE →
CORRECT_CHECK → CORRECT ↺ → REVIEW → DONE`, no LLM decides a transition (A2).
`loadSkills` reads `*/SKILL.md`, minimal `key: value` frontmatter with no YAML lib.
`loadProfiles` reads `.ai/agents/*.md` likewise.

### `cli.ts`

`hx run "<task>" [--root .] [--budget-usd N] [--no-review]` · `hx check` · `hx doctor`.
No `--headless`/`--agentic`/TUI in this phase (Phase 3/4). `doctor` prints the wiring and
does a `fetch` on `{baseUrl}/models` with `Authorization` (the lesson from the `hx doctor`
fix).

---

## 4. Tests

`bun test`, offline. `FakeLLM` implements the same interface as `LLMClient` (a
`complete()` that returns scripted responses and records `modelsUsed`) — it is what made
the 151 Python tests run without network.

| File | Covers |
|---|---|
| `test/kernel/llm.test.ts` | fake HTTP server (`Bun.serve` on an ephemeral port): well-formed `toolCalls`, `usage`, SSE streaming, estimated `usage` fallback, `LLMError` on 5xx |
| `test/kernel/budget.test.ts` | circuit breaker by usd/tokens/calls; `childBudget` slices; per-provider quota (A4, A5) |
| `test/kernel/events.test.ts` | `runId` in every record; subscriber receives; a subscriber's exception goes to stderr |
| `test/kernel/loop.test.ts` | loop with `FakeLLM`: ends with no tool call; a tool error becomes text; `continueFrom` |
| `test/tools/*.test.ts` | sandbox contains the path; allowlist blocks; grep/findFiles |
| `test/skills/loader.test.ts` | catalog only name+description (A6); `skillOpen` loads the body |
| `test/validation/gates.test.ts` | stops at the first one that fails; disabled gate = skip |
| `test/orchestrator/e2e-fake-llm.test.ts` | full cycle IMPLEMENT→VALIDATE(fails)→CORRECT→REVIEW→DONE; `outcome: "completed"`; cross-family reviewer (A1, A3, A7); budget exceeded and stops (A4) |

Each TS test opens with a comment `// paridade: reference/tests/<arquivo>.py::<nome>`
pointing at the Python equivalent (T3).

---

## 5. Known risks

| Risk | Mitigation in this phase | Future mitigation |
|---|---|---|
| A silent port changes behavior | T3: every test references the Python equivalent; `e2e-fake-llm` replicates the script of the Python `test_ciclo_completo` | run both suites side by side in a CI during the migration |
| Bun changes the `.toml` import / unstable API | `config.ts` isolates the import in a single point; if it breaks, a minimal TOML parser (~40 lines) for the subset `config.toml` uses | pin the Bun version in `.bun-version` |
| "Zero dependencies" does not survive Phase 4 | Phases 1–3 stay zero-dep at runtime; `ink`+`react` come in only in Phase 4, documented in the charter | — |
| `Bun.spawn(["bash", ...])` on Windows depends on Git Bash | same premise as the ADR-0009 addendum, already accepted; `runGates` falls back to the system shell if `bash` is absent | — |
| Rewrite with no runnable harness for weeks | the cut was an explicit decision; `reference/` + tag `v0-python` guarantee full rollback; each phase delivers verifiable criteria, not a big-bang | — |
| Losing the context of the 13 ADRs in the head of whoever implements | ADR-0015 lists which ADRs each phase consumes; each phase's plans carry the relevant ADR | — |

---

## 6. First step (not implementation — it is the cut)

One commit, before any TS code:

```
git tag v0-python
git mv harness reference/harness
git mv tests reference/tests
git mv pyproject.toml reference/pyproject.toml
# .superpowers/, docs/, .ai/, config.toml, README.md ficam na raiz
```

`config.toml` **stays at the root** — it becomes the target of Bun's `import`. `.ai/`
(agents, skills, hooks) **stays at the root** — it is data, not code, and both
implementations read the same format.

Then: `bun init`, `tsconfig.json` with `strict`, `biome.json`, `package.json` with
`scripts.check = "bun test && tsc --noEmit && biome check"`.
