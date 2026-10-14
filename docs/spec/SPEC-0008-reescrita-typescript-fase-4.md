# SPEC-0008 — TypeScript rewrite, Phase 4: interactive TUI (React Ink)

- **Status:** implemented (branch ts-fase-4)
- **Date:** 2026-09-03
- **Depends on:** SPEC-0005 (Phase 1), SPEC-0006 (Phase 2), SPEC-0007 (Phase 3, `main` `059f683`), ADR-0015 (charter).
- **Ports:** SPEC-0003 (interactive TUI mode). Replaces `prompt_toolkit`+`rich` with **React Ink**.

---

## 1. Goal

Give `hx` the Claude Code experience: a live session in the terminal — prompt always
available, prose and tool calls appearing live, `Ctrl+C` interrupts the agent without
killing the session, typing while the agent runs queues *steering*. Ports the whole of
SPEC-0003; the only structural swap is the presentation layer:
`prompt_toolkit`+`rich` → **`ink`+`react`**.

### What carries over from Phases 1–3 (contract does not change)

`LLMClient.complete(messages, tools, model, onChunk)` — SSE streaming **already exists**
since Phase 1 (complete parser, fragmented `tool_calls`, estimated `usage` fallback).
`AgentLoop.run`, `Orchestrator.run`/`runAgentic`, `runGates`, `HookRegistry`,
`Budget`/`Spend` — untouched in their contract. No test assertion of Phases 1–3 changes.

### The inversion of SPEC-0003's D1

SPEC-0003 chose **threads, not asyncio** (D1), so as not to rewrite the core. In TS/Bun
the base **is already async** (ADR-0015): `AgentSession.send()` is `async` and runs
concurrently with Ink's rendering through the event loop itself — no worker thread, no
`_lock`, no `ThreadPoolExecutor`. It is one of the gains ADR-0015 foresaw. The `Channel`
still exists (testability), but it is a simple pub/sub, not a thread-safe queue.

### What changes

| Module | Change |
|---|---|
| `src/kernel/loop.ts` | `AgentLoop` `opts` gains `cancel?`, `onChunk?`, `steering?`; `mutated` field. `run()`: checks `cancel` at the top of the iteration → `interrupted`; drains `steering` at the boundary; passes `onChunk` on to `complete`; emits `usage_estimated` when the stream did not bring `usage`. **With all 3 absent = byte-identical to Phase 3.** |
| `src/orchestrator/session.ts` | **new** — `AgentSession`, `Channel`, `SendResult`, `Cancel`, `Steering` |
| `src/orchestrator/machine.ts` | `Orchestrator.openSession(): { session: AgentSession; channel: Channel }` — reuses `runnerFor`/`withEagerSkills`/`registry`/`hooks`. `run()`/`runAgentic()` untouched |
| `src/tui/render.ts` | **new** — `eventToLine(rec): RenderLine \| null`, `resultSummary(res): string` — pure, testable without a terminal |
| `src/tui/app.tsx` | **new** — the Ink app: scrollback (`<Static>`), stream region + spinner, input line via `useInput`, keybindings, history `~/.hx/history`. Exports `runTui(cfg, seed?): Promise<number>` |
| the TUI's `index.ts` | **not created** — `cli.ts` imports `src/tui/app.tsx` directly |
| `src/cli.ts` | `hx` with no subcommand (and no `--headless`) → `runTui`; `hx "texto"` → `runTui` with seed; `--headless "x"` = `hx run "x"`; `run`/`check`/`doctor` untouched. `runTui` does `await import("./tui/app.tsx")` — if `react`/`ink` are missing, it prints `bun add react ink` and exits 1 |
| `tsconfig.json` | `"jsx": "react-jsx"`, `"jsxImportSource": "react"` |
| `package.json` | `react` + `ink` in **`optionalDependencies`**; `@types/react` + `ink-testing-library` in `devDependencies`. `dependencies` stays absent |
| `docs/adr/ADR-0012-modo-interativo-tui.md` | status → "ported to TS in SPEC-0008" |

