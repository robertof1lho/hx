# SPEC-0006 — Reescrita em TypeScript, Fase 2: observabilidade e avisos de orçamento

- **Status:** implementada
- **Data:** 2026-09-03
- **Depende de:** SPEC-0005 (Fase 1, mergeada em `main` `de8984f`), ADR-0015 (charter da reescrita).
- **Porta:** SPEC-0002 (CLIProxy + observabilidade) — a parte que a Fase 1 cortou de propósito.

---

## 1. Objetivo

A Fase 1 já absorveu quase toda a SPEC-0002: `src/kernel/llm.ts` é `fetch` → CLIProxy
com streaming SSE, custo estimado de `[prices]` e `providerFor` por glob. **Sobra o que
a Fase 1 marcou como "fora de escopo":**

1. **Exportador Langfuse** acoplado ao `EventLog` como assinante — espelha `run_start` /
   `llm_call` / `run_end` para um Langfuse self-hosted. O SDK só carrega quando
   `[observability].enabled = true`; com ele desligado (padrão), o núcleo nunca toca
   `langfuse` e continua sem dependência de runtime.
2. **Avisos suaves de orçamento** — cruzar `warn_usd` / `warn_tokens` emite
   `budget_warning` no `EventLog` **e a execução segue**. Contrasta com o circuit
   breaker da Fase 1 (`BudgetExceeded`), que para.
3. **`kernel/quota.ts`** — extrai `providerFor` de `llm.ts` para seu próprio módulo,
   fechando o mapa de módulos do charter (a Fase 1 embutiu por conveniência).
4. **Seção `[observability]`** no `config.ts` e a linha correspondente no `hx doctor`.

Nada disso muda o contrato do `AgentLoop`, do orquestrador ou do `LLMClient`. `loop.ts`
ganha ~6 linhas aditivas e desligáveis (o aviso de orçamento), sem alterar asserção de
teste existente.

### O que carrega da Fase 1 (não se mexe)

`LLMClient.complete()` e `LLMReply` — assinatura intacta. O custo estimado já entra no
`report.json`. A cota per-provedor já é contada em `Spend` (`bumpSubscription`,
`maxSubscriptionCalls`, `capFor`). A Fase 2 só **fatора** `providerFor` para
`kernel/quota.ts` e re-exporta de `llm.ts` para não quebrar imports.

### O que muda

| Módulo | Mudança |
|---|---|
| `src/kernel/quota.ts` | **novo** — `providerFor(model, quotaMap)` movido de `llm.ts`; `llm.ts` passa a re-exportar |
| `src/kernel/budget.ts` | `Budget` ganha `warnUsd`, `warnTokens` (default 0 = desligado); `DEFAULTS`, `childBudget` escalam; `Spend.warnings(b): string[]` |
| `src/kernel/loop.ts` | após `addLlm`, emite `budget_warning` uma vez por limite cruzado (dedupe por `Set`) e **segue** |
| `src/observability/langfuse.ts` | **novo** — `LangfuseExporter`, assinante `(rec) => void`; `fromConfig(cfg)` faz `import("langfuse")` dinâmico |
| `src/config/index.ts` | `RawConfig`/`Config` ganham `observability`; defaults; `[budget] warn_usd`/`warn_tokens` no `budgetFromToml` |
| `src/orchestrator/machine.ts` | no construtor, se `cfg.observability.enabled`, anexa `LangfuseExporter.fromConfig(cfg)` aos `subscribers` do `EventLog` |
| `src/cli.ts` | `hx doctor` imprime `observabilidade:` e `cota:` |
| `package.json` | `langfuse` em **`optionalDependencies`** — `dependencies` continua vazio |

### Critérios de aceitação (verificáveis)

