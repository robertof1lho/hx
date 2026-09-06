# SPEC-0005 — Reescrita em TypeScript, Fase 1: núcleo e orquestrador determinístico

- **Status:** implementada
- **Data:** 2026-09-02
- **Escopo:** reimplementar em TypeScript (runtime Bun) a fatia da SPEC-0001 — um
  `AgentLoop`, orçamento, `LLMClient`, `EventLog`, ferramentas, portões e a máquina de
  estados determinística — passando pelos mesmos critérios de aceitação (A1–A9). É a
  primeira de cinco fases; as outras portam SPEC-0002/0003/0004 e os ADRs 0006/0008/0009.
- **Decisão precedente:** brainstorm de 2026-09-02. Corte limpo: o Python é congelado
  como referência de leitura, não roda em paralelo.

---

## 1. Objetivo

O `hx` provou seu valor no *design*, não na linguagem: 13 ADRs de decisões
assentadas, 4 specs, 151 testes. A aposta desta reescrita é de ecossistema — TS/Node é
onde vivem Claude Code, Codex CLI, o SDK da Anthropic, o Ink. A Fase 1 reconstrói o
núcleo mantendo cada ADR como especificação executável.

### O que carrega (o ativo real)

Os ADRs 0001–0011 e 0013 são **arquiteturais** e transitam sem mudança de intenção:
um loop só, orquestrador determinístico, skills com divulgação progressiva, `Operations`
plugável, CLIProxy como fonte de modelo, compactação, dois orçamentos. Os critérios de
aceitação das SPEC-0001..0004 viram os alvos de teste do TS.

### O que muda

| Python | TypeScript (Bun) |
|---|---|
| `urllib.request` | `fetch` (nativo) |
| `tomllib` | `import cfg from "./config.toml"` (Bun nativo) |
| `subprocess` | `Bun.spawn` |
| `threading` + `ThreadPoolExecutor` | `async`/`await` + `Promise.all` |
| `pytest` | `bun test` (nativo) |
| `ruff` | `biome` (lint + format, binário único) |
| `mypy` | `tsc --noEmit` |
| "núcleo só stdlib" | **núcleo com ZERO dependência de runtime** (Bun cobre toml/fetch/spawn/test) |

### O ADR que morre

**ADR-0012 (threads vs asyncio) → status `substituído por SPEC-0005`.** Ele escolheu
threads *só* para evitar reescrever `AgentLoop`/`LLMClient`/`compaction` em async. No
Bun, async é o modelo — `spawn_team`, streaming e a TUI concorrente usam `Promise.all` e
`AsyncIterable`, sem a distinção. A decisão de fundo (não bloquear a thread principal
enquanto o worker roda) continua; o mecanismo fica trivial.

### Critérios de aceitação (verificáveis)

| # | Critério | Como se verifica |
|---|---|---|
| A1 | Uma tarefa roda de ponta a ponta | `hx run "..."` devolve `outcome: "completed"` |
| A2 | O fluxo é determinístico | `orchestrator/machine.ts` não chama `LLMClient` para transicionar de estado |
| A3 | Validação determinística antes de qualquer revisor LLM | ordem dos estados; `test/orchestrator/e2e-fake-llm.test.ts` |
| A4 | O orçamento corta a execução | `test/kernel/budget.test.ts`: estoura `maxUsd` → `outcome: "halted_budget"`, `llmCalls <= 5` |
| A5 | Sub-agente com contexto isolado e ferramentas reduzidas | `ToolRegistry.subset()` + `Budget.child()` |
| A6 | Skills não custam tokens até abertas | `test/skills/loader.test.ts`: catálogo expõe só `name`+`description` |
| A7 | Revisor de família diferente do coder | `e2e-fake-llm.test.ts` checa `modelsUsed` |
| A8 | Núcleo testável sem rede e sem chave | `bun test` passa offline |
| A9 | O harness se valida | `bun run check` (= `bun test` + `tsc --noEmit` + `biome check`) verde no próprio repo |
| T1 | Zero dependência de runtime na Fase 1 | `package.json` `dependencies` vazio; só `devDependencies` (`typescript`, `@biomejs/biome`) |
| T2 | `strict: true` no `tsconfig` e sem `any` implícito | `tsc --noEmit` limpo com `strict` |
| T3 | Paridade de comportamento com o Python nos casos portados | cada teste TS referencia o teste Python equivalente em `reference/tests/` |

### Fora de escopo nesta fase