### Acceptance criteria (verifiable)

| # | Criterion | How to verify |
|---|---|---|
| D1 | `hx` with no subcommand opens the TUI; `hx run "x"` / `hx --headless "x"` run the headless path | `test/cli.test.ts` |
| D2 | `AgentSession.send()` keeps `messages` between calls | `test/orchestrator/session.test.ts`: the 2nd `send` sees the history of the 1st |
| D3 | `cancel` fired after a tool call → the next iteration returns `interrupted`, the tool does NOT re-run, `messages` intact | `test/orchestrator/session.test.ts` + `test/kernel/loop.test.ts` |
| D4 | Steering queued in the middle of the loop → a `[steering] <texto>` user turn at the boundary + `steering_injected` event | `test/orchestrator/session.test.ts` + `test/kernel/loop.test.ts` |
| D5 | After settle, if `loop.mutated` → gates run; a failure re-runs the loop up to `maxCorrectionLoops`; exhausted → `halted_max_corrections` | `test/orchestrator/session.test.ts` with `FakeLLM` + fake gate |
| D6 | `LLMClient` with `onChunk` streams deltas and returns the same `LLMReply` (Phase 1 regression) | `test/kernel/llm.test.ts` (already exists) |
| D7 | Stream with no `usage` → estimated tokens, `usage_estimated` event, run does not break | `test/kernel/loop.test.ts`: `onChunk` + reply with `raw.usageEstimated` → emits `usage_estimated` |
| D8 | `render.ts` maps each event type to a `RenderLine` (or `null` for the hidden ones) | `test/tui/render.test.ts` |
| D9 | The Ink app runs without a TTY in the tests (`ink-testing-library`) | `test/tui/control-center.test.tsx` (was `app.test.tsx`) |
| D10 | The core does not import `react`/`ink` outside `src/tui/`; `runTui` degrades with a clear message if they are missing | `git grep -l 'from "react"\|from "ink"' src/` → only `src/tui/`; test of `runTui`'s degradation path |
| D11 | Headless does not regress — all ~130 tests of Phases 1–3 pass without assertion edits | `bun run check` |
| T1 | Zero runtime dependencies in the core | `package.json` `dependencies` absent; `react`/`ink` only in `optionalDependencies` |
| T2 | `strict`, no implicit `any`, `.tsx` type-checks | `tsc --noEmit` clean with `jsx: react-jsx` + `@types/react` |
| T3 | Parity with the Python in the ported cases | `// paridade:` in each module/test |

### Out of scope (on purpose, as in SPEC-0003)

- Full-screen layout / mouse / panels. The TUI is **scrollback**, like Claude Code.
- Session resumption after a crash (`state.json` remains write-only).
- Talking directly to `researcher`/`reviewer` — you talk to the `manager`, and watch the rest.
- Context microcompaction (ADR-0007) — Phase 5. The live session accumulates `messages`
  with no ceiling in this phase; risk #4.
- Fixing the POSIX shell `test.skipIf(win32)`.

---

## 2. New contracts

### `src/orchestrator/session.ts`

```ts
// paridade: reference/harness/orchestrator/session.py

export class Cancel {
  aborted = false;
  abort(): void;   // aborted = true
  reset(): void;   // aborted = false
}

export class Steering {
  private q: string[] = [];
  push(text: string): void;
  drain(): string[];   // devolve e esvazia
  get length(): number;
}

export interface SendResult {
  outcome: "settled" | "interrupted" | "halted_budget" | "halted_max_corrections";
  gateSummary: string | null;
  text: string;   // res.output do último loop, "" nos halts
}

export type ChannelItem =
  | { kind: "event"; rec: Record<string, unknown> }
  | { kind: "chunk"; text: string }
  | { kind: "send_result"; res: SendResult };

export class Channel {
  putEvent(rec: Record<string, unknown>): void;
  putChunk(text: string): void;
  putResult(res: SendResult): void;
  subscribe(fn: (item: ChannelItem) => void): () => void;  // retorna unsubscribe
  drain(): ChannelItem[];   // para testes — devolve e esvazia o buffer
}
```

