# SPEC-0007 — TypeScript rewrite, Phase 3: hooks, remote operations and agentic mode

- **Status:** implemented
- **Date:** 2026-09-03
- **Depends on:** SPEC-0005 (Phase 1, `main` `de8984f`), SPEC-0006 (Phase 2, `main` `384d290`), ADR-0015 (charter).
- **Ports:** ADR-0004 (`claude -p` as an agent), ADR-0006 (agentic mode), ADR-0008 (interceptive hooks), ADR-0009 (operations abstraction). It is the charter's entire Phase 3, in a single cut.

---

## 1. Goal

Phase 1 cut on purpose three subsystems that SPEC-0001 foresaw and that the Python
`reference/` implements. Phase 3 brings them to TS:

1. **Remote operations** (ADR-0009) — `Sandbox` already accepts an `Operations` (Phase 1);
   what is missing is `SSHOperations`, `ContainerOperations` and the `factory` that reads
   `[operations].backend`. `fs`/`search`/`shell` start running against a remote host or a
   container without any tool knowing it.
2. **Interceptive hooks** (ADR-0008) — `hooks/{registry,loader}.ts` and the re-insertion
   of the calls Phase 1 removed from `loop.ts` (`runFilter(BEFORE_LLM_CALL)`,
   `runFilter(AFTER_LLM_REPLY)`, `runFilter(AFTER_TOOL_CALL)`, the `checkToolCall` gate
   before each tool, `notify(AGENT_DONE/AGENT_SETTLED)`). Hooks are **code** discovered in
   `.ai/hooks/*.ts` — a larger blast radius than skills/agents (inert markdown);
   `[hooks].enabled = false` switches off the whole loading.
3. **Agentic mode** (ADR-0006 + ADR-0004) — `kernel/runners.ts`
   (`ClaudeAgentRunner` via `claude -p`, `ApiClaudeRunner`), `tools/agentic.ts`
   (`run_validation`, `commit` — the **only** guarantee that stays in code in the
   agent-as-orchestrator mode), `tools/team.ts` (`spawn_team`, concurrent map-reduce),
   `Orchestrator.runAgentic()` and the `runnerFor` dispatch by `profile.runtime`.
   `hx run --agentic`.

**Out of scope (later Phases):** `orchestrator/session.ts` (`AgentSession` — TUI
infrastructure, Phase 4); `kernel/compaction.ts` (Phase 5); the Ink TUI (Phase 4).

### What carries over from Phase 1/2 (contract does not change)

`AgentLoop.run`, `Orchestrator.run` (deterministic machine), `LLMClient`,
`ToolRegistry`, `EventLog`, `Budget`/`Spend` (they only gain additive fields), `Sandbox`
(already parameterized by `Operations` since Phase 1 — Phase 3 only passes a different
backend). No test assertion of Phases 1/2 changes.

### What changes

| Module | Change |
|---|---|
| `src/operations/ssh.ts` | **new** — `SSHOperations` via `Bun.spawnSync(["ssh", ...])` (sync) + `Bun.spawn` for `run()` |
| `src/operations/container.ts` | **new** — `ContainerOperations` via `docker exec` |
| `src/operations/factory.ts` | **new** — `OperationsConfig` + `buildOperations(projectRoot, cfg)` |
| `src/hooks/registry.ts` | **new** — `HookRegistry`, `ToolCallDecision`, event constants |
| `src/hooks/loader.ts` | **new** — `loadHooks(dir, cfg, enabled): Promise<HookRegistry>` via `import()` of `.ai/hooks/*.ts` |
| `src/kernel/runners.ts` | **new** — `Runner` (interface), `ClaudeAgentRunner`, `ApiClaudeRunner` |
| `src/tools/agentic.ts` | **new** — `agenticTools(cfg, log): Tool[]` → `run_validation`, `commit` |
| `src/tools/team.ts` | **new** — `teamTools(deps): Tool[]` → `spawn_team` (`Promise.all`) |
| `src/kernel/budget.ts` | `Spend` gains `usdEquivalent: number` and `subscriptionFor(p): number` (additive) |
| `src/kernel/loop.ts` | `AgentLoop` gains `hooks?: HookRegistry` in `opts`; re-inserts the 5 hook calls Phase 1 removed |
| `src/orchestrator/machine.ts` | loads hooks; `Sandbox` comes from `buildOperations`; `runnerFor` dispatches by `runtime` and accepts a `budget?` override; `rebuildRegistry` includes `agenticTools`+`teamTools`; new `runAgentic(task)` |
| `src/config/index.ts` | sections `[operations]`, `[hooks]`, `[budget_agentic]` in `RawConfig`/`Config`; `hooksDir` |
| `src/cli.ts` | `--agentic` flag on `run` |