CLIProxy avançado (preços/cota per-provider, avisos suaves — Fase 2), observabilidade
Langfuse (Fase 2), modo agêntico + `spawn_team` + hooks + `Operations` SSH/container
(Fase 3), TUI Ink (Fase 4), microcompactação + higiene de contexto (Fase 5). O
`LLMClient` da Fase 1 já fala com o CLIProxy e já faz streaming SSE (é grátis com
`fetch`), mas sem a contabilidade de cota — isso é Fase 2.

---

## 2. Charter da migração (atravessa as 5 fases)

**Runtime:** Bun (TS + test runner + bundler + `Bun.spawn` + `fetch` + import de `.toml`,
tudo nativo). Node como alvo de compatibilidade não é objetivo — o harness roda sob Bun.

**Layout:** pacote único. Um `package.json`, tudo em `src/`. Vira monorepo só quando
existir um segundo consumidor real (frontend web publicado, biblioteca) — hoje há uma
CLI e uma TUI que compartilham o núcleo no mesmo processo.

**O Python:** `git tag v0-python` no estado atual (recuperável para sempre), depois
`git mv harness/ reference/harness/` e `git mv tests/ reference/tests/`. Um commit. O TS
começa limpo em `src/`. `reference/` é apagado quando o TS passa em A1–A9 de todas as
cinco fases. `pyproject.toml` vira `reference/pyproject.toml`.

**Módulos (espelham o Python 1:1 — os ADRs mapeiam direto):**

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

**Fila de fases** (cada uma: spec + plano + implementação):

| Fase | Porta | Alvo |
|---|---|---|
| **1 (esta)** | SPEC-0001 | A1–A9 |
| 2 | SPEC-0002 + ADR-0011 | B1–B12 (preços/cota per-provider, avisos, Langfuse) |
| 3 | ADR-0006/0008/0009 | modo agêntico, `spawn_team`, hooks, `Operations` |
| 4 | SPEC-0003 + ADR-0012 | C1–C12 (TUI Ink, `AgentSession`, `Channel`, steering) |
| 5 | SPEC-0004 | D1–D12 (microcompactação, resumo 6 seções, manifesto de skill, hook de diagnóstico) |

**ADR-0015** (novo, escrito nesta fase): registra a migração — o corte limpo, o Bun, a
morte do ADR-0012, `reference/` + tag, e a regra de que cada fase só encerra quando os
critérios da spec-origem passam em TS.

---

## 3. Contratos dos módulos da Fase 1

Assinaturas TS equivalentes ao Python. `readonly` onde o Python usa `@dataclass(frozen=True)`.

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

`fetch` com `AbortSignal.timeout(this.timeout)`. `onChunk` presente → `stream: true` +
`stream_options: { include_usage: true }`, lê o `ReadableStream` do corpo, faz o parse
SSE (`data: {json}\n\n`, termina em `data: [DONE]`), acumula `content` e monta
`toolCalls` fragmentados por índice. `costUsd` de `prices[model]` (default 0). HTTP != 2xx
ou falha de rede → `throw new LLMError(...)`.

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

Sem `_lock` — Bun é single-thread; `spawn_team` (Fase 3) usa `Promise.all` e cada child
tem seu próprio `Spend` agregado no fim. A concorrência do Python (que exigia lock)
desaparece.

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

`emit` escreve uma linha JSON em `events.jsonl` (`Bun.write` com append via
`FileSink`), inclui `ts` e `runId` em todo registro (a lição do fix da SPEC-0003), e
chama cada subscriber. Exceção de subscriber → linha em `stderr`, nunca propaga.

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

`continueFrom` explícito desde já (o Critical da SPEC-0003 nasce resolvido). Loop: para
cada iteração até `profile.maxIterations` — `spend.check(budget)`; `llm.complete(...)`;
`spend.addLlm`; se sem `toolCalls` → devolve; senão executa cada tool via
`tools.call(...)`, anexa `role: "tool"`, segue. Erro de ferramenta é string de retorno,
nunca exceção que derruba o loop.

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

`call` faz `JSON.parse` de string, valida contra o schema (mínimo: chaves obrigatórias
presentes), executa, captura qualquer throw e devolve `"ERRO ...: <msg>"`.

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

