# Orquestração: Claude Code como orquestrador, `hx` como executor multi-provedor

- **Status:** brainstorming — deliberado, NÃO aprovado para implementação, sem spec formal.
- **Data:** 2026-09-04
- **Origem:** conversa de brainstorming em sessão; pesquisa de precedentes open source registrada aqui.
- **Próximo passo, se aprovado:** spike de validação (config + hook, sem código novo) → se funcionar, spec formal (`SPEC-0010` ou como a fila "Fases 6+" numerar) → `writing-plans` → SDD.

Este documento existe para não perder o raciocínio da deliberação — captura o que foi
pesquisado e decidido em conversa, para retomar depois sem re-derivar tudo. Não é uma
ADR (nada foi aceito/construído ainda) nem uma SPEC (não tem plano de implementação).

---

## 1. O problema

O `hx` reescreveu, em TypeScript, boa parte do que o Claude Code já tem pronto:
orquestração multi-agente (`spawn_team`, `delegate`), skills, hooks, budget, gates.
Mas a qualidade de raciocínio agêntico do Claude Code — a parte mais difícil de
igualar — não é copiável, porque o Claude Code não é open source. A pergunta que
motivou esta deliberação: **dá pra usar o Claude Code de verdade como cérebro do
orquestrador, e ainda assim delegar subtarefas para os modelos que o `hx` já sabe
acessar via CLIProxy (outros provedores, mais baratos, ou só diferentes)?**

## 2. Precedentes pesquisados

Não é ideia nova — três arquiteturas diferentes resolvem isso hoje, cada uma numa
camada diferente da pilha:

### 2.1 [claude-code-router](https://github.com/musistudio/claude-code-router) (musistudio, open source)

Proxy transparente na frente do Claude Code. Traduz Anthropic Messages API ↔ o
formato nativo de cada provedor (OpenRouter, DeepSeek, Ollama, Gemini, qualquer
OpenAI-compatible). Quando o Claude Code spawna um subagent nativo (`Task` tool), o
prompt pode levar uma tag `<CCR-SUBAGENT-MODEL>provider,model</CCR-SUBAGENT-MODEL>`
que o proxy intercepta e redireciona SÓ aquela chamada — o Claude Code nem sabe que
foi redirecionado. Roteamento também por cenário (`default`/`background`/`think`/
`longContext`/`webSearch`).

**Camada:** proxy HTTP, entre o Claude Code e a rede. Zero mudança no Claude Code.

### 2.2 [Conductor](https://opensource.microsoft.com/blog/2026/05/14/conductor-deterministic-orchestration-for-multi-agent-ai-workflows/) (Microsoft, MIT)

Workflow inteiro declarado em YAML — agentes, prompts, modelos, entradas/saídas,
roteamento. **O roteamento é determinístico** (Jinja2 + `first-matching-condition`),
não é o LLM que decide o próximo passo — elimina custo/latência/imprevisibilidade de
deixar um agente escolher o fluxo. Cada agente tem seu próprio provedor/modelo
(`claude-haiku-4.5` pra classificar, `gpt-5.2` pra pesquisar, `claude-opus-4.6-1m`
pra raciocínio complexo), sem estado de conversa compartilhado entre eles.

**Camada:** motor de workflow, substitui o "cérebro decide o fluxo" por config.
**Isto já é, filosoficamente, a Fase 1 do `hx`** (`Orchestrator.run()` — máquina de
estados IMPLEMENT→VALIDATE→REVIEW, `[models]` por fase) — só que num framework
genérico em vez de hard-coded em TS.

### 2.3 [CLI Agent Orchestrator / CAO](https://github.com/awslabs/cli-agent-orchestrator) (AWS Labs, open source)

Padrão supervisor-worker onde **cada worker é um processo de CLI inteiro e
separado** (Claude Code, Kiro, Codex CLI), isolado em sessões `tmux`, cada um com
sua própria autenticação nativa. O supervisor coordena via MCP + HTTP API — não via
injeção de proxy, via chamada de processo real.

**Camada:** orquestração de processos. É a mais próxima do que o `hx` já tem
(`ClaudeAgentRunner` já spawna `claude -p` como subprocesso) — só que na direção
inversa: aqui o supervisor É o Claude Code, e o worker seria o `hx`.