### Acceptance criteria (verifiable)

| # | Criterion | How to verify |
|---|---|---|
| C1 | `Sandbox` runs against an arbitrary `Operations` without change | a test injects a `FakeOperations` and `fsTools`/`searchTools` work identically |
| C2 | `buildOperations` assembles the backend from `[operations].backend` | `test/operations/factory.test.ts`: `"local"` → `LocalOperations`; `"ssh"`/`"container"` → the right class |
| C3 | `factory` refuses an incomplete config with a clear error | `backend="ssh"` without `ssh_host` → `throw` with the exact message; same for `root`, `container_name` |
| C4 | `SSHOperations`/`ContainerOperations` build the right commands | test with a fake `ssh`/`docker` on the PATH (a script that echoes argv) — `run()` becomes `ssh <host> "cd <root> && <cmd>"`; `writeText` uses a heredoc via stdin |
| C5 | Hooks load from `.ai/hooks/*.ts`; `_`-prefixed ones ignored; `enabled=false` loads nothing | `test/hooks/loader.test.ts` with a temporary dir |
| C6 | `runFilter` chains; a hook that returns `undefined` does not mutate | `test/hooks/registry.test.ts` |
| C7 | `checkToolCall` gate: `allow:false` blocks (the tool NEVER runs), the reason becomes the result; non-null `arguments` replaces | `test/hooks/registry.test.ts` + `test/kernel/loop.test.ts` (loop with a gate that denies) |
| C8 | `loop.ts` with an empty `HookRegistry` = the behavior of Phases 1/2 | the existing `loop.test.ts`/`e2e-fake-llm.test.ts` tests pass without assertion changes |
| C9 | `profile.runtime="claude_agent"` → `ClaudeAgentRunner`; `claude` absent from the PATH → `AgentResult{ok:false, reason:"claude_cli_missing"}`, no throw | `test/kernel/runners.test.ts` with a nonexistent `binary` |
| C10 | `ClaudeAgentRunner` counts subscription quota and respects the ceiling | test: `capFor(budget,"claude")` reached → `reason:"subscription_quota_exceeded"`, `claude` is not even called |
| C11 | `commit` runs the gates first; red → REFUSES and returns feedback; green → `git add -A && git commit` | `test/tools/agentic.test.ts` in a temporary git repo |
| C12 | `spawn_team` runs the tasks concurrently and joins the reports; depth ceiling | `test/tools/team.test.ts` with `FakeLLM` and 2 profiles; `Promise.all`, not sequential |
| C13 | `Orchestrator.runAgentic(task)` runs the `manager` profile with `[budget_agentic]` as a safety net, a single loop, writes `report.json` | `test/orchestrator/agentic.test.ts` with `FakeLLM` |
| C14 | `hx run "<task>" --agentic` → `runAgentic`, exits 0 if `outcome:"completed"` | `test/cli.test.ts` |
| T1 | Zero runtime dependencies | `package.json` `dependencies` absent; `ssh`/`docker`/`claude`/`git` are external binaries via `Bun.spawn`, not packages |
| T2 | `strict`, no implicit `any` | `tsc --noEmit` clean; `biome check` clean |
| T3 | Parity with the Python in the ported cases | each module/test carries `// paridade:` |

