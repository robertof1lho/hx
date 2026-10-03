# SPEC-0008 — Reescrita em TypeScript, Fase 4: TUI interativa (React Ink)

- **Status:** implementada (branch ts-fase-4)
- **Data:** 2026-09-03
- **Depende de:** SPEC-0005 (Fase 1), SPEC-0006 (Fase 2), SPEC-0007 (Fase 3, `main` `059f683`), ADR-0015 (charter).
- **Porta:** SPEC-0003 (modo interativo TUI). Substitui `prompt_toolkit`+`rich` por **React Ink**.

---

## 1. Objetivo

Dar ao `hx` a experiência do Claude Code: uma sessão viva no terminal — prompt sempre
disponível, prosa e tool calls aparecendo ao vivo, `Ctrl+C` interrompe o agente sem
matar a sessão, digitar com o agente rodando enfileira *steering*. Porta a SPEC-0003
inteira; a única troca estrutural é a camada de apresentação:
`prompt_toolkit`+`rich` → **`ink`+`react`**.

### O que carrega das Fases 1–3 (não muda de contrato)

`LLMClient.complete(messages, tools, model, onChunk)` — o streaming SSE **já existe**
desde a Fase 1 (parser completo, `tool_calls` fragmentados, fallback de `usage`
estimado). `AgentLoop.run`, `Orchestrator.run`/`runAgentic`, `runGates`, `HookRegistry`,
`Budget`/`Spend` — intocados no contrato. Nenhuma asserção de teste das Fases 1–3 muda.

### A inversão da D1 da SPEC-0003

A SPEC-0003 escolheu **threads, não asyncio** (D1), para não reescrever o núcleo. No
TS/Bun a base **já é async** (ADR-0015): `AgentSession.send()` é `async` e roda
concorrente com o render do Ink pelo próprio event loop — sem thread worker, sem
`_lock`, sem `ThreadPoolExecutor`. É um dos ganhos que o ADR-0015 previu. O `Channel`
continua existindo (testabilidade), mas é um pub/sub simples, não uma fila
thread-safe.

### O que muda

| Módulo | Mudança |
|---|---|
| `src/kernel/loop.ts` | `AgentLoop` `opts` ganha `cancel?`, `onChunk?`, `steering?`; campo `mutated`. `run()`: checa `cancel` no topo da iteração → `interrupted`; drena `steering` na fronteira; repassa `onChunk` ao `complete`; emite `usage_estimated` quando o stream não trouxe `usage`. **Com os 3 ausentes = byte-identical à Fase 3.** |
| `src/orchestrator/session.ts` | **novo** — `AgentSession`, `Channel`, `SendResult`, `Cancel`, `Steering` |
| `src/orchestrator/machine.ts` | `Orchestrator.openSession(): { session: AgentSession; channel: Channel }` — reusa `runnerFor`/`withEagerSkills`/`registry`/`hooks`. `run()`/`runAgentic()` intocados |
| `src/tui/render.ts` | **novo** — `eventToLine(rec): RenderLine \| null`, `resultSummary(res): string` — puros, testáveis sem terminal |
| `src/tui/app.tsx` | **novo** — o app Ink: scrollback (`<Static>`), região de stream + spinner, linha de input via `useInput`, keybindings, histórico `~/.hx/history`. Exporta `runTui(cfg, seed?): Promise<number>` |
| `index.ts` da TUI | **não criado** — o `cli.ts` importa `src/tui/app.tsx` direto |
| `src/cli.ts` | `hx` sem subcomando (e sem `--headless`) → `runTui`; `hx "texto"` → `runTui` com seed; `--headless "x"` = `hx run "x"`; `run`/`check`/`doctor` intocados. `runTui` faz `await import("./tui/app.tsx")` — se `react`/`ink` faltarem, imprime `bun add react ink` e sai 1 |
| `tsconfig.json` | `"jsx": "react-jsx"`, `"jsxImportSource": "react"` |
| `package.json` | `react` + `ink` em **`optionalDependencies`**; `@types/react` + `ink-testing-library` em `devDependencies`. `dependencies` continua ausente |
| `docs/adr/ADR-0012-modo-interativo-tui.md` | status → "portado para TS na SPEC-0008" |

