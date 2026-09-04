# Fase 4 — TUI interativa em React Ink — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dar ao `hx` uma sessão interativa no terminal (estilo Claude Code) portando a SPEC-0003 para React Ink, com `AgentSession`/`Channel` assíncronos e `AgentLoop` re-ganhando `cancel`/`onChunk`/`steering`/`mutated`.

**Architecture:** O núcleo continua headless e determinístico. Uma camada nova `orchestrator/session.ts` expõe uma sessão viva (`AgentSession`) cuja lista `messages` sobrevive entre inputs; ela fala com a UI por um `Channel` pub/sub (sem threads — o event loop do Bun já dá concorrência). `AgentLoop` ganha três parâmetros opcionais (`cancel`, `onChunk`, `steering`) e um campo `mutated`; com os três ausentes o comportamento é idêntico ao da Fase 3. A UI (`src/tui/`) é um app Ink que assina o `Channel`, mantém o scrollback num `<Static>` e trata teclas via `useInput`. `react` e `ink` entram em `optionalDependencies` e são carregados por `import()` dinâmico atrás do entry `hx` sem subcomando.

**Tech Stack:** Bun runtime, TypeScript strict, React 18 + Ink 5 (`optionalDependencies`), `ink-testing-library` (dev), Biome lint/format, `bun test`.

**Spec:** `docs/spec/SPEC-0008-reescrita-typescript-fase-4.md` (porta a `docs/spec/SPEC-0003-modo-interativo-tui.md`).

## Global Constraints

- **T1 — zero dependência de runtime no núcleo.** `package.json` NÃO tem a chave `dependencies`. `react` e `ink` vão em `optionalDependencies`; `@types/react` e `ink-testing-library` em `devDependencies`. Nenhum arquivo fora de `src/tui/app.tsx` importa `react` ou `ink` (verificável: `git grep -l "from \"react\"\|from \"ink\"" src/` → só `src/tui/app.tsx`).
- **T2 — `strict`, sem `any` implícito.** `biome.json` tem `noExplicitAny: "error"`. `.tsx` tipa sob `tsc --noEmit` com `"jsx": "react-jsx"` + `@types/react`.
- **T3 — paridade.** Todo módulo `src/` novo começa com `// paridade: reference/harness/<caminho>.py` na linha 1. Todo teste novo tem `// paridade: reference/tests/<arquivo>.py` no topo (linha 1 ou 2, aceitável sob um único import `bun:test` que o organizeImports do Biome pode reordenar).
- **D11 — headless não regride.** Nenhuma asserção dos ~130 testes das Fases 1–3 muda. `AgentLoop` com `cancel`/`onChunk`/`steering` ausentes é byte-equivalente ao da Fase 3.
- **Comando de verificação:** `~/.bun/bin/bun.exe x biome check --write src test` e depois `bun run check` (= `bun test && tsc --noEmit && biome check src test`). Ambos verdes ao fim de cada task.
- **Commits:** frequentes, um por task no mínimo. Mensagens em pt-BR, prefixo convencional. Rodapé `Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>`.
- **Divergências documentadas da SPEC-0003 (deliberadas, já decididas):**
  1. SPEC-0003 D1 usa threads; aqui é async/event-loop (ADR-0015). `Channel` é pub/sub simples, não fila thread-safe.
  2. `AgentSession` recebe `profile` e `tools` no construtor (o Python preenche `session._profile`/`session._tools` depois de construir). Mesma semântica, uma etapa a menos.
  3. `cancel` é checado no **topo** da iteração, **antes** de `spend.check` — igual ao código de `reference/harness/kernel/loop.py`, não ao texto da SPEC-0003 ("após spend.check").
  4. O evento `usage_estimated` **é** emitido pelo `AgentLoop` quando o reply veio de streaming sem `usage`. A SPEC-0003 §streaming pede esse evento; o `reference/harness/kernel/loop.py` nunca o cabeou. O TS honra a spec.
  5. Sem `compaction` (é a Fase 5). Onde o `reference/loop.py` chama `needs_compaction`/`compact`, o TS não tem nada — a sessão viva acumula `messages` sem teto nesta fase (risco conhecido, SPEC-0008 §4.4).

---

## File Structure

| Arquivo | Papel | Task |
|---|---|---|
| `package.json` | `react`+`ink` em `optionalDependencies`; `@types/react`+`ink-testing-library` em `devDependencies` | 1 |
| `tsconfig.json` | `"jsx": "react-jsx"`, `"jsxImportSource": "react"` | 1 |
| `src/kernel/loop.ts` | `AgentLoop` ganha `opts.cancel`/`opts.onChunk`/`opts.steering` + campo `mutated`; checagem de cancel, dreno de steering, repasse de `onChunk`, emissão de `usage_estimated`, marcação de `mutated` | 2 |
| `test/kernel/loop.test.ts` | +6 testes (cancel, steering, onChunk, usage_estimated, mutated×2) | 2 |
| `src/orchestrator/session.ts` | **novo** — `Cancel`, `Steering`, `SendResult`, `Channel`, `AgentSession` | 3 |
| `test/orchestrator/session.test.ts` | **novo** — Channel + AgentSession (D2–D5) | 3 |
| `src/orchestrator/machine.ts` | `Orchestrator.openSession(): { session; channel }` | 4 |
| `test/orchestrator/open-session.test.ts` | **novo** — fiação de `openSession` | 4 |
| `src/tui/render.ts` | **novo** — `eventToLine(rec)` + `resultSummary(res)`, puros | 5 |
| `test/tui/render.test.ts` | **novo** — mapa de eventos → linha | 5 |
| `src/tui/run.ts` | **novo** — `runTui(cfg, seed?, load?)` com degradação se `ink` faltar | 6 |
| `test/tui/run.test.ts` | **novo** — degradação (load que lança) | 6 |
| `src/tui/app.tsx` | **novo** — o componente Ink (`<App>`) + `mountApp()` | 7 |
| `test/tui/app.test.tsx` | **novo** — `ink-testing-library` (D9) | 7 |
| `src/cli.ts` | `hx` sem subcomando / `hx "texto"` → `runTui`; `--headless` alias de `run` | 8 |
| `test/cli.test.ts` | +2 testes (roteамento TUI, `--headless`) | 8 |
| `docs/adr/ADR-0012-*.md` | status → "portado para TS na SPEC-0008" | 9 |

---

### Task 1: Fiação de dependências (react + ink + jsx)

**Files:**
- Modify: `package.json`
- Modify: `tsconfig.json`
- Test: `test/tui/deps-smoke.test.tsx` (Create)

**Interfaces:**
- Consumes: nada.
- Produces: `react` e `ink` resolvíveis em `node_modules`; `.tsx` compila sob `tsc`. `ink-testing-library` disponível para os testes das Tasks 5–8.

- [ ] **Step 1: Adicionar as dependências**

Rode (bun já está no PATH via `~/.bun/bin`):

```bash
~/.bun/bin/bun.exe add --optional react@^18.3.1 ink@^5.0.1
~/.bun/bin/bun.exe add --dev @types/react@^18.3.12 ink-testing-library@^4.0.0
```

Confirme que `package.json` ficou assim (a chave `dependencies` NÃO pode existir):

```json
{
  "name": "hx",
  "version": "0.1.0",
  "type": "module",
  "private": true,
  "bin": { "hx": "src/cli.ts" },
  "scripts": {
    "check": "bun test && tsc --noEmit && biome check src test",
    "lint": "biome check src test",
    "fmt": "biome format --write src test"
  },
  "devDependencies": {
    "@biomejs/biome": "^1.9.0",
    "@types/bun": "^1.4.0",
    "@types/react": "^18.3.12",
    "ink-testing-library": "^4.0.0",
    "typescript": "^5.6.0"
  },
  "optionalDependencies": {
    "langfuse": "^3.0.0",
    "react": "^18.3.1",
    "ink": "^5.0.1"
  }
}
```

Se o `bun add` reordenar as chaves de `optionalDependencies` em ordem alfabética (`ink`, `langfuse`, `react`), tudo bem — mantém.

- [ ] **Step 2: Habilitar JSX no tsconfig**

Edite `tsconfig.json` para:

```json
{
  "compilerOptions": {
    "strict": true,
    "noImplicitAny": true,
    "noUncheckedIndexedAccess": true,
    "moduleResolution": "bundler",
    "module": "ESNext",
    "target": "ESNext",
    "lib": ["ESNext"],
    "allowImportingTsExtensions": true,
    "skipLibCheck": true,
    "noEmit": true,
    "jsx": "react-jsx",
    "jsxImportSource": "react"
  },
  "include": ["src", "test"]
}
```

- [ ] **Step 3: Escrever o smoke test**

Crie `test/tui/deps-smoke.test.tsx`:

```tsx
import { expect, test } from "bun:test";
// paridade: reference/tests/test_tui_app.py (fiação — só confirma que react+ink resolvem)
import { Text } from "ink";
import { render } from "ink-testing-library";

test("react + ink resolvem e renderizam texto num .tsx", () => {
  const { lastFrame, unmount } = render(<Text>oi ink</Text>);
  expect(lastFrame()).toContain("oi ink");
  unmount();
});
```

- [ ] **Step 4: Rodar o smoke test**

Run: `~/.bun/bin/bun.exe test test/tui/deps-smoke.test.tsx`
Expected: PASS (1 test).

- [ ] **Step 5: `check` completo**

Run: `~/.bun/bin/bun.exe x biome check --write src test && ~/.bun/bin/bun.exe run check`
Expected: `bun test` verde (contagem antiga + 1), `tsc --noEmit` sem erro, `biome check` limpo.

- [ ] **Step 6: Commit**

```bash
git add package.json bun.lock tsconfig.json test/tui/deps-smoke.test.tsx
git commit -m "build(tui): react+ink em optionalDependencies, jsx no tsconfig (SPEC-0008 T1/T2)"
```

---

### Task 2: `AgentLoop` — cancel / onChunk / steering / mutated

**Files:**
- Modify: `src/kernel/loop.ts`
- Test: `test/kernel/loop.test.ts`

