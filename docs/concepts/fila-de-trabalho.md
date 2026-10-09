---
title: Fila de trabalho
type: concept
status: vigente
updated: 2026-10-07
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
| Medir os perfis novos (#48): suíte `observatorio` k=3 no `ff451f3` × `7fd609f`, revisor `gemini-3.1-pro-low` nos dois (falsas aprovações, `halted_unreviewed`, pass@1) | bloqueado pela cota: Gemini Pro sem cota até 15/10/2026 08:53 e Codex (`gpt-5.6-terra`) até 31/10; a rodada de 2026-10-08 parou quando o Gemini esgotou no caso 05 (dados descartados). Worktrees prontos em `~/.local/share/hx-infra/medicao/`. Agendada (2026-10-09): o timer `hx-medir-justa-gemini.timer` dispara em 15/10 08:55, sonda o Gemini de 10 em 10 min por até 24 h e roda `medir-justa-gemini.sh`; log em `~/.local/state/hx-infra/medir-justa-gemini.log` | SPEC-0013 Q61, ADR-0030, ADR-0031 |
| Release `v0.2.0` a partir do `main` (perfis novos, onboarding, presets de pilha, juízes) | decisão do operador: liberar o billing do GitHub Actions (o `release.yml` publica binário, espelho `hx-releases` e npm por Trusted Publishing) ou publicar à mão (binários com `gh release` no `hx-releases`; `npm publish` manual) | [Publicar uma release estável](publicar-uma-release-estavel.md) |
| VM `oficina` (OCI A1 4 OCPU/24 GB) para rodar o hx em produção com ai-jail | aguardando capacidade da Oracle ("Out of host capacity"); laço `hx-oficina.service` tentando | [VM única, oficina com contêineres](estado-atual-do-hx.md) |
| Observatório dentro do repo do hx (todo projeto com hx aparece no trace), pausar/continuar/apagar runs, esquecer projetos, sessões do Claude Code e TUI embutida no binário | entregue (2026-10-09). Pendências em andamento: pausa de runs hospedados no MCP e interativos (kernel e `run-admin`) e o relatório Gastos com receptor de telemetria (`observatorio/src/gastos/`) | [ADR-0039](../adr/ADR-0039-observatorio-vive-no-repositorio-do-hx-pausar-continuar-e-apagar-runs.md), [ADR-0041](../adr/ADR-0041-tui-do-observatorio-embutida-no-binario-do-hx.md), [ADR-0040](../adr/ADR-0040-metadados-da-sessao-do-claude-code-nos-runs-do-hx-e-relatorio-de-gastos-no-observatorio.md) |
| Mensagens de commit dos dois lados junto do conflito (KIT X7) | entregue (2026-10-09): run que começa num `git merge` parado em conflito recebe `<merge_in_progress>` no `<run_context>` (arquivos em conflito e mensagens de cada lado desde o merge-base, lidas pelo harness); o `CONFLICT:` do `spawn_team` não tem commits dos dois lados e ficou como está | `src/orchestrator/merge-in-progress.ts`; `pesquisas/skills/KIT.md` |
| Lacunas do hx × outros harnesses (itens 1, 3 e 5 da análise de 2026-10-07) — registrar como página de pesquisa nova | decisão do operador | — |
| Juízes com independência de família degradada enquanto Gemini e Codex estão sem cota: `family_guard = "prefer"` cai no `claude-opus-5-5` e marca o run | limitação temporária (até 15/10 e 31/10) | ADR-0030 (emenda 2026-10-09) |

Feitos em 2026-10-06 e tirados da fila: a linha `Status:` da SPEC-0013 com o merge de cada item; `.hx/*.toml` e `.hx/lib/**` nos caminhos protegidos (`src/permissions/paths.ts`, `d23378e`); a divisão do `orchestrator/machine.ts` (1.778 → 917 linhas, `00df427`).

Feitos em 2026-10-07 (onda `feat/onda-2026-10-07`, por decisão do operador): Q35 (guarda), Q36 (`hx run --plan`), Q41, Q46 (`--from-ai-memory`), M3 (workflow `spec` real), SPEC-0017 (LSP, ADR-0029), lint de skills e perfis e links `// decisão: ADR-NNNN` no `hx wiki lint`, evals por skill (`hx eval skills`); SPEC-0012 8a.4 finalizado (informado pelo operador).

**Evals por skill, 1ª medição (2026-10-07, k=1, 24 tentativas, 23 PASS):** `conflitos-de-merge` no Haiku 4.5 com a skill 3/3 × sem 2/3 (+33 p.p., e 20% menos tokens); no Sonnet 5, 3/3 nos dois braços. `tdd` 3/3 em todos os braços, e no Sonnet 5 custou 86k tokens com a skill × 50k sem. Os cenários saturaram; cenários mais difíceis e k=3 ficaram de fora por decisão do operador.

**Medições de 2026-10-07:** Q41.2 não atendido (+0,20 p.p. de cache com a ordem nova; sem `cache_control`, o cache entre runs para no fim do system — SPEC-0013 Q41). LSP com servidor real: as quatro ferramentas acertam a quente (2–30 ms); os defeitos achados (respostas erradas na partida, cópia velha de arquivo já consultado, linha além do fim, `typescript@7` sem `tsserver.js`) foram corrigidos no mesmo dia (`0c3e1a3`) e `lsp_*` entrou nos perfis padrão (SPEC-0017 §9).

**Medições de 2026-10-08:** baseline Q61.5 no `ff451f3` — pass@1 55,6%, 6 falsas aprovações em 18, US$ 9,70 (SPEC-0013 Q61.5). Evals por skill k=3 com cenários 04–06 (`evals/results/20261007T233405Z`, `20261008T105503Z`): `tdd` no Haiku 4.5 com 8/9 × sem 6/9 (+22 p.p., ~34% mais tokens), no Sonnet 5 9/9 × 10/10 (sem ganho, ~12% mais tokens); `conflitos-de-merge` no Haiku 4/9 × 5/9 e no Sonnet 8/9 × 8/9 (sem ganho). A skill ajuda o modelo fraco no `tdd` e não muda o resto.

**Entregues em 2026-10-08:** passos opcionais do `implement` — `oracle`, REPRODUCE, SIMPLIFY e passes de revisão, desligados por padrão em `[workflow]` (ADR-0032); kit de skills e catálogo por perfil (ADR-0033); `completion-judge` e best-of-N no agêntico, `commit` com sha (ADR-0034); ADR do curador entregue no relatório e gravado pelo harness como `proposta` (ADR-0035). Ligar os passos opcionais por padrão depende da medição dos perfis novos.

**Entregues em 2026-10-08 (onboarding):** `hx init` grava perfis e skills em `.ai/` (ADR-0036); `hx onboard` guiado, com saída limpa e passagem ao Claude Code (ADR-0037); projeto novo com ambiente pronto antes do 1º run — preset da pilha, setup das dependências com rede pelo harness e commit `hx init` ([ADR-0038](../adr/ADR-0038-ambiente-do-projeto-pronto-antes-do-primeiro-run-presets-de-pilha-setup-das-dependencias-com-rede-pelo-harness-e-commit-hx-init.md)).

**Observatório no binário:** a TUI (Go) entra no executável do hx e `hx observatorio serve` sobe a API pelo próprio hx ([ADR-0041](../adr/ADR-0041-tui-do-observatorio-embutida-no-binario-do-hx.md)).

## Só com gatilho

Q36, Q41, Q35, Q46 e o LSP (G2) saíram desta lista em 2026-10-07: o operador decidiu implementá-los antes dos gatilhos (SPEC-0013 A81–A85). Os gatilhos seguem como medição a posteriori.

| Item | Gatilho | Medição mais recente (Q62, A80) |
|---|---|---|
| Replay; isolamento acima de container | [Lacunas e gatilhos](lacunas-e-gatilhos.md) | — |

## Fechados com dado (não reabrir sem dado novo)

- **Release `v0.1.0`** publicada (GitHub, `hx-releases` público e npm `@robertof1lho/hx`); binário autossuficiente (`bun build --compile`, ADR-0027); repo privado resolvido pelo espelho público `hx-releases`.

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
