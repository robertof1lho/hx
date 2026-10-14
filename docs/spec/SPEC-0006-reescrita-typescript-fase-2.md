# SPEC-0006 — TypeScript rewrite, Phase 2: observability and budget warnings

- **Status:** implemented
- **Date:** 2026-09-03
- **Depends on:** SPEC-0005 (Phase 1, merged into `main` `de8984f`), ADR-0015 (rewrite charter).
- **Ports:** SPEC-0002 (CLIProxy + observability) — the part Phase 1 cut on purpose.

---

## 1. Goal

Phase 1 already absorbed almost all of SPEC-0002: `src/kernel/llm.ts` is `fetch` → CLIProxy
with SSE streaming, estimated cost from `[prices]` and `providerFor` by glob. **What is left
is what Phase 1 marked as "out of scope":**

1. **Langfuse exporter** coupled to the `EventLog` as a subscriber — mirrors `run_start` /
   `llm_call` / `run_end` into a self-hosted Langfuse. The SDK only loads when
   `[observability].enabled = true`; with it off (default), the core never touches
   `langfuse` and remains without runtime dependencies.
2. **Soft budget warnings** — crossing `warn_usd` / `warn_tokens` emits `budget_warning`
   in the `EventLog` **and the run continues**. It contrasts with the Phase 1 circuit
   breaker (`BudgetExceeded`), which stops.
3. **`kernel/quota.ts`** — extracts `providerFor` from `llm.ts` into its own module,
   completing the charter's module map (Phase 1 embedded it for convenience).
4. **`[observability]` section** in `config.ts` and the corresponding line in `hx doctor`.

None of this changes the contract of the `AgentLoop`, the orchestrator or the `LLMClient`.
`loop.ts` gains ~6 additive lines that can be switched off (the budget warning), without
altering any existing test assertion.

### What carries over from Phase 1 (not touched)

`LLMClient.complete()` and `LLMReply` — signature intact. The estimated cost already goes
into `report.json`. The per-provider quota is already counted in `Spend`
(`bumpSubscription`, `maxSubscriptionCalls`, `capFor`). Phase 2 only **factors out**
`providerFor` into `kernel/quota.ts` and re-exports it from `llm.ts` so as not to break
imports.

### What changes

| Module | Change |
|---|---|
| `src/kernel/quota.ts` | **new** — `providerFor(model, quotaMap)` moved from `llm.ts`; `llm.ts` now re-exports it |
| `src/kernel/budget.ts` | `Budget` gains `warnUsd`, `warnTokens` (default 0 = off); `DEFAULTS`, `childBudget` scale them; `Spend.warnings(b): string[]` |
| `src/kernel/loop.ts` | after `addLlm`, emits `budget_warning` once per crossed limit (dedupe via `Set`) and **carries on** |
| `src/observability/langfuse.ts` | **new** — `LangfuseExporter`, subscriber `(rec) => void`; `fromConfig(cfg)` does a dynamic `import("langfuse")` |
| `src/config/index.ts` | `RawConfig`/`Config` gain `observability`; defaults; `[budget] warn_usd`/`warn_tokens` in `budgetFromToml` |
| `src/orchestrator/machine.ts` | in the constructor, if `cfg.observability.enabled`, attaches `LangfuseExporter.fromConfig(cfg)` to the `EventLog`'s `subscribers` |
| `src/cli.ts` | `hx doctor` prints `observabilidade:` and `cota:` |
| `package.json` | `langfuse` in **`optionalDependencies`** — `dependencies` stays empty |

### Acceptance criteria (verifiable)

| # | Criterion | How to verify |
|---|---|---|
| B1 | The core remains without runtime dependencies | `package.json` `dependencies` empty; `langfuse` only in `optionalDependencies` |
| B2 | `LLMClient.complete()` keeps its signature; `LLMReply` unchanged | Phase 1 tests of `llm`/`loop`/`e2e` pass without changing assertions |
| B3 | The core runs offline, without the SDK | `bun test` green with `[observability].enabled = false` (default); no `import("langfuse")` executes |
| B4 | Estimated cost stays in `report.json` (Phase 1 regression) | `e2e-fake-llm.test.ts`: `spend.usd > 0` when `[prices]` covers the model |
| B5 | A soft warning is emitted without stopping the run | `test/kernel/loop.test.ts`: crossing `warnUsd` → `budget_warning` in the `EventLog`, the loop continues to its normal end |
| B6 | The warning is emitted once per limit, not on every iteration | same test: N iterations above the threshold → 1 `budget_warning` per limit |
| B7 | `providerFor` resolves by glob in map order; no match → `null` | `test/kernel/quota.test.ts`; `llm.ts` still exports `providerFor` (compat) |
| B8 | The exporter only imports the SDK when switched on | `test/observability/langfuse.test.ts`: fake client injected into the constructor; `run_start`→trace, `llm_call`→generation, `run_end`→update+flush; `fromConfig` is not called with `enabled=false` |
| B9 | `hx doctor` shows the observability and quota wiring | `test/cli.test.ts`: output contains `observabilidade:` and `cota:` |
| T1 | Zero runtime dependencies | same as B1 |
| T2 | `strict`, no implicit `any` | `tsc --noEmit` clean; `biome check` clean (`noExplicitAny: error`) |
| T3 | Parity with the Python in the ported cases | each TS test references the equivalent in `reference/tests/` (`test_observability.py`, `test_budget.py`, `test_quota.py`) |