**Interfaces:**
- Consumes: `AgentLike.complete(messages, tools?, model?, onChunk?)` (já tem `onChunk?` na assinatura, `src/kernel/loop.ts:26-31`). `Tool.mutates?: boolean` (`src/tools/registry.ts:9`).
- Produces:
  - `new AgentLoop(llm, log, spend, budget, opts)` onde `opts` agora é
    `{ depth?: number; hooks?: HookRegistry; cancel?: CancelLike; onChunk?: ((delta: string) => void) | null; steering?: SteeringLike }`.
  - `type CancelLike = { readonly aborted: boolean }`.
  - `type SteeringLike = { drain(): string[] }`.
  - Campos públicos novos: `readonly cancel?: CancelLike`, `readonly onChunk: ((delta: string) => void) | null`, `readonly steering?: SteeringLike`, `mutated: boolean` (começa `false`, vira `true` quando uma tool com `mutates` executa; **resetado para `false` no início de cada `run()`**).
  - `run()` retorna `AgentResult` com `reason: "interrupted"` quando cancelado.
  - `CancelLike`/`SteeringLike` são estruturais de propósito: a Task 3 define as classes `Cancel` e `Steering` que os satisfazem.

- [ ] **Step 1: Escrever os testes que falham**

Adicione ao fim de `test/kernel/loop.test.ts` (o arquivo já importa `AgentLoop`, `Spend`, `defaultBudget`, `EventLog`, `ToolRegistry`, `reply`, `profile`, `tmp`, `FakeLLM`, `readFileSync`, `join`):

```ts
test("cancel abortado → reason interrupted, LLM nunca é chamado, evento interrupted", async () => {
  const runDir = tmp();
  const llm = new FakeLLM([reply({ content: "nunca chega" })]);
  const loop = new AgentLoop(llm, new EventLog(runDir, { echo: false }), new Spend(), defaultBudget(), {
    cancel: { aborted: true },
  });
  const r = await loop.run(profile(), new ToolRegistry(), "faça");
  expect(r.reason).toBe("interrupted");
  expect(r.ok).toBe(false);
  expect(r.output).toBe("interrompido pelo usuário");
  expect(llm.seen.length).toBe(0);
  expect(readFileSync(join(runDir, "events.jsonl"), "utf8")).toContain('"interrupted"');
});

test("steering: dreno na fronteira vira mensagem [steering] + evento steering_injected", async () => {
  const runDir = tmp();
  const steering = { q: ["mude o rumo"], drain(): string[] { return this.q.splice(0); } };
  const llm = new FakeLLM([reply({ content: "ok" })]);
  const loop = new AgentLoop(llm, new EventLog(runDir, { echo: false }), new Spend(), defaultBudget(), {
    steering,
  });
  await loop.run(profile(), new ToolRegistry(), "tarefa");
  const sent = llm.seen[0]!;
  expect(sent.some((m) => m.role === "user" && m.content === "[steering] mude o rumo")).toBe(true);
  expect(readFileSync(join(runDir, "events.jsonl"), "utf8")).toContain('"steering_injected"');
  expect(steering.q.length).toBe(0);
});

test("onChunk é repassado ao complete()", async () => {
  const seen: unknown[] = [];
  const llm = {
    async complete(_m: unknown, _t: unknown, _model: unknown, onChunk?: unknown) {
      seen.push(onChunk);
      return reply({ content: "ok" });
    },
  };
  const fn = (_d: string): void => {};
  const loop = new AgentLoop(
    llm as never,
    new EventLog(tmp(), { echo: false }),
    new Spend(),
    defaultBudget(),
    { onChunk: fn },
  );
  await loop.run(profile(), new ToolRegistry(), "faça");
  expect(seen[0]).toBe(fn);
});

test("usage_estimated: emitido quando o reply veio de stream sem usage", async () => {
  const runDir = tmp();
  const llm = new FakeLLM([reply({ content: "ok", raw: { usageEstimated: true } })]);
  const loop = new AgentLoop(llm, new EventLog(runDir, { echo: false }), new Spend(), defaultBudget(), {
    onChunk: () => {},
  });
  await loop.run(profile(), new ToolRegistry(), "faça");
  expect(readFileSync(join(runDir, "events.jsonl"), "utf8")).toContain('"usage_estimated"');
});

test("mutated: false até uma tool com mutates:true executar", async () => {
  const reg = new ToolRegistry();
  reg.add({
    name: "w",
    description: "d",
    parameters: { type: "object", properties: {} },
    mutates: true,
    fn: () => "escrito",
  });
  const llm = new FakeLLM([
    reply({ toolCalls: [{ id: "1", name: "w", arguments: "{}" }] }),
    reply({ content: "fim" }),
  ]);
  const loop = new AgentLoop(llm, new EventLog(tmp(), { echo: false }), new Spend(), defaultBudget());
  expect(loop.mutated).toBe(false);
  await loop.run(profile(), reg, "faça");
  expect(loop.mutated).toBe(true);
});

test("mutated: continua false com tool sem mutates; reset a cada run()", async () => {
  const reg = new ToolRegistry();
  reg.add({
    name: "r",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => "lido",
  });
  const llm = new FakeLLM([
    reply({ toolCalls: [{ id: "1", name: "r", arguments: "{}" }] }),
    reply({ content: "fim" }),
    reply({ content: "segundo run" }),
  ]);
  const loop = new AgentLoop(llm, new EventLog(tmp(), { echo: false }), new Spend(), defaultBudget());
  await loop.run(profile(), reg, "faça");
  expect(loop.mutated).toBe(false);
  loop.mutated = true; // sujeira de um turno anterior
  await loop.run(profile(), new ToolRegistry(), "outro");
  expect(loop.mutated).toBe(false); // run() resetou
});
```

- [ ] **Step 2: Rodar — devem falhar**

Run: `~/.bun/bin/bun.exe test test/kernel/loop.test.ts`
Expected: os 6 novos testes FALHAM (`opts.cancel` ignorado, `loop.mutated` é `undefined`, sem eventos novos). Os testes antigos continuam passando.

- [ ] **Step 3: Estender o construtor**

Em `src/kernel/loop.ts`, adicione os tipos abaixo do bloco de imports (após a linha `import type { LLMReply, Message } from "./llm.ts";`):

```ts
export type CancelLike = { readonly aborted: boolean };
export type SteeringLike = { drain(): string[] };
```

Troque a declaração de campos e o construtor de `AgentLoop` (linhas ~40-61) por:

```ts
  readonly llm: AgentLike;
  readonly log: EventLog;
  readonly spend: Spend;
  readonly budget: Budget;
  readonly depth: number;
  readonly hooks: HookRegistry;
  readonly cancel?: CancelLike;
  readonly onChunk: ((delta: string) => void) | null;
  readonly steering?: SteeringLike;
  messages: Message[] = [];
  mutated = false;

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
  }
```

- [ ] **Step 4: Reset de `mutated` no início de `run()`**

Logo após `this.messages = messages;` (a primeira, ~linha 73, antes de `const schemas = ...`), acrescente:

```ts
    this.mutated = false;
```

- [ ] **Step 5: Checagem de cancel + dreno de steering no topo da iteração**

No `for (let i = 1; i <= profile.maxIterations; i++) {`, ANTES do `try { this.spend.check(this.budget); }`, insira (paridade `reference/harness/kernel/loop.py:63-67` — cancel vem antes do spend.check):

```ts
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
```

Depois do `catch`/`throw e;` do `spend.check` (ou seja, logo antes de `messages = this.hooks.runFilter(BEFORE_LLM_CALL, ...)`), insira o dreno de steering (paridade `loop.py:85-92`):

```ts
      if (this.steering) {
        for (const q of this.steering.drain()) {
          messages.push({ role: "user", content: `[steering] ${q}` });
          this.log.emit("steering_injected", { agent: profile.name, text: q.slice(0, 200) });
        }
      }
```

- [ ] **Step 6: Repassar `onChunk` ao `complete`**

Troque a linha `let rep = await this.llm.complete(messages, schemas, profile.model || null);` por:

```ts
      let rep = await this.llm.complete(messages, schemas, profile.model || null, this.onChunk);
```

(`this.onChunk` é `null` quando ausente — idêntico ao 4º parâmetro default de hoje; byte-equivalente.)

- [ ] **Step 7: Emitir `usage_estimated`**

Logo após `rep = this.hooks.runFilter(AFTER_LLM_REPLY, rep, { ... });` e antes de `this.spend.addLlm(rep.usage);`, insira:

```ts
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
```

- [ ] **Step 8: Marcar `mutated` quando uma tool com `mutates` executa**

Há dois pontos onde `result = await tools.call(...)` roda (o ramo com gates, ~linha 199, e o ramo sem gates, ~linha 202). Em AMBOS, imediatamente após a linha `result = await tools.call(...)`, acrescente:

```ts
          if (tools.get(call.name)?.mutates) this.mutated = true;
```

(No ramo bloqueado — `if (!decision.allow)` — NÃO marque: a tool não executou.)

- [ ] **Step 9: Rodar os testes do arquivo**

Run: `~/.bun/bin/bun.exe test test/kernel/loop.test.ts`
Expected: todos PASS (antigos + 6 novos).

- [ ] **Step 10: Suite inteira + check**

Run: `~/.bun/bin/bun.exe x biome check --write src test && ~/.bun/bin/bun.exe run check`
Expected: verde. Confirme que a contagem de testes das Fases 1–3 não caiu (só subiu em 6).

- [ ] **Step 11: Commit**

```bash
git add src/kernel/loop.ts test/kernel/loop.test.ts
git commit -m "feat(kernel): AgentLoop re-ganha cancel/onChunk/steering + campo mutated (SPEC-0008 D3/D4/D7)"
```

---

### Task 3: `src/orchestrator/session.ts` — Cancel, Steering, SendResult, Channel, AgentSession

**Files:**
- Create: `src/orchestrator/session.ts`
- Test: `test/orchestrator/session.test.ts` (Create)

