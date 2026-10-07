---
title: Lacunas e gatilhos
type: concept
status: vigente
updated: 2026-10-06
confidence: medium
summary: Lacunas de arquitetura do hx que já fecharam, as que seguem abertas com o gatilho que as reabre, e as fases (6 a 9) que fecharam cada uma; o antigo ROADMAP de lacunas.
sources: docs/adr/ADR-0007-compactacao-de-contexto.md, docs/adr/ADR-0008-hooks-interceptivos.md, docs/adr/ADR-0009-abstracao-de-operacoes.md, docs/adr/ADR-0011-observabilidade-via-langfuse.md, docs/adr/ADR-0012-modo-interativo-tui.md, docs/adr/ADR-0015-reescrita-typescript.md, docs/spec/SPEC-0010-pilha-cc-hx-observabilidade.md, docs/spec/SPEC-0011-workers-declarativos-e-delegacao-segura.md, docs/spec/SPEC-0012-contrato-de-design-web.md, docs/spec/SPEC-0013-veracidade-medicao-e-robustez.md, docs/research/RESEARCH-0003-arquitetura-decode-vs-hx.md
---

# Lacunas e gatilhos

Registro vivo das lacunas de arquitetura do hx: o que fechou, o que segue aberto e o que
reabriria cada item. Até 2026-10-06 era o roadmap de lacunas conhecidas em `docs/spec/`. Origem
das lacunas: a comparação com Pi (pi.dev), com o curso "Building a Coding Agent From
Scratch" (decodingai.com, Paul Iusztin; ver RESEARCH-0003) e, em 2026-09-04, com CLIs open
source de orquestração multi-provedor (claude-code-router, Conductor/Microsoft, CLI Agent
Orchestrator/AWS, goose).

Esta página não repete as outras duas listas vivas:

- o que falta fazer, em ordem, e os itens condicionados com a medição mais recente (Q36,
  Q41, Q35, Q46, MCP cliente/LSP) estão na [Fila de trabalho](fila-de-trabalho.md);
- o que o hx sabidamente não faz ou só testou em simulação (container sem isolamento forte,
  workers só com `runtime = "model"`, rede no jail) está em
  [Limitações conhecidas](limitacoes-conhecidas.md).

## Fechadas

| Lacuna | Como foi fechada | Onde |
|---|---|---|
| Sem compactação de contexto | Gatilho determinístico + resumo por LLM em fronteira de turno | ADR-0007 |
| Sem hooks interceptivos | `HookRegistry` (filtro + portão), `.ai/hooks/*.ts` | ADR-0008 |
| Ferramentas presas ao filesystem local | `Operations` (local/SSH/container/jail) | ADR-0009 |
| Sem observabilidade externa de custo/uso | Exportador Langfuse opcional, plugin do `EventLog` | ADR-0011 |
| Sem steering (humano não intervém numa execução rodando) | Ctrl+C limpo + fila de steering na TUI | ADR-0012 |
| Memória servida via MCP | Fase 6d: exportador opt-in para `ai-memory` e tools de busca/handoff, com allowlist de eventos e I/O de tools desligado por padrão | SPEC-0010 §4.4, F20–F27 |
| Execução durável / retomada após crash | `hx resume <runId>` retoma na fronteira de fase; SIGINT/SIGTERM headless encerram `halted_user` com report e selo; resume confere raiz e HEAD. Validado com proxy real | SPEC-0013 Q24, §12.1, §8.1 |
| Suíte de regressão do próprio harness (lição 7 do Decode) | `hx eval` com oráculos ocultos, k tentativas, comparador A×B; baselines em `evals/baselines/` | SPEC-0013 Q11, Q59 |

## Abertas — longo prazo

Nenhuma lacuna aberta de curto prazo. As de longo prazo exigem mudança de escopo real:

| Lacuna | Fonte | Gatilho para atacar |
|---|---|---|
| **Replay de sessões para avaliação** | Lição 8 do Decode | A execução durável já existe; falta um caso de avaliação que o `hx eval` não cubra |
| **LSP como ferramenta somente leitura** (`hover`, definição, referências, símbolos) | Lições 4/5 do Decode | G2 da [Fila de trabalho](fila-de-trabalho.md). Requer cliente JSON-RPC/stdio, processo por `argv`, opt-in por projeto e sandbox preservado; a primeira entrega exclui rename, code actions e `workspace/executeCommand` |
| **Isolamento mais forte que container** (gVisor/microVM) no backend `operations` | ADR-0009, "Run Coding Agents Safely" | `container` se mostrar insuficiente contra uso adversarial real |

## Fases que fecharam lacunas

A fila "Fases 6+" (higiene de contexto, MCP, plugins, memória) esperou a reescrita em
TypeScript (ADR-0015, SPEC-0005..0009) alcançar paridade; as Fases 1–5 foram mescladas em
2026-09-05 e o Python ficou no tag `v0-python`.

| Fase | Spec | Entrega | Estado |
|---|---|---|---|
| 6a–6d | SPEC-0010 | `src/workflows/` (registry + runner, `implement`), servidor MCP à mão com teto de sessão, `backend = "jail"` via ai-jail, exportador `ai-memory` | implementadas |
| 7a–7d | SPEC-0011 | workers declarativos: política por projeto (`.hx/workers.toml`), grants por tarefa, mediação tipada, delegação MCP sempre em ai-jail; capacidade = `vanilla ∩ projeto ∩ grant` | implementada em 2026-10-01 (F28–F37) |
| 8a.1–8a.3 | SPEC-0012 | contrato de design web opcional (`<projeto>/.ai/design.md`), `--ui`, checklist de review | implementadas em 2026-10-01; 8a.4 na fila |
| 9 (ondas 1–6 + auditoria) | SPEC-0013 | veracidade, medição (`hx eval`), robustez, retomada, backlog P3, wiki × memória × jail | mescladas; estado detalhado na SPEC-0013 §12 |

Os projetos externos da pilha, todos MIT e opt-in, nenhum como dependência de build:
[`ai-jail`](https://github.com/akitaonrails/ai-jail) e
[`ai-memory`](https://github.com/akitaonrails/ai-memory). O monitoramento de assinaturas é
do Omarchy e fica fora do escopo.

## Deliberações de 2026-09-04/05 (origem da SPEC-0010)

Direção: o hx e o Claude Code coexistem (a TUI do Claude Code não é plugável). A SPEC-0010 é
a forma implementável dessa deliberação.

| Item | Desfecho |
|---|---|
| Claude Code orquestra; hx executa multi-provedor via MCP (`hx_start`/`hx_status`/`hx_wait`) | implementado (6b, ADR-0025); tetos rígidos de custo e tempo religados em `[budget_agentic]` (débito #6) |
| TUI do hx como observabilidade (`ControlCenter`) | virou o observatório que lê o `events.jsonl` dos runs, sem Langfuse |
| Control Center WIP (branch `wip/control-center`) e TUI com `claude -p` ao vivo (débitos #3/#4) | não será construído (decisão de 2026-10-03; ver [Fila de trabalho](fila-de-trabalho.md), "Fora de escopo") |
| Workers com `runtime: claude_agent`/`claude_api` | recusados por desenho (ver [Limitações conhecidas](limitacoes-conhecidas.md)) |

## Fora de escopo, sem gatilho definido

- Presentation layer própria (web/mobile): a CLI e a TUI bastam enquanto o uso for individual.
- Modal ou outro sandbox-as-a-service pago: SSH para um VPS free-tier já cobre execução
  remota barata (SPEC-0001 §11).