**`Channel`** keeps a buffer AND notifies subscribers: `put*` does `buffer.push(item)` and
calls each subscriber with the item. `drain()` returns the buffer and zeroes it. No
thread-safety (single event loop). A subscriber that throws is isolated with `try/catch`
(same discipline as the `EventLog`).

```ts
export interface AgentSessionDeps {
  loopFactory: (cancel: Cancel, onChunk: (t: string) => void, steering: Steering) => {
    run(profile: AgentProfile, tools: ToolRegistry, task: string, opts?: {
      extraContext?: string; continueFrom?: Message[];
    }): Promise<AgentResult>;
    messages: Message[];
    mutated: boolean;
  };
  gates: GateSpec[];
  projectRoot: string;
  channel: Channel;
  systemPrompt?: string;
  context?: string;
  maxCorrections?: number;   // default 3
  profile: AgentProfile;
  tools: ToolRegistry;
}

export class AgentSession {
  constructor(deps: AgentSessionDeps);
  messages: Message[];   // vivo entre send()
  readonly cancel: Cancel;
  readonly steering: Steering;
  send(text: string): Promise<SendResult>;
}
```

**`send(text)`** — ports `session.py::send` line by line:
1. `this.cancel.reset()`.
2. If `messages` is empty and `systemPrompt` → `messages.push({ role: "system", content: systemPrompt })`.
3. `firstUser = (!hadUserTurn && context) ? \`${context}\n\n${text}\` : text`; `messages.push({ role: "user", content: firstUser })`; `hadUserTurn = true`.
4. `corrections = 0`, `gateSummary: string | null = null`.
5. Loop:
   - `loop = deps.loopFactory(this.cancel, (t) => this.channel.putChunk(t), this.steering)`
   - `res = await loop.run(profile, tools, "", { continueFrom: this.messages })`
   - `this.messages = loop.messages` (the loop works over the SAME list; resynchronizes the reference — Phase 1 already does `this.messages = messages` in `AgentLoop`)
   - `res.reason === "interrupted"` → `emit(SendResult("interrupted", gateSummary, ""))`
   - `res.reason === "budget_exceeded"` → `emit(SendResult("halted_budget", gateSummary, ""))`
   - `!loop.mutated` → `emit(SendResult("settled", gateSummary, res.output))`
   - `report = await runGates(deps.gates, deps.projectRoot)`; `gateSummary = report.summary()`
   - `report.passed` → `emit(SendResult("settled", gateSummary, res.output))`
   - `corrections >= maxCorrections` → `emit(SendResult("halted_max_corrections", gateSummary, ""))`
   - `corrections += 1`; `this.messages.push({ role: "user", content: \`[validação falhou]\n${report.feedback()}\` })`; back to the top of the loop.
   - `emit(r)` = `this.channel.putResult(r); return r;`

### `src/orchestrator/machine.ts` (additive)

```ts
openSession(): { session: AgentSession; channel: Channel } {
  const manager = this.withEagerSkills(this.profiles.manager);
  if (!this.profiles.manager) throw new Error(`perfil 'manager' não encontrado em ${this.cfg.agentsDir}/manager.md`);
  const tools = manager.tools.length ? this.registry.subset(manager.tools) : this.registry;
  const channel = new Channel();
  this.log.subscribers.push((rec) => channel.putEvent(rec));   // o bridge EventLog→Channel
  const loopFactory = (cancel: Cancel, onChunk: (t: string) => void, steering: Steering) =>
    new AgentLoop(this.llm, this.log, this.spend, this.cfg.budgetAgentic, {
      depth: 0, hooks: this.hooks, cancel, onChunk, steering,
    });
  const session = new AgentSession({
    loopFactory, gates: this.cfg.gates, projectRoot: this.cfg.projectRoot, channel,
    systemPrompt: manager.systemPrompt, context: this.contextBlock(),
    maxCorrections: this.budget.maxCorrectionLoops, profile: manager, tools,
  });
  this.log.emit("session_open", { runId: this.runId, manager: manager.name });
  return { session, channel };
}
```

