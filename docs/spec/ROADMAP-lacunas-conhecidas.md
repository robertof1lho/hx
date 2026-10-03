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
| Memória servida via MCP | Fase 6d: exportador opt-in para `ai-memory` e tools de busca/handoff, com allowlist de eventos e I/O de tools desabilitado por padrão | SPEC-0010 §4.4, F20–F27 |
| Execução durável / retomada após crash (`state.json` escrito e nunca lido) | `hx resume <runId>` retoma na fronteira de fase; estado gravado no início do workflow; SIGINT/SIGTERM headless encerram `halted_user` com report e selo; resume confere raiz e HEAD. Validado com proxy real (run morto e retomado) | SPEC-0013 Q24, §12.1 (R3, R8, S4), §8.1 |

## Abertas — curto prazo (próximo gatilho razoável)

| Lacuna | Fonte | Gatilho para atacar |
|---|---|---|
| (nenhuma no momento) | — | — |

## Abertas — longo prazo (mudança de escopo real)

| Lacuna | Fonte | Por que é longo prazo |
|---|---|---|
| **Suite de regressão do próprio harness** — nada mede se uma mudança no prompt/loop/skill piorou o agente num conjunto fixo de tarefas | Lição 7 do curso Decode ("AI Evals Foundations: Benchmarks, Regression and Online") | Exige um conjunto de tarefas de referência + infraestrutura de execução repetida — desenho próprio, não é encaixe rápido |
| **Replay de sessões para avaliação** | Lição 8 do curso Decode | Depende da execução durável acima existir primeiro |
| **LSP como ferramenta TypeScript somente leitura** — `hover`, definição, referências e símbolos, além de grep | Lições 4/5 do curso Decode | Requer cliente JSON-RPC/stdio, processo estruturado (`argv`, não shell), opt-in por projeto e preservação de sandbox; primeira entrega exclui rename, code actions e `workspace/executeCommand` |
| **Isolamento mais forte que container** (gVisor/microVM) para o backend `operations` | ADR-0009, artigo "Run Coding Agents Safely" | Só se `container` (docker exec) se mostrar insuficiente contra uso adversarial real |

## Fase 9 — SPEC-0013

Proposta em 2026-10-03: **`docs/spec/SPEC-0013-veracidade-medicao-e-robustez.md`**.
Consolida o júri de harnesses (H01–H30) e a revisão cética (18 melhorias) em 39 itens
(Q01–Q39), verificados no código @ `3389b02`. Absorve duas lacunas desta página: a
**suíte de regressão** (Q11, sobe para curto prazo) e a **execução durável** (Q24, gatilho
já disparado: runs perdidos por timeout/503 do proxy). Custo = equivalente de API
(emenda planejada ao ADR-0011).

| Onda | Entrega | Depende de | Estado |
|---|---|---|---|
| **1** | P0 de verdade/segurança/custo/falhas: desfecho honesto, revisão não aprova por omissão, exploração por efeito, allowlist por token, kill de grupo, custo, retry 5xx, `failureClass`, redação (Q01–Q09) | — | ✅ mesclada |
| **2** | Medir: `hx eval` com as 5 salas e baseline k=3, cache, record/replay, `hx stats`, eager skills (Q10–Q15) | onda 1 | ✅ mesclada |
| **3** | Robustez do loop medida contra o baseline (Q16–Q23) | onda 2 | ✅ mesclada; medição final pendente |
| **4** | Retomada por fase, snapshot e P2 condicionados a dado (Q24–Q33) | onda 3 | ✅ mesclada (Q31: jail padrão); Q26 cascata/Q29/Q33 sem dado |
| **5** | Backlog P3 (Q34–Q39) | — | ✅ mesclada; Q36 com gatilho |
| **6** | wiki × ai-memory × compactação × jail (Q40–Q47) | — | ✅ mesclada; Q41/Q46 com gatilho |
| auditoria | correções R1–R7 dos achados nas ondas 1–5 | ondas 1–5 | ✅ 2026-10-03 (`7896c4d`) |

Estado detalhado, auditoria e riscos residuais: SPEC-0013 §12. Release estável `v0.1.0`:
passo a passo do operador em [Publicar uma release estável](../concepts/publicar-uma-release-estavel.md).