Portes diretos. `runGates(gates, cwd, opts?)` roda cada `cmd` via `Bun.spawn(["bash",
"-c", cmd])` (o `run_shell` POSIX do ADR-0009 adendo — Git Bash no Windows), para no
primeiro que falha. `Orchestrator.run(task)` implementa `IMPLEMENT → VALIDATE →
CORRECT_CHECK → CORRECT ↺ → REVIEW → DONE`, nenhum LLM decide transição (A2).
`loadSkills` lê `*/SKILL.md`, frontmatter mínimo `key: value` sem lib de YAML.
`loadProfiles` lê `.ai/agents/*.md` idem.

### `cli.ts`

`hx run "<task>" [--root .] [--budget-usd N] [--no-review]` · `hx check` · `hx doctor`.
Sem `--headless`/`--agentic`/TUI nesta fase (Fase 3/4). `doctor` imprime a fiação e faz
um `fetch` em `{baseUrl}/models` com `Authorization` (a lição do fix do `hx doctor`).

---

## 4. Testes

`bun test`, offline. `FakeLLM` implementa a mesma interface de `LLMClient` (um
`complete()` que devolve respostas roteirizadas e registra `modelsUsed`) — é o que fez
os 151 testes Python rodarem sem rede.

| Arquivo | Cobre |
|---|---|
| `test/kernel/llm.test.ts` | servidor HTTP falso (`Bun.serve` em porta efêmera): `toolCalls` bem-formado, `usage`, streaming SSE, fallback de `usage` estimado, `LLMError` em 5xx |
| `test/kernel/budget.test.ts` | circuit breaker por usd/tokens/calls; `childBudget` fatia; cota per-provider (A4, A5) |
| `test/kernel/events.test.ts` | `runId` em todo registro; subscriber recebe; exceção de subscriber vai a stderr |
| `test/kernel/loop.test.ts` | loop com `FakeLLM`: encerra sem tool call; erro de tool vira texto; `continueFrom` |
| `test/tools/*.test.ts` | sandbox contém caminho; allowlist bloqueia; grep/findFiles |
| `test/skills/loader.test.ts` | catálogo só nome+descrição (A6); `skillOpen` carrega o corpo |
| `test/validation/gates.test.ts` | para no primeiro que falha; portão desabilitado = skip |
| `test/orchestrator/e2e-fake-llm.test.ts` | ciclo completo IMPLEMENT→VALIDATE(falha)→CORRECT→REVIEW→DONE; `outcome: "completed"`; revisor cross-family (A1, A3, A7); orçamento estoura e para (A4) |

Cada teste TS abre com um comentário `// paridade: reference/tests/<arquivo>.py::<nome>`
apontando o equivalente Python (T3).

---

## 5. Riscos conhecidos

| Risco | Mitigação nesta fase | Mitigação futura |
|---|---|---|
| Port silencioso muda comportamento | T3: todo teste referencia o Python equivalente; `e2e-fake-llm` replica o roteiro do `test_ciclo_completo` Python | rodar as duas suítes lado a lado num CI durante a migração |
| Bun muda `.toml` import / API instável | `config.ts` isola o import num único ponto; se quebrar, um parser TOML mínimo (~40 linhas) para o subconjunto que o `config.toml` usa | pin da versão do Bun em `.bun-version` |
| "Zero dependência" não sobrevive à Fase 4 | Fase 1–3 ficam zero-dep de runtime; `ink`+`react` entram só na Fase 4, documentado no charter | — |
| `Bun.spawn(["bash", ...])` no Windows depende do Git Bash | mesma premissa do ADR-0009 adendo, já aceita; `runGates` cai no shell do sistema se `bash` ausente | — |
| Reescrita sem harness rodável por semanas | o corte foi decisão explícita; `reference/` + tag `v0-python` garantem rollback total; cada fase entrega critérios verificáveis, não um big-bang | — |
| Perda das 13 ADRs de contexto na cabeça de quem implementar | ADR-0015 lista quais ADRs cada fase consome; os planos de cada fase carregam o ADR relevante | — |

---

## 6. Primeiro passo (não é implementação — é o corte)

Um commit, antes de qualquer código TS:

```
git tag v0-python
git mv harness reference/harness
git mv tests reference/tests
git mv pyproject.toml reference/pyproject.toml
# .superpowers/, docs/, .ai/, config.toml, README.md ficam na raiz
```

`config.toml` **fica na raiz** — vira o alvo do `import` do Bun. `.ai/` (agentes,
skills, hooks) **fica na raiz** — é dado, não código, e as duas implementações leem o
mesmo formato.

Depois: `bun init`, `tsconfig.json` com `strict`, `biome.json`, `package.json` com
`scripts.check = "bun test && tsc --noEmit && biome check"`.