---

## 2. Contracts of the Phase 3 modules

### `src/operations/ssh.ts`, `src/operations/container.ts`

Both implement the Phase 1 `Operations` interface (`src/operations/local.ts`) — `root`,
`readText`, `writeText`, `exists`, `isDir`, `listEntries`, `run`. Synchronous methods use
`Bun.spawnSync`; `run()` is `async` via `Bun.spawn` (parity with the Python: there too
only `run()` crosses as a single command while the others block).

```ts
// paridade: reference/harness/operations/ssh.py
export class SSHOperations implements Operations {
  constructor(root: string, host: string, sshOpts?: string[], timeoutS?: number); // timeout default 30
  // _ssh(remoteCmd, timeoutS, inputText?) → RunResult ; "ssh não encontrado no PATH local" se faltar
  // readText:  ssh host "cat <q(path)>"   ; exit != 0 → throw
  // writeText: ssh host "mkdir -p <q(parent)> && cat > <q(path)>"  com content por stdin (heredoc)
  // exists / isDir: test -e / test -d  → exit 0
  // listEntries: find <q(path)> -mindepth 1 -maxdepth 1 -printf '%y %f\n'  → [(name, isDir)]
  // run(cmd, t): ssh host "cd <q(root)> && <cmd>"
}
```

`ContainerOperations` is identical, swapping `["ssh", ...sshOpts, host, remoteCmd]`
for `["docker", "exec", ...(inputText ? ["-i"] : []), container, "sh", "-c", remoteCmd]`
and the error messages `via ssh` → `no container` / `docker não encontrado`.

`q(s)` = POSIX shell single-quote quoting (reuse the `shQuote` from `src/tools/search.ts` —
extract it into a small shared util if that turns out cleaner).

### `src/operations/factory.ts`

```ts
// paridade: reference/harness/operations/factory.py
export interface OperationsConfig {
  backend: "local" | "ssh" | "container";
  root: string;            // obrigatório p/ ssh e container; ignorado em local
  sshHost: string;
  sshOpts: string[];
  containerName: string;
  timeout: number;         // default 30
}
export function buildOperations(projectRoot: string, cfg: OperationsConfig): Operations;
// "local" → new LocalOperations(projectRoot)
// "ssh"   → exige sshHost e root (erros: `[operations] backend='ssh' exige ssh_host` / `... exige root (caminho no host remoto)`)
// "container" → exige containerName e root
// backend desconhecido → `[operations] backend desconhecido: '<x>'`
```

### `src/hooks/registry.ts`

```ts
// paridade: reference/harness/hooks/registry.py
export const BEFORE_LLM_CALL = "before_llm_call";
export const AFTER_LLM_REPLY = "after_llm_reply";
export const BEFORE_TOOL_CALL = "before_tool_call";
export const AFTER_TOOL_CALL  = "after_tool_call";
export const AGENT_DONE       = "agent_done";
export const AGENT_SETTLED    = "agent_settled";

export interface ToolCallDecision {
  allow: boolean;                        // false → ferramenta NÃO executa; reason vira o resultado
  arguments: Record<string, unknown> | null; // não-nulo → substitui os args antes de executar / do próximo portão
  reason: string;
}

export type FilterFn = (payload: unknown, ctx: Record<string, unknown>) => unknown;
export type GateFn = (name: string, args: Record<string, unknown>, ctx: Record<string, unknown>) => ToolCallDecision | null | undefined;

export class HookRegistry {
  on(event: string, fn: FilterFn | GateFn): void; // BEFORE_TOOL_CALL → gate; senão → filter
  hasGates(): boolean;
  runFilter<T>(event: string, payload: T, ctx?: Record<string, unknown>): T;   // encadeia; undefined/null do hook = sem mudança
  notify(event: string, payload: unknown, ctx?: Record<string, unknown>): void; // como runFilter, retorno ignorado
  checkToolCall(name: string, args: Record<string, unknown>, ctx?: Record<string, unknown>): ToolCallDecision; // cadeia de gates; primeiro allow:false vence
}
```