## Fase 8a — contrato de design web declarativo

A próxima proposta de produto é a **`docs/spec/SPEC-0012-contrato-de-design-web.md`**,
ancorada em **`docs/adr/ADR-0017-contrato-de-design-web-declarativo.md`**. Ela adiciona
`<projeto>/.ai/design.md` opcional: um contrato de intenção visual descoberto progressivamente e
injetado apenas em tarefas/reviews marcados como UI. A Fase 8a não gera CSS, não impõe
framework e não substitui capabilities.

**8a.1–8a.3 implementadas em 2026-10-01** (`src/design/contract.ts`; critérios F38–F44
cobertos em `test/design/`, `test/orchestrator/design.test.ts` e `test/cli.test.ts`).
8a.4 (demo, F45–F46) pendente.

| Incremento | Entrega | Depende de | Estado |
|---|---|---|---|
| **8a.1** | parser, diagnóstico e `hx doctor` | ADR-0017 | ✅ 2026-10-01 |
| **8a.2** | catálogo, `--ui` e contexto limitado | 8a.1 | ✅ 2026-10-01 |
| **8a.3** | checklist de review e `report.json` | 8a.2 | ✅ 2026-10-01 |
| **8a.4** | demo React/Vite + Bun/SQLite para estudos de SO | 8a.1–8a.3 | primeiro `hx run --ui` real em 2026-10-01: sala 01 Visão geral alinhada ao contrato (portões ok, contrato aplicado; reviewer de UI inconclusivo por `max_iterations`). Demais salas ainda não revisadas |

## Fase 7 — workers declarativos e delegação segura

**Implementada em 2026-10-01** — **`docs/spec/SPEC-0011-workers-declarativos-e-delegacao-segura.md`**;
critérios F28–F37 auditados e cobertos por teste (`test/workers/`).
Ela introduz perfis vanilla de workers, política auditável por projeto em
`.ai/workers.toml`, grants efêmeros por tarefa e mediação worker → Orchestrator. A
capacidade efetiva sempre é a interseção `vanilla ∩ projeto ∩ grant`; projeto e grant
só restringem.

| Fase | Entrega | Depende de | Estado |
|---|---|---|---|
| **7a** | modelo/configuração de workers e `hx doctor` | ADR-0016 | ✅ 2026-10-01 |
| **7b** | grants, tools efetivas e `ai-jail` por worker | 7a, SPEC-0010 6c | ✅ 2026-10-01 |
| **7c** | mediação tipada, retries e eventos por worker | 7a | ✅ 2026-10-01 |
| **7d** | delegação MCP operacional sempre encapsulada em `ai-jail` | 7b, 7c, SPEC-0010 6b | ✅ 2026-10-01 |

Pendências fora dos critérios F28–F37: `ai-jail` não representa rede só-loopback,
então workers com `network` falham fechado; workers só rodam com `runtime = "model"`.
O rastreio de workers no `state.json` e o resumo `workers` do `report.json` (§7)
foram fechados em 2026-10-01 (`EventLog.subscribe`).

A Fase 7 registra eventos append-only em cada run, mas **não** inclui dashboard,
streaming ao vivo, replay, fila durável ou retomada após crash. Esses itens dependem
de armazenamento/consulta de sessões e seguem como evolução posterior da lacuna de
execução durável.

## Fases 6a–6d — especificadas em SPEC-0010

A deliberação de 2026-09-04/05 virou **`docs/spec/SPEC-0010-pilha-cc-hx-observabilidade.md`**,
um charter de 4 fases (mesmo papel que a ADR-0015 teve para a reescrita). Cada fase
ganha plano + SDD próprios; a ordem e as dependências estão na §9 da spec.