### Critérios de aceitação (verificáveis)

| # | Critério | Como se verifica |
|---|---|---|
| D1 | `hx` sem subcomando abre a TUI; `hx run "x"` / `hx --headless "x"` rodam o caminho headless | `test/cli.test.ts` |
| D2 | `AgentSession.send()` mantém `messages` entre chamadas | `test/orchestrator/session.test.ts`: 2º `send` vê o histórico do 1º |
| D3 | `cancel` disparado após uma tool call → próxima iteração retorna `interrupted`, a tool NÃO re-executa, `messages` intacta | `test/orchestrator/session.test.ts` + `test/kernel/loop.test.ts` |
| D4 | Steering enfileirado no meio do loop → turno `[steering] <texto>` de usuário na fronteira + evento `steering_injected` | `test/orchestrator/session.test.ts` + `test/kernel/loop.test.ts` |
| D5 | Após settle, se `loop.mutated` → gates rodam; falha re-executa o loop até `maxCorrectionLoops`; esgotou → `halted_max_corrections` | `test/orchestrator/session.test.ts` com `FakeLLM` + gate falso |
| D6 | `LLMClient` com `onChunk` streama deltas e devolve o mesmo `LLMReply` (regressão da Fase 1) | `test/kernel/llm.test.ts` (já existe) |
| D7 | Stream sem `usage` → tokens estimados, evento `usage_estimated`, execução não quebra | `test/kernel/loop.test.ts`: `onChunk` + reply com `raw.usageEstimated` → emite `usage_estimated` |
| D8 | `render.ts` mapeia cada tipo de evento para uma `RenderLine` (ou `null` para os ocultos) | `test/tui/render.test.ts` |
| D9 | O app Ink roda sem TTY nos testes (`ink-testing-library`) | `test/tui/control-center.test.tsx` (era `app.test.tsx`) |
| D10 | O núcleo não importa `react`/`ink` fora de `src/tui/`; `runTui` degrada com mensagem clara se faltarem | `git grep -l 'from "react"\|from "ink"' src/` → só `src/tui/`; teste do caminho de degradação de `runTui` |
| D11 | Headless não regride — todos os ~130 testes das Fases 1–3 passam sem edição de asserção | `bun run check` |
| T1 | Zero dependência de runtime no núcleo | `package.json` `dependencies` ausente; `react`/`ink` só em `optionalDependencies` |
| T2 | `strict`, sem `any` implícito, `.tsx` tipa | `tsc --noEmit` limpo com `jsx: react-jsx` + `@types/react` |
| T3 | Paridade com o Python nos casos portados | `// paridade:` em cada módulo/teste |

### Fora de escopo (proposital, como na SPEC-0003)

- Layout full-screen / mouse / painéis. A TUI é **scrollback**, como o Claude Code.
- Retomada de sessão após crash (`state.json` continua write-only).
- Falar direto com `researcher`/`reviewer` — você fala com o `manager`, assiste o resto.
- Microcompactação de contexto (ADR-0007) — Fase 5. A sessão viva acumula `messages`
  sem teto nesta fase; risco #4.
- Consertar os `test.skipIf(win32)` de shell POSIX.

---

## 2. Contratos novos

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

**`Channel`** guarda um buffer E notifica assinantes: `put*` faz `buffer.push(item)` e
chama cada assinante com o item. `drain()` devolve o buffer e o zera. Sem
thread-safety (event loop único). Um assinante que lança é isolado com `try/catch`
(mesma disciplina do `EventLog`).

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

