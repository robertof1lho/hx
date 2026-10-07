# SPEC-0009 — Reescrita em TypeScript, Fase 5: compactação de contexto

- **Status:** implementada
- **Data:** 2026-09-04
- **Depende de:** SPEC-0005..0008 (Fases 1-4, `main` `936bfb5`), ADR-0007 (compactação), ADR-0015 (charter).
- **Porta:** `reference/harness/kernel/compaction.py` + `reference/tests/test_compaction.py`.
- **Fecha:** o charter da ADR-0015 (5 fases, SPEC-0005..0009). Depois desta fase: apagar
  `reference/`, retomar o backlog "Fases 6+" ([Lacunas e gatilhos](../concepts/lacunas-e-gatilhos.md)).

---

## 1. Objetivo

O `AgentLoop` não tem hoje nenhuma proteção contra estourar a janela de contexto do
modelo — uma tarefa longa o bastante (muitos ciclos de correção no modo
determinístico, ou o `manager` coordenando várias rodadas de `delegate`/`spawn_team`
no modo agêntico) simplesmente quebra contra o limite, sem aviso. A ADR-0007 já
decidiu o design (comparando com o Pi/pi.dev); esta fase só porta a implementação
Python já em produção — mesmo gatilho, mesmo corte, mesmo prompt de resumo.

**O gatilho é determinístico, o resumo usa um LLM.** `LLMReply.usage.inputTokens` já
vem de graça em toda resposta — comparar contra um teto configurável não pede
biblioteca de contagem de tokens. Decidir *o que descartar sem perder informação
relevante* é o único ponto que exige compreensão semântica.

**O corte só acontece em fronteira de turno completo.** Um turno = uma mensagem do
assistente (com ou sem `tool_calls`) mais os `tool_result`s dela. Cortar no meio
separaria um `tool_call` do seu resultado — a próxima chamada à API rejeitaria a
requisição.

### O que carrega das Fases 1-4 (não muda de contrato)

`AgentLoop.run()` — toda a estrutura de iteração, hooks, cancel/steering/onChunk
(SPEC-0008), `mutated`, budget — intocada. `Spend.addLlm()` já existe e é reaproveitado
pela chamada de resumo. `EventLog.emit()` já existe. Nenhuma asserção das Fases 1-4
muda — a compactação é aditiva.

### O que muda

| Módulo | Mudança |
|---|---|
| `src/kernel/compaction.ts` | **novo** — `CompactionConfig`, `needsCompaction()`, `turnBoundaries()`, `compact()` — porta `compaction.py` |
| `src/kernel/loop.ts` | `AgentLoop` `opts` ganha `compaction?: CompactionConfig`; `run()` rastreia `lastInputTokens` entre iterações e chama `needsCompaction`/`compact()` logo após `spend.check`, antes do dreno de steering |
| `src/config/index.ts` | `Config` ganha `compaction: CompactionConfig`, lido de `[context]` no `config.toml` |
| `config.toml` | novo bloco `[context]` com os defaults documentados |
| `src/orchestrator/machine.ts` | `runnerFor()` e `openSession()`'s `loopFactory` passam `compaction: this.cfg.compaction` ao construir `AgentLoop` |
| `docs/adr/ADR-0007-compactacao-de-contexto.md` | status → "portado para TS na SPEC-0009" |

### Critérios de aceitação (verificáveis, 1:1 com `test_compaction.py`)

