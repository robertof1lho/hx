---
title: Visão geral e por onde começar
type: concept
status: vigente
updated: 2026-10-06
confidence: high
summary: O que é o hx, o princípio que guia cada decisão e o roteiro de uma sessão nova (agente ou humano); substitui o antigo HANDOFF.md como porta de entrada.
sources: docs/spec/SPEC-0001-fiacao-inicial.md, docs/adr/ADR-0015-reescrita-typescript.md, docs/adr/ADR-0014-worktree-dedicado-por-funcionalidade.md, docs/adr/ADR-0019-llm-wiki-como-camada-de-conhecimento-do-projeto.md, docs/concepts/lacunas-e-gatilhos.md, CLAUDE.md, .hx/config.toml
---

# Visão geral e por onde começar

Esta página é a porta de entrada do projeto. Ela substitui o antigo `HANDOFF.md`, removido
em 2026-10-06: o conhecimento que ele carregava foi repartido em páginas de conceito da
wiki (ADR-0019), cada uma com fonte e data, em vez de um arquivo único que envelhecia.

## O que é o hx

`hx` é um harness agêntico artesanal para engenharia de software. Nasceu em Python e foi
reescrito em TypeScript sobre Bun (ADR-0015, concluído em 2026-09-05; o Python ficou
congelado no tag `v0-python`). O princípio que guiou cada decisão:

> Poucos componentes, responsabilidades claras, máximo de validação determinística,
> mínimo de contexto desperdiçado, LLM só quando agrega valor.

Na prática: quando uma escolha fica entre "mais robusto, mas com mais componente" e
"mais simples, mas que exige um gatilho para evoluir depois", o projeto escolhe o segundo
caminho e **anota o gatilho** em vez de construir preventivamente (SPEC-0001 §7 e
[Lacunas e gatilhos](lacunas-e-gatilhos.md)). Por isso tantos itens da fila aparecem como
"só com gatilho".

As decisões do dono sobre o que o hx precisa continuar sendo (generalista, fácil de usar,
qualquer provedor, nada entra sem prova) estão na [Carta do hx](carta-do-hx.md): toda
proposta de evolução é avaliada contra ela antes de virar tarefa.

## Mapa da wiki

| Pergunta | Página |
|---|---|
| Por que uma decisão foi tomada? | o ADR correspondente, listado em `docs/index.md` |
| Como o projeto chegou até aqui? | [História do hx](historia-do-hx.md) |
| O que funciona hoje, com evidência? | [Estado atual do hx](estado-atual-do-hx.md) |
| O que sabidamente não funciona ou nunca foi testado? | [Limitações conhecidas](limitacoes-conhecidas.md) |
| O que falta fazer? | [Fila de trabalho](fila-de-trabalho.md) |
| O que o código não deixa óbvio? | [Cuidados não óbvios](cuidados-nao-obvios.md) |
| Como publicar a release estável? | [Publicar uma release estável](publicar-uma-release-estavel.md) |

## Por onde começar (sessão nova)

1. `bun src/cli.ts wiki orient` e `docs/index.md`; abra só as páginas da tarefa.
2. Leia `AGENTS.md` (instruções do projeto, curto de propósito; o `CLAUDE.md` o importa e só acrescenta regras do operador) e
   [Lacunas e gatilhos](lacunas-e-gatilhos.md).
3. `bun install` e `bun run check` antes de mexer em qualquer coisa.
4. Suba o CLIProxy (`http://127.0.0.1:8317/v1`, chave em `$HX_PROXY_KEY`) e rode
   `bun --env-file=.env run src/cli.ts doctor`. Sem proxy, qualquer `hx run` termina em
   erro de LLM.
5. **Extensão** (agente, skill, hook, worker): são arquivos em `.ai/` (ou `.hx/` num
   projeto inicializado); não precisa tocar o núcleo.
6. **Núcleo** (`src/kernel/`, `src/orchestrator/`): leia o ADR relevante primeiro. Cada um
   registra as alternativas descartadas, o que evita reabrir debate resolvido.
7. Trabalho novo em worktree dedicado (ADR-0014); o `main` só recebe merge `--no-ff`.

## Onde mora cada tipo de verdade

- **Contrato e comportamento:** o código e os testes. A wiki diz decisão e porquê.
- **Estado de uma spec:** a linha `Status:` dela e os itens com critério verificável.
- **Histórico de entregas:** `git log --first-parent main` (merges por item da spec).
- **Configuração de referência do repositório:** `.hx/config.toml` (o mesmo lugar em que `hx init` grava a config de qualquer projeto).
- **Projeto recém-inicializado:** depois do `hx init`, `hx onboard` levanta o estado de um projeto em andamento ou funda um projeto do zero com uma entrevista curta ([ADR-0037](../adr/ADR-0037-onboarding-guiado-com-hx-onboard.md)).
