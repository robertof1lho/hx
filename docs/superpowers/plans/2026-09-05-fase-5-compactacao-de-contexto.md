# Fase 5 — Compactação de contexto — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dar ao `AgentLoop` compactação automática de contexto — gatilho determinístico (`usage.inputTokens` vs teto), corte só em fronteira de turno completo, resumo por LLM contabilizado no `Spend` — portando `reference/harness/kernel/compaction.py`.

**Architecture:** Um módulo novo `src/kernel/compaction.ts` com funções puras (`needsCompaction`, `turnBoundaries`) e uma `compact()` que chama o LLM para resumir o meio do histórico, preservando cabeça (system + tarefa) e cauda (últimos N turnos) verbatim. `AgentLoop` ganha um campo `compaction` (default `DEFAULT_COMPACTION`), rastreia `lastInputTokens` entre iterações e chama `needsCompaction`/`compact` logo após `spend.check`, antes do dreno de steering. `config.ts` lê a seção `[context]` do `config.toml` (que já existe). `Orchestrator` injeta `cfg.compaction` em todo `AgentLoop` que constrói.

**Tech Stack:** Bun runtime, TypeScript strict, Biome lint/format, `bun test`. Zero dependência de runtime (o gatilho usa o `usage.inputTokens` que a própria API já devolve — nenhuma lib de contagem de tokens).

**Spec:** `docs/spec/SPEC-0009-reescrita-typescript-fase-5.md` (porta `reference/harness/kernel/compaction.py` + `reference/tests/test_compaction.py`; ADR-0007).

## Global Constraints

- **T1 — zero dependência de runtime.** Nada de `tiktoken`/contador de tokens. `needsCompaction` compara `lastInputTokens` (que vem de `LLMReply.usage.inputTokens`) contra um teto. `package.json` `dependencies` continua ausente.
- **T2 — `strict`, sem `any` implícito.** `tsc --noEmit` limpo. `biome.json` tem `noExplicitAny: "error"`, `noNonNullAssertion: "off"` (o `!` de índice validado é aceito).
- **T3 — paridade.** Linha 1 de `src/kernel/compaction.ts` = `// paridade: reference/harness/kernel/compaction.py`. Todo teste novo carrega `// paridade: reference/tests/test_compaction.py` na linha 1 ou 2 (o `organizeImports` do Biome pode reordenar sob o import `bun:test` — aceitável).
- **D-carry — Fases 1–4 não regridem.** Nenhuma asserção dos ~174 testes existentes muda. `AgentLoop` construído sem `opts.compaction` usa `DEFAULT_COMPACTION` (`enabled: true, thresholdTokens: 200_000`). Nenhum `FakeLLM` dos testes atuais produz `usage.inputTokens >= 200_000` — `needsCompaction` nunca dispara, `compact()` nunca é chamado, `lastInputTokens` é escrito mas nunca lido de forma observável fora do guard. `bun run check` verde ao fim de cada task.
- **Constantes exatas** (de `compaction.py`): `MAX_RENDER_CHARS_PER_MSG = 500`, `MAX_SUMMARY_CHARS = 4_000`. `DEFAULT_COMPACTION = { enabled: true, thresholdTokens: 200_000, keepLastTurns: 6, summarizerModel: null }`.
- **`config.toml` já tem a seção `[context]`** (`enabled = true`, `threshold_tokens = 200000`, `keep_last_turns = 6`, `# summarizer_model` comentado) — **não muda**. Só o `config.ts` precisa passar a ler.
- **Ordem no `run()` (paridade `loop.py`):** o bloco de compactação vem DEPOIS do `try { this.spend.check(this.budget); } catch (...)` e ANTES do `if (this.steering) { ... }`.
- **Comando de verificação:** `~/.bun/bin/bun.exe x biome check --write src test` e depois `~/.bun/bin/bun.exe run check` (= `bun test && tsc --noEmit && biome check src test`).
- **Bun:** invoque como `~/.bun/bin/bun.exe`.
- **Commits:** pt-BR, prefixo convencional, rodapé `Co-Authored-By: Claude Sonnet 5 <noreply@anthropic.com>`.

---

## File Structure

| Arquivo | Papel | Task |
|---|---|---|
| `src/kernel/compaction.ts` | **novo** — `CompactionConfig`, `DEFAULT_COMPACTION`, `Summarizer` (interface estrutural, evita ciclo com `loop.ts`), `needsCompaction()`, `turnBoundaries()`, `compact()` + privados `render()`, `SUMMARIZER_SYSTEM` | 1 |
| `test/kernel/compaction.test.ts` | **novo** — E1–E10 (todos os casos de `test_compaction.py` exceto o ponta-a-ponta) | 1 |
| `src/kernel/loop.ts` | `AgentLoop` `opts` ganha `compaction?`; campo `readonly compaction`; `run()` rastreia `lastInputTokens`, chama `needsCompaction`/`compact` após `spend.check` | 2 |
| `test/kernel/loop.test.ts` | +3 testes (E11 ponta-a-ponta; guarda "teto não cruzado"; guarda "enabled=false") | 2 |
| `src/config.ts` | `Config` ganha `compaction: CompactionConfig`; `RawConfig` ganha `context?`; helper `compactionFromToml`; wire no `loadConfig` | 3 |
| `test/config.test.ts` | +2 testes (`[context]` lido com snake_case; defaults quando ausente) | 3 |
| `src/orchestrator/machine.ts` | `runnerFor()` (linha ~151) e `openSession()` loopFactory (linha ~367) passam `compaction: this.cfg.compaction` | 3 |
| `test/orchestrator/compaction-wiring.test.ts` | **novo** — `runnerFor` injeta `cfg.compaction` no `AgentLoop` | 3 |
| `docs/adr/ADR-0007-compactacao-de-contexto.md` | status → "portado para TS na SPEC-0009" | 4 |
| `docs/adr/ADR-0015-reescrita-typescript.md` | status → "concluído (5 fases)" + nota de follow-up | 4 |
| `docs/spec/SPEC-0009-reescrita-typescript-fase-5.md` | status "proposta" → "implementada" | 4 |
| `docs/spec/SPEC-0005..0007-*.md` | status "proposta" → "implementada" (limpeza de bookkeeping antigo) | 4 |
| `docs/spec/ROADMAP-lacunas-conhecidas.md` | nota "Estado da reescrita" → "Fases 1–5 implementadas; `reference/` pode ser removido; fila Fases 6+ liberada" | 4 |