| # | Critério | Como se verifica |
|---|---|---|
| E1 | Abaixo do teto não dispara | `needsCompaction(50_000, cfg)` com `thresholdTokens: 200_000` → `false` |
| E2 | Acima do teto dispara | `needsCompaction(250_000, cfg)` → `true` |
| E3 | `enabled: false` nunca dispara, mesmo com teto ínfimo | `needsCompaction(999_999, { enabled: false, thresholdTokens: 1 })` → `false` |
| E4 | `turnBoundaries` aponta para cada mensagem `assistant` | 3 turnos → 3 índices |
| E5 | `compact()` preserva a cabeça (`system` + tarefa original) intacta | `out[0] === messages[0]`, `out[1] === messages[1]` |
| E6 | Preserva os últimos `keepLastTurns` turnos verbatim na cauda | com `keepLastTurns: 3`, os últimos 6 elementos (3 turnos × 2 msgs) batem exatamente com o original |
| E7 | Nunca separa `tool_call` do seu `tool_result` (propriedade estrutural) | validador que percorre a saída inteira e confirma pareamento — não um caso específico |
| E8 | Encolhe a lista quando há meio suficiente | `out.length < messages.length`, e algum elemento contém `"resumo de"` |
| E9 | Contabiliza a chamada de resumo no `Spend` | `spend.llmCalls === 1`, `spend.inputTokens === 1000` (do usage do resumidor fake) |
| E10 | Não faz nada — nem chama o resumidor — se já cabe tudo na cauda | `out === messages` (mesma referência/conteúdo), `fake.calls === 0` |
| E11 | Ponta a ponta: `AgentLoop` compacta sozinho ao ultrapassar o teto, sem pedido externo | `ScriptedLLM` força `inputTokens` alto nas 3 primeiras chamadas; uma chamada seguinte enviou menos mensagens que o pico — emite `context_compacted` |
| D-carry | Fases 1-4 não regridem | os ~172 testes existentes passam sem mudança de asserção; `AgentLoop` com `opts.compaction` ausente usa o `CompactionConfig` default (`enabled: true, thresholdTokens: 200_000`) — nenhum teste atual chega perto desse teto, então nenhum comportamento observado muda |
| T1 | Zero dependência de runtime | nenhuma lib de contagem de tokens; `compaction.ts` só usa o `usage.inputTokens` que a API já devolve |
| T2 | Strict, sem `any` implícito | `tsc --noEmit` limpo |
| T3 | Paridade | `// paridade:` em `compaction.ts` e no teste |

---

## 2. Contratos dos módulos

### `src/kernel/compaction.ts` (novo — porta `compaction.py`)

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

**`compact()`** — porta `compaction.py::compact` linha a linha:
1. `messages.length < 2` → devolve `messages` sem tocar.
2. `head = messages.slice(0, 2)` (system + tarefa original — nunca compactados); `rest = messages.slice(2)`.
3. `boundaries = turnBoundaries(rest)`. `boundaries.length <= cfg.keepLastTurns` → `log.emit("compaction_skipped", { reason: "poucos_turnos", turns: boundaries.length })` e devolve `messages` **sem chamar o LLM**.
4. `cut = boundaries[boundaries.length - cfg.keepLastTurns]`; `middle = rest.slice(0, cut)`, `tail = rest.slice(cut)`. `middle.length === 0` → devolve `messages`.
5. `rep = await llm.complete([{role:"system", content: SUMMARIZER_SYSTEM}, {role:"user", content: render(middle)}], undefined, cfg.summarizerModel ?? defaultModel)`.
6. `spend.addLlm(rep.usage)`.
7. `summaryText = (rep.content ?? "").trim().slice(0, MAX_SUMMARY_CHARS)` (`MAX_SUMMARY_CHARS = 4_000`).
8. `summaryMsg = { role: "user", content: \`[resumo de ${middle.length} mensagens anteriores, compactadas automaticamente]\n${summaryText}\` }`.
9. `log.emit("compaction", { droppedMessages: middle.length, keptTurns: cfg.keepLastTurns, summaryTokens: rep.usage.outputTokens })`.
10. Devolve `[...head, summaryMsg, ...tail]`.

`render(messages)` (privado) — porta `_render`: `MAX_RENDER_CHARS_PER_MSG = 500`. Para
cada mensagem: `assistant` com `tool_calls` → `[assistant chamou ferramentas: <nomes separados por vírgula>]` + (se tiver `content`) `assistant: <content truncado>`; `tool` → `[resultado de <name>]: <content truncado>`; senão → `<role>: <content truncado>`. Junta com `\n`.

`SUMMARIZER_SYSTEM` (privado, string constante) — mesma instrução da versão Python
(traduzida, já em pt-BR no original): resume o histórico para SUBSTITUIR o bruto,
como memória de trabalho do próprio agente, não para leitura humana; preserva
decisões e por quê, erros e como foram resolvidos, arquivos/módulos tocados, fatos
para não repetir trabalho; descarta saídas de ferramenta já cumpridas e exploração
sem resultado; denso, sem preâmbulo.

### `src/kernel/loop.ts` (aditivo)

`AgentLoop` constructor `opts` ganha `compaction?: CompactionConfig`. Campo
`readonly compaction: CompactionConfig` (default `DEFAULT_COMPACTION` quando ausente).

