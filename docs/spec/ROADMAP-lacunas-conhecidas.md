# Lacunas conhecidas — roadmap de curto e longo prazo

> Registro vivo, não um ADR. Atualizado conforme lacunas são fechadas (mover para
> "fechadas") ou novas são identificadas. Origem: comparação com Pi (pi.dev), com
> o curso "Building a Coding Agent From Scratch" (decodingai.com, Paul Iusztin), e
> (2026-09-04) com benchmarks de CLIs open source de orquestração multi-provedor
> (claude-code-router, Conductor/Microsoft, CLI Agent Orchestrator/AWS, goose).

> **Em espera:** a fila de specs 0004–0007 (higiene de contexto, MCP, plugins,
> memória de longo prazo) fica pausada até a reescrita em TypeScript (ADR-0015 /
> SPEC-0005..0009) alcançar paridade com o `reference/` Python. Retomar como
> Fases 6+.
>
> **Estado da reescrita (2026-09-05):** Fases 1–5 (SPEC-0005..0009) implementadas
> e mergeadas no `main`. `reference/` pode ser removido (o `v0-python` tag
> preserva o Python). A fila "Fases 6+" (higiene de contexto de custo, MCP/
> delegação, plugins, memória) está liberada. Débitos técnicos: `docs/debts/`.

## Fechadas

| Lacuna | Como foi fechada | Onde |
|---|---|---|
| Sem compactação de contexto | Gatilho determinístico + resumo por LLM em fronteira de turno | ADR-0007 |
| Sem hooks interceptivos | `HookRegistry` (filtro + portão), `.ai/hooks/*.py` | ADR-0008 |
| Ferramentas hardcoded para filesystem local | `Operations` (local/SSH/container) | ADR-0009 |
| Sem observabilidade externa de custo/uso | Exportador Langfuse opcional, plugin do `EventLog` | ADR-0011 |
| Sem steering (humano não intervém numa execução rodando) | Ctrl+C limpo + fila de steering na TUI | ADR-0012 |

## Abertas — curto prazo (próximo gatilho razoável)

| Lacuna | Fonte | Gatilho para atacar |
|---|---|---|
| **Execução durável / retomada após crash** — `state.json` é escrito mas nunca lido para resumir uma execução interrompida | Lição 6 do curso Decode ("Remote Headless Mode & Durability"); Pi tem histórico em árvore navegável | Quando uma execução longa (agêntica, várias horas) cair por instabilidade de rede/energia pela primeira vez |

## Abertas — longo prazo (mudança de escopo real)

| Lacuna | Fonte | Por que é longo prazo |
|---|---|---|
| **Suite de regressão do próprio harness** — nada mede se uma mudança no prompt/loop/skill piorou o agente num conjunto fixo de tarefas | Lição 7 do curso Decode ("AI Evals Foundations: Benchmarks, Regression and Online") | Exige um conjunto de tarefas de referência + infraestrutura de execução repetida — desenho próprio, não é encaixe rápido |
| **Replay de sessões para avaliação** | Lição 8 do curso Decode | Depende da execução durável acima existir primeiro |
| **Memória servida via MCP** (qualquer agente externo consulta a memória do projeto) | "Your Second Brain Is a Graveyard" (decodingai.com) | Depende do Postgres/pgvector da SPEC-0001 original existir primeiro; MCP explicitamente fora de escopo até então |
| **LSP como ferramenta** (entendimento semântico de código, além de grep) | Lições 4/5 do curso Decode | Muda a natureza da exploração de código — vale mais peso de pesquisa antes de desenhar |
| **Isolamento mais forte que container** (gVisor/microVM) para o backend `operations` | ADR-0009, artigo "Run Coding Agents Safely" | Só se `container` (docker exec) se mostrar insuficiente contra uso adversarial real |

## Deliberadas na sessão de 2026-09-04/05 — desenho existe, sem gatilho de implementação

Direção nova: fazer o `hx` e o Claude Code coexistirem (Claude Code é compilado, a
TUI dele não é plugável — ver design doc §5.2). Nada disso está aprovado para
construir; os documentos capturam o raciocínio para retomar sem re-derivar.

| Item | Onde está documentado | Depende de / bloqueio |
|---|---|---|
| **Orquestração Claude Code (real) + `hx` executor multi-provedor** — `manager` com `runtime: claude_agent` delega subtarefas ao `hx` via bash (A1, funciona hoje) ou MCP server (A2, ergonomia melhor). `delegate_subtask(task, profile, mode)` com `mode` ∈ `deterministic`/`agentic`/(futuro)`gates-only`. | `docs/superpowers/specs/2026-09-04-orquestracao-claude-code-hx-design.md` | É o item "MCP" da fila em espera (uso diferente do "memória via MCP"). Pré-requisito operacional: religar tetos rígidos em `[budget_agentic]` (débito #6) — hoje Claude Code não vê nem limita o custo da subtarefa delegada. |
| **TUI do `hx` como ferramenta de observabilidade** — `ControlCenter` puxando sessões/modelos/budget de uma fonte central (Langfuse), com polling real. Único jeito de ter visibilidade das duas coisas ao mesmo tempo (dois terminais lado a lado). | mesmo doc, §5.1 e §5.2.1; `docs/debts/technical/2026-09-04-control-center-e-observabilidade.md` | Precisa do lado de LEITURA do Langfuse (`LangfuseMetricsProvider` hoje é stub) e do desenho de trace por sessão interativa (débito #5). O exportador já foi corrigido para capturar o modo agêntico (débito fechado). |
| **Control Center (código WIP)** — dashboard de sessões, métricas com sparklines, `/model` ao vivo, tela cheia, mouse. Substitui `App` como alvo do `mountApp`. | branch `wip/control-center` (`79de8dd`); débitos #1–#3 | Não revisado, não integrado, 1 teste falhando (débito #1). Decisão pendente: revisar+integrar / formalizar como spec / descartar. |
| **Cenário (c): TUI do `hx` potencializada por `claude -p` ao vivo** | design doc §5.1(c), §7; débitos #3, #4 | Exige dar a `ClaudeAgentRunner` o contrato de streaming/`cancel`/`steering` que só o `AgentLoop` tem. Fora do escopo do design atual. |

## Fora de escopo, sem gatilho definido

- Presentation layer própria (web/mobile) — CLI continua suficiente enquanto o uso for individual.
- Modal ou outro sandbox-as-a-service pago — SSH para um VPS free-tier já cobre "execução remota barata" (SPEC-0001 §11).