| # | Critério | Como se verifica |
|---|---|---|
| B1 | Núcleo continua sem dependência de runtime | `package.json` `dependencies` vazio; `langfuse` só em `optionalDependencies` |
| B2 | `LLMClient.complete()` mantém a assinatura; `LLMReply` inalterado | testes da Fase 1 de `llm`/`loop`/`e2e` passam sem mudar asserção |
| B3 | O núcleo roda offline, sem SDK | `bun test` verde com `[observability].enabled = false` (padrão); nenhum `import("langfuse")` executa |
| B4 | Custo estimado continua no `report.json` (regressão da Fase 1) | `e2e-fake-llm.test.ts`: `spend.usd > 0` quando `[prices]` cobre o modelo |
| B5 | Aviso suave é emitido sem parar a execução | `test/kernel/loop.test.ts`: cruzar `warnUsd` → `budget_warning` no `EventLog`, loop continua até o fim normal |
| B6 | Aviso é emitido uma vez por limite, não a cada iteração | mesmo teste: N iterações acima do limiar → 1 `budget_warning` por limite |
| B7 | `providerFor` resolve por glob na ordem do mapa; sem match → `null` | `test/kernel/quota.test.ts`; `llm.ts` ainda exporta `providerFor` (compat) |
| B8 | O exportador só importa o SDK quando ligado | `test/observability/langfuse.test.ts`: cliente falso injetado no construtor; `run_start`→trace, `llm_call`→generation, `run_end`→update+flush; `fromConfig` não é chamado com `enabled=false` |
| B9 | `hx doctor` mostra a fiação de observabilidade e cota | `test/cli.test.ts`: saída contém `observabilidade:` e `cota:` |
| T1 | Zero dependência de runtime | idem B1 |
| T2 | `strict`, sem `any` implícito | `tsc --noEmit` limpo; `biome check` limpo (`noExplicitAny: error`) |
| T3 | Paridade com o Python nos casos portados | cada teste TS referencia `reference/tests/` equivalente (`test_observability.py`, `test_budget.py`, `test_quota.py`) |

### Fora de escopo nesta fase

- `claude -p` / `ClaudeAgentRunner` / `ApiClaudeRunner` (`kernel/runners.py`) — Fase 3.
- Hooks, operations SSH/container — Fase 3.
- TUI (React Ink) — Fase 4.
- Microcompactação (`kernel/compaction.py`) — Fase 5.
- Validar o `LangfuseExporter` contra um Langfuse real — validação manual pós-merge,
  como a SPEC-0002 fez. O contrato assumido é a API v2:
  `client.trace(...).generation(...)`, `trace.update(...)`, `client.flush()`.

---

## 2. Contratos dos módulos da Fase 2

### `src/kernel/quota.ts`

```ts
// paridade: reference/harness/kernel/quota.py
export function providerFor(model: string, quotaMap: Record<string, string>): string | null;
// primeiro padrão que casa vence, na ordem de inserção do objeto; sem match → null.
// implementação: new Bun.Glob(pattern).match(model) (idem Fase 1).
```

`src/kernel/llm.ts` remove a definição local e passa a:
`export { providerFor } from "./quota.ts";` — todo import existente (`machine.ts`,
`loop.ts`, testes) continua válido sem mudança.

### `src/kernel/budget.ts` (aditivo)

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

`warnings` não lança e não muta. `check` (circuit breaker) permanece exatamente como na
Fase 1 — `warnings` é uma consulta paralela, independente.

### `src/kernel/loop.ts` (aditivo, ~6 linhas)

Depois de `this.spend.addLlm(rep.usage)` e antes do `emit("llm_call")`:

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

`const warned = new Set<string>()` declarado no topo de `run()`. Nenhuma asserção de
teste da Fase 1 muda (os testes existentes usam `warnUsd`/`warnTokens` = 0 pelo default).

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
- qualquer erro do cliente é engolido pelo `try/catch` que o `EventLog` já põe em volta de cada assinante (Fase 1) — a observabilidade nunca derruba a execução.

`fromConfig` lê `obs.hostEnv` / `obs.publicKeyEnv` / `obs.secretKeyEnv` de
`process.env`, faz `const { Langfuse } = await import("langfuse")`, instancia
`new Langfuse({ baseUrl, publicKey, secretKey })` e devolve `new LangfuseExporter(client)`.
Se o `import` falhar (pacote não instalado), lança um erro claro
(`"[observability] langfuse não instalado — rode: bun add langfuse"`) — mas só nesse
caminho, nunca no núcleo.

### `src/config/index.ts` (aditivo)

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

Defaults quando `[observability]` ausente: `{ enabled: false, provider: "langfuse",
hostEnv: "LANGFUSE_HOST", publicKeyEnv: "LANGFUSE_PUBLIC_KEY", secretKeyEnv:
"LANGFUSE_SECRET_KEY" }`. `budgetFromToml` passa a incluir `warnUsd`/`warnTokens` na
lista de chaves conhecidas (`warn_usd` → `warnUsd` pelo `snakeToCamel` já existente).