### `src/kernel/loop.ts` (additive — ports `loop.py`)

The `AgentLoop` constructor `opts` gains `cancel?: Cancel`, `onChunk?: (t: string) => void`,
`steering?: Steering`. Fields `readonly cancel?`, `readonly onChunk?`, `readonly steering?`,
`mutated = false`.

In `run()`:
- At the start: `this.mutated = false`.
- Inside the `for`, **right after** `this.spend.check(this.budget)` (and before
  `runFilter(BEFORE_LLM_CALL)`):
  ```ts
  if (this.cancel?.aborted) {
    this.log.emit("interrupted", { agent: profile.name, iteration: i });
    const res = { ok: false, output: "interrompido pelo usuário", iterations: i, reason: "interrupted" };
    this.hooks.notify(AGENT_SETTLED, res, { agent: profile.name });
    return res;
  }
  const steered = this.steering?.drain() ?? [];
  for (const s of steered) {
    messages.push({ role: "user", content: `[steering] ${s}` });
    this.log.emit("steering_injected", { agent: profile.name, text: s.slice(0, 200) });
  }
  ```
- In the LLM call: `this.llm.complete(messages, schemas, profile.model || null, this.onChunk ?? null)`.
- After `AFTER_LLM_REPLY`: if the reply came from a stream with no `usage`
  (`rep.raw && typeof rep.raw === "object" && (rep.raw as { usageEstimated?: boolean }).usageEstimated`),
  emit `this.log.emit("usage_estimated", { agent: profile.name, outTokens: rep.usage.outputTokens })`.
- In the tool calls section, **after** `tools.call` returns (in the branch that actually
  ran, not the blocked one): `if (tools.get(call.name)?.mutates) this.mutated = true;`.

**Byte-identical to Phase 3 when `cancel`/`onChunk`/`steering` are absent:**
`this.cancel?.aborted` → `undefined` (falsy); `this.steering?.drain() ?? []` → `[]`;
`this.onChunk ?? null` → `null` (identical to the current 4th arg); `usage_estimated` only
fires on the streaming path (which no headless test exercises today); `mutated` is a field
nobody reads outside `AgentSession`. The ~130 tests of Phases 1–3 pass without change.

### `src/tui/render.ts` (new — ports `render.py`)

```ts
// paridade: reference/harness/tui/render.py
export interface RenderLine {
  text: string;
  color?: "cyan" | "magenta" | "green" | "red" | "yellow";
  dim?: boolean;
  bold?: boolean;
}
export function eventToLine(rec: Record<string, unknown>): RenderLine | null;
export function resultSummary(res: SendResult): string;
```