**Não neste plano:** a remoção de `reference/` (1.1M). Está no escopo da SPEC-0009 como consequência, mas é uma deleção grande — fica como passo pós-merge que o usuário aprova explicitamente após a revisão whole-branch. O `v0-python` tag (já no remoto) preserva o Python de qualquer forma.

---

### Task 1: `src/kernel/compaction.ts` — o módulo puro

**Files:**
- Create: `src/kernel/compaction.ts`
- Test: `test/kernel/compaction.test.ts`

**Interfaces:**
- Consumes: `Message`, `LLMReply` de `src/kernel/llm.ts`; `Spend` de `src/kernel/budget.ts`; `EventLog` de `src/kernel/events.ts`. Nenhum import de `loop.ts` (evita ciclo — `loop.ts` importará daqui).
- Produces (todos `export`):
  - `interface CompactionConfig { enabled: boolean; thresholdTokens: number; keepLastTurns: number; summarizerModel: string | null }`
  - `const DEFAULT_COMPACTION: CompactionConfig` = `{ enabled: true, thresholdTokens: 200_000, keepLastTurns: 6, summarizerModel: null }`
  - `interface Summarizer { complete(messages: Message[], tools?: unknown, model?: string | null): Promise<LLMReply> }` — o `AgentLoop.llm` (tipado `AgentLike`) satisfaz estruturalmente.
  - `function needsCompaction(lastInputTokens: number, cfg: CompactionConfig): boolean`
  - `function turnBoundaries(messages: Message[]): number[]` — índices onde `m.role === "assistant"`.
  - `async function compact(messages: Message[], llm: Summarizer, spend: Spend, cfg: CompactionConfig, log: EventLog, defaultModel: string | null): Promise<Message[]>`

- [ ] **Step 1: Escrever o teste que falha**

Crie `test/kernel/compaction.test.ts`:

```ts
import { expect, test } from "bun:test";
// paridade: reference/tests/test_compaction.py
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Spend } from "../../src/kernel/budget.ts";
import {
  type CompactionConfig,
  compact,
  needsCompaction,
  turnBoundaries,
} from "../../src/kernel/compaction.ts";
import { EventLog } from "../../src/kernel/events.ts";
import type { LLMReply, Message } from "../../src/kernel/llm.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "hx-compact-"));

const cfg = (o: Partial<CompactionConfig> = {}): CompactionConfig => ({
  enabled: true,
  thresholdTokens: 200_000,
  keepLastTurns: 6,
  summarizerModel: null,
  ...o,
});

class FakeSummarizer {
  calls = 0;
  constructor(private summary = "resumo denso") {}
  async complete(): Promise<LLMReply> {
    this.calls += 1;
    return {
      content: this.summary,
      toolCalls: [],
      raw: null,
      usage: { inputTokens: 1000, outputTokens: 50, costUsd: 0.0002 },
      provider: null,
    };
  }
}

function turn(i: number, withTool = true): Message[] {
  if (!withTool) return [{ role: "assistant", content: `resposta final ${i}`, tool_calls: [] }];
  return [
    {
      role: "assistant",
      content: null,
      tool_calls: [
        { id: `c${i}`, type: "function", function: { name: "grep", arguments: "{}" } },
      ],
    },
    { role: "tool", tool_call_id: `c${i}`, name: "grep", content: `resultado ${i}` },
  ];
}

function buildMessages(nTurns: number): Message[] {
  const msgs: Message[] = [
    { role: "system", content: "prompt do sistema" },
    { role: "user", content: "tarefa original" },
  ];
  for (let i = 0; i < nTurns; i++) msgs.push(...turn(i));
  return msgs;
}

function validaParesToolCall(messages: Message[]): void {
  let pendentes = new Set<string>();
  for (const m of messages) {
    const tc = m.tool_calls as { id: string }[] | undefined;
    if (m.role === "assistant" && tc && tc.length > 0) {
      expect(pendentes.size).toBe(0); // novo turno começou com pendências do anterior
      pendentes = new Set(tc.map((c) => c.id));
    } else if (m.role === "tool") {
      const id = String((m as { tool_call_id?: string }).tool_call_id);
      expect(pendentes.has(id)).toBe(true); // tool_result órfão
      pendentes.delete(id);
    }
  }
  expect(pendentes.size).toBe(0); // tool_call sem tool_result — a próxima chamada à API quebraria
}

test("E1 — abaixo do teto não dispara", () => {
  expect(needsCompaction(50_000, cfg())).toBe(false);
});

test("E2 — acima do teto dispara", () => {
  expect(needsCompaction(250_000, cfg())).toBe(true);
});

test("E3 — desligado nunca dispara, mesmo com teto ínfimo", () => {
  expect(needsCompaction(999_999, cfg({ enabled: false, thresholdTokens: 1 }))).toBe(false);
});

test("E4 — turnBoundaries aponta para cada mensagem assistant", () => {
  expect(turnBoundaries(buildMessages(3).slice(2)).length).toBe(3);
});

test("E5 — compact preserva a cabeça (system + tarefa original)", async () => {
  const messages = buildMessages(10);
  const out = await compact(
    messages,
    new FakeSummarizer(),
    new Spend(),
    cfg({ keepLastTurns: 3 }),
    new EventLog(tmp(), { echo: false }),
    "x",
  );
  expect(out[0]).toBe(messages[0]);
  expect(out[1]).toBe(messages[1]);
});

test("E6 — compact preserva os últimos keepLastTurns turnos verbatim", async () => {
  const messages = buildMessages(10);
  const out = await compact(
    messages,
    new FakeSummarizer(),
    new Spend(),
    cfg({ keepLastTurns: 3 }),
    new EventLog(tmp(), { echo: false }),
    "x",
  );
  expect(out.slice(-6)).toEqual(messages.slice(-6)); // 3 turnos * 2 mensagens
});

test("E7 — compact nunca separa tool_call do seu tool_result", async () => {
  const out = await compact(
    buildMessages(15),
    new FakeSummarizer(),
    new Spend(),
    cfg({ keepLastTurns: 4 }),
    new EventLog(tmp(), { echo: false }),
    "x",
  );
  validaParesToolCall(out);
});

test("E8 — compact encolhe a lista e injeta o resumo", async () => {
  const messages = buildMessages(20);
  const out = await compact(
    messages,
    new FakeSummarizer(),
    new Spend(),
    cfg({ keepLastTurns: 5 }),
    new EventLog(tmp(), { echo: false }),
    "x",
  );
  expect(out.length).toBeLessThan(messages.length);
  expect(out.some((m) => String(m.content ?? "").includes("resumo de"))).toBe(true);
});

test("E9 — compact contabiliza a chamada de resumo no Spend", async () => {
  const spend = new Spend();
  await compact(
    buildMessages(10),
    new FakeSummarizer(),
    spend,
    cfg({ keepLastTurns: 2 }),
    new EventLog(tmp(), { echo: false }),
    "x",
  );
  expect(spend.llmCalls).toBe(1);
  expect(spend.inputTokens).toBe(1000);
});

test("E10 — compact não faz nada (nem chama o resumidor) se já cabe tudo na cauda", async () => {
  const messages = buildMessages(3);
  const fake = new FakeSummarizer();
  const out = await compact(
    messages,
    fake,
    new Spend(),
    cfg({ keepLastTurns: 10 }),
    new EventLog(tmp(), { echo: false }),
    "x",
  );
  expect(out).toBe(messages);
  expect(fake.calls).toBe(0);
});

test("E10b — compact emite compaction_skipped quando há poucos turnos", async () => {
  const runDir = tmp();
  await compact(
    buildMessages(3),
    new FakeSummarizer(),
    new Spend(),
    cfg({ keepLastTurns: 10 }),
    new EventLog(runDir, { echo: false }),
    "x",
  );
  expect(readFileSync(join(runDir, "events.jsonl"), "utf8")).toContain('"compaction_skipped"');
});
```

- [ ] **Step 2: Rodar — deve falhar**

Run: `~/.bun/bin/bun.exe test test/kernel/compaction.test.ts`
Expected: FALHA no import (`src/kernel/compaction.ts` não existe).

- [ ] **Step 3: Implementar `src/kernel/compaction.ts`**