Em `run()`: variável local `lastInputTokens = 0` no topo (reset a cada `run()`,
junto de `this.mutated = false`). Dentro do `for`, **logo após** o bloco
`try { this.spend.check(this.budget); } catch (...) { ... }` e **antes** do dreno de
steering (`if (this.steering) { ... }`):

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

E logo após `this.spend.addLlm(rep.usage);` (mesma linha onde hoje já lê
`rep.usage`): `lastInputTokens = rep.usage.inputTokens;`.

`this.messages = messages;` continua sendo re-apontado após o filtro
`BEFORE_LLM_CALL` (Fase 4) — a compactação acontece ANTES desse filtro, então a
lista que o filtro recebe já é a pós-compactação; nenhuma mudança no ponto onde
`this.messages` é re-sincronizado.

**Byte-identical quando `opts.compaction` ausente e nenhum teste chega perto do
teto:** `DEFAULT_COMPACTION.thresholdTokens = 200_000`; `FakeLLM`s de teste usam
`usage.inputTokens` na casa de dezenas — `needsCompaction` nunca retorna `true`
nos ~172 testes atuais, `compact()` nunca é chamado, `lastInputTokens` é escrito
mas nunca lido de forma observável fora desse guard.

### `src/config/index.ts` (aditivo)

```ts
export interface Config {
  // ... campos existentes ...
  compaction: CompactionConfig;
}
```

`loadConfig()`: `compaction: compactionFromToml(raw.context ?? {})`, onde
`compactionFromToml` segue o mesmo padrão de `budgetFromToml` (snake_case →
camelCase, aplica sobre `DEFAULT_COMPACTION`). `RawConfig` ganha
`context?: { enabled?: boolean; threshold_tokens?: number; keep_last_turns?: number; summarizer_model?: string }`.

### `config.toml` (aditivo)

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

### `src/orchestrator/machine.ts` (aditivo, 2 pontos)

`runnerFor()`: `new AgentLoop(this.llm, this.log, this.spend, budget, { depth, hooks: this.hooks, compaction: this.cfg.compaction })`.

`openSession()`'s `loopFactory`: `new AgentLoop(this.llm, this.log, this.spend, this.cfg.budgetAgentic, { depth: 0, hooks: this.hooks, cancel, onChunk, steering, compaction: this.cfg.compaction })`.

---

## 3. Testes

| Arquivo | Porta | Cobre |
|---|---|---|
| `test/kernel/compaction.test.ts` | `test_compaction.py` (todos os casos exceto o ponta-a-ponta) | E1-E10 |
| `test/kernel/loop.test.ts` (adição) | `test_compaction.py::test_loop_compacta_sozinho...` | E11 — `AgentLoop` com `compaction` configurado e um `ScriptedLLM` que força `inputTokens` alto nas 3 primeiras respostas; confirma que uma chamada posterior enviou menos mensagens que o pico e que `context_compacted` foi emitido |
| `test/config.test.ts` (adição) | — | `[context]` lido do TOML com `snake_case`; defaults quando a seção falta |

`bun run check` verde no fim. Nenhum teste das Fases 1-4 muda de asserção.

---

## 4. Riscos conhecidos (herdados da ADR-0007, sem mudança na porta)

1. **Não é medida de economia.** `[budget].maxUsd`/`maxTokens` continuam cumulativos
   — compactar reduz o tamanho de UMA requisição, não o gasto total; a chamada de
   resumo é uma chamada extra, contabilizada.
2. **`threshold_tokens` genérico.** O padrão (200k) é conservador; um modelo com
   janela de 1M pode compactar cedo demais. Detectar a janela real por modelo fica
   como gatilho futuro (não implementado agora, igual à versão Python).
3. **Risco assumido do resumo.** É gerado por LLM; pode, em tese, descartar algo
   relevante que não foi capturado pelo prompt de resumo. Mitigação existente:
   disciplina de `note_append` (scratchpad) para decisões importantes.
4. **Interação com a Fase 4 (sessão viva).** A compactação torna sessões
   interativas longas mais robustas (risco #4 da SPEC-0008 §4), mas não é
   automática só por existir — se `[context].enabled = false` num projeto, o risco
   antigo continua. Não é um requisito desta fase mudar esse default.

---

## 5. Primeiro passo

```bash
git switch -c ts-fase-5
```

Depois: `writing-plans` a partir desta spec.