**`send(text)`** — porta `session.py::send` linha a linha:
1. `this.cancel.reset()`.
2. Se `messages` vazio e `systemPrompt` → `messages.push({ role: "system", content: systemPrompt })`.
3. `firstUser = (!hadUserTurn && context) ? \`${context}\n\n${text}\` : text`; `messages.push({ role: "user", content: firstUser })`; `hadUserTurn = true`.
4. `corrections = 0`, `gateSummary: string | null = null`.
5. Loop:
   - `loop = deps.loopFactory(this.cancel, (t) => this.channel.putChunk(t), this.steering)`
   - `res = await loop.run(profile, tools, "", { continueFrom: this.messages })`
   - `this.messages = loop.messages` (o loop trabalha sobre a MESMA lista; ressincroniza a referência — a Fase 1 já faz `this.messages = messages` no `AgentLoop`)
   - `res.reason === "interrupted"` → `emit(SendResult("interrupted", gateSummary, ""))`
   - `res.reason === "budget_exceeded"` → `emit(SendResult("halted_budget", gateSummary, ""))`
   - `!loop.mutated` → `emit(SendResult("settled", gateSummary, res.output))`
   - `report = await runGates(deps.gates, deps.projectRoot)`; `gateSummary = report.summary()`
   - `report.passed` → `emit(SendResult("settled", gateSummary, res.output))`
   - `corrections >= maxCorrections` → `emit(SendResult("halted_max_corrections", gateSummary, ""))`
   - `corrections += 1`; `this.messages.push({ role: "user", content: \`[validação falhou]\n${report.feedback()}\` })`; volta ao topo do loop.
   - `emit(r)` = `this.channel.putResult(r); return r;`

### `src/orchestrator/machine.ts` (aditivo)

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

### `src/kernel/loop.ts` (aditivo — porta `loop.py`)

`AgentLoop` constructor `opts` ganha `cancel?: Cancel`, `onChunk?: (t: string) => void`,
`steering?: Steering`. Campos `readonly cancel?`, `readonly onChunk?`, `readonly steering?`,
`mutated = false`.