```ts
// paridade: reference/harness/kernel/compaction.py
// Compactação de contexto (ADR-0007). Gatilho determinístico: compara o
// input_tokens da última resposta contra um teto configurável — sem lib de
// contagem de tokens. O que descartar usa um LLM (resumir com critério exige
// compreensão semântica). O corte só acontece em fronteira de turno completo
// (mensagem do assistente + todos os tool_result dela) — nunca no meio de um
// par, ou a próxima chamada à API quebra com tool_call órfão.
import type { Spend } from "./budget.ts";
import type { EventLog } from "./events.ts";
import type { LLMReply, Message } from "./llm.ts";

const MAX_RENDER_CHARS_PER_MSG = 500;
const MAX_SUMMARY_CHARS = 4_000;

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

// Estrutural de propósito: o `AgentLoop.llm` (tipado AgentLike) satisfaz isto sem
// que compaction.ts precise importar de loop.ts (evita ciclo).
export interface Summarizer {
  complete(messages: Message[], tools?: unknown, model?: string | null): Promise<LLMReply>;
}

export function needsCompaction(lastInputTokens: number, cfg: CompactionConfig): boolean {
  return cfg.enabled && lastInputTokens >= cfg.thresholdTokens;
}

// Índices onde começa cada 'turno' (uma mensagem do assistente, com ou sem
// tool_calls). Cortar exatamente nesses pontos nunca separa um tool_call do seu
// tool_result, porque todo tool_result vem sempre depois do assistant que o
// pediu e antes do próximo assistant.
export function turnBoundaries(messages: Message[]): number[] {
  const out: number[] = [];
  messages.forEach((m, i) => {
    if (m.role === "assistant") out.push(i);
  });
  return out;
}

function render(messages: Message[]): string {
  const lines: string[] = [];
  for (const m of messages) {
    const role = m.role ?? "?";
    const toolCalls = m.tool_calls as { function?: { name?: string } }[] | undefined;
    if (role === "assistant" && toolCalls && toolCalls.length > 0) {
      const names = toolCalls.map((c) => c.function?.name ?? "?").join(", ");
      lines.push(`[assistant chamou ferramentas: ${names}]`);
      if (m.content) {
        lines.push(`assistant: ${String(m.content).slice(0, MAX_RENDER_CHARS_PER_MSG)}`);
      }
    } else if (role === "tool") {
      const content = String(m.content ?? "").slice(0, MAX_RENDER_CHARS_PER_MSG);
      lines.push(`[resultado de ${String((m as { name?: string }).name ?? "?")}]: ${content}`);
    } else {
      lines.push(`${role}: ${String(m.content ?? "").slice(0, MAX_RENDER_CHARS_PER_MSG)}`);
    }
  }
  return lines.join("\n");
}

const SUMMARIZER_SYSTEM =
  "Você resume o histórico de uma execução de agente de engenharia de software " +
  "para SUBSTITUIR o histórico bruto — não é um resumo para humano ler por " +
  "prazer, é a memória de trabalho que o próprio agente vai usar para continuar " +
  "a tarefa. Preserve: decisões tomadas e por quê, erros encontrados e como " +
  "foram resolvidos (ou não), arquivos/módulos já tocados, e qualquer fato " +
  "necessário para não repetir trabalho. Descarte: saídas de ferramenta que já " +
  "cumpriram seu papel, exploração que não levou a nada. Seja denso. Responda só " +
  "com o resumo, sem preâmbulo.";

// Substitui o meio do histórico por um resumo, preservando cabeça (system +
// tarefa original) e cauda (os keepLastTurns turnos mais recentes) intactos. Se
// não houver meio suficiente para valer a pena, não faz nada.
export async function compact(
  messages: Message[],
  llm: Summarizer,
  spend: Spend,
  cfg: CompactionConfig,
  log: EventLog,
  defaultModel: string | null,
): Promise<Message[]> {
  if (messages.length < 2) return messages;
  const head = messages.slice(0, 2); // system + tarefa original — nunca compactados
  const rest = messages.slice(2);
  const boundaries = turnBoundaries(rest);
  if (boundaries.length <= cfg.keepLastTurns) {
    log.emit("compaction_skipped", { reason: "poucos_turnos", turns: boundaries.length });
    return messages;
  }

  const cut = boundaries[boundaries.length - cfg.keepLastTurns]!;
  const middle = rest.slice(0, cut);
  const tail = rest.slice(cut);
  if (middle.length === 0) return messages;

  const reply = await llm.complete(
    [
      { role: "system", content: SUMMARIZER_SYSTEM },
      { role: "user", content: render(middle) },
    ],
    undefined,
    cfg.summarizerModel ?? defaultModel,
  );
  spend.addLlm(reply.usage);
  const summaryText = (reply.content ?? "").trim().slice(0, MAX_SUMMARY_CHARS);
  const summaryMsg: Message = {
    role: "user",
    content: `[resumo de ${middle.length} mensagens anteriores, compactadas automaticamente]\n${summaryText}`,
  };
  log.emit("compaction", {
    droppedMessages: middle.length,
    keptTurns: cfg.keepLastTurns,
    summaryTokens: reply.usage.outputTokens,
  });
  return [...head, summaryMsg, ...tail];
}
```

- [ ] **Step 4: Rodar os testes do arquivo**

Run: `~/.bun/bin/bun.exe test test/kernel/compaction.test.ts`
Expected: 11 PASS (E1–E10 + E10b).

- [ ] **Step 5: check completo**

Run: `~/.bun/bin/bun.exe x biome check --write src test && ~/.bun/bin/bun.exe run check`
Expected: `bun test` verde (contagem antiga + 11), `tsc --noEmit` sem erro, `biome check` limpo.

- [ ] **Step 6: Commit**

```bash
git add src/kernel/compaction.ts test/kernel/compaction.test.ts
git commit -m "feat(kernel): compaction.ts — gatilho determinístico + corte em fronteira de turno (porta compaction.py, SPEC-0009)"
```

---

### Task 2: `src/kernel/loop.ts` — wire compaction no `AgentLoop`

**Files:**
- Modify: `src/kernel/loop.ts`
- Test: `test/kernel/loop.test.ts`

**Interfaces:**
- Consumes: `CompactionConfig`, `DEFAULT_COMPACTION`, `needsCompaction`, `compact` de `src/kernel/compaction.ts` (Task 1).
- Produces:
  - `new AgentLoop(llm, log, spend, budget, opts)` onde `opts` agora aceita `compaction?: CompactionConfig`.
  - Campo público `readonly compaction: CompactionConfig` (default `DEFAULT_COMPACTION` quando ausente).
  - `run()` emite `context_compacted` (`{ agent, before, after }`) quando `compact()` de fato encolheu a lista.
  - Com `opts.compaction` ausente e `usage.inputTokens < 200_000` em toda resposta: comportamento idêntico à Fase 4.

- [ ] **Step 1: Escrever os testes que falham**

Adicione ao fim de `test/kernel/loop.test.ts` (o arquivo já importa `AgentLoop`, `Spend`, `defaultBudget`, `EventLog`, `ToolRegistry`, `reply`, `profile`, `tmp`, `FakeLLM`, `readFileSync`, `join`, `Message`):

