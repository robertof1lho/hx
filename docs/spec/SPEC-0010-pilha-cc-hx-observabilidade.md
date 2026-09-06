# SPEC-0010 — Pilha CC + hx: o harness como motor de workflows delegáveis

- **Status:** proposta
- **Data:** 2026-09-05
- **Depende de:** SPEC-0005..0009 (reescrita TS completa, `main` `8d6f9b5`), ADR-0006 (modo agêntico), ADR-0008 (hooks), ADR-0009 (operations), ADR-0011 (observabilidade).
- **Origem:** `docs/superpowers/specs/2026-09-04-orquestracao-claude-code-hx-design.md` (deliberação + benchmarks) e as sessões de 2026-09-04/05.
- **Abre:** a fila "Fases 6+" do `docs/spec/ROADMAP-lacunas-conhecidas.md`.
- **Papel:** esta spec é um **charter de 4 fases** (6a/6b/6c/6d), como a ADR-0015 foi
  para a reescrita. Cada fase vira seu próprio plano de implementação e sua própria
  execução SDD. Não é para ser implementada num único passo.
- **Projetos externos que a pilha usa:** [`ai-usagebar`](https://github.com/akitaonrails/ai-usagebar)
  (cota de assinatura), [`ai-jail`](https://github.com/akitaonrails/ai-jail) (sandbox),
  [`ai-memory`](https://github.com/akitaonrails/ai-memory) (memória + handoff). Todos
  MIT, todos binários Rust externos — nenhum vira dependência de build do `hx`.

---

## 1. Objetivo

Parar de escolher entre "Claude Code" e "`hx`" e **usar os dois no papel em que
cada um é melhor**:

- **Claude Code** é o front-end: TUI, subagents nativos, skills, hooks, plan mode,
  memória. Nada disso é copiável — o binário é fechado (ver §5.2 do doc de origem).
- **`hx`** é o motor de execução governada: fluxos com **etapas determinísticas**,
  teto de gasto rígido, portões de validação, hooks interceptivos, multi-provedor
  via CLIProxy, log auditável por run.

O Claude Code conduz; quando o trabalho tem forma conhecida e merece rodar sem
supervisão com orçamento e portões, ele **delega ao `hx`** e recebe de volta um
veredito + artefatos. `ai-usagebar` cobre a camada que nenhum dos dois tem: quanto
da **cota de assinatura** já foi queimada. `ai-jail` fecha o perímetro.

### A divisão de trabalho

| Responsabilidade | Fica com |
|---|---|
| Raciocínio de alto nível, decidir *quando* e *o que* delegar | Claude Code |
| Edição de arquivo e exploração no fluxo principal | Claude Code (tools nativas) |
| Execução de fluxo com fases fixas e transições verificáveis | `hx` (workflow registry) |
| Teto de gasto rígido, portões, hooks, escolha de modelo por fase | `hx` |
| Cota de assinatura (5h/7d/mês, reset) | `ai-usagebar`, dentro do container |
| Perímetro de sandbox do processo | `ai-jail`, no lançamento |
| Memória durável e handoff tipado entre agentes/provedores | `ai-memory` (MCP + HTTP), fora do `hx` |
| Memória de trabalho de UM run (scratchpad) | `note_append` → `NOTES.md`, já existe |
| Observabilidade costurada num terminal | `ControlCenter` do `hx` |

### O que esta spec **não** é

- **Não** constrói o shim Anthropic. É infraestrutura (tradutor de formato), tem
  opções prontas (`claude-code-router`), e não é código do `hx`. A spec documenta a
  fiação e o risco; §7.1.
- **Não** move a TUI do `hx` para dentro do Claude Code — impossível (§5.2 do doc
  de origem). A `ControlCenter` roda **ao lado**, em outro terminal.
- **Não** substitui `runAgentic()` nem o modo interativo. Ambos continuam.
- **Não** implementa os 11 workflows catalogados em §5. A v1 entrega o motor e
  três workflows; o resto é catálogo comprovando que o motor serve.
- **Não** constrói um sistema de memória. `ai-memory` é o store; o `hx` só publica
  observações e consome handoffs (§3 D9). Isto **fecha** a lacuna de longo prazo
  *"Memória servida via MCP"* do ROADMAP — e a fecha **sem** o Postgres/pgvector que
  aquele item pressupunha, porque o `ai-memory` é markdown + SQLite/FTS5.

---

## 2. Arquitetura da pilha

```
┌──────────────────────────────────────────────────────────────────────┐
│  ai-jail  (bubblewrap + Landlock + seccomp; $HOME privado, rede off)   │
│                                                                        │
│   ┌────────────────────────────────────────────────────────────────┐  │
│   │  Claude Code                                                     │  │
│   │  TUI · Task/subagents · skills · hooks · plan mode               │  │
│   │     │                     │                    │                 │  │
│   │     │ modelos             │ tools MCP (stdio)  │ MCP + hooks      │  │
│   │     ▼                     ▼                    ▼                 │  │
│   │  ANTHROPIC_BASE_URL   hx__implement       memory_search           │  │
│   │     │                 hx__fix_failing_… handoff_create/claim      │  │
│   │     │                 hx__agentic  …         │                    │  │
│   └─────┼───────────────────────┼────────────────┼──────────────────┘  │
│         │                       │                │                      │
│         ▼                       ▼                │                      │
│   ┌───────────┐        ┌────────────────────┐    │                      │
│   │  shim     │ Anth⇄  │ hx mcp (JSON-RPC)   │    │                      │
│   │  (infra)  │ OpenAI │  runWorkflow(...)   │    │                      │
│   └─────┬─────┘        │  budget·gates·hooks │    │                      │
│         │              │  EventLog→.ai/runs/ │    │                      │
│         │              └───┬────────────┬────┘    │                      │
│         │        LLMClient │            │ Memory  │                      │
│         │         (OpenAI) │            │Exporter │                      │
└─────────┼──────────────────┼────────────┼─────────┼──────────────────────┘
          │                  │            │         │
          └────────┬─────────┘            └────┬────┘
                   ▼                           ▼
  ┌────────────────────────────────┐  ┌──────────────────────────────┐
  │  containers                     │  │  ai-memory  (MCP + HTTP)      │
  │  ┌──────────┐ ┌──────────────┐ │  │   wiki/*.md  +  SQLite/FTS5   │
  │  │ CLIProxy │ │ ai-usagebar  │ │  │   observations · handoffs      │
  │  │  :8317   │ │ --json →     │ │  │   entities · typed edges       │
  │  └────┬─────┘ │ usage.json   │ │  │   git-backed, zero-LLM default │
  │       │       └──────┬───────┘ │  └──────────────────────────────┘
  │       └─ volume de creds ──┘   │
  └───────────────┬────────────────┘
                  ▼
     assinaturas Claude / ChatGPT / Gemini

  ControlCenter (outro terminal) ── lê .ai/runs/ + usage.json
```

**As duas setas que importam para o handoff:** o Claude Code fala com o `ai-memory`
por MCP (tools) e por hooks de ciclo de vida — configuração dele, zero código do
`hx`. O `hx` fala pelo `MemoryExporter` (um `EventSubscriber`, §3 D9) e por tools de
memória no `ToolRegistry`. Os dois lados escrevem no mesmo store, escopado pelo
mesmo projeto — é isso que faz a delegação carregar contexto em vez de só uma
string.

### Fronteiras — o que é código do `hx` e o que não é

| Componente | É código do `hx`? | Fase |
|---|---|---|
| `src/workflows/` — registry + runner genérico | **sim** | 6a |
| `src/mcp/` — servidor JSON-RPC/stdio | **sim** | 6b |
| `HttpUsageProvider` / `FileUsageProvider` na TUI | **sim** | 6c |
| `operations.backend = "jail"` (opcional) | **sim, pequeno** | 6c |
| `src/memory/` — `MemoryExporter` + tools de memória | **sim** | 6d |
| shim Anthropic | não — infra, off-the-shelf | — |
| `ai-usagebar` no container | não — config de container | — |
| `ai-jail` no lançamento | não — wrapper de CLI | — |
| `ai-memory` (servidor, wiki, índice, MCP p/ o CC) | não — binário externo | — |

---

## 3. Deliberação — decisões e alternativas consideradas

Esta seção existe porque a pilha tem seis pontos onde a escolha óbvia é a errada.

### D1. MCP sem SDK — protocolo à mão

**Tensão:** T1 do projeto é *zero dependência de runtime no núcleo*, mantido por 5
fases. `@modelcontextprotocol/sdk` é uma dependência grande.

**Decisão: implementar o protocolo à mão.** MCP é JSON-RPC 2.0 sobre stdio; a
superfície que o `hx` precisa é minúscula — `initialize`, `tools/list`,
`tools/call`, e `notifications/progress`. Sem resources, sem prompts, sem sampling.
Bun já tem tudo (stdin/stdout, JSON). Estimativa: ~250 linhas.

| Alternativa | Por que não |
|---|---|
| `@modelcontextprotocol/sdk` como `optionalDependency` (padrão `react`/`ink`) | Peso desproporcional para 4 métodos. O `hx` já escreve seu próprio cliente OpenAI em vez de usar o pacote `openai` — mesmo princípio, mesmo precedente. |
| Transport HTTP/SSE em vez de stdio | stdio é o default do `claude mcp add`, não abre porta, e o ciclo de vida do processo é gerido pelo cliente. HTTP só faria sentido para um `hx` remoto — fora de escopo. |

**Custo se errado:** drift de protocolo quando o MCP evoluir. Mitigação: fixar
`protocolVersion` na resposta de `initialize` e ter um teste de conformidade que
exercita o handshake completo contra bytes gravados.

### D2. Uma tool por workflow, geradas pelo registry

**Decisão:** `tools/list` enumera o registry e devolve **uma tool por workflow**
(`hx__implement`, `hx__fix_failing_tests`, …), com `description` vinda do
`Workflow.describe` e `inputSchema` vindo do `Workflow.input`.

Alternativa descartada: uma tool genérica `delegate_workflow(name, input)`. Mais
simples de implementar, mas o modelo passa a ter que adivinhar nomes de workflow a
partir de uma descrição-catálogo, e perde o schema por workflow. Descrições boas por
tool é o que faz o Claude Code escolher a ferramenta certa.

**Consequência que importa:** adicionar um workflow **não toca no servidor MCP**.
Soltar o arquivo no registry já o publica como tool.

### D3. Teto de gasto **de sessão**, não só de run — o buraco real da delegação

Este é o achado mais importante da deliberação anterior e não estava endereçado.

Hoje `[budget]`/`[budget_agentic]` são **por run**. Um `Orchestrator` por chamada de
tool (D6) significa que cada delegação tem seu próprio teto — mas o Claude Code pode
chamar a tool **50 vezes**, e nada soma. Do lado dele, cada chamada é opaca: ele não
vê custo, tokens nem duração.

**Decisão:** o servidor MCP mantém um **acumulador de processo** e uma seção nova:

```toml
[mcp]
max_session_usd     = 5.0    # 0 = desligado
max_session_tokens  = 0
max_workflow_calls  = 40     # quantas delegações por processo do servidor
```

Cruzar um teto ligado faz `tools/call` **devolver erro sem rodar** — mensagem
explícita de que a sessão bateu no teto e como religar. O acumulador soma o
`spend` de cada workflow terminado.

Isso também fecha o **débito #6** (`[budget_agentic]` com tetos rígidos desligados)
na camada certa: por-run continua permissivo para uso interativo; por-sessão é o
que protege a delegação autônoma.

### D4. Autoria de workflow: built-in estático + projeto dinâmico

O objetivo declarado é *"que seja fácil criar um módulo de máquina de estado novo"*.

**Decisão: os dois caminhos.**

- **Built-ins** (`src/workflows/*.ts`) — importados estaticamente em
  `src/workflows/registry.ts`. Tipados, sem import dinâmico, uma linha para
  registrar.
- **Do projeto** (`.ai/workflows/*.ts`) — carregados por import dinâmico no
  startup, exatamente como `loadHooks` já faz com `.ai/hooks/*`. Mesmo modelo de
  confiança (código do projeto roda com privilégio total; `[workflows] enabled`
  desliga), mesma mecânica, precedente existente.

É o caminho do projeto que serve o objetivo: você escreve um workflow no **seu**
repositório, sem tocar no código do `hx`, e ele aparece como tool MCP.

### D5. Máquina de estados em TS, não em YAML

**Decisão:** um workflow é um **módulo TypeScript** — dados + funções pequenas.

Alternativa descartada (por ora): DSL declarativa em YAML, estilo Conductor. O
`next()` quase sempre precisa de predicado real (`st.corrections >= budget.maxCorrectionLoops`),
TS dá tipagem e o harness de teste com `FakeLLM` que já existe (`e2e-fake-llm.test.ts`)
generaliza direto. Uma camada YAML pode ser construída **em cima** disso depois, se
você se pegar escrevendo 20 workflows quase idênticos. Bate com o ethos do projeto:
código onde código é mais claro.

### D6. Um `Orchestrator` por `tools/call`

Cada delegação é um **run novo**: `runId`, `runDir`, `Spend`, `EventLog` próprios —
igual a um `hx run` hoje. Nada de estado compartilhado entre delegações. Chamadas
concorrentes do Claude Code não se pisam. O acumulador de sessão (D3) vive **acima**,
no servidor, não no `Orchestrator`.

### D7. `ai-jail` é perímetro de processo, não backend de tool

`ai-jail` é um wrapper de CLI (bubblewrap + Landlock + seccomp no Linux). Há dois
lugares onde ele poderia entrar:

**Decisão principal: envolver o processo inteiro, custo zero de código.** O
`.mcp.json` aponta para `ai-jail … -- hx mcp` em vez de `hx mcp`. Tudo que o
servidor MCP roda — workflows, tools, shells — já nasce dentro do sandbox. Protege
**todos** os caminhos de escape, não só o `run_command`.

**Decisão secundária, opcional: `operations.backend = "jail"`.** Encaixa na
abstração que a ADR-0009 já definiu (`local` | `ssh` | `container`), para o caso de
o `hx` rodar no host e querer enjaular só os comandos do agente. Pequeno, bem
delimitado, e a ADR-0009 já previu a forma.

**Configuração que a pilha exige** (a rede é `off` por padrão no `ai-jail`):
loopback liberado para o CLIProxy (`127.0.0.1:8317`) e para o shim; `~/.claude`
montado só se o `runtime: claude_agent` for usado; o diretório do projeto
gravável; `$HOME` privado (o default já é).

Isso também endereça parcialmente a lacuna de longo prazo do ROADMAP
(*"isolamento mais forte que container"*) para o caso local — não é microVM, mas é
muito mais que nada no host.

### D8. `ai-usagebar` — fonte configurável, arquivo por padrão

O `UsageProvider` já existe stubado (`src/tui/providers.ts:268`). Três formas de
alimentar:

| Forma | Quando |
|---|---|
| **arquivo** (padrão) — `ai-usagebar --json` escreve num volume compartilhado, a TUI lê | Mais robusto: sem rede, sem subprocess, sem acoplamento de ciclo de vida. O `ai-usagebar` já tem cache de 60s com lock de arquivo. |
| **comando** — a TUI roda `docker exec <ctr> ai-usagebar --json` | Quando não há volume compartilhado. Reusa a abstração `operations`. |
| **http** — daemon expõe um endpoint | Quando o `ai-usagebar` já roda como daemon para a Waybar. |

```toml
[usage]
source = "file"                    # "file" | "command" | "http" | "none"
path   = "/shared/usage.json"
# cmd  = "docker exec cliproxy ai-usagebar --json"
# url  = "http://127.0.0.1:9099/usage"
```

**Regra dura:** falha de leitura **nunca** derruba a TUI — degrada para
"indisponível", que é exatamente o que o `UnavailableUsageProvider` já faz hoje.

### D9. O `hx` publica memória como `EventSubscriber` — não constrói store

O `EventLog` **já** tem lista de assinantes: é assim que o `LangfuseExporter`
funciona (ADR-0011), sem tocar no `AgentLoop` nem no `Orchestrator`.

**Decisão:** `MemoryExporter implements EventSubscriber`, mesma forma exata do
exportador Langfuse. POSTa observações para o HTTP do `ai-memory`. Desligado por
padrão (`[memory] enabled = false`), zero dependência nova (`fetch`, que o
`LLMClient` já usa).

| Alternativa | Por que não |
|---|---|
| `hx` implementar seu próprio store de memória | Re-fazer wiki + FTS5 + entidades + handoff tipado é um projeto inteiro. O `ai-memory` já existe, é MIT, e o ROADMAP sempre tratou memória como "servida", não "construída". |
| `hx` chamar o MCP do `ai-memory` como cliente | O `hx` viraria cliente MCP além de servidor MCP. O `ai-memory` expõe HTTP também; um POST é mais simples que um handshake JSON-RPC. |
| Fazer via hook `.ai/hooks/*` do usuário | Funciona, e continua possível. Mas captura é infra de plataforma, não política de projeto — merece ser first-class como o Langfuse é. |

**Custo se errado:** se o `ai-memory` mudar o contrato HTTP, um exportador quebra —
isolado, desligável, e o `[observability] assinante falhou` do `EventLog` já engole
exceção de assinante sem derrubar o run (precedente da Fase 2).

### D10. Handoff tipado é **aditivo**, não substitui a string de retorno

Hoje um sub-agente devolve `AgentResult.output` — uma string — que vira o resultado
do tool call do pai. Isso **não muda**: é o que o modelo pai lê.

**Decisão:** o handoff tipado do `ai-memory` entra **ao lado**, como tools no
`ToolRegistry` do `hx` — `memory_search`, `memory_handoff_create`,
`memory_handoff_claim`. O agente **decide** quando usar, igual ao `note_append`
(a ADR-0007 já estabeleceu essa filosofia: externalizar decisão é hábito do agente,
não mágica do harness).

Os três lugares onde handoff paga:

1. **Fronteira CC → `hx`.** O Claude Code cria um handoff com o que já aprendeu
   (arquitetura, abordagens que falharam, decisões) e delega `hx__implement`. O
   workflow **reivindica** o handoff na primeira fase e entra com contexto, não com
   uma frase.
2. **Fronteira `hx` → CC.** O workflow termina, cria um handoff de retorno com o
   que descobriu; o Claude Code reivindica e continua sabendo.
3. **Entre runs.** Um workflow que rodou ontem deixou entidades e decisões; o de
   hoje busca antes de começar.

Handoffs são *"typed, owned, claimed once"* no `ai-memory` — a semântica de
"reivindicado uma vez" é o que impede dois agentes de agirem sobre o mesmo estado.

### D11. Fronteira de privacidade — o `EventLog` do `hx` carrega segredo

**Este é o ponto de maior risco da fase 6d.** `.ai/runs/*/events.jsonl` contém
`tool_call.args` e `tool_call.result` truncados em 300 chars. Se uma tool leu um
arquivo de credencial, **está lá**. O `ai-memory` tem modo multi-usuário e store
compartilhado — forwardar isso é vazamento real.

**Decisão: allowlist conservadora, opt-in explícito para I/O de tool.**

- O `MemoryExporter` publica por **allowlist de `kind`**, não tudo:
  `workflow_start`, `phase_done`, `run_end`/`agentic_run_end`, `validation`,
  `review`, `escalate_model`, `budget_stop`.
- De `tool_call`, por padrão vai só a **forma**: nome da tool e ok/falha. **Nunca**
  `args`/`result` verbatim, a menos de `[memory] capture_tool_io = true` explícito.
- `[memory] exclude_kinds` permite apertar mais; o `[capture]` do próprio
  `ai-memory` (exclusão por path) é a segunda barreira.

Default conservador porque o modo de falha é assimétrico: perder uma observação
custa contexto; vazar uma credencial custa a conta.

### D12. `note_append` e memória não competem — são L1 e banco

| | `note_append` → `NOTES.md` | `ai-memory` |
|---|---|---|
| Escopo | UM run | entre runs, agentes, máquinas |
| Custo | zero (arquivo local) | rede + servidor |
| Sobrevive à compactação (Fase 5) | sim, vive fora da janela | sim, vive fora do processo |
| Disponível offline | sim | não |

**Decisão:** mantém os dois, sem sobreposição de papel. `note_append` continua sendo
a mitigação barata que a ADR-0007 recomenda para decisões dentro do run; memória é
para o que precisa sobreviver ao run. Uma fase de workflow pode, no fim, promover
`NOTES.md` para uma entidade de memória — mas isso é escolha do workflow, não
automatismo.

---

## 4. Contratos

### 4.1 `src/workflows/types.ts` (Fase 6a)

```ts
export interface PhaseResult {
  ok: boolean;
  reason?: string;                       // "budget_exceeded" | "gates_failed" | …
  output?: string;                       // texto que a fase produziu (se houve LLM)
  artifacts?: Record<string, string>;    // nome → valor curto OU caminho em runDir
}

export interface Ctx {
  readonly cfg: Config;
  readonly input: Record<string, unknown>;   // validado contra Workflow.input
  readonly log: EventLog;
  readonly spend: Spend;
  readonly budget: Budget;
  readonly hooks: HookRegistry;
  readonly registry: ToolRegistry;
  readonly runDir: string;
  /** Roda um perfil de agente. Despacha por `runtime` como `runnerFor` já faz. */
  agent(profileName: string, task: string, opts?: {
    extraContext?: string; fraction?: number; budget?: Budget;
  }): Promise<AgentResult>;
  /** Roda os portões determinísticos de `[validation]`. */
  gates(): Promise<ValidationReport>;
  /** Shell dentro do backend `operations` configurado. */
  sh(cmd: string): Promise<{ exitCode: number; stdout: string; stderr: string }>;
  /** Estado mutável entre fases: contadores, relatórios, artefatos. */
  readonly state: RunState;
}

export interface Phase {
  /** Pode chamar LLM (via ctx.agent) ou ser puro (ctx.gates/ctx.sh). */
  run(ctx: Ctx): Promise<PhaseResult>;
  /** DETERMINÍSTICO — zero token. First-match-wins. */
  next(result: PhaseResult, st: RunState): string | "DONE" | "FAIL";
}

export interface Workflow {
  name: string;                              // vira o sufixo da tool MCP
  describe: string;                          // vira a description da tool MCP
  input: Record<string, unknown>;            // JSON Schema do input
  profiles?: string[];                       // perfis exigidos — validados no load
  initial: string;
  phases: Record<string, Phase>;
}
```

### 4.2 `runWorkflow` — o runner genérico (Fase 6a)

```
runWorkflow(wf, input) -> WorkflowSummary:
  valida input contra wf.input; valida wf.profiles contra os perfis carregados
  st = { phase: wf.initial, history: [], corrections: 0, escalations: 0 }
  log.emit("workflow_start", { name, input })
  for (;;):
    try:
      spend.check(budget)                      # teto de gasto a cada passo
      phase  = wf.phases[st.phase]             # fase inexistente → erro claro
      result = await phase.run(ctx)
      st.history.push({ phase: st.phase, ok: result.ok, reason: result.reason })
      merge result.artifacts em st.artifacts
      next = phase.next(result, st)            # determinístico
      log.emit("phase_done", { phase: st.phase, next, ok: result.ok })
    catch BudgetExceeded: return finish("halted_budget")
    catch LLMError:       return finish("halted_llm_error")
    finally: checkpoint(st)                    # state.json
    if next == "DONE": return finish("completed")
    if next == "FAIL": return finish(result.reason ?? "failed")
    st.phase = next
```

Budget, hooks, `EventLog`, checkpoint e o tratamento de `LLMError`/`BudgetExceeded`
ficam **aqui, uma vez**. Todo workflow herda de graça — é o que torna escrever um
novo barato.

`WorkflowSummary = { runId; workflow; outcome; phases: string[]; spend; runDir; artifacts }`.

### 4.3 `src/mcp/server.ts` (Fase 6b)

JSON-RPC 2.0 sobre stdio, sem SDK (D1):

| Método | Comportamento |
|---|---|
| `initialize` | devolve `protocolVersion` fixo, `capabilities: { tools: {} }`, `serverInfo` |
| `tools/list` | enumera o registry → uma tool por workflow (D2), nome `hx__<name>` |
| `tools/call` | valida os tetos de sessão (D3) → `Orchestrator.create` novo (D6) → `runWorkflow` → resultado |
| `notifications/progress` | emitido por `phase_done` **quando o cliente mandou `progressToken`** |

Resultado de `tools/call`: `{ outcome, phases, spend, runDir, artifacts }` — objetos
grandes vão para disco, o caminho volta. Erro de teto de sessão volta como erro de
tool (o modelo consegue ler e reagir), não como crash.

### 4.4 `UsageProvider` (Fase 6c)

A interface **já existe** e não muda:

```ts
export interface UsageProvider {
  getLimits(): Promise<{ window: "5h" | "7d"; usedPercentage: number; resetAt: Date }[]>;
}
```

Ganha implementações `FileUsageProvider` / `CommandUsageProvider` / `HttpUsageProvider`,
escolhidas por `[usage].source` em `providersFor(cfg)`. `"none"` mantém
`UnavailableUsageProvider`. Qualquer erro → array vazio (degrada, não quebra).

### 4.5 `src/memory/` (Fase 6d)

```ts
// src/memory/exporter.ts — mesma forma de src/observability/langfuse.ts
export class MemoryExporter {
  static async fromConfig(cfg: Config): Promise<MemoryExporter>;
  readonly subscriber: EventSubscriber;   // plugado em EventLog.subscribers
}

// src/memory/client.ts — HTTP puro, sem SDK (fetch, como o LLMClient)
export interface MemoryClient {
  observe(o: { project: string; session: string; kind: string;
               fields: Record<string, unknown> }): Promise<void>;
  search(q: { project: string; query: string; limit?: number }): Promise<MemoryHit[]>;
  handoffCreate(h: { project: string; title: string; body: string;
                     tags?: string[] }): Promise<{ id: string }>;
  handoffClaim(c: { project: string; id?: string }): Promise<Handoff | null>;
}
export interface MemoryHit { title: string; excerpt: string; path: string; score: number }
export interface Handoff { id: string; title: string; body: string; createdBy: string }
```

**Tools no `ToolRegistry`** (registradas por `memoryTools(cfg, log)` em
`rebuildRegistry`, só quando `[memory].enabled`):

| Tool | `mutates` | Semântica |
|---|---|---|
| `memory_search(query, limit?)` | não | busca no projeto corrente; devolve títulos + trechos + caminhos |
| `memory_handoff_create(title, body, tags?)` | não¹ | publica estado para outro agente reivindicar |
| `memory_handoff_claim(id?)` | não¹ | reivindica (uma vez) o handoff mais recente ou o de `id` |

¹ `mutates` no `hx` significa *"escreveu no repositório"* — o que dispara os portões
(Fase 5, `loop.mutated`). Escrever memória **não** é mutação de repositório, então
`mutates: false`: um handoff não deve disparar `bun test`.

**Config:**

```toml
[memory]
enabled          = false                        # opt-in
url              = "http://127.0.0.1:7077"
project          = ""                           # "" = basename(projectRoot)
token_env        = "AI_MEMORY_TOKEN"            # bearer, lido do ambiente
capture_tool_io  = false                        # D11 — default conservador
exclude_kinds    = []
```

**Contrato de escopo:** `project` default = `basename(cfg.projectRoot)`, o mesmo
nome que o Claude Code usará ao registrar o MCP do `ai-memory` no mesmo repositório.
É esse acordo de nome que faz os dois lados verem a mesma memória — e é a única
coisa que precisa bater entre as duas configurações.

---

## 5. O que fica no `hx` — o teste, e o catálogo

### O teste

Um fluxo pertence ao `hx` como máquina de estados quando **as quatro** valem:

1. A **sequência de fases é fixa** — só o *conteúdo* de cada fase precisa de LLM.
2. As **transições são verificáveis sem julgamento** — um teste, um lint, um exit
   code, um arquivo que existe.
3. Vale rodar **sem supervisão**, com teto rígido e log auditável.
4. Você quer **veredito + artefato**, não uma conversa.

Falhou alguma? Fica no Claude Code. Investigação aberta, "entenda isso e diga o que
mudaria", qualquer coisa onde o próximo passo depende de julgamento sobre o que
acabou de ser aprendido — **não** é máquina de estados. Forçar vira burocracia.

### Catálogo

**Na v1** (provam que o motor serve, cobrindo três formas diferentes):

| Workflow | Grafo | Portões | Por que este |
|---|---|---|---|
| `implement` | IMPLEMENT → VALIDATE → CORRECT↺ → REVIEW → CORRECT↺ → DONE | tipos/lint/testes + revisor | É o `run()` de hoje, portado. Prova que o motor não perdeu nada (F1). |
| `fix-failing-tests` | RUN_SUITE → LOCALIZE → PATCH → SUITE_SCOPED↺ → FULL_SUITE → DONE | a própria suite | Loop guiado por dado (a lista de falhas), não por contador. |
| `agentic` | uma fase só: o loop do `manager` | `commit` tool | Expõe `runAgentic()` como workflow — dá ao Claude Code a opção de delegar trabalho aberto. Prova que o motor acomoda o caso degenerado. |

**Catalogados, não construídos** — cada um é um arquivo em `.ai/workflows/` quando
fizer falta:

| Workflow | Grafo | Portão que fecha cada fase |
|---|---|---|
| `upgrade-dependency` | BUMP → INSTALL → BUILD → SUITE → (vermelho) READ_CHANGELOG + PATCH_CALLSITES → SUITE↺ → REVIEW | build + suite |
| `apply-codemod` | FIND_SITES → (lote) TRANSFORM → TYPECHECK↺ → FULL_SUITE → REVIEW_DIFF | typecheck + suite |
| `triage-issue` | FETCH → REPRODUCE → *falha como esperado* → LOCALIZE → FIX → *red→green* → REVIEW → PR | repro-first |
| `review-branch` | BUILD → SUITE → LINT → DIFF_REVIEW → SUMMARIZE | build/suite/lint |
| `release-prep` | BUMP → CHANGELOG → SUITE → BUILD_ARTIFACT → TAG | suite + build |
| `bisect-regression` | git-bisect rodando o repro a cada passo → EXPLAIN_CULPRIT | o comando de repro |
| `doc-sync` | DETECT_DRIFT → PATCH_DOCS → *build de docs / link-check* → REVIEW | build de docs |
| `data-migration` | WRITE → DRY_RUN → *dry-run 0 + invariante* → APPLY → VERIFY | dry-run + invariante |

---

## 6. Fases e critérios de aceitação

### Fase 6a — registry de workflows + runner genérico

| # | Critério | Como se verifica |
|---|---|---|
| F1 | `implement` como workflow é **equivalente** ao `run()` de hoje — mesmos outcomes, mesmos eventos, mesma contabilidade | os testes de `e2e-fake-llm.test.ts` passam **sem mudança de asserção** |
| F2 | `Orchestrator.run(task)` continua existindo e delega a `runWorkflow(workflows.implement, { task })` | `hx run "x"` inalterado; `test/cli.test.ts` intacto |
| F3 | Um workflow novo em `src/workflows/` aparece sem tocar o runner | teste com workflow de brinquedo (2 fases) |
| F4 | `.ai/workflows/*.ts` do projeto são carregados dinamicamente; `[workflows] enabled=false` desliga | teste com fixture tmp |
| F5 | Fase inexistente / input inválido / perfil ausente → erro claro, não crash | testes de erro |
| F6 | `BudgetExceeded` → `halted_budget`; `LLMError` → `halted_llm_error`; ambos com `report.json` escrito | teste com `FakeLLM` que lança |
| F7 | `next()` nunca chama LLM | inspeção + `spend.llmCalls` inalterado por transição |

### Fase 6b — servidor MCP

| # | Critério | Como se verifica |
|---|---|---|
| F8 | `initialize` / `tools/list` / `tools/call` respondem JSON-RPC 2.0 válido | teste de conformidade com bytes gravados |
| F9 | `tools/list` tem uma tool por workflow registrado, com `describe`/`input` do próprio workflow | registry com 2 workflows → 2 tools |
| F10 | `tools/call` roda o workflow e devolve `{ outcome, phases, spend, runDir, artifacts }` | teste com `FakeLLM` |
| F11 | Teto de sessão (`[mcp]`) cruzado → tool devolve **erro sem rodar** | teste que estoura `max_workflow_calls` |
| F12 | Cada `tools/call` cria um `Orchestrator` novo — `runId`/`runDir`/`Spend` distintos | duas chamadas → dois run dirs |
| F13 | `progressToken` presente → `notifications/progress` por fase; ausente → nenhuma notificação | dois testes |
| F14 | T1 mantido — nenhuma dependência nova | `package.json` sem `dependencies` |

### Fase 6c — cota, sandbox e fiação

| # | Critério | Como se verifica |
|---|---|---|
| F15 | `[usage].source` seleciona o provider; `"none"` mantém o comportamento atual | testes por fonte |
| F16 | Fonte indisponível/malformada → `getLimits()` devolve `[]`, TUI não quebra | teste com arquivo ausente e com JSON inválido |
| F17 | `ControlCenter` mostra barras 5h/7d quando há dado (substitui "indisponível") | teste de frame |
| F18 | `operations.backend = "jail"` roda comandos via `ai-jail`; argv verificável sem o binário | seam injetável (padrão `sshSync`/`execSync` da Fase 3) |
| F19 | `doctor` reporta a pilha: workflows registrados, tetos `[mcp]`, fonte de `[usage]`, backend de operations | `test/cli.test.ts` |

### Fase 6d — memória e handoff (`ai-memory`)

| # | Critério | Como se verifica |
|---|---|---|
| F20 | `[memory].enabled = false` (default) → nenhuma requisição, nenhuma tool registrada, comportamento idêntico ao de hoje | suite existente inalterada + teste do caminho desligado |
| F21 | `MemoryExporter.subscriber` publica só os `kind` da allowlist (D11) | teste com `FakeClient`: emite 10 kinds, confere os publicados |
| F22 | `capture_tool_io = false` (default) → `tool_call` publica **só** nome + ok/falha; nunca `args`/`result` | teste que emite `tool_call` com segredo no `args` e afirma que não vaza |
| F23 | `capture_tool_io = true` → publica o I/O; `exclude_kinds` remove kinds mesmo da allowlist | dois testes |
| F24 | Assinante que lança **não** derruba o run (precedente Fase 2) | `FakeClient` que rejeita → run completa |
| F25 | `memory_search` / `memory_handoff_create` / `memory_handoff_claim` registradas com `mutates: false`; um handoff **não** dispara os portões | teste de registry + teste de `loop.mutated` |
| F26 | `project` default = `basename(projectRoot)`; `token_env` lido do ambiente, nunca do TOML | `test/config.test.ts` |
| F27 | Um workflow consegue reivindicar um handoff na 1ª fase e criar um de retorno na última | teste de workflow com `FakeClient` |

### Transversais (as quatro fases)

| # | Critério |
|---|---|
| T1 | Zero dependência de runtime no núcleo — `package.json` sem `dependencies`; MCP à mão (D1) |
| T2 | `strict`, sem `any`; `bun run check` verde |
| T3 | Nenhuma asserção dos ~207 testes existentes muda |

---

## 7. Segurança e limites

### 7.1 O shim reproxia a assinatura — risco de ToS

Apontar `ANTHROPIC_BASE_URL` para um shim que fronta uma **assinatura** Claude
(Pro/Max) e a re-serve como API é zona cinzenta do ToS: o plano é para uso
interativo pelos apps oficiais, não para reproxy arbitrário. Pode acionar proteção
de conta.

**Mitigação estrutural que a pilha já tem:** o caminho de **delegação não passa
pelo shim**. O `hx` fala direto com o CLIProxy em formato OpenAI, como `hx run` já
faz hoje. Só a sessão principal do Claude Code atravessa o shim. Quem quiser evitar
o risco por completo usa o Claude Code com login normal e mantém só a delegação MCP
— a pilha funciona sem o shim, com menos alcance de modelo.

### 7.2 O que a delegação herda

O servidor MCP dá ao Claude Code a capacidade de rodar workflows que escrevem
arquivos e rodam comandos. As guardas **não** são novas — são as do `hx`:
`[tools].allow_commands`, os hooks (`BEFORE_TOOL_CALL` pode vetar por nome),
`[validation].gates`, e o `Sandbox`/`operations`. O que esta spec acrescenta é o
teto **de sessão** (D3), que é a única guarda que faltava para uso autônomo.

### 7.3 Modelos de falha da pilha

| Componente cai | Efeito |
|---|---|
| shim | Claude Code não fala com modelo nenhum. Delegação MCP continua funcionando. |
| CLIProxy | shim e `hx` falham; workflows terminam `halted_llm_error` com `report.json` |
| `ai-usagebar` | painel de cota degrada para "indisponível" (F16). Nada mais afetado. |
| servidor MCP | as tools somem do Claude Code; ele segue sozinho |
| `ai-jail` | nada roda — é o wrapper externo. Falha visível no lançamento, não silenciosa. |
| `ai-memory` | assinante falha e é engolido (F24); tools de memória devolvem erro como qualquer tool. Runs continuam. Perde-se contexto entre agentes, não o trabalho. |

### 7.4 O que a memória pode vazar (D11)

A superfície de risco da fase 6d **não** é o `ai-memory` — é o que o `hx` decide
mandar para ele. `events.jsonl` carrega `tool_call.args`/`result`: se uma tool leu
`.env` ou um arquivo de credencial, o conteúdo truncado está no evento.

Três barreiras, nesta ordem:

1. **Allowlist de `kind`** no `MemoryExporter` — a maioria dos eventos nunca sai.
2. **`capture_tool_io = false` por padrão** — de `tool_call` sai só nome + ok/falha.
   Ligar é decisão consciente, por repositório.
3. **`[capture]` do próprio `ai-memory`** — exclusão por path, segunda rede.

E o `token_env`: o bearer do `ai-memory` é lido do **ambiente**, nunca do
`config.toml` — mesma disciplina que `[llm].api_key_env` já segue (F26). Num
`ai-memory` multi-usuário/compartilhado, `capture_tool_io = true` deve ser tratado
como decisão de time, não de indivíduo.

---

## 8. Riscos

1. **Escopo.** Três fases, cada uma com plano e SDD próprios. Tentar num passo só
   repete o erro que a ADR-0015 evitou. **Mitigação:** 6a é auto-suficiente e útil
   sozinha (organiza o `run()`); 6b só faz sentido depois; 6c é independente e pode
   vir a qualquer momento.
2. **F1 é o critério mais difícil.** Portar `run()` para o motor sem mudar nenhuma
   asserção existente é o mesmo tipo de restrição que D11 (Fase 4) e D-carry
   (Fase 5) — ambas passaram, mas exigiram disciplina de "byte-equivalente quando
   ausente". **Mitigação:** 6a começa pelo teste, não pelo motor.
3. **Drift de protocolo MCP** (D1). **Mitigação:** `protocolVersion` fixo + teste de
   conformidade.
4. **`ai-jail` é Linux/macOS.** O ambiente de desenvolvimento atual é Windows —
   `operations.backend = "jail"` e o wrap de processo não são exercitáveis aqui.
   **Mitigação:** seam injetável (F18) verifica a construção do argv sem o binário;
   o teste de spawn real fica `skipIf(win32)`, como os de SSH/container da Fase 3.
5. **`ai-usagebar` lê credenciais que vivem nos containers.** Se o binário rodar no
   host, reporta só o que existir no host. **Mitigação:** rodar no mesmo container do
   CLIProxy (ou sidecar com o mesmo volume) — é o desenho de §2 e o motivo de a
   fonte-padrão ser arquivo num volume compartilhado (D8).
6. **Um workflow do projeto (`.ai/workflows/*.ts`) roda com privilégio total**, como
   os hooks. Mesmo modelo de confiança da ADR-0008, mesma chave de desligar.
7. **Vazamento por captura de memória** (D11/§7.4). É o risco mais caro da pilha
   porque falha silenciosamente e para fora do processo. **Mitigação:** três
   barreiras em camadas, default conservador, e F22 é um teste que injeta um segredo
   no `args` e afirma que ele não sai.
8. **Acoplamento a três binários externos** (`ai-usagebar`, `ai-jail`, `ai-memory`),
   todos do mesmo autor, todos jovens. **Mitigação:** cada um entra por trás de uma
   interface que o `hx` já tem (`UsageProvider`, `operations.backend`,
   `EventSubscriber`) e cada um é opt-in com degradação definida (§7.3). Nenhum é
   dependência de build. Trocar qualquer um por outro projeto é implementar uma
   interface, não refatorar o harness.
9. **Nome de projeto precisa bater** entre o `[memory].project` do `hx` e o escopo
   que o Claude Code usa no MCP do `ai-memory`. Se divergirem, os dois lados
   escrevem memórias que nunca se encontram — falha silenciosa e confusa.
   **Mitigação:** default derivado de `basename(projectRoot)` nos dois lados (F26) e
   o `doctor` imprime o `project` efetivo (F19).

---

## 9. Primeiro passo

Fase 6a, e só ela:

```bash
git switch -c ts-fase-6a
```

Escrever `docs/superpowers/plans/<data>-fase-6a-workflow-registry.md` a partir das
§4.1/§4.2 e dos critérios F1–F7. A ordem dentro da fase é: **primeiro** provar F1
(os testes de `e2e-fake-llm.test.ts` continuam passando contra um `implement`
portado), **depois** generalizar.

### Ordem das fases, e por quê

| Fase | Depende de | Entrega valor sozinha? |
|---|---|---|
| **6a** workflow registry | — | **sim** — organiza o `run()` e destrava autoria de fluxo, mesmo sem Claude Code |
| **6b** servidor MCP | 6a (não há o que expor sem workflows) | sim — a delegação passa a existir |
| **6c** cota + sandbox | — (independente) | sim — pode vir a qualquer momento |
| **6d** memória + handoff | nenhuma tecnicamente; **paga mais depois de 6b** (o handoff CC↔`hx` é a metade que importa) | parcialmente — sozinha dá memória entre runs do `hx`; o ganho grande é com 6b |

6a é o gargalo real. 6c é o único que pode ser feito em paralelo sem conflito de
arquivo. 6d antes de 6b entrega só metade do valor — vale esperar, a menos que
memória entre runs do próprio `hx` já esteja fazendo falta.