Em `run()`:
- No início: `this.mutated = false`.
- Dentro do `for`, **imediatamente após** `this.spend.check(this.budget)` (e antes do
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
- Na chamada ao LLM: `this.llm.complete(messages, schemas, profile.model || null, this.onChunk ?? null)`.
- Após `AFTER_LLM_REPLY`: se o reply veio de stream sem `usage`
  (`rep.raw && typeof rep.raw === "object" && (rep.raw as { usageEstimated?: boolean }).usageEstimated`),
  emitir `this.log.emit("usage_estimated", { agent: profile.name, outTokens: rep.usage.outputTokens })`.
- Na seção de tool calls, **após** `tools.call` retornar (no ramo que executou de fato,
  não no bloqueado): `if (tools.get(call.name)?.mutates) this.mutated = true;`.

**Byte-identical à Fase 3 quando `cancel`/`onChunk`/`steering` ausentes:**
`this.cancel?.aborted` → `undefined` (falsy); `this.steering?.drain() ?? []` → `[]`;
`this.onChunk ?? null` → `null` (idêntico ao 4º arg atual); `usage_estimated` só dispara
no caminho de streaming (que hoje nenhum teste headless exercita); `mutated` é um campo
que ninguém lê fora do `AgentSession`. Os ~130 testes das Fases 1–3 passam sem mudança.

### `src/tui/render.ts` (novo — porta `render.py`)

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
agentic_run_start, agentic_run_end, context_compacted}` → `null`. Depois, por `kind`
(portar o `if/elif` do Python; markup `[dim]`/`[cyan]`/etc vira campos da `RenderLine`):
`tool_call` → `{ text: \`● ${tool}  ${short(args)}\`, dim: true }`; `agent_start` com
`depth > 0` → `{ text: \`↳ ${agent}\`, color: "cyan" }` (depth 0 → `null`); `llm_call` →
`{ text: \`· ${agent} · iteração ${iteration} (${model})\`, dim: true }`;
`steering_injected` → `{ text: \`→ [steering] ${short(text)}\`, color: "magenta" }`;
`validation` → `{ text: \`validação: ${summary}\`, color: passed ? "green" : "red" }`;
`budget_warning` → `{ text: \`⚠ ${limit} — $${usd} estimado, ${tokens} tokens\`, color: "yellow" }`;
`budget_stop`/`review_inconclusive` → `{ text: \`${kind}: ${short(limit ?? reason)}\`, color: "yellow" }`;
`review`/`review_sem_veredito` → `{ text: \`revisor: ${approved ? "APROVADO" : "REPROVADO"}\`, bold: true }`;
`interrupted` → `{ text: "⏸ interrompido", color: "yellow" }`; senão →
`{ text: String(kind), dim: true }`. `short(v, n=80)`.
`resultSummary(res)` → `res.gateSummary ? \`${res.outcome}  ·  gates: ${res.gateSummary}\` : res.outcome`.

### `src/tui/app.tsx` (novo)

`export async function runTui(cfg: Config, seed?: string): Promise<number>`:
- `const orch = await Orchestrator.create(cfg, { echo: false })` (não `new` — precisa de hooks/observability).
- `const { session, channel } = orch.openSession()`.
- `render(<App session={session} channel={channel} seed={seed} />)` (de `ink`), `await waitUntilExit()`, retorna 0.

`<App>` (função React, `ink` hooks):
- Estado: `lines: RenderLine[]` (scrollback), `streaming: string` (chunk atual), `busy: boolean`, `input: string`, `queued: string[]`, `history: string[]`, `histIdx`.
- `useEffect` no mount: `channel.subscribe(item => { ... })` — `event` → `eventToLine(rec)` não-null → `setLines(l => [...l, line])`; `chunk` → `setStreaming(s => s + item.text)`; `send_result` → flush `streaming` para `lines`, `setLines(l => [...l, { text: resultSummary(res), bold: true }])`, `setBusy(false)`, e se `queued` não vazio dispara o próximo. `seed` → `submit(seed)` uma vez.
- `useInput((ch, key) => { ... })`:
  - `key.return` (Enter): `input.trim()` → se `busy` → `session.steering.push(text)` + `setQueued(q => [...q, text])` + linha `⏳ na fila: <text>`; senão → `submit(text)`. `setInput("")`.
  - `key.ctrl && ch === "c"`: `if (!busy || (now - lastCtrlC) < 1000) exit()` senão `session.cancel.abort()`, `lastCtrlC = now`, linha `⏸ interrompendo… (Ctrl+C de novo para sair)`.
  - `key.ctrl && ch === "d"` com `input === ""`: `exit()`.
  - `key.ctrl && ch === "l"`: `setLines([]); setStreaming("")`.
  - `key.upArrow`/`key.downArrow`: navega `history` (arquivo `~/.hx/history`, carregado no mount, `appendFileSync` no submit).
  - `key.backspace`/`key.delete`: `setInput(s => s.slice(0, -1))`; senão printável → `setInput(s => s + ch)`.
- `submit(text)`: `setBusy(true)`, `appendFileSync(historyFile, text + "\n")`, `void session.send(text)` (não await — o `subscribe` trata o resultado).
- Render: `<Static items={lines}>{line => <Text key color dimColor={line.dim} bold={line.bold}>{line.text}</Text>}</Static>` + (se `streaming`) `<Text>{streaming}</Text>` + (se `busy`) `<Text dimColor>⠋ …</Text>` (spinner DIY, 1 frame ou um `useEffect` de intervalo) + `<Box><Text>hx› </Text><Text>{input}</Text></Box>`.

### `src/cli.ts` (aditivo)

- Novo: `if (!cmd || (cmd !== "run" && cmd !== "check" && cmd !== "doctor" && !cmd.startsWith("--")))` → é o modo TUI. `seed = cmd` (se `cmd` e não flag) senão `undefined`. `process.exit(await runTui(cfg, seed))`.
- `--headless` no lugar de/junto com `run`: `if (cmd === "run" || rest.includes("--headless") || cmd === "--headless")` → caminho headless (o `--headless` pega a tarefa de `flag("--headless")` ou do positional).
- `runTui` (em `cli.ts` OU importado): `try { const mod = await import("./tui/app.tsx"); return await mod.runTui(cfg, seed); } catch (e) { if (e instanceof Error && /Cannot find (module|package)|ERR_MODULE_NOT_FOUND|resolve/i.test(String(e))) { console.error("hx interativo precisa de react + ink — rode: bun add react ink"); return 1; } throw e; }`.

---

## 3. Testes

| Arquivo | Porta | Cobre |
|---|---|---|
| `test/orchestrator/session.test.ts` | `test_session.py` | D2 (`messages` persistem), D3 (`cancel` após tool call → `interrupted` sem re-run), D4 (`steering.push` → `[steering]` em `messages`), D5 (gate falso → re-roda, esgota em `maxCorrections`); `Channel` put/subscribe/drain + tipos |
| `test/kernel/loop.test.ts` (adição) | `test_loop_steering.py` | `cancel.abort()` antes da iteração → `interrupted`, `messages` intacta; `steering` com 1 item → `[steering]` message + evento `steering_injected`; `onChunk` repassado; `raw.usageEstimated` → evento `usage_estimated`; `mutated` vira `true` só com tool `mutates` |
| `test/tui/render.test.ts` | `test_render.py` | D8 — cada `kind` → `RenderLine` esperada; ocultos → `null`; `resultSummary` |
| `app.test.tsx` (hoje `test/tui/control-center.test.tsx`) | `test_tui_app.py` | D9 — `ink-testing-library` `render()` + `stdin.write()`: digitar + Enter → `session.send` chamado; Ctrl+C → `cancel.abort()`; digitar com `busy` → `steering.push`; `lastFrame()` contém as linhas |
| `test/cli.test.ts` (adição) | `test_cli_surface.py` | D1 (`hx` sem subcmd → runTui; `hx run "x"` / `--headless` → headless), D10 (runTui degrada: `import` falhando → mensagem + exit 1 — mockar via um `runTui` que recebe o importador) |

`bun run check` verde no fim. Nenhum teste das Fases 1–3 muda de asserção (D11).

---

## 4. Riscos conhecidos

1. **`tsc` precisa de `react`/`ink` instalados** para tipar `.tsx`. Mitigação:
   `react`+`ink` em `optionalDependencies` **e instalados no repo** (`bun add`) — o
   marcador "optional" documenta "só a TUI usa" e permite `bun install --omit=optional`
   num deploy headless; `tsc`/`biome`/`bun test` locais funcionam porque estão em
   `node_modules`. O `hx` entry ainda faz `await import` e degrada — protege o deploy
   `--omit=optional`. Diferente do `langfuse` da Fase 2 (que não foi instalado, porque
   lá o `import(spec)` indireto driblava o `tsc`; JSX não permite isso).
2. **`Ink` + Bun**: `ink` roda sob Bun (React reconciler + `yoga-layout`). Se algum
   componente quebrar sob Bun, cair para um render mais simples (sem `<Static>`,
   re-render do array inteiro) — a spec não depende de `<Static>` para correção, só
   para performance de scrollback longo.
3. **`Ctrl+C` durante um subprocess de tool** (`bun test` num `run_command`) não mata o
   subprocess — `cancel` só age na fronteira de iteração; o subprocess termina e então
   o loop para. Documentado, igual à SPEC-0003.
4. **`AgentSession` viva acumula `messages` sem teto** — a microcompactação (ADR-0007)
   é a Fase 5; até lá, sessões muito longas crescem o contexto. Igual à SPEC-0003
   (que também deixou para a compactação já existente lá).
5. **`useInput` não cobre `Alt+Enter` (nova linha)** de forma portável em todos os
   terminais sob Bun. Mitigação: aceitar input de uma linha nesta fase; multi-linha é
   polish pós-merge se incomodar.

---

## 5. Primeiro passo (fiação de dependência)

```bash
git switch -c ts-fase-4
bun add --optional react ink
bun add -d @types/react ink-testing-library
```

`tsconfig.json`: `"jsx": "react-jsx"`, `"jsxImportSource": "react"`, garantir que
`src/**/*.tsx` e `test/**/*.tsx` entram no `include`.

Depois: `writing-plans` a partir desta spec.
