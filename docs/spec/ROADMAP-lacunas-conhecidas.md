# Lacunas conhecidas — roadmap de curto e longo prazo

> Registro vivo, não um ADR. Atualizado conforme lacunas são fechadas (mover para
> "fechadas") ou novas são identificadas. Origem: comparação com Pi (pi.dev) e com
> o curso "Building a Coding Agent From Scratch" (decodingai.com, Paul Iusztin).

> **Em espera (2026-09-02):** a fila de specs 0004–0007 (higiene de contexto, MCP,
> plugins, memória de longo prazo) fica pausada até a reescrita em TypeScript
> (ADR-0015 / SPEC-0005..0009) alcançar paridade com o `reference/` Python.
> Retomar como Fases 6+.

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

## Fora de escopo, sem gatilho definido

- Presentation layer própria (web/mobile) — CLI continua suficiente enquanto o uso for individual.
- Modal ou outro sandbox-as-a-service pago — SSH para um VPS free-tier já cobre "execução remota barata" (SPEC-0001 §11).