### Out of scope in this phase

- `claude -p` / `ClaudeAgentRunner` / `ApiClaudeRunner` (`kernel/runners.py`) — Phase 3.
- Hooks, SSH/container operations — Phase 3.
- TUI (React Ink) — Phase 4.
- Microcompaction (`kernel/compaction.py`) — Phase 5.
- Validating the `LangfuseExporter` against a real Langfuse — manual post-merge
  validation, as SPEC-0002 did. The assumed contract is the v2 API:
  `client.trace(...).generation(...)`, `trace.update(...)`, `client.flush()`.

---

## 2. Contracts of the Phase 2 modules

### `src/kernel/quota.ts`

```ts
// paridade: reference/harness/kernel/quota.py
export function providerFor(model: string, quotaMap: Record<string, string>): string | null;
// primeiro padrão que casa vence, na ordem de inserção do objeto; sem match → null.
// implementação: new Bun.Glob(pattern).match(model) (idem Fase 1).
```

`src/kernel/llm.ts` removes the local definition and becomes:
`export { providerFor } from "./quota.ts";` — every existing import (`machine.ts`,
`loop.ts`, tests) remains valid with no change.

### `src/kernel/budget.ts` (additive)

```ts
export interface Budget {
  // … campos da Fase 1 …
  readonly warnUsd: number;     // 0 = desligado
  readonly warnTokens: number;  // 0 = desligado
}

const DEFAULTS = { /* … */ warnUsd: 0, warnTokens: 0 };

// childBudget: warnUsd = round6(b.warnUsd * fraction); warnTokens = floor(b.warnTokens * fraction)

class Spend {
  // …
  warnings(b: Budget): string[]; // limite entra na lista sse b.<limite> > 0 && spend.<métrica> >= b.<limite>
}
```

`warnings` does not throw and does not mutate. `check` (circuit breaker) stays exactly as
in Phase 1 — `warnings` is a parallel, independent query.

### `src/kernel/loop.ts` (additive, ~6 lines)

After `this.spend.addLlm(rep.usage)` and before `emit("llm_call")`:

```ts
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
```

`const warned = new Set<string>()` declared at the top of `run()`. No Phase 1 test
assertion changes (the existing tests use `warnUsd`/`warnTokens` = 0 by default).

### `src/observability/langfuse.ts`

```ts
// paridade: reference/harness/observability/langfuse.py
// Assinante do EventLog. O SDK só é importado em fromConfig().

export interface LangfuseClient {
  trace(args: { name: string; input?: unknown; metadata?: unknown }): LangfuseTrace;
  flush(): void | Promise<void>;
}
export interface LangfuseTrace {
  generation(args: {
    name: string; model: string;
    usage: { input: number; output: number };
    metadata?: unknown;
  }): void;
  update(args: { output?: unknown; metadata?: unknown }): void;
}

export class LangfuseExporter {
  constructor(client: LangfuseClient, runName?: string); // runName default "hx"
  static fromConfig(cfg: Config): Promise<LangfuseExporter>; // faz `import("langfuse")`
  readonly subscriber: (rec: Record<string, unknown>) => void; // o que entra em EventLog.subscribers
}
```

`subscriber(rec)`:
- `run_start` → `traces[runId] = client.trace({ name: runName, input: task, metadata: { runId } })`
- `llm_call` → `traces[runId]?.generation({ name: \`${agent}#${iteration}\`, model, usage: { input: inTokens, output: outTokens }, metadata: { usdEstimado: usd } })`
- `run_end` → `traces[runId]?.update({ output: outcome, metadata: spend })`; `delete traces[runId]`; `client.flush()`
- any client error is swallowed by the `try/catch` the `EventLog` already puts around each subscriber (Phase 1) — observability never brings down the run.

`fromConfig` reads `obs.hostEnv` / `obs.publicKeyEnv` / `obs.secretKeyEnv` from
`process.env`, does `const { Langfuse } = await import("langfuse")`, instantiates
`new Langfuse({ baseUrl, publicKey, secretKey })` and returns `new LangfuseExporter(client)`.
If the `import` fails (package not installed), it throws a clear error
(`"[observability] langfuse não instalado — rode: bun add langfuse"`) — but only on that
path, never in the core.