`eventToLine` — `HIDDEN = {run_start, run_end, session_open, agent_done, agent_settled,
agentic_run_start, agentic_run_end, context_compacted}` → `null`. Then, by `kind`
(port the Python's `if/elif`; the `[dim]`/`[cyan]`/etc markup becomes `RenderLine` fields):
`tool_call` → `{ text: \`● ${tool}  ${short(args)}\`, dim: true }`; `agent_start` with
`depth > 0` → `{ text: \`↳ ${agent}\`, color: "cyan" }` (depth 0 → `null`); `llm_call` →
`{ text: \`· ${agent} · iteração ${iteration} (${model})\`, dim: true }`;
`steering_injected` → `{ text: \`→ [steering] ${short(text)}\`, color: "magenta" }`;
`validation` → `{ text: \`validação: ${summary}\`, color: passed ? "green" : "red" }`;
`budget_warning` → `{ text: \`⚠ ${limit} — $${usd} estimado, ${tokens} tokens\`, color: "yellow" }`;
`budget_stop`/`review_inconclusive` → `{ text: \`${kind}: ${short(limit ?? reason)}\`, color: "yellow" }`;
`review`/`review_sem_veredito` → `{ text: \`revisor: ${approved ? "APROVADO" : "REPROVADO"}\`, bold: true }`;
`interrupted` → `{ text: "⏸ interrompido", color: "yellow" }`; otherwise →
`{ text: String(kind), dim: true }`. `short(v, n=80)`.
`resultSummary(res)` → `res.gateSummary ? \`${res.outcome}  ·  gates: ${res.gateSummary}\` : res.outcome`.

### `src/tui/app.tsx` (new)

`export async function runTui(cfg: Config, seed?: string): Promise<number>`:
- `const orch = await Orchestrator.create(cfg, { echo: false })` (not `new` — it needs hooks/observability).
- `const { session, channel } = orch.openSession()`.
- `render(<App session={session} channel={channel} seed={seed} />)` (from `ink`), `await waitUntilExit()`, returns 0.

`<App>` (React function, `ink` hooks):
- State: `lines: RenderLine[]` (scrollback), `streaming: string` (current chunk), `busy: boolean`, `input: string`, `queued: string[]`, `history: string[]`, `histIdx`.
- `useEffect` on mount: `channel.subscribe(item => { ... })` — `event` → non-null `eventToLine(rec)` → `setLines(l => [...l, line])`; `chunk` → `setStreaming(s => s + item.text)`; `send_result` → flush `streaming` into `lines`, `setLines(l => [...l, { text: resultSummary(res), bold: true }])`, `setBusy(false)`, and if `queued` is not empty fires the next one. `seed` → `submit(seed)` once.
- `useInput((ch, key) => { ... })`:
  - `key.return` (Enter): `input.trim()` → if `busy` → `session.steering.push(text)` + `setQueued(q => [...q, text])` + line `⏳ na fila: <text>`; otherwise → `submit(text)`. `setInput("")`.
  - `key.ctrl && ch === "c"`: `if (!busy || (now - lastCtrlC) < 1000) exit()` otherwise `session.cancel.abort()`, `lastCtrlC = now`, line `⏸ interrompendo… (Ctrl+C de novo para sair)`.
  - `key.ctrl && ch === "d"` with `input === ""`: `exit()`.
  - `key.ctrl && ch === "l"`: `setLines([]); setStreaming("")`.
  - `key.upArrow`/`key.downArrow`: navigates `history` (file `~/.hx/history`, loaded on mount, `appendFileSync` on submit).
  - `key.backspace`/`key.delete`: `setInput(s => s.slice(0, -1))`; otherwise printable → `setInput(s => s + ch)`.
- `submit(text)`: `setBusy(true)`, `appendFileSync(historyFile, text + "\n")`, `void session.send(text)` (no await — `subscribe` handles the result).
- Render: `<Static items={lines}>{line => <Text key color dimColor={line.dim} bold={line.bold}>{line.text}</Text>}</Static>` + (if `streaming`) `<Text>{streaming}</Text>` + (if `busy`) `<Text dimColor>⠋ …</Text>` (DIY spinner, 1 frame or an interval `useEffect`) + `<Box><Text>hx› </Text><Text>{input}</Text></Box>`.

### `src/cli.ts` (additive)

- New: `if (!cmd || (cmd !== "run" && cmd !== "check" && cmd !== "doctor" && !cmd.startsWith("--")))` → it is TUI mode. `seed = cmd` (if `cmd` and not a flag) otherwise `undefined`. `process.exit(await runTui(cfg, seed))`.
- `--headless` in place of/together with `run`: `if (cmd === "run" || rest.includes("--headless") || cmd === "--headless")` → headless path (`--headless` takes the task from `flag("--headless")` or from the positional).
- `runTui` (in `cli.ts` OR imported): `try { const mod = await import("./tui/app.tsx"); return await mod.runTui(cfg, seed); } catch (e) { if (e instanceof Error && /Cannot find (module|package)|ERR_MODULE_NOT_FOUND|resolve/i.test(String(e))) { console.error("hx interativo precisa de react + ink — rode: bun add react ink"); return 1; } throw e; }`.

---

## 3. Tests

| File | Ports | Covers |
|---|---|---|
| `test/orchestrator/session.test.ts` | `test_session.py` | D2 (`messages` persist), D3 (`cancel` after a tool call → `interrupted` with no re-run), D4 (`steering.push` → `[steering]` in `messages`), D5 (fake gate → re-runs, runs out at `maxCorrections`); `Channel` put/subscribe/drain + types |
| `test/kernel/loop.test.ts` (addition) | `test_loop_steering.py` | `cancel.abort()` before the iteration → `interrupted`, `messages` intact; `steering` with 1 item → `[steering]` message + `steering_injected` event; `onChunk` passed on; `raw.usageEstimated` → `usage_estimated` event; `mutated` becomes `true` only with a `mutates` tool |
| `test/tui/render.test.ts` | `test_render.py` | D8 — each `kind` → expected `RenderLine`; hidden ones → `null`; `resultSummary` |
| `app.test.tsx` (today `test/tui/control-center.test.tsx`) | `test_tui_app.py` | D9 — `ink-testing-library` `render()` + `stdin.write()`: typing + Enter → `session.send` called; Ctrl+C → `cancel.abort()`; typing while `busy` → `steering.push`; `lastFrame()` contains the lines |
| `test/cli.test.ts` (addition) | `test_cli_surface.py` | D1 (`hx` with no subcmd → runTui; `hx run "x"` / `--headless` → headless), D10 (runTui degrades: failing `import` → message + exit 1 — mock via a `runTui` that receives the importer) |

`bun run check` green at the end. No test of Phases 1–3 changes an assertion (D11).

---

## 4. Known risks

1. **`tsc` needs `react`/`ink` installed** to type-check `.tsx`. Mitigation:
   `react`+`ink` in `optionalDependencies` **and installed in the repo** (`bun add`) — the
   "optional" marker documents "only the TUI uses them" and allows
   `bun install --omit=optional` in a headless deploy; local `tsc`/`biome`/`bun test` work
   because they are in `node_modules`. The `hx` entry still does `await import` and
   degrades — this protects the `--omit=optional` deploy. Unlike Phase 2's `langfuse`
   (which was not installed, because there the indirect `import(spec)` dodged `tsc`; JSX
   does not allow that).
2. **`Ink` + Bun**: `ink` runs under Bun (React reconciler + `yoga-layout`). If some
   component breaks under Bun, fall back to a simpler render (no `<Static>`, re-rendering
   the whole array) — the spec does not depend on `<Static>` for correctness, only for the
   performance of long scrollback.
3. **`Ctrl+C` during a tool's subprocess** (`bun test` in a `run_command`) does not kill
   the subprocess — `cancel` only acts at the iteration boundary; the subprocess finishes
   and then the loop stops. Documented, same as SPEC-0003.
4. **A live `AgentSession` accumulates `messages` with no ceiling** — microcompaction
   (ADR-0007) is Phase 5; until then, very long sessions grow the context. Same as SPEC-0003
   (which also left it to the compaction that already existed there).
5. **`useInput` does not cover `Alt+Enter` (new line)** portably in every terminal under
   Bun. Mitigation: accept single-line input in this phase; multi-line is post-merge
   polish if it gets annoying.

---

## 5. First step (dependency wiring)

```bash
git switch -c ts-fase-4
bun add --optional react ink
bun add -d @types/react ink-testing-library
```

`tsconfig.json`: `"jsx": "react-jsx"`, `"jsxImportSource": "react"`, make sure
`src/**/*.tsx` and `test/**/*.tsx` are in the `include`.

Then: `writing-plans` from this spec.