```ts
test("E11 — AgentLoop compacta sozinho ao ultrapassar o teto (ponta a ponta)", async () => {
  const runDir = tmp();
  const reg = new ToolRegistry();
  reg.add({
    name: "grep",
    description: "busca",
    parameters: { type: "object", properties: {} },
    fn: () => "achou algo",
  });

  class ScriptedLLM {
    defaultModel = "fake";
    calls: number[] = [];
    async complete(messages: Message[]) {
      this.calls.push(messages.length);
      const n = this.calls.length;
      if (n <= 3) {
        return reply({
          toolCalls: [{ id: `c${n}`, name: "grep", arguments: "{}" }],
          usage: { inputTokens: 300_000, outputTokens: 50, costUsd: 0.01 },
        });
      }
      return reply({
        content: "terminei",
        usage: { inputTokens: 500, outputTokens: 50, costUsd: 0.001 },
      });
    }
  }

  const llm = new ScriptedLLM();
  const loop = new AgentLoop(llm, new EventLog(runDir, { echo: false }), new Spend(), defaultBudget(), {
    compaction: { enabled: true, thresholdTokens: 200_000, keepLastTurns: 1, summarizerModel: null },
  });
  const r = await loop.run(profile(8), reg, "tarefa");
  expect(r.ok).toBe(true);
  // uma chamada posterior enviou menos mensagens que o pico das 3 primeiras
  expect(Math.min(...llm.calls.slice(2))).toBeLessThan(Math.max(...llm.calls.slice(0, 3)));
  expect(readFileSync(join(runDir, "events.jsonl"), "utf8")).toContain('"context_compacted"');
});

test("compaction: teto NÃO cruzado → nenhuma chamada de resumo (default config)", async () => {
  const spend = new Spend();
  const llm = new FakeLLM([
    reply({ content: "pronto", usage: { inputTokens: 100, outputTokens: 10, costUsd: 0 } }),
  ]);
  // sem opts.compaction → usa DEFAULT_COMPACTION (threshold 200_000)
  const loop = new AgentLoop(llm, new EventLog(tmp(), { echo: false }), spend, defaultBudget());
  await loop.run(profile(), new ToolRegistry(), "faça");
  expect(spend.llmCalls).toBe(1); // só a chamada do loop, zero de resumo
});

test("compaction: enabled=false → nunca compacta mesmo muito acima do teto", async () => {
  const reg = new ToolRegistry();
  reg.add({
    name: "noop",
    description: "d",
    parameters: { type: "object", properties: {} },
    fn: () => "ok",
  });
  const spend = new Spend();
  const llm = new FakeLLM([
    reply({
      toolCalls: [{ id: "1", name: "noop", arguments: "{}" }],
      usage: { inputTokens: 500_000, outputTokens: 10, costUsd: 0 },
    }),
    reply({ content: "fim" }),
  ]);
  const loop = new AgentLoop(llm, new EventLog(tmp(), { echo: false }), spend, defaultBudget(), {
    compaction: { enabled: false, thresholdTokens: 1, keepLastTurns: 6, summarizerModel: null },
  });
  await loop.run(profile(), reg, "faça");
  expect(spend.llmCalls).toBe(2); // 2 chamadas do loop, zero de resumo
});
```

- [ ] **Step 2: Rodar — E11 e as guardas falham**

Run: `~/.bun/bin/bun.exe test test/kernel/loop.test.ts`
Expected: E11 FALHA (`opts.compaction` ignorado, sem evento `context_compacted`); as guardas passam por acaso (nada compacta ainda). Os testes antigos continuam passando.

- [ ] **Step 3: Importar de `compaction.ts`**

Em `src/kernel/loop.ts`, adicione ao bloco de imports (depois de `import type { LLMReply, Message } from "./llm.ts";`):

```ts
import {
  type CompactionConfig,
  DEFAULT_COMPACTION,
  compact,
  needsCompaction,
} from "./compaction.ts";
```

- [ ] **Step 4: Campo + opção no construtor**

Na lista de campos de `AgentLoop` (junto de `readonly steering?: SteeringLike;`), acrescente:

```ts
  readonly compaction: CompactionConfig;
```

No tipo de `opts` do construtor (junto de `steering?: SteeringLike;`), acrescente:

```ts
      compaction?: CompactionConfig;
```

No corpo do construtor (junto de `this.steering = opts.steering;`), acrescente:

```ts
    this.compaction = opts.compaction ?? DEFAULT_COMPACTION;
```

- [ ] **Step 5: `lastInputTokens` local no `run()`**

Logo após `this.mutated = false;` (perto do topo de `run()`), acrescente:

```ts
    let lastInputTokens = 0;
```

- [ ] **Step 6: Bloco de compactação no loop**

Dentro do `for`, DEPOIS do bloco `try { this.spend.check(this.budget); } catch (e) { ... }` (que termina com `throw e; }`) e ANTES de `if (this.steering) {`, insira (paridade `loop.py` — compactação entre spend.check e o dreno de steering):

```ts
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
      }
```

NÃO re-aponte `this.messages` aqui — o `this.messages = messages;` que já existe logo após `runFilter(BEFORE_LLM_CALL, ...)` (contrato de resume da Fase 4) cuida disso; a compactação acontece antes desse filtro, então a lista que ele recebe já é a pós-compactação.

