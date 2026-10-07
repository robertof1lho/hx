---
title: Fila de trabalho
type: concept
status: vigente
updated: 2026-10-06
confidence: medium
summary: O que falta fazer no hx, por ordem de prontidão — próximos passos, itens só com gatilho e o que está fora de escopo —, apontando para a spec ou o item que decide cada um.
sources: docs/spec/SPEC-0013-veracidade-medicao-e-robustez.md, docs/research/RESEARCH-0004-repositorio-pronto-para-agentes-e-llm-wiki-referencias-e-recomendacoes.md, docs/spec/SPEC-0014-portabilidade-generalizacao-e-robustez-do-hx.md, docs/concepts/lacunas-e-gatilhos.md, docs/debts/technical/2026-09-04-control-center-e-observabilidade.md, docs/spec/SPEC-0012-contrato-de-design-web.md, docs/concepts/publicar-uma-release-estavel.md
---

# Fila de trabalho

A fila do antigo `HANDOFF.md`, revista contra a SPEC-0013 até a Q62 (2026-10-06). A
fonte de verdade de cada linha é a spec citada; esta página só ordena. Princípio do
projeto: item "só com gatilho" não se constrói antes do gatilho disparar
([Visão geral](visao-geral-e-por-onde-comecar.md)).

## Próximos passos

| Item | Estado | Onde se decide |
|---|---|---|
| SPEC-0016 — ciclo de vida DDD que fecha com a página da feature (domínio, modelo, plano, evidência, documentação, changelog) | implementada (2026-10-06) | [SPEC-0016](../spec/SPEC-0016-ciclo-de-vida-ddd-que-fecha-com-a-documentacao-da-feature.md) |
| SPEC-0015 — GitHub (PR, issue, CI, Action), revisão de PR, imagem, feedback por edição, hooks declarativos, checkpoints por fase, retomada que avisa, cliente MCP | implementada (2026-10-06) | [SPEC-0015](../spec/SPEC-0015-integracao-com-github-revisao-de-pr-imagem-feedback-por-edicao-hooks-checkpoints-retomada-e-cliente-mcp.md) |
| SPEC-0014 — portabilidade, generalização e robustez, em 4 ondas (falhar alto; pilha do projeto e modelos conferidos; binário compilado e distribuição; robustez de execução) | implementada (2026-10-06) | [SPEC-0014](../spec/SPEC-0014-portabilidade-generalizacao-e-robustez-do-hx.md) |
| Baseline k=3 da suíte `observatorio` com os 6 casos (Q61.5), antes de usar o comparador como portão | pendente: 7 de 18 tentativas feitas (7 PASS); espera o `claude-sonnet-5-5` voltar ao CLIProxy | SPEC-0013 Q61, §8.2 |
| Workflow `spec` real num worktree mantendo `escopo-docs` verde (Q44.2, M3) | não exercitado | SPEC-0013 §8.1 (M3 parcial) |
| Release estável `v0.1.0`: o rc exercitou tudo menos o NPM | exige o secret `NPM_TOKEN` | [Publicar uma release estável](publicar-uma-release-estavel.md) |
| Linha `Status:` da SPEC-0013: ainda diz "na branch" para Q48–Q51, Q56 e Q57, já mesclados no `main` | corrigir | SPEC-0013 |
| SPEC-0012 8a.4 | pendente | SPEC-0012 |
| Release nova a partir do `main` (rc2 ou estável): a rc1 está 260+ commits atrás e não traz o piso embutido nem o template do `hx init` | pendente | [Publicar uma release estável](publicar-uma-release-estavel.md), ADR-0026 |
| Binário autossuficiente (`bun build --compile`): o artefato atual é um bundle com `#!/usr/bin/env bun` e exige Bun na máquina | proposta (onda 3) | [SPEC-0014](../spec/SPEC-0014-portabilidade-generalizacao-e-robustez-do-hx.md) P1 |
| Repo privado: `hx init`/`hx upgrade` só baixam a release com `GITHUB_TOKEN`; tornar as releases públicas ou documentar o token | decisão do operador | ADR-0018, ADR-0026 |
| Lint de skills e perfis: limites de `name`/`description`, cláusula "Use when", referências a um nível, sumário em arquivo > 100 linhas | pendente | RESEARCH-0004 |
| Evals por skill (≥ 3 cenários, com e sem a skill, modelo barato e forte) | pendente | RESEARCH-0004 |
| Links código→docs: `// decisão: ADR-NNNN` nos módulos, verificado pelo lint como o `// paridade:` | pendente | RESEARCH-0004 |
| Incluir `.hx/*.toml` nos caminhos protegidos (`src/permissions/paths.ts`): a config do projeto em `.hx/` fica editável pelo agente | pendente | [Cuidados não óbvios](cuidados-nao-obvios.md) |
| Dividir `orchestrator/machine.ts` (1.778 linhas); o resto da limpeza do repo (config em `.hx/`, baselines em `evals/baselines/`, roadmap como conceito) foi feito em 2026-10-06 | pendente (risco médio/alto) | RESEARCH-0004 |

## Só com gatilho (Q62 mediu; nenhum disparou)

| Item | Gatilho | Medição mais recente (Q62, A80) |
|---|---|---|
| Q36 (PLAN) | G1: ≥ 2 de 5 tarefas falhando por plano errado | 0 de 2 |
| Q41 | G3: `cacheHitRate` de ≥ 3 runs reais com wiki ativa | 0 runs com wiki ativa |
| Q35 (compactação) | L14: `compaction` em ≥ 1 run | máx. 112k tokens por chamada |
| Q46 | G5: ≥ 5 casos de informação só no ai-memory | 0 em 28 runs; fechado até o primeiro caso |
| MCP cliente / LSP | G2: tarefa real que exija ferramenta de terceiro ou erro de navegação que `grep`+`tsc` não resolvam | — |
| Replay; isolamento acima de container | [Lacunas e gatilhos](lacunas-e-gatilhos.md) | — |

## Fechados com dado (não reabrir sem dado novo)

- **Q26 cascata** (edição tolerante): ERRO de `edit_file` 1,47% contra o limiar de 5%.
- **Q29** (spill de saída grande): o excesso arrastado no histórico é ~3,1%.
- **Q33** (leituras paralelas): economizaria 0,67% do `wall_s`.
- **BLOQUEADO do `run_command`:** 5,5% nos runs reais; os 24,3% eram da suíte smoke
  `df34c2d`, não do uso real (SPEC-0013 §11, L8).
- **Exploração sem fim** (L13): o corte do `AgentLoop` disparou 3× em runs reais e o aviso
  41×; o limite em código já existe.
- **Caso 08 da smoke** (M2): congelado com a suíte smoke (A71); a aprovação falsa agora é
  medida por tentativa na `observatorio`.

## Fora de escopo até decisão de produto

- Débitos #3/#4 (`docs/debts/technical/2026-09-04-control-center-e-observabilidade.md`):
  sessão viva com `runtime: claude_agent` no modo interativo.
- Workers com runtime `claude_agent`/`claude_api` (recusados por desenho, ver
  [Limitações conhecidas](limitacoes-conhecidas.md)).