### `src/config/index.ts` (additive)

```ts
export interface Config {
  // … campos da Fase 1 …
  observability: {
    enabled: boolean;
    provider: string;      // "langfuse"
    hostEnv: string;       // "LANGFUSE_HOST"
    publicKeyEnv: string;  // "LANGFUSE_PUBLIC_KEY"
    secretKeyEnv: string;  // "LANGFUSE_SECRET_KEY"
  };
}
```

Defaults when `[observability]` is absent: `{ enabled: false, provider: "langfuse",
hostEnv: "LANGFUSE_HOST", publicKeyEnv: "LANGFUSE_PUBLIC_KEY", secretKeyEnv:
"LANGFUSE_SECRET_KEY" }`. `budgetFromToml` now includes `warnUsd`/`warnTokens` in the list
of known keys (`warn_usd` → `warnUsd` through the already existing `snakeToCamel`).

### `src/orchestrator/machine.ts` (additive)

The `Orchestrator` constructor **is not async** and `import("langfuse")` is. **Decision:**
add a factory

```ts
static async create(cfg: Config, opts?: { yolo?: boolean; echo?: boolean }): Promise<Orchestrator> {
  const subscribers: EventSubscriber[] = [];
  if (cfg.observability.enabled) {
    subscribers.push((await LangfuseExporter.fromConfig(cfg)).subscriber);
  }
  return new Orchestrator(cfg, { ...opts, subscribers }); // 3º campo interno de opts
}
```

The synchronous constructor gains an optional `subscribers?: EventSubscriber[]` in `opts`
and passes it on to `new EventLog(this.runDir, { echo, subscribers })`. It remains public
and used by the 6 e2e tests that inject `FakeLLM` without observability
(`new Orchestrator(cfg, { echo: false })` — `subscribers` absent → `[]`). Only `cli.ts` and
the observability wiring test call `create`.

### `src/cli.ts` (additive)

`hx doctor` gains:

```
observabilidade: langfuse (desligada)          # ou "ligada → $LANGFUSE_HOST"
cota:            gpt-*→codex, claude-*→claude, gemini-*→gemini
```

---

## 3. Tests

| File | Ports | Covers |
|---|---|---|
| `test/kernel/quota.test.ts` | `test_quota.py` | glob by id, map order, no match → null, `llm.ts` still re-exports |
| `test/kernel/budget.test.ts` (addition) | `test_budget.py` | `warnings()` only returns crossed and enabled limits; `childBudget` scales `warnUsd`/`warnTokens` |
| `test/kernel/loop.test.ts` (addition) | `test_loop_budget.py` | crossing `warnUsd` → 1 `budget_warning`, the loop carries on; does not repeat per iteration |
| `test/observability/langfuse.test.ts` | `test_observability.py` | fake client: `run_start`/`llm_call`/`run_end` → `trace`/`generation`/`update`+`flush`; `enabled=false` does not call `fromConfig` |
| `test/config.test.ts` (addition) | `test_config_spec0002.py` | `[observability]` read; defaults; `warn_usd`/`warn_tokens` reach the `budget` |
| `test/cli.test.ts` (addition) | `test_cli_surface.py` | `hx doctor` shows `observabilidade:` and `cota:` |
| `test/orchestrator/e2e-fake-llm.test.ts` (addition) | `test_end_to_end_fake_llm.py` | `Orchestrator.create` with `enabled=false` runs the same as the constructor; B4 (cost in the report) |

`bun run check` green on the whole repo at the end. No Phase 1 test changes an assertion.

---

## 4. Known risks

1. **Contract of the `langfuse` (Node) SDK** — the Node SDK's v2 API may differ from the
   Python one (`new Langfuse({ baseUrl })` vs `Langfuse(host=)`, `trace()` vs
   `trace.generation()`). Mitigation: the `LangfuseExporter` talks to the local
   `LangfuseClient` interface, not to the SDK directly; `fromConfig` is the only adaptation
   point and is outside the scope of automated testing (manual post-merge validation, like
   SPEC-0002).
2. **`import("langfuse")` under Bun** — a dynamic import of an optional dep that is not
   installed throws `ResolveMessage`. The `try/catch` in `fromConfig` turns it into an error
   with a clear message. `optionalDependencies` keeps `bun install` from breaking when the
   package is missing from the registry.
3. **`Orchestrator.create` vs constructor** — introducing the async factory is a surface
   change. Mitigation: the synchronous constructor remains public and used by the tests;
   only `cli.ts` and the observability wiring tests use `create`.

---

## 5. First step (not implementation — it is the dependency wiring)

```bash
# optionalDependencies, não dependencies — o núcleo continua zero-dep
bun add --optional langfuse   # ou editar package.json à mão se preferir não baixar agora

git switch -c ts-fase-2
```

Then: `writing-plans` generates the implementation plan from this spec.