- [ ] **Step 7: Rastrear `lastInputTokens` após cada resposta**

Logo após `this.spend.addLlm(rep.usage);`, acrescente:

```ts
      lastInputTokens = rep.usage.inputTokens;
```

- [ ] **Step 8: Rodar os testes do arquivo**

Run: `~/.bun/bin/bun.exe test test/kernel/loop.test.ts`
Expected: todos PASS (antigos + 3 novos). E11 agora vê `context_compacted` e a asserção de `llm.calls`.

- [ ] **Step 9: Suite inteira + check**

Run: `~/.bun/bin/bun.exe x biome check --write src test && ~/.bun/bin/bun.exe run check`
Expected: verde. Confirme que NENHUM teste das Fases 1–4 mudou de asserção — a contagem só subiu em 3.

- [ ] **Step 10: Commit**

```bash
git add src/kernel/loop.ts test/kernel/loop.test.ts
git commit -m "feat(kernel): AgentLoop compacta sozinho ao cruzar [context].threshold_tokens (SPEC-0009 E11)"
```

---

### Task 3: `src/config.ts` + `src/orchestrator/machine.ts` — o `[context]` chega ao `AgentLoop`

**Files:**
- Modify: `src/config.ts`
- Modify: `src/orchestrator/machine.ts`
- Test: `test/config.test.ts`
- Test: `test/orchestrator/compaction-wiring.test.ts` (Create)

**Interfaces:**
- Consumes: `CompactionConfig`, `DEFAULT_COMPACTION` de `src/kernel/compaction.ts` (Task 1). `AgentLoop` com `opts.compaction` (Task 2).
- Produces:
  - `Config` ganha `compaction: CompactionConfig`.
  - `loadConfig()` lê `[context]` do `config.toml` (snake_case → camelCase, aplica sobre `DEFAULT_COMPACTION`).
  - `Orchestrator.runnerFor(...)` e `Orchestrator.openSession()` constroem `AgentLoop` com `compaction: this.cfg.compaction`.

- [ ] **Step 1: Escrever os testes que falham**

Adicione a `test/config.test.ts` (usa o helper `withToml` que o arquivo já tem):

```ts
test("[context] lido do TOML com snake_case", async () => {
  const dir = withToml(
    '[models]\nmain = "m"\n[context]\nenabled = false\nthreshold_tokens = 90000\nkeep_last_turns = 3\nsummarizer_model = "gpt-5.5"\n',
  );
  const cfg = await loadConfig(dir);
  expect(cfg.compaction).toEqual({
    enabled: false,
    thresholdTokens: 90000,
    keepLastTurns: 3,
    summarizerModel: "gpt-5.5",
  });
});

test("[context] ausente → defaults (enabled, 200k, 6 turnos)", async () => {
  const cfg = await loadConfig(withToml('[models]\nmain = "m"\n'));
  expect(cfg.compaction).toEqual({
    enabled: true,
    thresholdTokens: 200_000,
    keepLastTurns: 6,
    summarizerModel: null,
  });
});
```

Crie `test/orchestrator/compaction-wiring.test.ts`:

```ts
import { expect, test } from "bun:test";
// paridade: reference/tests/test_compaction.py (fiação — cfg.compaction chega ao AgentLoop)
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../src/config.ts";
import { AgentLoop } from "../../src/kernel/loop.ts";
import { Orchestrator } from "../../src/orchestrator/machine.ts";

function projeto(): string {
  const d = mkdtempSync(join(tmpdir(), "hx-cw-"));
  mkdirSync(join(d, ".ai", "agents"), { recursive: true });
  writeFileSync(join(d, ".ai", "agents", "main.md"), "---\nname: main\ndescription: d\n---\np\n");
  writeFileSync(
    join(d, ".ai", "agents", "manager.md"),
    "---\nname: manager\ndescription: d\n---\np\n",
  );
  writeFileSync(
    join(d, "config.toml"),
    '[models]\nmain = "m"\n[context]\nthreshold_tokens = 123456\n',
  );
  return d;
}

test("runnerFor injeta cfg.compaction no AgentLoop", async () => {
  const orch = await Orchestrator.create(await loadConfig(projeto()), { echo: false });
  const main = orch.profiles.main;
  if (!main) throw new Error("perfil main ausente no fixture");
  const runner = orch.runnerFor(main);
  expect(runner).toBeInstanceOf(AgentLoop);
  expect((runner as AgentLoop).compaction.thresholdTokens).toBe(123456);
  // campos não sobrescritos vêm do DEFAULT_COMPACTION
  expect((runner as AgentLoop).compaction.keepLastTurns).toBe(6);
});
```

- [ ] **Step 2: Rodar — falham**

Run: `~/.bun/bin/bun.exe test test/config.test.ts test/orchestrator/compaction-wiring.test.ts`
Expected: FALHAM (`cfg.compaction` é `undefined`; `runner.compaction` idem).

- [ ] **Step 3: `src/config.ts` — tipo, raw, helper, wire**

Import (junto dos outros de `./kernel/...`):

```ts
import { type CompactionConfig, DEFAULT_COMPACTION } from "./kernel/compaction.ts";
```

Na interface `Config` (junto de `budgetAgentic: Budget;`), acrescente:

```ts
  compaction: CompactionConfig;
```

Na interface `RawConfig` (junto de `budget_agentic?: Record<string, unknown>;`), acrescente:

```ts
  context?: {
    enabled?: boolean;
    threshold_tokens?: number;
    keep_last_turns?: number;
    summarizer_model?: string;
  };
```