### `src/orchestrator/machine.ts` (aditivo)

O construtor do `Orchestrator` **não é async** e o `import("langfuse")` é. **Decisão:**
adicionar um factory

```ts
static async create(cfg: Config, opts?: { yolo?: boolean; echo?: boolean }): Promise<Orchestrator> {
  const subscribers: EventSubscriber[] = [];
  if (cfg.observability.enabled) {
    subscribers.push((await LangfuseExporter.fromConfig(cfg)).subscriber);
  }
  return new Orchestrator(cfg, { ...opts, subscribers }); // 3º campo interno de opts
}
```

O construtor síncrono ganha um `subscribers?: EventSubscriber[]` opcional em `opts` e o
repassa ao `new EventLog(this.runDir, { echo, subscribers })`. Continua público e usado
pelos 6 testes e2e que injetam `FakeLLM` sem observabilidade (`new Orchestrator(cfg,
{ echo: false })` — `subscribers` ausente → `[]`). Só `cli.ts` e o teste de wiring de
observabilidade chamam `create`.

### `src/cli.ts` (aditivo)

`hx doctor` ganha:

```
observabilidade: langfuse (desligada)          # ou "ligada → $LANGFUSE_HOST"
cota:            gpt-*→codex, claude-*→claude, gemini-*→gemini
```

---

## 3. Testes

| Arquivo | Porta | Cobre |
|---|---|---|
| `test/kernel/quota.test.ts` | `test_quota.py` | glob por id, ordem do mapa, sem match → null, `llm.ts` ainda re-exporta |
| `test/kernel/budget.test.ts` (adição) | `test_budget.py` | `warnings()` só devolve limites cruzados e ligados; `childBudget` escala `warnUsd`/`warnTokens` |
| `test/kernel/loop.test.ts` (adição) | `test_loop_budget.py` | cruzar `warnUsd` → 1 `budget_warning`, loop segue; não repete por iteração |
| `test/observability/langfuse.test.ts` | `test_observability.py` | cliente falso: `run_start`/`llm_call`/`run_end` → `trace`/`generation`/`update`+`flush`; `enabled=false` não chama `fromConfig` |
| `test/config.test.ts` (adição) | `test_config_spec0002.py` | `[observability]` lido; defaults; `warn_usd`/`warn_tokens` chegam no `budget` |
| `test/cli.test.ts` (adição) | `test_cli_surface.py` | `hx doctor` mostra `observabilidade:` e `cota:` |
| `test/orchestrator/e2e-fake-llm.test.ts` (adição) | `test_end_to_end_fake_llm.py` | `Orchestrator.create` com `enabled=false` roda igual ao construtor; B4 (custo no report) |

`bun run check` verde no repo inteiro ao final. Nenhum teste da Fase 1 muda de asserção.

---

## 4. Riscos conhecidos

1. **Contrato do SDK `langfuse` (Node)** — a API v2 do SDK Node pode diferir da Python
   (`new Langfuse({ baseUrl })` vs `Langfuse(host=)`, `trace()` vs `trace.generation()`).
   Mitigação: o `LangfuseExporter` fala com a interface `LangfuseClient` local, não com o
   SDK direto; `fromConfig` é o único ponto de adaptação e está fora do escopo de teste
   automatizado (validação manual pós-merge, como a SPEC-0002).
2. **`import("langfuse")` sob Bun** — dynamic import de dep opcional não instalada lança
   `ResolveMessage`. O `try/catch` em `fromConfig` transforma em erro de mensagem clara.
   `optionalDependencies` faz o `bun install` não quebrar quando o pacote falta no
   registro.
3. **`Orchestrator.create` vs construtor** — introduzir o factory async é uma mudança de
   superfície. Mitigação: o construtor síncrono continua público e usado pelos testes; só
   `cli.ts` e os testes de wiring de observabilidade usam `create`.

---

## 5. Primeiro passo (não é implementação — é a fiação de dependência)

```bash
# optionalDependencies, não dependencies — o núcleo continua zero-dep
bun add --optional langfuse   # ou editar package.json à mão se preferir não baixar agora

git switch -c ts-fase-2
```

Depois: `writing-plans` gera o plano de implementação a partir desta spec.