| Fase | Entrega | Depende de |
|---|---|---|
| **6a** | `src/workflows/` — registry + runner genérico de máquina de estados; `run()` portado como workflow `implement`; workflows do projeto em `.ai/workflows/*.ts` | — (gargalo) |
| **6b** | `src/mcp/` — servidor JSON-RPC/stdio à mão (sem SDK, T1); uma tool por workflow; teto de gasto **de sessão** (`[mcp]`) | 6a |
| **6c** | `operations.backend = "jail"` via `ai-jail` | — (paralelizável) |
| **6d** | `src/memory/` — `MemoryExporter` (`EventSubscriber`) + tools `memory_search`/`handoff_create`/`handoff_claim` via `ai-memory` | paga mais depois de 6b |

Projetos externos que a pilha usa, todos MIT e opt-in, nenhum vira dependência de
build: [`ai-jail`](https://github.com/akitaonrails/ai-jail) e
[`ai-memory`](https://github.com/akitaonrails/ai-memory). O monitoramento de
assinaturas é responsabilidade do Omarchy e fica fora do escopo da pilha.

## Deliberadas na sessão de 2026-09-04/05 — contexto de origem da SPEC-0010

Direção: fazer o `hx` e o Claude Code coexistirem (Claude Code é compilado, a
TUI dele não é plugável — ver design doc §5.2). O doc de design abaixo guarda o
raciocínio e os benchmarks; a SPEC-0010 é a forma implementável que saiu dele.

| Item | Onde está documentado | Depende de / bloqueio |
|---|---|---|
| **Orquestração Claude Code (real) + `hx` executor multi-provedor** — `manager` com `runtime: claude_agent` delega subtarefas ao `hx` via bash (A1, funciona hoje) ou MCP server (A2, ergonomia melhor). `delegate_subtask(task, profile, mode)` com `mode` ∈ `deterministic`/`agentic`/(futuro)`gates-only`. | `docs/superpowers/specs/2026-09-04-orquestracao-claude-code-hx-design.md` | É o item "MCP" da fila em espera (uso diferente do "memória via MCP"). Pré-requisito operacional: religar tetos rígidos em `[budget_agentic]` (débito #6) — hoje Claude Code não vê nem limita o custo da subtarefa delegada. |
| **TUI do `hx` como ferramenta de observabilidade** — `ControlCenter` puxando sessões/modelos/budget de uma fonte central (Langfuse), com polling real. Único jeito de ter visibilidade das duas coisas ao mesmo tempo (dois terminais lado a lado). | mesmo doc, §5.1 e §5.2.1; `docs/debts/technical/2026-09-04-control-center-e-observabilidade.md` | Precisa do lado de LEITURA do Langfuse (`LangfuseMetricsProvider` hoje é stub) e do desenho de trace por sessão interativa (débito #5). O exportador já foi corrigido para capturar o modo agêntico (débito fechado). |
| **Control Center (código WIP)** — dashboard de sessões, métricas com sparklines, `/model` ao vivo, tela cheia, mouse. Substitui `App` como alvo do `mountApp`. | branch `wip/control-center` (`79de8dd`); débitos #1–#3 | Não revisado, não integrado, 1 teste falhando (débito #1). Decisão pendente: revisar+integrar / formalizar como spec / descartar. |
| **Cenário (c): TUI do `hx` potencializada por `claude -p` ao vivo** | design doc §5.1(c), §7; débitos #3, #4 | **Decisão (2026-10-03): não será construído.** Fora do escopo, reversível; gatilho para reabrir: pedido de produto. Exigiria dar a `ClaudeAgentRunner` o contrato de streaming/`cancel`/`steering` que só o `AgentLoop` tem. Os débitos #3/#4 (sessão ao vivo com `claude -p`) ficam registrados nesta decisão. |

**Decisão (2026-10-03): workers com `runtime: claude_agent`/`claude_api` — recusados por desenho.** Não há como colocá-los no sandbox efetivo (o `claude -p` traz as próprias ferramentas e executa fora do `Sandbox`/backend de `operations`). Os runners continuam válidos como perfis de agente do orquestrador, agora com o prazo herdado do pai (Q20.3), mas um worker declarativo com esse runtime é rejeitado.

## Fora de escopo, sem gatilho definido

- Presentation layer própria (web/mobile) — CLI continua suficiente enquanto o uso for individual.
- Modal ou outro sandbox-as-a-service pago — SSH para um VPS free-tier já cobre "execução remota barata" (SPEC-0001 §11).