Logo após a função `budgetFromToml`, acrescente:

```ts
const COMPACTION_KEYS: (keyof CompactionConfig)[] = [
  "enabled",
  "thresholdTokens",
  "keepLastTurns",
  "summarizerModel",
];

function compactionFromToml(table: Record<string, unknown>): CompactionConfig {
  const camel = snakeToCamel(table);
  const out: CompactionConfig = { ...DEFAULT_COMPACTION };
  for (const key of COMPACTION_KEYS) {
    if (key in camel) (out as Record<string, unknown>)[key] = camel[key];
  }
  return out;
}
```

No objeto retornado por `loadConfig` (junto de `budgetAgentic: ...`), acrescente:

```ts
    compaction: compactionFromToml((raw.context ?? {}) as Record<string, unknown>),
```

- [ ] **Step 4: `src/orchestrator/machine.ts` — injetar nos 2 pontos**

Em `runnerFor()` (o `return new AgentLoop(...)` — hoje `{ depth, hooks: this.hooks }`), troque para:

```ts
    return new AgentLoop(this.llm, this.log, this.spend, budget, {
      depth,
      hooks: this.hooks,
      compaction: this.cfg.compaction,
    });
```

Em `openSession()`, no `loopFactory` (o `new AgentLoop(this.llm, this.log, this.spend, this.cfg.budgetAgentic, { depth: 0, hooks: this.hooks, cancel, onChunk, steering })`), acrescente `compaction: this.cfg.compaction,` ao objeto de opções:

```ts
      loopFactory: (cancel: Cancel, onChunk: (t: string) => void, steering: Steering) =>
        new AgentLoop(this.llm, this.log, this.spend, this.cfg.budgetAgentic, {
          depth: 0,
          hooks: this.hooks,
          cancel,
          onChunk,
          steering,
          compaction: this.cfg.compaction,
        }),
```

- [ ] **Step 5: Rodar os testes dos arquivos**

Run: `~/.bun/bin/bun.exe test test/config.test.ts test/orchestrator/compaction-wiring.test.ts`
Expected: todos PASS.

- [ ] **Step 6: check completo**

Run: `~/.bun/bin/bun.exe x biome check --write src test && ~/.bun/bin/bun.exe run check`
Expected: verde. Os testes e2e/machine existentes continuam passando (o `AgentLoop` agora carrega `compaction` mas nada nos fixtures deles cruza o teto).

- [ ] **Step 7: Commit**

```bash
git add src/config.ts src/orchestrator/machine.ts test/config.test.ts test/orchestrator/compaction-wiring.test.ts
git commit -m "feat(config): loadConfig lê [context]; Orchestrator injeta compaction em todo AgentLoop (SPEC-0009)"
```

---

### Task 4: Fechamento — status das ADRs/specs, ROADMAP, check final

**Files:**
- Modify: `docs/adr/ADR-0007-compactacao-de-contexto.md`
- Modify: `docs/adr/ADR-0015-reescrita-typescript.md`
- Modify: `docs/spec/SPEC-0009-reescrita-typescript-fase-5.md`
- Modify: `docs/spec/SPEC-0005-reescrita-typescript-fase-1.md`, `SPEC-0006-*.md`, `SPEC-0007-*.md`
- Modify: `docs/spec/ROADMAP-lacunas-conhecidas.md`

**Interfaces:** nenhuma — documentação e verificação global.

- [ ] **Step 1: ADR-0007 — nota de porte**

Ao fim de `docs/adr/ADR-0007-compactacao-de-contexto.md`, acrescente:

```markdown

> **Atualização (2026-09-05):** portado para TypeScript na SPEC-0009 (Fase 5 da
> reescrita TS). `src/kernel/compaction.ts` + wiring no `AgentLoop`. Gatilho,
> corte em fronteira de turno e contabilização no `Spend` idênticos ao Python.
```

- [ ] **Step 2: ADR-0015 — charter concluído**

Em `docs/adr/ADR-0015-reescrita-typescript.md`, troque a linha `- **Status:** aceito` por `- **Status:** aceito — concluído em 2026-09-05 (SPEC-0005..0009 implementadas)`. Ao fim de "## Consequências", acrescente:

```markdown

> **Concluído (2026-09-05):** as 5 fases (SPEC-0005..0009) estão implementadas e
> mergeadas no `main`. Próximo passo imediato: remover `reference/` (o `v0-python`
> tag preserva o Python) e retomar a fila "Fases 6+" de
> `docs/spec/ROADMAP-lacunas-conhecidas.md`.
```

- [ ] **Step 3: SPEC-0009 — status implementada**

Em `docs/spec/SPEC-0009-reescrita-typescript-fase-5.md`, troque `- **Status:** proposta` por `- **Status:** implementada`.

- [ ] **Step 4: SPEC-0005/0006/0007 — limpeza de bookkeeping**

Em cada um de `docs/spec/SPEC-0005-reescrita-typescript-fase-1.md`, `SPEC-0006-reescrita-typescript-fase-2.md`, `SPEC-0007-reescrita-typescript-fase-3.md`, troque `- **Status:** proposta` por `- **Status:** implementada` (as três já foram mergeadas há tempo; o header nunca foi atualizado).

- [ ] **Step 5: ROADMAP — estado atualizado**

Em `docs/spec/ROADMAP-lacunas-conhecidas.md`, na nota "**Estado da reescrita (2026-09-05):**", troque o texto para:

```markdown
> **Estado da reescrita (2026-09-05):** Fases 1–5 (SPEC-0005..0009) implementadas
> e mergeadas no `main`. `reference/` pode ser removido (o `v0-python` tag
> preserva o Python). A fila "Fases 6+" (higiene de contexto de custo, MCP/
> delegação, plugins, memória) está liberada. Débitos técnicos: `docs/debts/`.
```

- [ ] **Step 6: check final**

Run: `~/.bun/bin/bun.exe x biome check --write src test && ~/.bun/bin/bun.exe run check`
Expected: `bun test` verde. Anote a contagem final `pass`/`skip`/`fail`. Deve ser o baseline anterior (~174 pass) + 16 (11 de compaction.test.ts + 3 de loop.test.ts + 2 de config.test.ts) + 1 (compaction-wiring.test.ts) = ~194 pass, 0 fail. Nenhum teste das Fases 1–4 muda de asserção.

- [ ] **Step 7: Commit**

```bash
git add docs/adr/ADR-0007-compactacao-de-contexto.md docs/adr/ADR-0015-reescrita-typescript.md docs/spec/SPEC-0005-reescrita-typescript-fase-1.md docs/spec/SPEC-0006-reescrita-typescript-fase-2.md docs/spec/SPEC-0007-reescrita-typescript-fase-3.md docs/spec/SPEC-0009-reescrita-typescript-fase-5.md docs/spec/ROADMAP-lacunas-conhecidas.md
git commit -m "docs: SPEC-0009 implementada; ADR-0015 concluído (5 fases); ROADMAP libera Fases 6+"
```

---

## Self-Review

**1. Spec coverage (SPEC-0009 §1 tabela + E1–E11 + T1–T3):**

| Item da spec | Task |
|---|---|
| `src/kernel/compaction.ts` (CompactionConfig, needsCompaction, turnBoundaries, compact) | 1 |
| `src/kernel/loop.ts` (opts.compaction, campo, lastInputTokens, bloco após spend.check, `lastInputTokens = rep.usage.inputTokens`) | 2 |
| `src/config.ts` (`Config.compaction`, lê `[context]`) | 3 |
| `config.toml` `[context]` | já existe — nenhuma task muda (documentado em Global Constraints) |
| `src/orchestrator/machine.ts` (`runnerFor` + `openSession` passam `compaction`) | 3 |
| ADR-0007 status | 4 |
| E1 (abaixo do teto não dispara) | 1 |
| E2 (acima do teto dispara) | 1 |
| E3 (`enabled: false` nunca dispara) | 1 |
| E4 (`turnBoundaries` → cada assistant) | 1 |
| E5 (preserva cabeça) | 1 |
| E6 (preserva cauda verbatim) | 1 |
| E7 (nunca separa tool_call/tool_result) | 1 |
| E8 (encolhe + injeta resumo) | 1 |
| E9 (contabiliza no Spend) | 1 |
| E10 (não faz nada se cabe na cauda) | 1 (+ E10b: emite `compaction_skipped`) |
| E11 (ponta a ponta: AgentLoop compacta sozinho, emite `context_compacted`) | 2 |
| D-carry (Fases 1–4 não regridem) | Global Constraints + guardas na Task 2 + check em toda task |
| T1 (zero dep de runtime) | 1 — só usa `usage.inputTokens` |
| T2 (strict, sem `any`) | check em toda task |
| T3 (paridade) | `// paridade:` exigido em `compaction.ts` e nos testes |

Nenhum requisito da SPEC-0009 ficou sem task.

**2. Placeholder scan:** Sem "TBD"/"TODO"/"handle edge cases". Todo passo de código tem bloco completo. O texto do `SUMMARIZER_SYSTEM` está transcrito por extenso (não "copie o prompt do Python").

**3. Type consistency:**
- `CompactionConfig` (Task 1) — campos `enabled`/`thresholdTokens`/`keepLastTurns`/`summarizerModel` usados idênticos na Task 2 (`this.compaction.thresholdTokens` via `needsCompaction`), Task 3 (`COMPACTION_KEYS`, `compactionFromToml`), e nos testes de todas as tasks. ✅
- `DEFAULT_COMPACTION` (Task 1) — importado e usado como fallback na Task 2 (`opts.compaction ?? DEFAULT_COMPACTION`) e na Task 3 (`{ ...DEFAULT_COMPACTION }`). ✅
- `Summarizer` (Task 1) — `compact()` recebe `llm: Summarizer`; a Task 2 passa `this.llm` (tipo `AgentLike`, que tem `complete(messages, tools?, model?, onChunk?)` — superset do `Summarizer.complete(messages, tools?, model?)`). Compatível estruturalmente. ✅
- `needsCompaction(lastInputTokens: number, cfg)` / `compact(messages, llm, spend, cfg, log, defaultModel)` (Task 1) — assinaturas usadas exatamente assim na Task 2. ✅
- `AgentLoop.compaction` (campo público `readonly`, Task 2) — lido no teste de fiação da Task 3 (`(runner as AgentLoop).compaction.thresholdTokens`). ✅
- `context_compacted` / `compaction` / `compaction_skipped` — nomes de evento idênticos entre `compact()` (Task 1), o `run()` (Task 2) e as asserções `toContain('"..."')` dos testes. ✅
- `Config.compaction` (Task 3) — `this.cfg.compaction` lido em `machine.ts` (Task 3, mesmo commit). ✅

Consistência OK. Plano pronto para execução.