**Interfaces:**
- Consumes:
  - `AgentLoop` (Task 2) — mas `AgentSession` só depende de uma forma estrutural, `LoopLike`, para poder ser testada com um fake.
  - `runGates(gates, cwd, opts?)` de `src/validation/gates.ts` → `Promise<ValidationReport>` com `.passed: boolean`, `.summary(): string`, `.feedback(): string`.
  - `GateSpec` de `src/validation/gates.ts`.
  - `Message` de `src/kernel/llm.ts`.
  - `AgentProfile` de `src/subagents/profiles.ts`.
  - `ToolRegistry` de `src/tools/registry.ts`.
- Produces (todos `export`):
  - `class Cancel { aborted: boolean; abort(): void; reset(): void }` — satisfaz `CancelLike`.
  - `class Steering { push(text: string): void; drain(): string[]; get length(): number }` — satisfaz `SteeringLike`.
  - `interface SendResult { outcome: "settled" | "interrupted" | "halted_budget" | "halted_max_corrections"; gateSummary: string | null; text: string }`
  - `type ChannelItem = { kind: "event"; rec: Record<string, unknown> } | { kind: "chunk"; text: string } | { kind: "send_result"; res: SendResult }`
  - `class Channel { putEvent(rec): void; putChunk(text): void; putResult(res): void; subscribe(fn: (item: ChannelItem) => void): () => void; drain(): ChannelItem[] }`
  - `interface LoopLike { run(profile: AgentProfile, tools: ToolRegistry, task: string, opts?: { extraContext?: string; continueFrom?: Message[] }): Promise<{ ok: boolean; output: string; iterations: number; reason: string }>; messages: Message[]; mutated: boolean }`
  - `type LoopFactory = (cancel: Cancel, onChunk: (t: string) => void, steering: Steering) => LoopLike`
  - `interface AgentSessionDeps { loopFactory: LoopFactory; gates: GateSpec[]; projectRoot: string; channel: Channel; profile: AgentProfile; tools: ToolRegistry; systemPrompt?: string; context?: string; maxCorrections?: number }`
  - `class AgentSession { messages: Message[]; readonly cancel: Cancel; readonly steering: Steering; constructor(deps: AgentSessionDeps); send(text: string): Promise<SendResult> }`

- [ ] **Step 1: Escrever os testes que falham**

Crie `test/orchestrator/session.test.ts`:

```ts
import { expect, test } from "bun:test";
// paridade: reference/tests/test_session.py
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message } from "../../src/kernel/llm.ts";
import {
  AgentSession,
  Cancel,
  Channel,
  type LoopLike,
  Steering,
} from "../../src/orchestrator/session.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "hx-sess-"));
const profile = (): AgentProfile => ({
  name: "manager",
  description: "d",
  model: null,
  tools: [],
  systemPrompt: "voce e o gerente",
  maxIterations: 10,
  runtime: "model",
  eagerSkills: [],
});

// Loop fake: roda um "script" de turnos. Cada entrada diz o que aconteceu neste send().
type Turn = { reason?: string; output?: string; mutated?: boolean; push?: string };
class FakeLoop implements LoopLike {
  messages: Message[] = [];
  mutated = false;
  constructor(
    private turns: Turn[],
    readonly cancel: Cancel,
    readonly steering: Steering,
  ) {}
  async run(
    _p: AgentProfile,
    _t: ToolRegistry,
    _task: string,
    opts: { continueFrom?: Message[] } = {},
  ) {
    this.messages = opts.continueFrom ?? [];
    const turn = this.turns.shift() ?? { reason: "completed", output: "" };
    if (turn.push) this.messages.push({ role: "assistant", content: turn.push });
    this.mutated = turn.mutated ?? false;
    for (const q of this.steering.drain()) {
      this.messages.push({ role: "user", content: `[steering] ${q}` });
    }
    return {
      ok: turn.reason === undefined || turn.reason === "completed",
      output: turn.output ?? "",
      iterations: 1,
      reason: turn.reason ?? "completed",
    };
  }
}

function session(turnsPerSend: Turn[][], gatesPass = true, maxCorrections = 3) {
  const channel = new Channel();
  const items: unknown[] = [];
  channel.subscribe((it) => items.push(it));
  let call = 0;
  const s = new AgentSession({
    loopFactory: (cancel, _onChunk, steering) =>
      new FakeLoop(turnsPerSend[call++] ?? [{}], cancel, steering),
    gates: gatesPass ? [] : [{ name: "t", cmd: "false" }],
    projectRoot: tmp(),
    channel,
    profile: profile(),
    tools: new ToolRegistry(),
    systemPrompt: "voce e o gerente",
    context: "<contexto>",
    maxCorrections,
  });
  return { s, items, channel };
}

test("D2: messages sobrevivem entre sends; system + contexto semeados uma vez", async () => {
  const { s } = session([[{ output: "primeiro" }], [{ output: "segundo" }]]);
  await s.send("oi");
  expect(s.messages[0]).toEqual({ role: "system", content: "voce e o gerente" });
  expect(s.messages[1]).toEqual({ role: "user", content: "<contexto>\n\noi" });
  const lenApos1 = s.messages.length;
  await s.send("de novo");
  // 2º send NÃO re-semeia system nem contexto
  expect(s.messages.filter((m) => m.role === "system").length).toBe(1);
  expect(s.messages[lenApos1]).toEqual({ role: "user", content: "de novo" });
});

test("D3: reason interrupted → SendResult interrompido, messages preservadas", async () => {
  const { s, items } = session([[{ reason: "interrupted" }]]);
  const res = await s.send("faça");
  expect(res.outcome).toBe("interrupted");
  expect(s.messages.some((m) => m.role === "user" && m.content === "<contexto>\n\nfaça")).toBe(true);
  expect(items.at(-1)).toEqual({ kind: "send_result", res });
});

test("reason budget_exceeded → halted_budget", async () => {
  const { s } = session([[{ reason: "budget_exceeded" }]]);
  expect((await s.send("x")).outcome).toBe("halted_budget");
});

test("assentou sem mutar → settled sem rodar gates", async () => {
  const { s } = session([[{ output: "pronto", mutated: false }]], false);
  const res = await s.send("x");
  expect(res.outcome).toBe("settled");
  expect(res.gateSummary).toBeNull();
  expect(res.text).toBe("pronto");
});

test("D5: mutou + gates passam → settled com gateSummary", async () => {
  const { s } = session([[{ output: "fiz", mutated: true }]], true);
  const res = await s.send("x");
  expect(res.outcome).toBe("settled");
  expect(res.gateSummary).toBe(""); // runGates([]) → summary() vazio
});

test("D5: mutou + gates falham → corrige até o teto → halted_max_corrections", async () => {
  const { s } = session(
    [[{ output: "t1", mutated: true }, { output: "t2", mutated: true }, { output: "t3", mutated: true }]],
    false,
    2,
  );
  const res = await s.send("x");
  expect(res.outcome).toBe("halted_max_corrections");
  // 2 realimentações "[validação falhou]" antes de desistir
  expect(s.messages.filter((m) => m.role === "user" && String(m.content).startsWith("[validação falhou]")).length).toBe(2);
});

test("Channel: subscribe recebe eventos, drain esvazia o buffer, unsubscribe para", async () => {
  const ch = new Channel();
  const seen: unknown[] = [];
  const off = ch.subscribe((it) => seen.push(it));
  ch.putEvent({ kind: "x" });
  ch.putChunk("abc");
  expect(seen.length).toBe(2);
  const drained = ch.drain();
  expect(drained.length).toBe(2);
  expect(ch.drain().length).toBe(0);
  off();
  ch.putChunk("depois");
  expect(seen.length).toBe(2);
});

test("Cancel e Steering: contratos básicos", () => {
  const c = new Cancel();
  expect(c.aborted).toBe(false);
  c.abort();
  expect(c.aborted).toBe(true);
  c.reset();
  expect(c.aborted).toBe(false);
  const st = new Steering();
  st.push("a");
  st.push("b");
  expect(st.length).toBe(2);
  expect(st.drain()).toEqual(["a", "b"]);
  expect(st.length).toBe(0);
  expect(st.drain()).toEqual([]);
});
```

Nota sobre o teste D5-passa: `runGates([], root)` roda zero portões e `ValidationReport([]).summary()` devolve `""` (join de lista vazia) e `.passed` é `true` (`every` de lista vazia). Por isso `gateSummary === ""` e o outcome é `settled`.

- [ ] **Step 2: Rodar — devem falhar**

Run: `~/.bun/bin/bun.exe test test/orchestrator/session.test.ts`
Expected: FALHA no import (`src/orchestrator/session.ts` não existe).

- [ ] **Step 3: Implementar `src/orchestrator/session.ts`**