*(Também mapeados, mais leves: [goose](https://goose-docs.ai) (Block) — model-agnostic
de fábrica, delega subtarefa pra outro agente/instância via MCP nativo; e
[outsourcerer](https://github.com/topics/llm-orchestration) — preserva
skills/plugins/MCP do orquestrador, troca só o motor de execução por tarefa.)*

## 3. Arquitetura escolhida (recomendação, ainda não aprovada)

**Abordagem A — estilo CAO, com C (Conductor) como fundação que o `hx` já tem.**

```
┌─────────────────────────┐        ┌──────────────────────────────────┐
│   Claude Code (real)     │        │              hx                    │
│   runtime: claude_agent  │        │                                    │
│                          │  bash  │  Orchestrator.runAgentic(subtask)  │
│   manager decide QUANDO  │───────▶│  ou .run(subtask)                  │
│   delegar                │  ou    │                                    │
│                          │  MCP   │  roda DETERMINÍSTICO por dentro:   │
│   (assinatura Claude,    │        │  budget, gates, hooks, [models]    │
│    cota, não $)          │◀───────│  aponta pro provedor que quiser     │
│                          │ report │  via CLIProxy                      │
└─────────────────────────┘  .json  └──────────────────────────────────┘
```

O `manager` (perfil de topo, hoje `runtime: "model"` no modo agêntico) passa a rodar
com `runtime: "claude_agent"` — o `hx` já suporta isso (`ClaudeAgentRunner`,
`src/kernel/runners.ts`), spawna `claude -p` de verdade, sob a COTA da assinatura,
não sob `$`. O Claude Code real, com seu próprio raciocínio, decide QUANDO delegar.
O QUE delegar continua rodando dentro do `hx`, determinístico (Conductor-style):
budget, gates, hooks, `[models]` por perfil — nada disso muda.

### 3.1 Duas variantes técnicas pra "como delegar"

**A1 — bash direto (funciona hoje, zero código novo).** O `manager` roda
`hx run --agentic "<subtarefa>" --root .` como comando de shell, lê o `report.json`
de volta. Precisa só de um hook liberando esse padrão de comando
(`[tools].allow_commands` já existe em `config.toml`, mas isso é o allow-list
INTERNO do `hx` para tools que O PRÓPRIO `hx` executa — o Claude Code tem seu
próprio sistema de permissão de bash, configurado separadamente, fora do `hx`).
Serve pra validar a hipótese: o `manager` real delega, `hx` executa, sem escrever
nada.

**A2 — MCP server envolvendo o `Orchestrator` (trabalho real, ergonomia melhor).**
Um `delegate_subtask(task, profile, mode)` como tool MCP de verdade, não bash cru. O
Claude Code vê um schema estruturado em vez de um comando de shell; devolve
`{outcome, spend, runDir}` estruturado em vez de parsear stdout; dá pra transmitir
o `EventLog` da subtarefa como progress notification, então o orquestrador vê tool
calls/gates da subtarefa acontecendo, não só o resultado final. Reaproveita
`Orchestrator.runAgentic()`/`run()` como estão — não reescreve nada do que já
existe, só expõe.

### 3.2 O grau de determinismo da subtarefa não é fixo — é o 3º parâmetro da delegação

Uma dúvida natural: se o `manager` de alto nível é um LLM decidindo o fluxo, isso
significa que TUDO por baixo também é LLM decidindo? Não — o `hx` já tem os dois
extremos prontos, e "delegar" não escolhe só *quem* faz o trabalho, escolhe também
*quanto de discricionariedade* aquele pedaço de trabalho recebe:

| `mode` da delegação | O que roda no `hx` | Quem decide o fluxo | Quando usar |
|---|---|---|---|
| `"deterministic"` | `Orchestrator.run(task)` (Fase 1) — máquina de estados fixa `IMPLEMENT→VALIDATE→(CORRECT↺)→REVIEW→REPORT` | Ninguém — o código decide sempre; o LLM só preenche o CONTEÚDO de cada fase | Subtarefa com estrutura conhecida: "implementa X seguindo o padrão Y e valida", "aplica esse refactor em todos os arquivos que casam" |
| `"agentic"` | `Orchestrator.runAgentic(task)` (ADR-0006) — o `manager` interno decide pesquisar/delegar/`spawn_team`/parar | O LLM decide o fluxo, mas o `commit` tool só libera se os gates já passaram — essa garantia NUNCA é discricionária | Subtarefa que exige investigação: "descobre por que Y está falhando e conserta" |

E mesmo dentro de cada um desses dois, o determinismo nunca é só "que modelo pra que
tarefa" (`[models]` é um botão de config, não julgamento) — inclui sempre: rodar os
gates depois de qualquer mutação (`runGates()`, incondicional), bloquear uma tool
call específica (`HookRegistry.checkToolCall`), parar por orçamento estourado
(`Spend.check()`), escalonar de modelo depois de N correções (`CORRECT_CHECK`), e
liberar ou não um `commit`. Nenhuma dessas fica a critério do LLM em nenhum dos dois
modos — a diferença entre `deterministic` e `agentic` é só quem escolhe a PRÓXIMA
AÇÃO, não se as garantias estruturais valem.

**O que ainda não existe:** um terceiro modo, sem loop de agente nenhum — "roda esses
N comandos e reporta pass/fail", puro pipeline de gates, zero chamada de LLM. Hoje
isso só existe embutido dentro da etapa `VALIDATE` de `run()`/`runAgentic()`, não como
entrada isolada que o Claude Code pudesse chamar sozinha. Seria simples de adicionar
(`delegate_subtask(..., mode: "gates-only")` → só `runGates()` + relatório) se o caso
de uso aparecer.

## 4. Fluxo de utilização, ponta a ponta

Exemplo concreto — pedido do usuário: *"implementa X e valida com os testes"*, com
`X` grande o bastante pra valer delegar uma parte pra um modelo mais barato.

```mermaid
sequenceDiagram
    participant Você
    participant CC as Claude Code (manager, runtime claude_agent)
    participant hx as hx (Orchestrator)
    participant Proxy as CLIProxy
    participant M as modelo escolhido pelo hx

    Você->>CC: "implementa X e valida com os testes"
    CC->>CC: raciocina — parte é exploratória (precisa investigar),
    Note over CC: decide delegar essa parte em modo "agentic"
    CC->>hx: delegate_subtask("mapear todos os call sites de Y", mode="agentic")
    hx->>hx: Orchestrator.runAgentic() — budget/gates/hooks próprios do hx
    hx->>Proxy: chamadas LLM do sub-run (LLMClient, formato OpenAI)
    Proxy->>M: roteia pro modelo que [models] configura para "explorer"
    M-->>Proxy: resposta
    Proxy-->>hx: resposta
    hx-->>CC: {outcome:"completed", spend:{...}, runDir:"..."}
    CC->>CC: incorpora o resultado, continua o raciocínio
    CC->>Você: "encontrei 12 call sites, implementando X agora..."
    CC->>Você: (edita arquivos com as próprias tools do Claude Code)
```

(Se a subtarefa tivesse estrutura conhecida em vez de exigir investigação — "aplica
esse patch nos 8 arquivos que casam com esse padrão" — o `CC` chamaria
`delegate_subtask(..., mode="deterministic")` e o `hx` rodaria `Orchestrator.run()`
em vez de `runAgentic()`: mesma tabela de responsabilidades, zero LLM decidindo o
próximo passo dentro da subtarefa.)

Pontos-chave desse fluxo:

- **Você fala com o Claude Code**, não com o `hx` diretamente — a TUI que interessa
  pro dia a dia é a do Claude Code, não a do `hx` (o `hx` continua tendo a sua
  própria TUI — SPEC-0008 — para quando você quer rodar `hx` sozinho, sem Claude
  Code por cima).
- **A subtarefa delegada não sabe que foi delegada por outro harness** — do ponto
  de vista de dentro do `hx`, é um `runAgentic()` normal, com seu `runId`,
  `events.jsonl`, `report.json` de sempre.
- **Dois orçamentos, duas moedas.** O Claude Code (orquestrador) gasta COTA da
  assinatura. O `hx` (executor) gasta `$` conforme `[budget_agentic]` — orçamentos
  independentes, cada um no seu domínio (é a mesma separação que já existe entre
  `runtime: "model"` e `runtime: "claude_agent"` dentro do próprio `hx` hoje).
- **Gates e hooks do `hx` continuam valendo na subtarefa.** Mesmo delegada de fora,
  a subtarefa roda dentro do `AgentLoop`/`Orchestrator` do `hx` — `HookRegistry`
  intercepta tool calls, `runGates` valida antes de reportar sucesso.

## 5. Quem é dono de quê

| Responsabilidade | Fica com |
|---|---|
| Raciocínio de alto nível, decidir quando/o que delegar | Claude Code (manager real) |
| Edição de arquivo no fluxo principal, tools nativas do Claude Code | Claude Code |
| Execução determinística de subtarefas (budget, gates, hooks) | `hx` |
| Escolha de modelo/provedor por subtarefa | `hx` (`[models]`, `config.toml`) |
| Sessão interativa multi-turno com steering, TUI própria | `hx` (SPEC-0008) OU Claude Code, dependendo de qual harness você abriu primeiro |
| Observabilidade (Langfuse, `EventLog`) | `hx`, por subtarefa; o orquestrador só vê o resumo que volta |

## 5.1 E a TUI do `hx` nisso tudo?

A tabela do §5 diz "TUI própria OU Claude Code, dependendo de qual harness você
abriu primeiro" — vale desdobrar, porque são três cenários DIFERENTES, e só um
deles funciona hoje sem trabalho novo:

**(a) Você abre o Claude Code, ele delega pro `hx` por baixo.** É o fluxo do §4. A
UI que você usa é a do Claude Code (a dele, não a do `hx`). A TUI do `hx`
(SPEC-0008/`ControlCenter`) **não entra nesse caminho** — a subtarefa roda headless,
sem interface nenhuma, só grava `events.jsonl`/`report.json` em `.ai/runs/`.
Funciona hoje (variante A1) ou com trabalho pontual (A2).

**(b) Você abre a TUI do `hx`, e ela mostra sessões que o Claude Code delegou.**
Isso **já funciona parcialmente, de graça, como efeito colateral** — não foi
desenhado pra isso, mas o `ControlCenter` (`LocalSessionProvider.list()`) varre
QUALQUER diretório em `.ai/runs/` com um `events.jsonl` e um evento raiz
reconhecido (`run_start`/`agentic_run_start`/`interactive_session_start`). Uma
subtarefa que o Claude Code delegou via `hx run --agentic` escreve exatamente
nesse formato — então ela aparece na lista de sessões do `ControlCenter` na
próxima vez que você abrir/atualizar. **Limitação real:** não é ao vivo — o
`refresh()` roda uma vez no mount (`useEffect(() => void refresh(), [refresh])`,
sem `setInterval`), então uma subtarefa delegada enquanto o `ControlCenter` já
está aberto não aparece sozinha; precisa reabrir a tela ou (se existir) uma tecla
de atualizar na tela de sessões — hoje só a tela de métricas tem `r` bindado.

**(c) Você abre a TUI do `hx`, digita uma tarefa, e por baixo quem raciocina é o
Claude Code de verdade.** Isto é o INVERSO do §3 — a sessão AO VIVO
(`Orchestrator.openSession()`) seria potencializada por `ClaudeAgentRunner` em vez
do `AgentLoop` cru. **Isto NÃO funciona hoje**, e não é trivial: `openSession()`
constrói um `AgentLoop` incondicionalmente (não olha `manager.runtime` como
`runnerFor()` olha para o caminho headless), e mesmo se olhasse,
`ClaudeAgentRunner` não implementa o contrato que a sessão interativa exige —
streaming de chunk, `cancel` no meio da execução, dreno de `steering` — hoje ele só
sabe rodar `claude -p` do início ao fim, bloqueante, uma vez. Dá pra construir
(seria o inverso do que a Fase 4 fez pro `AgentLoop`), mas é trabalho novo, não
reaproveita nada pronto — diferente de (a) e (b), que ou já funcionam ou usam só o
que existe.

**Resumindo a resposta direta: não, a arquitetura do §3 não usa a SUA TUI do `hx`
como front-end — ela usa a do Claude Code, e o `hx` fica invisível por trás,
aparecendo só como histórico em (b).** Se o objetivo é o oposto — abrir a TUI do
`hx` e ter Claude Code de verdade raciocinando ali dentro — isso é o cenário (c),
uma peça de trabalho separada, não incluída nesta recomendação.

## 5.2 Claude Code é compilado — a TUI dele não é plugável

Confirmado: o binário do Claude Code é fechado/compilado, sem API de plugin para
telas/painéis. Os pontos de extensão reais — MCP servers (tools), subagents em
markdown (`.claude/agents/*.md`), hooks de ciclo de vida, skills, slash commands, e
uma `statusLine` customizável (uma linha de texto só) — mudam o que ele FAZ ou
mostra na própria interface dele, nenhum permite embutir um painel/dashboard
estranho dentro da sessão dele. **Isso não é uma limitação a contornar com mais
engenharia — é fronteira estrutural.**

Consequência direta: o cenário (a) do §5.1 (Claude Code na frente, `hx` invisível
atrás) não é preferência de design, é a única opção enquanto o Claude Code for
fechado. Pra ter visibilidade das duas coisas ao mesmo tempo, o caminho realista é
**dois terminais lado a lado** (`tmux`/painel dividido) — Claude Code numa janela,
`ControlCenter` do `hx` noutra — não uma interface fundida.

### 5.2.1 O que isso implica pra observabilidade

A `ControlCenter` (TUI do `hx`, código ainda não commitado) já foi desenhada com um
ponto de extensão pra isso — `MetricsProvider`/`SessionProvider` em
`src/tui/providers.ts`, com um `LangfuseMetricsProvider` hoje placeholder (lança
erro "não configurado"). Usar o Langfuse como fonte central resolve dois problemas
de uma vez: (1) visibilidade de sessões rodadas por processos/máquinas diferentes
(uma subtarefa que o Claude Code delegou aparece lá igual a qualquer outro run),
(2) atualização por polling de verdade, em vez do `refresh()` de disparo único que a
`ControlCenter` tem hoje.

**Mas há um bug bloqueante primeiro:** `LangfuseExporter.subscriber`
(`src/observability/langfuse.ts`) só reage a `kind === "run_start"`/`"run_end"` —
os nomes de evento do caminho `Orchestrator.run()`. O modo agêntico emite
`agentic_run_start`/`agentic_run_end` (nomes diferentes, mesmos campos:
`task`/`outcome`/`spend`) — o `if` nunca casa, o `Map` de traces nunca abre entrada
pro `runId`, e todo `llm_call` subsequente é descartado silenciosamente
(`if (!trace) return;`). A sessão interativa (`openSession()`) nem tenta — só emite
`session_open`, sem evento de fechamento equivalente. **Resultado: hoje, os dois
caminhos que mais interessam pra esse painel (delegação agêntica, sessão
interativa) são invisíveis pro Langfuse.** Corrigir isso é bounded (mesmo arquivo,
mesmo teste, sem API nova) para `run_start`/`agentic_run_start` — a sessão
interativa exige desenho próprio (cada `send()` como trace, ou uma trace pai
atualizada por `SendResult`), fica para quando o `LangfuseMetricsProvider` for
implementado de verdade.

## 6. Por que esta é a recomendação (não a B — proxy-nível estilo CCR)

- Reaproveita 5 fases de trabalho já feito no `hx` (`ClaudeAgentRunner`,
  `Orchestrator`, budget, hooks, gates) — a variante B (CCR-style, proxy
  Anthropic-compatible na frente do CLIProxy) tira o `hx` do caminho inteiramente
  para uso interativo, esvaziando parte do que foi construído.
- Não depende de dar ao CLIProxy uma rota Anthropic-compatível (pré-requisito de B,
  que não existe hoje — CLIProxy fala OpenAI-shape, não Anthropic Messages API).
- Testável hoje sem escrever nada (variante A1) antes de formalizar A2.

## 7. Riscos e perguntas em aberto

- **Furar a fila do roadmap.** `ROADMAP-lacunas-conhecidas.md` pausou especificamente
  "MCP" até a reescrita TS fechar paridade (Fase 5 / SPEC-0009, ainda não
  implementada). A2 (MCP server) é, tecnicamente, esse item — construir antes da
  Fase 5 fechar não é proibido, mas é decisão consciente de furar a ordem definida.
- **Contexto sem teto em runs delegados.** Sem a Fase 5 (compactação), subtarefas
  delegadas longas herdam o mesmo risco de estourar contexto que qualquer sessão
  viva do `hx` tem hoje (SPEC-0008 §4, risco #4).
- **Fidelidade de tool-use não é o problema aqui** (ao contrário da variante B) —
  quem faz tool-calling em cada lado é o harness nativo de cada um (Claude Code do
  seu lado, `hx`/`AgentLoop` do lado delegado), não um modelo genérico atrás de um
  proxy traduzido. Isso reduz o risco de JSON malformado que a variante B carrega.
- **Permissão de bash do Claude Code para A1.** A1 depende de o Claude Code ter
  permissão pra rodar `hx run --agentic ...` como comando — configuração externa ao
  `hx`, não coberta por `[tools].allow_commands` (que é o allow-list interno do
  `hx` para as próprias tools, não para o que o Claude Code roda).
- **Ainda não decidido:** se A2 vale a pena construir antes de validar A1 na
  prática, e se o `manager` do modo agêntico muda de perfil default ou fica como
  opção configurável por `config.toml`.
- **Cenário (c) do §5.1 (TUI do `hx` potencializada por `claude -p` ao vivo)** é uma
  peça de trabalho separada desta recomendação — exigiria dar a `ClaudeAgentRunner`
  o mesmo contrato de streaming/cancel/steering que a Fase 4 deu ao `AgentLoop`. Não
  descartado, só fora do escopo desta deliberação.