`runFilter`/`notify`/`checkToolCall` **do not throw** on their own; if a hook throws, the
error propagates (it is the user's code — same as the Python, which does not swallow it).
The `EventLog` already isolates *its* subscribers; hooks are something else.

### `src/hooks/loader.ts`

```ts
// paridade: reference/harness/hooks/loader.py
export async function loadHooks(dir: string, cfg: Config, enabled = true): Promise<HookRegistry>;
// enabled=false OU dir não existe → HookRegistry vazio
// para cada `.ai/hooks/*.ts` (ordenado, ignora os que começam com "_"):
//   const mod = await import(pathToFileURL(path).href);
//   if (typeof mod.register === "function") mod.register(registry, cfg);
```

A TS hook is a `.ts` exporting `export function register(hooks: HookRegistry, cfg: Config): void`.
(A necessary divergence from the Python `.py` — `.ai/hooks/` now contains `.ts`.)

### `src/kernel/runners.ts`

```ts
// paridade: reference/harness/kernel/runners.py
export interface Runner {
  run(profile: AgentProfile, tools: ToolRegistry, task: string, opts?: { extraContext?: string }): Promise<AgentResult>;
}
export class ClaudeAgentRunner implements Runner {
  constructor(log: EventLog, spend: Spend, budget: Budget, opts?: {
    binary?: string;          // default "claude"
    permissionMode?: string;  // default "acceptEdits"
    timeout?: number;         // default 900 (s)
    cwd?: string;
  });
  available(): boolean;       // Bun.which(this.binary) != null
  // run(): se cota "claude" (capFor) atingida → AgentResult{ok:false, reason:"subscription_quota_exceeded"} (não chama claude)
  //        se !available() → AgentResult{ok:false, reason:"claude_cli_missing"}
  //        senão: Bun.spawn(["claude","-p",prompt,"--output-format","json","--permission-mode",mode,
  //               ...(systemPrompt ? ["--append-system-prompt", systemPrompt] : []),
  //               ...(tools.length ? ["--allowedTools", tools.join(",")] : []),
  //               ...(model ? ["--model", model] : [])], { cwd, timeout })
  //        bumpSubscription("claude"); parse JSON stdout → { result, total_cost_usd, num_turns, session_id }
  //        spend.usdEquivalent += total_cost_usd  (NÃO entra em maxUsd — é assinatura, não fatura)
  //        AgentResult{ ok: exit===0, output: result, iterations: num_turns||1, reason: exit===0 ? "completed":"claude_cli_error" }
  //        stdout não-JSON → reason "invalid_json"; timeout → reason "timeout"
}
export class ApiClaudeRunner implements Runner {
  // envolve um ClaudeAgentRunner; depois do run(): move spend.usdEquivalent → spend.addLlm(usage(0,0,moved)); bumpSubscription("claude", -1)
}
```

`Spend` (additive in `src/kernel/budget.ts`):
- `usdEquivalent = 0` — an accumulator separate from `usd`; `toJSON()` includes it.
- `subscriptionFor(provider: string): number` → `this.subscriptionCalls[provider] ?? 0`.
- `bumpSubscription(provider, amount = 1)` already exists — accept a negative `amount` (`ApiClaudeRunner` does `-1`).

### `src/tools/agentic.ts`

```ts
// paridade: reference/harness/tools/agentic.py
export function agenticTools(cfg: Config, log: EventLog): Tool[]; // [run_validation, commit]
// run_validation(): runGates(cfg.gates, cfg.projectRoot, {stopOnFirstFailure:false}); emite "validation";
//   passou → `ok: <summary>` ; senão → `REPROVADO: <summary>\n\n<feedback>`
// commit({message}): runGates(..., {stopOnFirstFailure:true}); emite "commit_attempt";
//   !passed → `RECUSADO: a validação determinística falhou, commit bloqueado.\n<feedback>\nCorrija e chame commit novamente.`
//   passed  → Bun.spawn(["git","add","-A"], {cwd}) ; Bun.spawn(["git","commit","-m",message], {cwd})
//     exit != 0 → `ERRO no git commit (exit=<n>):\n<stdout+stderr fatiado a 4000>`
//     ok → emite "commit_done" ; retorna `ok: commit realizado — <summary>` ; mutates:true
```

### `src/tools/team.ts`

```ts
// paridade: reference/harness/tools/team.py
export interface TeamDeps { // mesmo shape de SubagentDeps, sem `llm` obrigatório no gate de depth
  log: EventLog; budget: Budget; depth: number;
  profiles: Record<string, AgentProfile>;
  toolRegistry: ToolRegistry; skillsTools: Tool[];
  runnerFactory: (p: AgentProfile, depth: number, fraction: number) => Runner;
  withEagerSkills: (p: AgentProfile) => AgentProfile;
}
export function teamTools(deps: TeamDeps): Tool[]; // [spawn_team]
// delegable = profiles sem "manager"
// spawn_team({assignments}): JSON.parse → array de {agent, task}; vazio/inválido → ERRO
//   depth >= budget.maxSubagentDepth → BLOQUEADO
//   emite "spawn_team" {n, agents}
//   const results = await Promise.all(items.map(runOne));  // concorrência real (event loop + fetch async)
//   runOne: profile = delegable[agent] (ou ERRO); withEagerSkills; child = runnerFactory(profile, depth+1, 0.3/max(1,len(delegable)));
//           subset = profile.tools.length ? toolRegistry.subset(...) : toolRegistry ; skillsTools.add ; child.run(profile, subset, task)
//   retorno: junta `## <agent> <✓|✗>\ntarefa: <task[:150]>\n<output>` com "\n\n"
```

### `src/orchestrator/machine.ts` (additive)

- Constructor: `this.hooks = await loadHooks(cfg.hooksDir, cfg, cfg.hooksEnabled)` — **async**, so it moves to `Orchestrator.create` (which is already async since Phase 2). The synchronous constructor receives `hooks?: HookRegistry` in `opts` (default an empty `new HookRegistry()` — the tests that use the constructor directly carry on without hooks).
- `rebuildRegistry()`: `const ops = buildOperations(this.cfg.projectRoot, this.cfg.operations); const sandbox = new Sandbox(ops);` (it was `new Sandbox(this.cfg.projectRoot)`). Adds `agenticTools(this.cfg, this.log)` and `teamTools({...})` to the registry (least privilege: they only enter a profile if it lists them in `tools`).
- `runnerFor(profile, depth = 0, opts: { fraction?: number; budget?: Budget } = {})`:
  - `budget = opts.budget ?? (opts.fraction === undefined ? this.budget : childBudget(this.budget, opts.fraction))`
  - `profile.runtime === "claude_agent"` → `new ClaudeAgentRunner(this.log, this.spend, budget, { cwd: this.cfg.projectRoot })`
  - `profile.runtime === "claude_api"` → `new ApiClaudeRunner(...)`
  - otherwise → `new AgentLoop(this.llm, this.log, this.spend, budget, { depth, hooks: this.hooks })`
  - **compat:** the Phase 1 call sites that pass `runnerFor(p, depth, frac)` positionally change to `runnerFor(p, depth, { fraction: frac })`. `subagent.ts`/`team.ts` receive the already adapted factory.
- `run()` (deterministic machine) passes `hooks: this.hooks` to the `AgentLoop` it creates (via `runnerFor`).
- `runAgentic(task): Promise<AgenticSummary>` — ports `machine.py::run_agentic`. Its own type, **not** the deterministic machine's `RunSummary`:
  ```ts
  export interface AgenticSummary {
    runId: string;
    outcome: string;            // "completed" se result.ok, senão result.reason
    managerIterations: number;
    spend: Record<string, unknown>;
    runDir: string;
  }
  ```
  `manager = withEagerSkills(profiles.manager)` (absent → `throw new Error("perfil 'manager' não encontrado em <agentsDir>/manager.md")`); `runner = runnerFor(manager, 0, { budget: cfg.budgetAgentic })`; `tools = manager.tools.length ? registry.subset(manager.tools) : registry`; emits `agentic_run_start` `{ runId, task, safetyNet: {...cfg.budgetAgentic} }`; `result = await runner.run(manager, tools, task, { extraContext: contextBlock() })`; writes `report.json` with the `AgenticSummary`; emits `agentic_run_end` `{ ...summary }`.

### `src/kernel/loop.ts` (re-insertion of the hooks — parity with `loop.py`)

`AgentLoop` gains `hooks: HookRegistry` (via `opts.hooks ?? new HookRegistry()`).
Inside `run()`:
- before `this.llm.complete(...)`: `messages = this.hooks.runFilter(BEFORE_LLM_CALL, messages, { agent: profile.name, depth: this.depth }); this.messages = messages;`
- after `complete`: `rep = this.hooks.runFilter(AFTER_LLM_REPLY, rep, { agent: profile.name, depth: this.depth });`
- per tool call, before `tools.call`: if `this.hooks.hasGates()`, does `JSON.parse` of the args (failure → lets `tools.call` report it), calls `this.hooks.checkToolCall(name, parsedArgs, { agent: profile.name, depth: this.depth })`; `!decision.allow` → emits `tool_call_blocked`, the tool result becomes `` `BLOQUEADO por hook: ${decision.reason || "sem motivo informado"}` `` (the tool does NOT run); otherwise uses `decision.arguments ?? parsedArgs`.
- after `tools.call`: `result = this.hooks.runFilter(AFTER_TOOL_CALL, result, { agent: profile.name, tool: call.name });`
- when finishing (no tool calls): `this.hooks.notify(AGENT_DONE, res, { agent: profile.name }); this.hooks.notify(AGENT_SETTLED, res, { agent: profile.name });` before the `return`. Likewise on the budget/max_iterations returns (only `AGENT_SETTLED`).

With an empty `HookRegistry`, every `runFilter` returns the payload intact, `hasGates()` is
`false`, `notify` is a no-op → **C8**.

### `src/config/index.ts` (additive)

```ts
export interface Config {
  // … campos das Fases 1/2 …
  operations: OperationsConfig;           // default { backend:"local", root:"", sshHost:"", sshOpts:[], containerName:"", timeout:30 }
  hooksEnabled: boolean;                  // [hooks].enabled, default true
  hooksDir: string;                       // join(abs, ".ai/hooks")
  budgetAgentic: Budget;                  // [budget_agentic] via budgetFromToml + DEFAULT_BUDGET_AGENTIC
}
```

`DEFAULT_BUDGET_AGENTIC` (parity `config.py:24-28`): `maxUsd 5.0, maxTokens 2_000_000,
maxLlmCalls 150, maxWallSeconds 3600, maxToolCalls 400, maxSubagentDepth 3,
maxSubscriptionCalls 20`. `budgetFromToml` gains an optional 2nd arg `defaults`
(merged under the `DEFAULTS` before the toml overrides) for `[budget_agentic]`.
`[operations]` and `[hooks]` in `RawConfig` are snake_case (`ssh_host`, `ssh_opts`,
`container_name`); map them.

### `src/cli.ts` (additive)

`run` recognizes `--agentic` (boolean flag): `if (rest.includes("--agentic"))` →
`await orch.runAgentic(task)` in place of `orch.run(task)`. Does `--agentic` go into
`VALUE_FLAGS`? No — it is boolean, `positional()` already skips it.

---

## 3. Tests

| File | Ports | Covers |
|---|---|---|
| `test/operations/factory.test.ts` | `test_operations.py` | C2, C3 (backend dispatch + config errors) |
| `test/operations/ssh.test.ts` | `test_operations.py` | C4 — fake `ssh`/`docker` on the PATH (a script that writes argv to a file); commands and heredoc |
| `test/hooks/registry.test.ts` | `test_hooks.py` | C6, C7 (filter chaining, gate denies/modifies) |
| `test/hooks/loader.test.ts` | `test_hooks.py` | C5 (discovery of `.ai/hooks/*.ts`, `_`-prefix, `enabled=false`) |
| `test/kernel/loop.test.ts` (addition) | `test_hooks.py` | C7 in the loop (a gate that denies → the tool does not run), C8 (empty registry = Phases 1/2) |
| `test/kernel/runners.test.ts` | `test_runners.py` | C9, C10 (`claude` absent, quota exceeded, JSON parse) — with `binary` pointing to a fake script |
| `test/kernel/budget.test.ts` (addition) | `test_budget.py` | `usdEquivalent`, `subscriptionFor`, `bumpSubscription(-1)` |
| `test/tools/agentic.test.ts` | `test_agentic_tools.py` | C11 — temporary git repo, gate that passes/fails |
| `test/tools/team.test.ts` | `test_spawn_team.py` | C12 — `Promise.all`, 2 `FakeLLM` profiles, depth ceiling |
| `test/orchestrator/agentic.test.ts` | `test_run_agentic.py` | C13 — `runAgentic` with `FakeLLM`, `report.json` |
| `test/cli.test.ts` (addition) | `test_cli_surface.py` | C14 — `hx run "..." --agentic` |
| `test/orchestrator/e2e-fake-llm.test.ts` (addition) | — | C1/C8 regression: `Orchestrator.create` with empty hooks + local operations runs the same |

`bun run check` green at the end. No test of Phases 1/2 changes an assertion.

---

## 4. Known risks

1. **`Bun.spawnSync` for SSH/container** — the Python blocks in `subprocess.run`; the TS
   keeps the `Operations` interface synchronous (except `run()`) using `spawnSync`. If some
   future backend requires asynchronous I/O in the getters, the whole interface becomes a
   `Promise` and `fs.ts`/`search.ts` change along with it — out of scope here.
2. **Hooks as `.ts`** — the Python loads `.ai/hooks/*.py` with `importlib`; the TS loads
   `.ai/hooks/*.ts` with `import()`. The extension divergence is recorded in the contract.
   A TS hook runs with the privilege of the Bun process — the same blast radius as the
   Python; `[hooks].enabled=false` is the mitigation and remains the safe default for an
   untrusted repository.
3. **`claude -p` in the environment** — `ClaudeAgentRunner` depends on the `claude` binary
   and a valid subscription login. The tests use a fake script; the real validation (an
   `hx run` with a `runtime:"claude_agent"` profile) is manual, post-merge.
4. **Concurrent `spawn_team`** — `Promise.all` over `child.run()` gives real concurrency
   because each `run()` awaits a `fetch`. There is no `ThreadPoolExecutor` nor an explicit
   limit of 8 workers (the event loop serializes CPU); if a test needs a deterministic order
   in the reports, sort by `agent` before joining.
5. **`runnerFor` changed signature** (positional `fraction` → `opts.fraction`). All
   internal call sites (`run`, `review`, `subagent.ts`, `team.ts`) change together in the
   same commit so as not to break Phase 1/2. Covered by C8 + the existing e2e tests.

---

## 5. First step (not implementation — it is the wiring)

```bash
git switch -c ts-fase-3
```

`.ai/hooks/` probably does not exist yet — the `loadHooks` tests create temporary dirs;
no real hook is added in this phase. `manager.md` already exists in `.ai/agents/`.

Then: `writing-plans` from this spec.