```ts
// paridade: reference/harness/orchestrator/session.py
import type { Message } from "../kernel/llm.ts";
import type { AgentProfile } from "../subagents/profiles.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import { type GateSpec, runGates } from "../validation/gates.ts";

export class Cancel {
  aborted = false;
  abort(): void {
    this.aborted = true;
  }
  reset(): void {
    this.aborted = false;
  }
}

export class Steering {
  private q: string[] = [];
  push(text: string): void {
    this.q.push(text);
  }
  drain(): string[] {
    return this.q.splice(0);
  }
  get length(): number {
    return this.q.length;
  }
}

export interface SendResult {
  outcome: "settled" | "interrupted" | "halted_budget" | "halted_max_corrections";
  gateSummary: string | null;
  text: string;
}

export type ChannelItem =
  | { kind: "event"; rec: Record<string, unknown> }
  | { kind: "chunk"; text: string }
  | { kind: "send_result"; res: SendResult };

export class Channel {
  private buffer: ChannelItem[] = [];
  private subs = new Set<(item: ChannelItem) => void>();

  private emit(item: ChannelItem): void {
    this.buffer.push(item);
    for (const fn of this.subs) {
      try {
        fn(item);
      } catch (e) {
        process.stderr.write(`[tui] assinante do Channel falhou: ${String(e)}\n`);
      }
    }
  }

  putEvent(rec: Record<string, unknown>): void {
    this.emit({ kind: "event", rec });
  }
  putChunk(text: string): void {
    this.emit({ kind: "chunk", text });
  }
  putResult(res: SendResult): void {
    this.emit({ kind: "send_result", res });
  }

  subscribe(fn: (item: ChannelItem) => void): () => void {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }

  drain(): ChannelItem[] {
    return this.buffer.splice(0);
  }
}

export interface LoopLike {
  run(
    profile: AgentProfile,
    tools: ToolRegistry,
    task: string,
    opts?: { extraContext?: string; continueFrom?: Message[] },
  ): Promise<{ ok: boolean; output: string; iterations: number; reason: string }>;
  messages: Message[];
  mutated: boolean;
}

export type LoopFactory = (
  cancel: Cancel,
  onChunk: (t: string) => void,
  steering: Steering,
) => LoopLike;

export interface AgentSessionDeps {
  loopFactory: LoopFactory;
  gates: GateSpec[];
  projectRoot: string;
  channel: Channel;
  profile: AgentProfile;
  tools: ToolRegistry;
  systemPrompt?: string;
  context?: string;
  maxCorrections?: number;
}

export class AgentSession {
  messages: Message[] = [];
  readonly cancel = new Cancel();
  readonly steering = new Steering();
  private readonly deps: AgentSessionDeps;
  private readonly maxCorrections: number;
  private hadUserTurn = false;

  constructor(deps: AgentSessionDeps) {
    this.deps = deps;
    this.maxCorrections = deps.maxCorrections ?? 3;
  }

  async send(text: string): Promise<SendResult> {
    this.cancel.reset();
    const { systemPrompt, context } = this.deps;
    if (this.messages.length === 0 && systemPrompt) {
      this.messages.push({ role: "system", content: systemPrompt });
    }
    const firstUser =
      !this.hadUserTurn && context ? `${context}\n\n${text}` : text;
    this.messages.push({ role: "user", content: firstUser });
    this.hadUserTurn = true;

    let corrections = 0;
    let gateSummary: string | null = null;

    for (;;) {
      const loop = this.deps.loopFactory(
        this.cancel,
        (t) => this.deps.channel.putChunk(t),
        this.steering,
      );
      const res = await loop.run(this.deps.profile, this.deps.tools, "", {
        continueFrom: this.messages,
      });
      this.messages = loop.messages;

      if (res.reason === "interrupted") {
        return this.finish({ outcome: "interrupted", gateSummary, text: "" });
      }
      if (res.reason === "budget_exceeded") {
        return this.finish({ outcome: "halted_budget", gateSummary, text: "" });
      }
      if (!loop.mutated) {
        return this.finish({ outcome: "settled", gateSummary, text: res.output });
      }

      const report = await runGates(this.deps.gates, this.deps.projectRoot);
      gateSummary = report.summary();
      if (report.passed) {
        return this.finish({ outcome: "settled", gateSummary, text: res.output });
      }
      if (corrections >= this.maxCorrections) {
        return this.finish({ outcome: "halted_max_corrections", gateSummary, text: "" });
      }
      corrections += 1;
      this.messages.push({
        role: "user",
        content: `[validação falhou]\n${report.feedback()}`,
      });
    }
  }

  private finish(res: SendResult): SendResult {
    this.deps.channel.putResult(res);
    return res;
  }
}
```

- [ ] **Step 4: Rodar os testes do arquivo**

Run: `~/.bun/bin/bun.exe test test/orchestrator/session.test.ts`
Expected: todos PASS.

- [ ] **Step 5: check completo**

Run: `~/.bun/bin/bun.exe x biome check --write src test && ~/.bun/bin/bun.exe run check`
Expected: verde.

- [ ] **Step 6: Commit**

```bash
git add src/orchestrator/session.ts test/orchestrator/session.test.ts
git commit -m "feat(orchestrator): AgentSession + Channel assíncronos (porta session.py, SPEC-0008 D2-D5)"
```

---

### Task 4: `Orchestrator.openSession()`

**Files:**
- Modify: `src/orchestrator/machine.ts`
- Test: `test/orchestrator/open-session.test.ts` (Create)

**Interfaces:**
- Consumes: `AgentSession`, `Channel`, `Cancel`, `Steering` de `src/orchestrator/session.ts` (Task 3). `AgentLoop` (Task 2, com `opts.cancel`/`opts.onChunk`/`opts.steering`).
- Produces: `openSession(): { session: AgentSession; channel: Channel }` — método público de `Orchestrator`. Lança `Error("perfil 'manager' não encontrado ...")` se não houver `manager.md`. Anexa um assinante ao `this.log.subscribers` que faz `channel.putEvent(rec)`. Emite `session_open`.

- [ ] **Step 1: Escrever o teste que falha**

Crie `test/orchestrator/open-session.test.ts`:

```ts
import { expect, test } from "bun:test";
// paridade: reference/tests/test_session.py (fiação do open_session)
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";
import { AgentSession, Channel } from "../../src/orchestrator/session.ts";

function projetoManager(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-os-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "manager.md"),
    "---\nname: manager\ndescription: gerente\ntools: read_file\n---\nvoce e o gerente\n",
  );
  writeFileSync(join(d, "config.toml"), '[models]\nmain = "fake/m"\n');
  return d;
}

test("openSession devolve AgentSession + Channel e emite session_open", async () => {
  const orch = await Orchestrator.create(await loadConfig(projetoManager()), { echo: false });
  const { session, channel } = orch.openSession();
  expect(session).toBeInstanceOf(AgentSession);
  expect(channel).toBeInstanceOf(Channel);
});

test("openSession: eventos do EventLog chegam no Channel", async () => {
  const orch = await Orchestrator.create(await loadConfig(projetoManager()), { echo: false });
  const { channel } = orch.openSession();
  const seen: string[] = [];
  channel.subscribe((it) => {
    if (it.kind === "event") seen.push(String(it.rec.kind));
  });
  orch.log.emit("teste_evento", { x: 1 });
  expect(seen).toContain("teste_evento");
});

test("openSession sem manager.md → erro claro", async () => {
  const d = mkdtempSync(join(tmpdir(), "hx-os2-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(join(d, "config.toml"), '[models]\nmain = "m"\n');
  const orch = await Orchestrator.create(await loadConfig(d), { echo: false });
  expect(() => orch.openSession()).toThrow(/perfil 'manager' não encontrado/);
});
```

- [ ] **Step 2: Rodar — falha**

Run: `~/.bun/bin/bun.exe test test/orchestrator/open-session.test.ts`
Expected: FALHA (`orch.openSession is not a function`).

- [ ] **Step 3: Importar os símbolos novos em `machine.ts`**

Adicione ao bloco de imports de `src/orchestrator/machine.ts` (junto dos outros `../orchestrator`/`./`):

```ts
import { AgentSession, type Cancel, Channel, type Steering } from "./session.ts";
```

- [ ] **Step 4: Implementar `openSession()`**

Adicione o método público logo após `runAgentic(...)` / `finishAgentic(...)` (antes de `private async review(`):

```ts
  // ---------- sessão interativa (SPEC-0008) ----------
  // O loop do 'manager' fica vivo entre os inputs do usuário. Reaproveita
  // registry, withEagerSkills e o mesmo Budget agêntico do runAgentic.
  openSession(): { session: AgentSession; channel: Channel } {
    if (!this.profiles.manager) {
      throw new Error(`perfil 'manager' não encontrado em ${this.cfg.agentsDir}/manager.md`);
    }
    const manager = this.withEagerSkills(this.profiles.manager);
    const tools = manager.tools.length ? this.registry.subset(manager.tools) : this.registry;
    const channel = new Channel();
    this.log.subscribers.push((rec) => channel.putEvent(rec));

    const session = new AgentSession({
      loopFactory: (cancel: Cancel, onChunk: (t: string) => void, steering: Steering) =>
        new AgentLoop(this.llm, this.log, this.spend, this.cfg.budgetAgentic, {
          depth: 0,
          hooks: this.hooks,
          cancel,
          onChunk,
          steering,
        }),
      gates: this.cfg.gates,
      projectRoot: this.cfg.projectRoot,
      channel,
      profile: manager,
      tools,
      systemPrompt: manager.systemPrompt,
      context: this.contextBlock(),
      maxCorrections: this.budget.maxCorrectionLoops,
    });
    this.log.emit("session_open", { runId: this.runId, manager: manager.name });
    return { session, channel };
  }
```

Nota: `contextBlock()` é `private` — `openSession` é método da mesma classe, acesso OK. `AgentLoop` já está importado (`../kernel/loop.ts`).

- [ ] **Step 5: Rodar o arquivo + suite**

Run: `~/.bun/bin/bun.exe test test/orchestrator/open-session.test.ts && ~/.bun/bin/bun.exe x biome check --write src test && ~/.bun/bin/bun.exe run check`
Expected: verde.

- [ ] **Step 6: Commit**

```bash
git add src/orchestrator/machine.ts test/orchestrator/open-session.test.ts
git commit -m "feat(orchestrator): Orchestrator.openSession() — fiação da sessão interativa (SPEC-0008)"
```

---

### Task 5: `src/tui/render.ts` — tradução de evento → linha

**Files:**
- Create: `src/tui/render.ts`
- Test: `test/tui/render.test.ts` (Create)

**Interfaces:**
- Consumes: `SendResult` de `src/orchestrator/session.ts` (Task 3).
- Produces (todos `export`):
  - `interface RenderLine { text: string; color?: "cyan" | "magenta" | "green" | "red" | "yellow"; dim?: boolean; bold?: boolean }`
  - `function eventToLine(rec: Record<string, unknown>): RenderLine | null` — porta `event_to_text` de `reference/harness/tui/render.py`. Eventos ocultos → `null`.
  - `function resultSummary(res: SendResult): string` — porta `result_summary`.

- [ ] **Step 1: Escrever os testes que falham**

Crie `test/tui/render.test.ts`:

```ts
import { expect, test } from "bun:test";
// paridade: reference/tests/test_render.py
import type { SendResult } from "../../src/orchestrator/session.ts";
import { eventToLine, resultSummary } from "../../src/tui/render.ts";

test("eventos ocultos → null", () => {
  for (const kind of [
    "run_start",
    "run_end",
    "session_open",
    "agent_done",
    "agent_settled",
    "agentic_run_start",
    "agentic_run_end",
    "context_compacted",
  ]) {
    expect(eventToLine({ kind })).toBeNull();
  }
});

test("tool_call → linha dim com ● e args truncados", () => {
  const line = eventToLine({ kind: "tool_call", tool: "write_file", args: "x".repeat(120) });
  expect(line).not.toBeNull();
  expect(line?.dim).toBe(true);
  expect(line?.text.startsWith("● write_file ")).toBe(true);
  expect(line?.text.length).toBeLessThan(120 + 20);
  expect(line?.text.endsWith("…")).toBe(true);
});

test("agent_start depth 0 → null; depth > 0 → linha cyan", () => {
  expect(eventToLine({ kind: "agent_start", agent: "main", depth: 0 })).toBeNull();
  const line = eventToLine({ kind: "agent_start", agent: "researcher", depth: 1 });
  expect(line).toEqual({ text: "↳ researcher", color: "cyan" });
});

test("llm_call → linha dim com agente/iteração/modelo", () => {
  const line = eventToLine({ kind: "llm_call", agent: "manager", iteration: 3, model: "fake/m" });
  expect(line).toEqual({ text: "· manager · iteração 3 (fake/m)", dim: true });
});

test("steering_injected → linha magenta", () => {
  expect(eventToLine({ kind: "steering_injected", text: "vira à esquerda" })).toEqual({
    text: "→ [steering] vira à esquerda",
    color: "magenta",
  });
});

test("validation → verde se passou, vermelho se não", () => {
  expect(eventToLine({ kind: "validation", summary: "testes=ok", passed: true })).toEqual({
    text: "validação: testes=ok",
    color: "green",
  });
  expect(eventToLine({ kind: "validation", summary: "testes=FALHOU", passed: false })).toEqual({
    text: "validação: testes=FALHOU",
    color: "red",
  });
});

test("budget_warning → linha amarela com ⚠", () => {
  const line = eventToLine({ kind: "budget_warning", limit: "warnUsd", usd: 0.12, tokens: 3400 });
  expect(line?.color).toBe("yellow");
  expect(line?.text).toBe("⚠ warnUsd — $0.12 estimado, 3400 tokens");
});

test("budget_stop / review_inconclusive → linha amarela com o motivo", () => {
  expect(eventToLine({ kind: "budget_stop", limit: "maxUsd" })).toEqual({
    text: "budget_stop: maxUsd",
    color: "yellow",
  });
  expect(eventToLine({ kind: "review_inconclusive", reason: "max_iterations" })).toEqual({
    text: "review_inconclusive: max_iterations",
    color: "yellow",
  });
});

test("review / review_sem_veredito → bold APROVADO|REPROVADO", () => {
  expect(eventToLine({ kind: "review", approved: true })).toEqual({
    text: "revisor: APROVADO",
    bold: true,
  });
  expect(eventToLine({ kind: "review_sem_veredito", approved: false })).toEqual({
    text: "revisor: REPROVADO",
    bold: true,
  });
});

test("interrupted → linha amarela", () => {
  expect(eventToLine({ kind: "interrupted" })).toEqual({ text: "⏸ interrompido", color: "yellow" });
});

test("evento desconhecido → linha dim com o kind cru", () => {
  expect(eventToLine({ kind: "coisa_nova" })).toEqual({ text: "coisa_nova", dim: true });
});

test("resultSummary: com e sem gateSummary", () => {
  const base: SendResult = { outcome: "settled", gateSummary: null, text: "" };
  expect(resultSummary(base)).toBe("settled");
  expect(resultSummary({ ...base, gateSummary: "testes=ok" })).toBe("settled  ·  gates: testes=ok");
});
```

- [ ] **Step 2: Rodar — falha**

Run: `~/.bun/bin/bun.exe test test/tui/render.test.ts`
Expected: FALHA (módulo não existe).

- [ ] **Step 3: Implementar `src/tui/render.ts`**

```ts
// paridade: reference/harness/tui/render.py
import type { SendResult } from "../orchestrator/session.ts";

export interface RenderLine {
  text: string;
  color?: "cyan" | "magenta" | "green" | "red" | "yellow";
  dim?: boolean;
  bold?: boolean;
}

const HIDDEN = new Set([
  "run_start",
  "run_end",
  "session_open",
  "agent_done",
  "agent_settled",
  "agentic_run_start",
  "agentic_run_end",
  "context_compacted",
]);

function short(v: unknown, n = 80): string {
  const s = String(v);
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`;
}

export function eventToLine(rec: Record<string, unknown>): RenderLine | null {
  const kind = String(rec.kind ?? "");
  if (HIDDEN.has(kind)) return null;

  if (kind === "tool_call") {
    return { text: `● ${rec.tool} ${short(rec.args)}`, dim: true };
  }
  if (kind === "agent_start") {
    if ((rec.depth ?? 0) === 0) return null;
    return { text: `↳ ${rec.agent}`, color: "cyan" };
  }
  if (kind === "llm_call") {
    return {
      text: `· ${rec.agent} · iteração ${rec.iteration} (${rec.model})`,
      dim: true,
    };
  }
  if (kind === "steering_injected") {
    return { text: `→ [steering] ${short(rec.text)}`, color: "magenta" };
  }
  if (kind === "validation") {
    return { text: `validação: ${rec.summary}`, color: rec.passed ? "green" : "red" };
  }
  if (kind === "budget_warning") {
    return {
      text: `⚠ ${rec.limit} — $${rec.usd} estimado, ${rec.tokens} tokens`,
      color: "yellow",
    };
  }
  if (kind === "budget_stop" || kind === "review_inconclusive") {
    return { text: `${kind}: ${short(rec.limit ?? rec.reason)}`, color: "yellow" };
  }
  if (kind === "review" || kind === "review_sem_veredito") {
    return { text: `revisor: ${rec.approved ? "APROVADO" : "REPROVADO"}`, bold: true };
  }
  if (kind === "interrupted") {
    return { text: "⏸ interrompido", color: "yellow" };
  }
  return { text: kind, dim: true };
}

export function resultSummary(res: SendResult): string {
  const parts = [res.outcome];
  if (res.gateSummary) parts.push(`gates: ${res.gateSummary}`);
  return parts.join("  ·  ");
}
```

- [ ] **Step 4: Rodar o arquivo + check**

Run: `~/.bun/bin/bun.exe test test/tui/render.test.ts && ~/.bun/bin/bun.exe x biome check --write src test && ~/.bun/bin/bun.exe run check`
Expected: verde.

- [ ] **Step 5: Commit**

```bash
git add src/tui/render.ts test/tui/render.test.ts
git commit -m "feat(tui): render.ts — evento do EventLog → RenderLine (porta render.py, SPEC-0008 D8)"
```

---

### Task 6: `src/tui/run.ts` — entrada `runTui` com degradação

**Files:**
- Create: `src/tui/run.ts`
- Test: `test/tui/run.test.ts` (Create)

**Interfaces:**
- Consumes: `Config` de `src/config.ts`. `Orchestrator` de `src/orchestrator/machine.ts` (via `import()` dinâmico dentro do `load` default para não puxar Ink na árvore estática deste módulo — na verdade `Orchestrator` NÃO importa Ink, então pode ser import estático; o que precisa ser dinâmico é `./app.tsx`).
- Produces: `export async function runTui(cfg: Config, seed?: string, load: () => Promise<{ mountApp: MountApp }> = () => import("./app.tsx")): Promise<number>`.
  - `type MountApp = (orch: Orchestrator, seed: string | undefined) => Promise<number>` (exportado por `./app.tsx`, Task 7).
  - Fluxo: `const orch = await Orchestrator.create(cfg, { echo: false })`; `const mod = await load()` — se lançar erro de resolução de módulo (mensagem casa `/Cannot find (module|package)|ERR_MODULE_NOT_FOUND|Could not resolve/i`), imprime em `stderr` `hx interativo precisa de react + ink — rode: bun add react ink` e retorna `1`; senão re-lança. Em sucesso: `return mod.mountApp(orch, seed)`.
- Este módulo NÃO importa `react`/`ink` estaticamente (grep-clean para T1).

- [ ] **Step 1: Escrever os testes que falham**

Crie `test/tui/run.test.ts`:

```ts
import { expect, test } from "bun:test";
// paridade: reference/tests/test_cli_surface.py (degradação sem ink)
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config.ts";
import { runTui } from "../../src/tui/run.ts";

function projeto(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-runtui-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(
    join(d, ".ai", "agents", "manager.md"),
    "---\nname: manager\ndescription: d\n---\np\n",
  );
  writeFileSync(join(d, "config.toml"), '[models]\nmain = "m"\n');
  return d;
}

test("load que lança erro de módulo → mensagem clara + retorno 1", async () => {
  const cfg = await loadConfig(projeto());
  const errs: string[] = [];
  const orig = process.stderr.write.bind(process.stderr);
  (process.stderr.write as unknown) = (s: string) => {
    errs.push(String(s));
    return true;
  };
  try {
    const code = await runTui(cfg, undefined, () => {
      throw new Error("Cannot find package 'ink' from 'src/tui/run.ts'");
    });
    expect(code).toBe(1);
  } finally {
    (process.stderr.write as unknown) = orig;
  }
  expect(errs.join("")).toContain("bun add react ink");
});

test("load com mountApp → runTui devolve o código do mountApp", async () => {
  const cfg = await loadConfig(projeto());
  let recebeuSeed: string | undefined = "NAO_CHAMADO";
  const code = await runTui(cfg, "faça X", async () => ({
    mountApp: async (_orch, seed) => {
      recebeuSeed = seed;
      return 0;
    },
  }));
  expect(code).toBe(0);
  expect(recebeuSeed).toBe("faça X");
});

test("erro não relacionado a módulo é re-lançado", async () => {
  const cfg = await loadConfig(projeto());
  await expect(
    runTui(cfg, undefined, () => {
      throw new Error("boom qualquer");
    }),
  ).rejects.toThrow("boom qualquer");
});
```

- [ ] **Step 2: Rodar — falha**

Run: `~/.bun/bin/bun.exe test test/tui/run.test.ts`
Expected: FALHA (módulo não existe).

- [ ] **Step 3: Implementar `src/tui/run.ts`**

```ts
// paridade: reference/harness/tui/app.py::run_tui (só a casca — o app é o app.tsx)
import type { Config } from "../config.ts";
import { Orchestrator } from "../orchestrator/machine.ts";

export type MountApp = (
  orch: Orchestrator,
  seed: string | undefined,
) => Promise<number>;

const MISSING_MODULE = /Cannot find (module|package)|ERR_MODULE_NOT_FOUND|Could not resolve/i;

export async function runTui(
  cfg: Config,
  seed?: string,
  load: () => Promise<{ mountApp: MountApp }> = () => import("./app.tsx"),
): Promise<number> {
  const orch = await Orchestrator.create(cfg, { echo: false });
  let mod: { mountApp: MountApp };
  try {
    mod = await load();
  } catch (e) {
    if (e instanceof Error && MISSING_MODULE.test(e.message)) {
      process.stderr.write("hx interativo precisa de react + ink — rode: bun add react ink\n");
      return 1;
    }
    throw e;
  }
  return mod.mountApp(orch, seed);
}
```

- [ ] **Step 4: Rodar o arquivo + check**

Run: `~/.bun/bin/bun.exe test test/tui/run.test.ts && ~/.bun/bin/bun.exe x biome check --write src test && ~/.bun/bin/bun.exe run check`
Expected: verde.

- [ ] **Step 5: Commit**

```bash
git add src/tui/run.ts test/tui/run.test.ts
git commit -m "feat(tui): runTui — entrada com import() dinâmico e degradação sem ink (SPEC-0008 D10)"
```

---

### Task 7: `src/tui/app.tsx` — o app Ink

**Files:**
- Create: `src/tui/app.tsx`
- Test: `test/tui/app.test.tsx` (Create)

**Interfaces:**
- Consumes: `react` (`useState`, `useEffect`, `useRef`, `useCallback`), `ink` (`render`, `Box`, `Text`, `Static`, `useApp`, `useInput`). `Orchestrator` (Task 4, tem `openSession()`). `AgentSession`, `Channel`, `ChannelItem` de `src/orchestrator/session.ts`. `eventToLine`, `resultSummary`, `RenderLine` de `./render.ts` (Task 5). `appendFileSync`, `readFileSync`, `existsSync`, `mkdirSync` de `node:fs`; `homedir` de `node:os`; `join`, `dirname` de `node:path`.
- Produces (todos `export`):
  - `const HISTORY_FILE = join(homedir(), ".hx", "history")`.
  - `function App(props: { session: AgentSession; channel: Channel; seed?: string; onExit: () => void }): JSX.Element`.
  - `const mountApp: MountApp` — `async (orch, seed) => { const { session, channel } = orch.openSession(); const { waitUntilExit } = render(<App session={session} channel={channel} seed={seed} onExit={() => {}} />); await waitUntilExit(); return 0; }`. Assinatura idêntica ao `type MountApp` da Task 6.
- Comportamento (porta `reference/harness/tui/app.py`):
  - Estado: `lines: RenderLine[]`, `streaming: string`, `busy: boolean`, `input: string`, `queued: string[]`, `history: string[]`, `histIdx: number | null`.
  - `useEffect` no mount: `channel.subscribe`. `event` → `eventToLine` não-`null` → append em `lines`. `chunk` → concatena em `streaming`. `send_result` → se `streaming` não-vazio, empurra `{ text: streaming }` pra `lines` e zera; empurra `{ text: resultSummary(res), bold: true }`; `busy=false`; se `queued` tem item, tira o primeiro e chama `submit`. Cleanup: `unsubscribe()`.
  - `useEffect` no mount para `seed`: se `props.seed`, chama `submit(props.seed)` uma vez (guardado por `useRef` pra não repetir).
  - `submit(text)`: `const t = text.trim(); if (!t) return;` se `busy` → `session.steering.push(t)`, `queued` recebe `t`, append `{ text: \`⏳ na fila: ${t}\`, color: "magenta" }`; senão → `busy=true`, `history` recebe `t`, `appendHistory(t)`, `void session.send(t)` (sem `await` — o `send_result` do Channel fecha o ciclo).
  - `useInput((ch, key))`:
    - `key.return` → `submit(input)`, `setInput("")`, `setHistIdx(null)`.
    - `key.ctrl && ch === "c"` → `const now = Date.now(); if (!busy || now - lastCtrlC.current < 1000) { onExit(); exit(); } else { lastCtrlC.current = now; session.cancel.abort(); setLines(l => [...l, { text: "⏸ interrompendo… (Ctrl+C de novo p/ sair)", color: "yellow" }]); }`.
    - `key.ctrl && ch === "d"` e `input === ""` → `onExit(); exit()`.
    - `key.ctrl && ch === "l"` → `setLines([]); setStreaming("")`.
    - `key.upArrow` → navega `history` pra trás (`histIdx` menor, mínimo 0), `setInput(history[idx])`.
    - `key.downArrow` → pra frente; ao passar do fim, `histIdx=null`, `setInput("")`.
    - `key.backspace || key.delete` → `setInput(s => s.slice(0, -1))`.
    - senão, se `ch && !key.ctrl && !key.meta` → `setInput(s => s + ch)`.
  - Render:
    ```tsx
    <Box flexDirection="column">
      <Static items={lines}>
        {(line, i) => (
          <Text key={i} color={line.color} dimColor={line.dim} bold={line.bold}>
            {line.text}
          </Text>
        )}
      </Static>
      {streaming ? <Text>{streaming}</Text> : null}
      {busy ? <Text dimColor>⠋ …</Text> : null}
      <Box>
        <Text>hx› </Text>
        <Text>{input}</Text>
      </Box>
    </Box>
    ```
  - `appendHistory(t)`: `mkdirSync(dirname(HISTORY_FILE), { recursive: true }); appendFileSync(HISTORY_FILE, t + "\n", "utf8")` dentro de `try/catch` (falha de disco não derruba a TUI).
  - `loadHistory()`: `existsSync(HISTORY_FILE) ? readFileSync(...).split("\n").filter(Boolean) : []` — chamado no `useState` inicial de `history`.

- [ ] **Step 1: Escrever os testes que falham**

Crie `test/tui/app.test.tsx`:

```tsx
import { expect, test } from "bun:test";
// paridade: reference/tests/test_tui_app.py
import { render } from "ink-testing-library";
import {
  AgentSession,
  Cancel,
  Channel,
  type LoopLike,
  Steering,
} from "../../src/orchestrator/session.ts";
import type { AgentProfile } from "../../src/subagents/profiles.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { App } from "../../src/tui/app.tsx";

const profile = (): AgentProfile => ({
  name: "manager",
  description: "d",
  model: null,
  tools: [],
  systemPrompt: "s",
  maxIterations: 5,
  runtime: "model",
  eagerSkills: [],
});

class FakeLoop implements LoopLike {
  messages = [];
  mutated = false;
  constructor(
    readonly cancel: Cancel,
    readonly steering: Steering,
    private onRun: () => void,
  ) {}
  async run() {
    this.onRun();
    return { ok: true, output: "ok", iterations: 1, reason: "completed" };
  }
}

function makeSession(onRun: () => void = () => {}) {
  const channel = new Channel();
  const s = new AgentSession({
    loopFactory: (cancel, _oc, steering) => new FakeLoop(cancel, steering, onRun),
    gates: [],
    projectRoot: process.cwd(),
    channel,
    profile: profile(),
    tools: new ToolRegistry(),
    systemPrompt: "s",
  });
  return { s, channel };
}

const tick = () => new Promise((r) => setTimeout(r, 20));

test("digitar texto e Enter chama session.send (loop roda)", async () => {
  let ran = 0;
  const { s, channel } = makeSession(() => {
    ran += 1;
  });
  const { stdin, lastFrame, unmount } = render(
    <App session={s} channel={channel} onExit={() => {}} />,
  );
  await tick();
  stdin.write("oi mundo");
  await tick();
  expect(lastFrame()).toContain("oi mundo");
  stdin.write("\r");
  await tick();
  expect(ran).toBe(1);
  unmount();
});

test("Ctrl+C com a sessão ocupada aborta o cancel (não sai)", async () => {
  const gate = { resolve: () => {} };
  const blocker = new Promise<void>((res) => {
    gate.resolve = res;
  });
  const channel = new Channel();
  const s = new AgentSession({
    loopFactory: (cancel, _oc, steering) => ({
      cancel,
      steering,
      messages: [],
      mutated: false,
      async run() {
        await blocker;
        return { ok: false, output: "", iterations: 1, reason: "interrupted" };
      },
    }),
    gates: [],
    projectRoot: process.cwd(),
    channel,
    profile: profile(),
    tools: new ToolRegistry(),
  });
  const { stdin, unmount } = render(<App session={s} channel={channel} onExit={() => {}} />);
  await tick();
  stdin.write("trabalho");
  stdin.write("\r");
  await tick();
  stdin.write("\x03"); // Ctrl+C
  await tick();
  expect(s.cancel.aborted).toBe(true);
  gate.resolve();
  await tick();
  unmount();
});

test("digitar com a sessão ocupada enfileira steering", async () => {
  const blocker = new Promise<void>(() => {});
  const channel = new Channel();
  const s = new AgentSession({
    loopFactory: (cancel, _oc, steering) => ({
      cancel,
      steering,
      messages: [],
      mutated: false,
      async run() {
        await blocker;
        return { ok: true, output: "", iterations: 1, reason: "completed" };
      },
    }),
    gates: [],
    projectRoot: process.cwd(),
    channel,
    profile: profile(),
    tools: new ToolRegistry(),
  });
  const { stdin, lastFrame, unmount } = render(
    <App session={s} channel={channel} onExit={() => {}} />,
  );
  await tick();
  stdin.write("primeiro");
  stdin.write("\r");
  await tick();
  stdin.write("segundo");
  stdin.write("\r");
  await tick();
  expect(s.steering.length).toBe(1);
  expect(lastFrame()).toContain("na fila: segundo");
  unmount();
});

test("evento do Channel aparece no frame via eventToLine", async () => {
  const { s, channel } = makeSession();
  const { lastFrame, unmount } = render(<App session={s} channel={channel} onExit={() => {}} />);
  await tick();
  channel.putEvent({ kind: "tool_call", tool: "read_file", args: "{}" });
  await tick();
  expect(lastFrame()).toContain("● read_file");
  unmount();
});

test("seed dispara um send automático no mount", async () => {
  let ran = 0;
  const { s, channel } = makeSession(() => {
    ran += 1;
  });
  const { unmount } = render(
    <App session={s} channel={channel} seed="tarefa inicial" onExit={() => {}} />,
  );
  await tick();
  expect(ran).toBe(1);
  unmount();
});
```

- [ ] **Step 2: Rodar — falha**

Run: `~/.bun/bin/bun.exe test test/tui/app.test.tsx`
Expected: FALHA (módulo não existe).

- [ ] **Step 3: Implementar `src/tui/app.tsx`**

Escreva o componente conforme o bloco "Comportamento" acima. Estrutura obrigatória:

```tsx
// paridade: reference/harness/tui/app.py
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Box, render, Static, Text, useApp, useInput } from "ink";
import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentSession, Channel } from "../orchestrator/session.ts";
import type { Orchestrator } from "../orchestrator/machine.ts";
import { type RenderLine, eventToLine, resultSummary } from "./render.ts";
import type { MountApp } from "./run.ts";

export const HISTORY_FILE = join(homedir(), ".hx", "history");

function loadHistory(): string[] {
  try {
    return existsSync(HISTORY_FILE)
      ? readFileSync(HISTORY_FILE, "utf8").split("\n").filter(Boolean)
      : [];
  } catch {
    return [];
  }
}

function appendHistory(text: string): void {
  try {
    mkdirSync(dirname(HISTORY_FILE), { recursive: true });
    appendFileSync(HISTORY_FILE, `${text}\n`, "utf8");
  } catch {
    /* disco cheio / sem permissão — a TUI segue */
  }
}

export function App(props: {
  session: AgentSession;
  channel: Channel;
  seed?: string;
  onExit: () => void;
}): JSX.Element {
  const { session, channel } = props;
  const { exit } = useApp();
  const [lines, setLines] = useState<RenderLine[]>([]);
  const [streaming, setStreaming] = useState("");
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState("");
  const [history] = useState<string[]>(loadHistory);
  const histIdx = useRef<number | null>(null);
  const queued = useRef<string[]>([]);
  const lastCtrlC = useRef(0);
  const busyRef = useRef(false);
  const seededRef = useRef(false);

  const submit = useCallback(
    (raw: string) => {
      const t = raw.trim();
      if (!t) return;
      if (busyRef.current) {
        session.steering.push(t);
        queued.current.push(t);
        setLines((l) => [...l, { text: `⏳ na fila: ${t}`, color: "magenta" }]);
        return;
      }
      busyRef.current = true;
      setBusy(true);
      appendHistory(t);
      void session.send(t);
    },
    [session],
  );

  useEffect(() => {
    const off = channel.subscribe((it) => {
      if (it.kind === "event") {
        const line = eventToLine(it.rec);
        if (line) setLines((l) => [...l, line]);
      } else if (it.kind === "chunk") {
        setStreaming((s) => s + it.text);
      } else if (it.kind === "send_result") {
        setStreaming((s) => {
          if (s) setLines((l) => [...l, { text: s }]);
          return "";
        });
        setLines((l) => [...l, { text: resultSummary(it.res), bold: true }]);
        busyRef.current = false;
        setBusy(false);
        const next = queued.current.shift();
        if (next) submit(next);
      }
    });
    return off;
  }, [channel, submit]);

  useEffect(() => {
    if (props.seed && !seededRef.current) {
      seededRef.current = true;
      submit(props.seed);
    }
  }, [props.seed, submit]);

  useInput((ch, key) => {
    if (key.return) {
      submit(input);
      setInput("");
      histIdx.current = null;
      return;
    }
    if (key.ctrl && ch === "c") {
      const now = Date.now();
      if (!busyRef.current || now - lastCtrlC.current < 1000) {
        props.onExit();
        exit();
      } else {
        lastCtrlC.current = now;
        session.cancel.abort();
        setLines((l) => [
          ...l,
          { text: "⏸ interrompendo… (Ctrl+C de novo p/ sair)", color: "yellow" },
        ]);
      }
      return;
    }
    if (key.ctrl && ch === "d" && input === "") {
      props.onExit();
      exit();
      return;
    }
    if (key.ctrl && ch === "l") {
      setLines([]);
      setStreaming("");
      return;
    }
    if (key.upArrow) {
      if (!history.length) return;
      const idx = histIdx.current === null ? history.length - 1 : Math.max(0, histIdx.current - 1);
      histIdx.current = idx;
      setInput(history[idx] ?? "");
      return;
    }
    if (key.downArrow) {
      if (histIdx.current === null) return;
      const idx = histIdx.current + 1;
      if (idx >= history.length) {
        histIdx.current = null;
        setInput("");
      } else {
        histIdx.current = idx;
        setInput(history[idx] ?? "");
      }
      return;
    }
    if (key.backspace || key.delete) {
      setInput((s) => s.slice(0, -1));
      return;
    }
    if (ch && !key.ctrl && !key.meta) setInput((s) => s + ch);
  });

  return (
    <Box flexDirection="column">
      <Static items={lines}>
        {(line, i) => (
          <Text key={i} color={line.color} dimColor={line.dim} bold={line.bold}>
            {line.text}
          </Text>
        )}
      </Static>
      {streaming ? <Text>{streaming}</Text> : null}
      {busy ? <Text dimColor>⠋ …</Text> : null}
      <Box>
        <Text>hx› </Text>
        <Text>{input}</Text>
      </Box>
    </Box>
  );
}

export const mountApp: MountApp = async (orch: Orchestrator, seed: string | undefined) => {
  const { session, channel } = orch.openSession();
  const { waitUntilExit } = render(
    <App session={session} channel={channel} seed={seed} onExit={() => {}} />,
  );
  process.stdout.write("hx — modo interativo. Ctrl+C interrompe, Ctrl+D sai.\n");
  await waitUntilExit();
  return 0;
};
```

Se `tsc` reclamar de `JSX.Element` sem namespace global, troque o retorno de `App` para `import type { ReactElement } from "react"` e `: ReactElement`. Se reclamar do segundo argumento de `Static`'s children (`i`), use `items.map`-style: o `ink` tipa como `(item, index) => ...` — mantenha `(line, i)`.

- [ ] **Step 4: Rodar o arquivo**

Run: `~/.bun/bin/bun.exe test test/tui/app.test.tsx`
Expected: os 5 testes PASS. Se algum for instável por timing, aumente o `tick()` para `40` ms — não mude a lógica do componente.

- [ ] **Step 5: check completo**

Run: `~/.bun/bin/bun.exe x biome check --write src test && ~/.bun/bin/bun.exe run check`
Expected: verde. Biome pode querer reordenar os imports de `app.tsx` (`ink` antes de `node:*`? não — `node:` builtins primeiro). Aceite o que o `--write` fizer desde que o `// paridade:` continue na linha 1.

- [ ] **Step 6: Commit**

```bash
git add src/tui/app.tsx test/tui/app.test.tsx
git commit -m "feat(tui): app.tsx — REPL Ink com steering, Ctrl+C duplo, histórico (porta app.py, SPEC-0008 D9)"
```

---

### Task 8: `src/cli.ts` — roteamento para a TUI + `--headless`

**Files:**
- Modify: `src/cli.ts`
- Test: `test/cli.test.ts`

**Interfaces:**
- Consumes: `runTui` de `src/tui/run.ts` (Task 6).
- Produces: novo comportamento de despacho em `src/cli.ts`:
  - `hx` (sem `cmd`) → `runTui(cfg, undefined)`.
  - `hx "texto livre"` (o 1º token não é `run`/`check`/`doctor` e não começa com `--`) → `runTui(cfg, "texto livre")`.
  - `hx --headless "<tarefa>"` → idêntico ao caminho `hx run "<tarefa>"` (mesma engrenagem `Orchestrator.create` + `orch.run`/`orch.runAgentic`).
  - `hx run` / `hx check` / `hx doctor` → inalterados.
- `process.exit` com o código devolvido por `runTui`.

- [ ] **Step 1: Escrever os testes que falham**

Adicione a `test/cli.test.ts` (já tem `CLI`, `BUN`, `projeto()`):

```ts
test("hx sem subcomando entra na TUI (sem TTY: sai limpo, código 0) ", async () => {
  const dir = projeto();
  const proc = Bun.spawn([BUN, "run", CLI, "--root", dir], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, HX_PROXY_KEY: "invalida" },
  });
  proc.stdin.end(); // EOF imediato → Ink encerra
  const code = await proc.exited;
  const out = `${await new Response(proc.stdout).text()}${await new Response(proc.stderr).text()}`;
  // ou entrou na TUI ("modo interativo"), ou degradou pedindo ink — nunca "uso: hx run | check | doctor"
  expect(out).not.toContain("uso: hx run | check | doctor");
  expect(code === 0 || out.includes("bun add react ink")).toBe(true);
});

test("hx --headless '<tarefa>' roda o caminho headless (proxy inválido → halted_llm_error)", async () => {
  const dir = projeto();
  const proc = Bun.spawn(
    [BUN, "run", CLI, "--headless", "minha tarefa headless", "--root", dir, "--no-review"],
    { stdout: "pipe", stderr: "pipe", env: { ...process.env, HX_PROXY_KEY: "invalida" } },
  );
  const code = await proc.exited;
  const out = `${await new Response(proc.stderr).text()}${await new Response(proc.stdout).text()}`;
  expect(out).toContain('"task":"minha tarefa headless"');
  expect(out).toContain('"outcome": "halted_llm_error"');
  expect(code).toBe(1);
});
```

- [ ] **Step 2: Rodar — falha**

Run: `~/.bun/bin/bun.exe test test/cli.test.ts`
Expected: os 2 novos FALHAM (`hx` sem subcomando cai no `else` que imprime `uso: ...` e sai 2; `--headless` não é reconhecido).

- [ ] **Step 3: Reescrever o despacho de `src/cli.ts`**

Mantenha os imports e helpers (`flag`, `positional`, `VALUE_FLAGS`, `root`). Adicione o import:

```ts
import { runTui } from "./tui/run.ts";
```

Troque a cadeia `if (cmd === "check") { ... } else if (cmd === "doctor") { ... } else if (cmd === "run") { ... } else { ... }` de forma que:

1. `check` e `doctor` continuam como estão.
2. Um novo ramo `headless` cobre `cmd === "run"` **e** `rest.includes("--headless")` **e** `cmd === "--headless"`:

```ts
const HEADLESS = cmd === "run" || cmd === "--headless" || rest.includes("--headless");

if (cmd === "check") {
  // ... inalterado ...
} else if (cmd === "doctor") {
  // ... inalterado ...
} else if (HEADLESS) {
  // tarefa: se cmd é "run"/"--headless", vem de positional(); senão cmd É a tarefa
  const task =
    cmd === "run" || cmd === "--headless" ? positional() : (cmd ?? positional());
  if (!task) {
    console.error('uso: hx run "<tarefa>"  (ou: hx --headless "<tarefa>")');
    process.exit(2);
  }
  const cfg = await loadConfig(root);
  const budgetFlag = flag("--budget-usd");
  if (budgetFlag) (cfg.budget as { maxUsd: number }).maxUsd = Number(budgetFlag);
  if (rest.includes("--no-review")) (cfg as { reviewEnabled: boolean }).reviewEnabled = false;
  const orch = await Orchestrator.create(cfg);
  const summary = rest.includes("--agentic") ? await orch.runAgentic(task) : await orch.run(task);
  console.log(`\n${JSON.stringify(summary, null, 2)}`);
  process.exit(summary.outcome === "completed" ? 0 : 1);
} else {
  // nenhum subcomando reconhecido → TUI. `cmd` (se existir e não for flag) é a semente.
  const seed = cmd && !cmd.startsWith("--") ? cmd : undefined;
  const cfg = await loadConfig(root);
  process.exit(await runTui(cfg, seed));
}
```

Note: quando `cmd === "--headless"`, `--headless` também está fora de `rest` (é o `cmd`), por isso o `|| cmd === "--headless"` explícito. Quando o usuário faz `hx run --headless ...`, `rest.includes("--headless")` cobre (inofensivo — já era `run`).

- [ ] **Step 4: Rodar cli.test.ts + suite**

Run: `~/.bun/bin/bun.exe test test/cli.test.ts`
Expected: todos PASS (5 antigos + 2 novos).

- [ ] **Step 5: check completo**

Run: `~/.bun/bin/bun.exe x biome check --write src test && ~/.bun/bin/bun.exe run check`
Expected: verde.

- [ ] **Step 6: Commit**

```bash
git add src/cli.ts test/cli.test.ts
git commit -m "feat(cli): hx sem subcomando → TUI; --headless alias de run (SPEC-0008 D1)"
```

---

### Task 9: Fechamento — ADR-0012, sweep de paridade, check final

**Files:**
- Modify: o ADR do modo interativo em `docs/adr/` (achar com `ls docs/adr | grep -i interativo` ou `grep -rl "modo interativo" docs/adr`)
- Modify: `docs/spec/SPEC-0008-reescrita-typescript-fase-4.md` (marcar Status: implementada)

**Interfaces:** nenhuma — só documentação e verificação global.

- [ ] **Step 1: Atualizar o ADR do modo interativo**

Localize: `grep -rl "interativo\|prompt_toolkit\|TUI" docs/adr/`. No ADR correspondente (provável `ADR-0012-*`), acrescente uma linha no rodapé de status:

```markdown
> **Atualização (2026-09-04):** portado para TypeScript/React Ink na SPEC-0008 (Fase 4 da reescrita TS). `AgentSession`/`Channel` agora são assíncronos (event loop), não threads — ver ADR-0015.
```

Se não houver ADR de modo interativo, pule este passo e registre no relatório.

- [ ] **Step 2: Marcar a SPEC-0008 como implementada**

Em `docs/spec/SPEC-0008-reescrita-typescript-fase-4.md`, troque `- **Status:** proposta` por `- **Status:** implementada (branch ts-fase-4)`.

- [ ] **Step 3: Sweep de T1 — nenhum import de react/ink fora de app.tsx**

Run:
```bash
grep -rn "from \"react\"\|from \"ink\"\|from 'react'\|from 'ink'" src/ | grep -v "src/tui/app.tsx"
```
Expected: saída VAZIA. Se algo aparecer, mova o import para `app.tsx` ou torne-o `import type` + dinâmico.

- [ ] **Step 4: Sweep de T1 — package.json sem `dependencies`**

Run: `node -e "const p=require('./package.json'); if (p.dependencies) { console.error('FALHOU: package.json tem dependencies'); process.exit(1) } console.log('ok: sem dependencies')"`
Expected: `ok: sem dependencies`.

- [ ] **Step 5: check final + contagem**

Run: `~/.bun/bin/bun.exe x biome check --write src test && ~/.bun/bin/bun.exe run check`
Expected: `bun test` verde. Anote a contagem final de `pass`/`skip` no relatório. Confirme que subiu ~+25 testes vs. o baseline da Fase 3 (128 pass / 2 skip) e que nenhum teste das Fases 1–3 mudou de asserção.

- [ ] **Step 6: Smoke manual da TUI (headless, sem TTY)**

Run:
```bash
printf '' | ~/.bun/bin/bun.exe run src/cli.ts --root . ; echo "exit: $?"
```
Expected: imprime a linha "modo interativo" (ou a mensagem `bun add react ink` se algo com o Ink falhar sob Bun — nesse caso, registrar como risco #2 concretizado e abrir para decisão) e sai com código 0 no EOF. NÃO deve imprimir `uso: hx run | check | doctor`.

- [ ] **Step 7: Commit**

```bash
git add docs/adr docs/spec/SPEC-0008-reescrita-typescript-fase-4.md
git commit -m "docs(spec): SPEC-0008 implementada; ADR do modo interativo aponta para a porta TS"
```

---

## Self-Review

**1. Spec coverage (SPEC-0008 §1 tabela + D1–D11 + T1–T3):**

| Item da spec | Task |
|---|---|
| `AgentLoop` cancel/onChunk/steering/mutated, byte-identical quando ausente | 2 (+ D11 pela suite existente) |
| `src/orchestrator/session.ts` (AgentSession, Channel, Cancel, Steering, SendResult) | 3 |
| `Orchestrator.openSession()` | 4 |
| `src/tui/render.ts` puro | 5 |
| `src/tui/app.tsx` Ink | 7 |
| `runTui` + degradação sem ink | 6 |
| `src/cli.ts` `hx`→TUI, `--headless` | 8 |
| `tsconfig` jsx, `package.json` optionalDependencies | 1 |
| ADR-0012 status | 9 |
| D1 (roteamento) | 8 |
| D2 (messages entre sends) | 3 |
| D3 (cancel → interrupted, tool não roda) | 2 + 3 |
| D4 (steering → `[steering]` + evento) | 2 + 3 |
| D5 (mutated → gates → correção até teto) | 3 |
| D6 (streaming devolve o mesmo LLMReply) | regressão da Fase 1 — `test/kernel/llm.test.ts` existente, sem alteração |
| D7 (stream sem usage → `usage_estimated`, não quebra) | 2 |
| D8 (render mapeia todo evento) | 5 |
| D9 (app roda headless em teste) | 7 |
| D10 (núcleo sem react/ink; runTui degrada) | 6 + sweep na 9 |
| D11 (headless não regride) | Global Constraints + check em toda task |
| T1 (zero dep de runtime) | 1 + sweep na 9 |
| T2 (strict, sem any, .tsx tipa) | 1 + check em toda task |
| T3 (paridade) | `// paridade:` exigido em cada arquivo novo |

Nenhum requisito da SPEC-0008 ficou sem task.

**2. Placeholder scan:** Sem "TBD"/"TODO"/"handle edge cases". Todo passo de código tem bloco completo. Onde há variação de tipo possível (`JSX.Element` vs `ReactElement`), o passo dá a saída alternativa explícita.

**3. Type consistency:**
- `CancelLike = { readonly aborted: boolean }` (Task 2) ↔ `class Cancel { aborted = false; abort(); reset() }` (Task 3): `Cancel` satisfaz `CancelLike`. ✅
- `SteeringLike = { drain(): string[] }` (Task 2) ↔ `class Steering { push(); drain(): string[]; get length() }` (Task 3): satisfaz. ✅
- `LoopLike.run(...)` (Task 3) ↔ `AgentLoop.run(profile, tools, task, opts?)` (Task 2): mesma assinatura (`opts.continueFrom`, retorno `{ ok, output, iterations, reason }`). ✅
- `LoopFactory = (cancel, onChunk, steering) => LoopLike` (Task 3) ↔ `loopFactory` em `openSession` (Task 4) constrói `new AgentLoop(..., { cancel, onChunk, steering })`. ✅
- `MountApp` (Task 6) ↔ `mountApp` (Task 7): `(orch: Orchestrator, seed: string | undefined) => Promise<number>`. ✅
- `SendResult { outcome, gateSummary, text }` (Task 3) ↔ `resultSummary(res)` lê `res.outcome`/`res.gateSummary` (Task 5) ↔ testes de `render` montam esse shape. ✅
- `RenderLine { text, color?, dim?, bold? }` (Task 5) ↔ `app.tsx` `<Text color={line.color} dimColor={line.dim} bold={line.bold}>` (Task 7). ✅
- `eventToLine(rec: Record<string, unknown>)` (Task 5) ↔ `app.tsx` passa `it.rec` do `ChannelItem` (Task 3). ✅
- `Channel.subscribe(fn): () => void` (Task 3) ↔ `app.tsx` `const off = channel.subscribe(...); return off;` no `useEffect`. ✅
- `openSession(): { session, channel }` (Task 4) ↔ `mountApp` desestrutura `{ session, channel } = orch.openSession()` (Task 7). ✅

Consistência OK. Plano pronto para execução.
