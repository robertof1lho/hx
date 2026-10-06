# Índice da wiki

<!-- Gerado por `hx wiki index`. Não edite à mão: o lint compara este texto. -->

Antes de criar uma página, procure aqui. Esquema e convenções: [WIKI.md](WIKI.md).
Histórico de operações: [log.md](log.md).

## ADRs

| ID | Título | Status |
|---|---|---|
| [ADR-0001](adr/ADR-0001-um-unico-loop-de-agente.md) | Um único loop de agente, com perfis como dados | aceito |
| [ADR-0002](adr/ADR-0002-skills-com-divulgacao-progressiva.md) | Skills como arquivos com divulgação progressiva | aceito |
| [ADR-0003](adr/ADR-0003-orquestrador-deterministico.md) | O orquestrador é código determinístico | aceito |
| [ADR-0004](adr/ADR-0004-claude-por-assinatura-e-agente-nao-modelo.md) | Claude por assinatura é um agente, não um modelo | substituído por ADR-0013 (a premissa "a assinatura não expõe completions" deixou de valer; o CLIProxy do ADR-0010 expõe Claude como modelo) |
| [ADR-0005](adr/ADR-0005-skills-importadas-eager-vs-lazy.md) | Skills importadas de terceiros, e a distinção eager/lazy | aceito |
| [ADR-0006](adr/ADR-0006-modo-agentic-orquestrador-e-o-modelo.md) | Modo agêntico — o orquestrador é o próprio modelo | aceito |
| [ADR-0007](adr/ADR-0007-compactacao-de-contexto.md) | Compactação de contexto | aceito |
| [ADR-0008](adr/ADR-0008-hooks-interceptivos.md) | Hooks interceptivos | aceito |
| [ADR-0009](adr/ADR-0009-abstracao-de-operacoes.md) | Abstração de operações (local/SSH/container) | aceito |
| [ADR-0010](adr/ADR-0010-cliproxy-no-lugar-do-litellm.md) | CLIProxyAPI no lugar do litellm | aceito |
| [ADR-0011](adr/ADR-0011-observabilidade-via-langfuse.md) | Observabilidade de uso dos modelos via Langfuse self-hosted | aceito |
| [ADR-0012](adr/ADR-0012-modo-interativo-tui.md) | Modo interativo (TUI de terminal) | substituído por SPEC-0005 (Bun é async-nativo; a decisão threads-vs-asyncio deixou de existir) |
| [ADR-0013](adr/ADR-0013-reviewer-via-cliproxy-nao-claude-p.md) | Reviewer via CLIProxy (Claude como modelo), não `claude -p` | aceito |
| [ADR-0014](adr/ADR-0014-worktree-dedicado-por-funcionalidade.md) | Funcionalidades e subagentes rodam em worktree git dedicado | aceito |
| [ADR-0015](adr/ADR-0015-reescrita-typescript.md) | Reescrita em TypeScript (runtime Bun) | aceito — concluído em 2026-09-05 (SPEC-0005..0009 implementadas) |
| [ADR-0016](adr/ADR-0016-workers-com-capacidades-declarativas.md) | Workers com capacidades declarativas | aceito |
| [ADR-0017](adr/ADR-0017-contrato-de-design-web-declarativo.md) | Contrato de design web declarativo | aceito |
| [ADR-0018](adr/ADR-0018-hx-como-executavel-portatil.md) | HX como executável portável com auto-atualização | aceito — 2026-10-01: `v0.1.0-rc1` publicada pelo `release.yml` (4 binários + `hx-harness-v0.1.0-rc1.tar.gz` + CHECKSUMS) e instalada de verdade por `hx init`. Pendente: publicar no NPM (só em release estável; exige o secret `NPM_TOKEN`). Emendado pelo ADR-0023 (2026-10-05): só Linux/Ubuntu, sem binários macOS nem Homebrew |
| [ADR-0019](adr/ADR-0019-llm-wiki-como-camada-de-conhecimento-do-projeto.md) | LLM wiki como camada de conhecimento do projeto | aceito |
| [ADR-0020](adr/ADR-0020-integracao-da-wiki-ao-fluxo-autonomo-de-implementacao-e-de-specs.md) | Integração da wiki ao fluxo autônomo de implementação e de specs | aceito |
| [ADR-0021](adr/ADR-0021-fronteira-entre-as-camadas-de-memoria-do-agente.md) | Fronteira entre as camadas de memória do agente | aceito |
| [ADR-0022](adr/ADR-0022-ciclo-de-vida-da-memoria-do-ai-memory-microcompactacao-compactacao-por-conclusao-e-divisao-por-projeto.md) | Ciclo de vida da memória do ai-memory: microcompactação, compactação por conclusão e divisão por projeto | aceito (emendado em 2026-10-05: apagar histórico só com consentimento do operador) |
| [ADR-0023](adr/ADR-0023-suporte-so-a-ubuntu.md) | Suporte só a Ubuntu | aceito |
| [ADR-0024](adr/ADR-0024-modo-de-permissao-auto-agentes-decidem-dentro-do-jail-e-de-um-piso-deterministico.md) | Modo de permissão auto: agentes decidem dentro do jail e de um piso determinístico | aceito |
| [ADR-0025](adr/ADR-0025-mcp-do-hx-como-plano-de-controle-assincrono-fora-do-jail.md) | MCP do hx como plano de controle assíncrono fora do jail | aceito |

## SPECs

| ID | Título | Status |
|---|---|---|
| [SPEC-0001](spec/SPEC-0001-fiacao-inicial.md) | Fiação inicial do harness `hx` | implementado (fase 1) |
| [SPEC-0002](spec/SPEC-0002-cliproxy-e-observabilidade.md) | CLIProxy no lugar do litellm, e observabilidade via Langfuse | implementada (merge `faa50da`) e validada contra modelo real em 2026-08-31. |
| [SPEC-0003](spec/SPEC-0003-modo-interativo-tui.md) | Modo interativo: TUI de terminal estilo Claude Code | implementada (plano `docs/superpowers/plans/2026-09-01-spec-0003-tui.md`). |
| [SPEC-0004](spec/SPEC-0004-higiene-de-contexto-e-feedback-barato.md) | Higiene de contexto e feedback barato | implementada em 2026-10-01 (adaptada ao TS): D1–D6 na T3a, D7–D9/D11 na T3b + fechamento, D10/D12 na T5; lint por `biome` no lugar do `ruff` |
| [SPEC-0005](spec/SPEC-0005-reescrita-typescript-fase-1.md) | Reescrita em TypeScript, Fase 1: núcleo e orquestrador determinístico | implementada |
| [SPEC-0006](spec/SPEC-0006-reescrita-typescript-fase-2.md) | Reescrita em TypeScript, Fase 2: observabilidade e avisos de orçamento | implementada |
| [SPEC-0007](spec/SPEC-0007-reescrita-typescript-fase-3.md) | Reescrita em TypeScript, Fase 3: hooks, operations remotas e modo agêntico | implementada |
| [SPEC-0008](spec/SPEC-0008-reescrita-typescript-fase-4.md) | Reescrita em TypeScript, Fase 4: TUI interativa (React Ink) | implementada (branch ts-fase-4) |
| [SPEC-0009](spec/SPEC-0009-reescrita-typescript-fase-5.md) | Reescrita em TypeScript, Fase 5: compactação de contexto | implementada |
| [SPEC-0010](spec/SPEC-0010-pilha-cc-hx-observabilidade.md) | Pilha CC + hx: o harness como motor de workflows delegáveis | implementada — 6a–6d mergeadas (PRs #3–#9; 6d em `09a277f`); status corrigido em 2026-10-01 |
| [SPEC-0011](spec/SPEC-0011-workers-declarativos-e-delegacao-segura.md) | Fase 7: workers declarativos e delegação segura | implementada (2026-10-01) — critérios F28–F37 cobertos em `test/workers/acceptance.test.ts` e testes vizinhos |
| [SPEC-0012](spec/SPEC-0012-contrato-de-design-web.md) | Fase 8a: contrato de design web declarativo | implementada (8a.1–8a.3; 8a.4 pendente) |
| [SPEC-0013](spec/SPEC-0013-veracidade-medicao-e-robustez.md) | Fase 9: veracidade, medição e robustez do harness | parcial (2026-10-06) — no `main` (merge entre parênteses): ondas 1–5 (`957c720`); onda 6 (`a56a373`): Q40, Q42, Q43 (com Q43.5, `7fb49bf`), Q44 (`c0e6335`, `79cd937`, `1ee4127`) e Q47; Q31 (jail padrão, `e328ec1`); auditoria das ondas 1–5 corrigida em R1–R7 (`691b93e`…`7896c4d`, §12); Q48 (governança de memória/CPU, onda 7, `9d6e194`); Q49 (fim da run fecha a memória, onda 8, [ADR-0022](../adr/ADR-0022-ciclo-de-vida-da-memoria-do-ai-memory-microcompactacao-compactacao-por-conclusao-e-divisao-por-projeto.md), `1672ce5`); Q50 (rede como permissão do perfil, onda 9, `b9c88b2`); Q51 (limite de inatividade, onda 10, `3ed0fa4`); Q52 (modo agêntico honesto, onda 11, `88aa908`); Q53 (escapes do filtro de comandos, onda 12, `da6733f`); Q54 (medição por chamada e ruído do proxy, onda 13, `9c9f038`); Q55 (modo de permissão `auto`, onda 14, [ADR-0024](../adr/ADR-0024-modo-de-permissao-auto-agentes-decidem-dentro-do-jail-e-de-um-piso-deterministico.md), `ac3d1d8`); Q56 (MCP assíncrono, onda 15, [ADR-0025](../adr/ADR-0025-mcp-do-hx-como-plano-de-controle-assincrono-fora-do-jail.md), `1724560`); Q57 (lições dos runs do observatório, onda 16, `0be53db`); Q58 (`stream_options` recusado, onda 17, `e1a656a`); Q59 (suíte de eval `observatorio`, onda 18, `c171ffa`); Q60 (cota esgotada lembrada, onda 19, `bb65272`). Na branch `worktree-evals-ampliar` (`093019a`): Q61 (suíte observatorio com 6 casos, onda 20) e Q62 (pendências condicionadas medidas, A80: Q26 cascata, Q29, Q33 e Q46 fechados com dado). Pendentes: Q36, Q41 e Q35 seguem condicionados aos gatilhos da §11 (A80); o baseline k=3 dos 6 casos (Q61.5); M2 no caso 08 da smoke (congelada, A71) e o workflow `spec` real de M3 (§8.1). |

## Pesquisas

| ID | Título | Status |
|---|---|---|
| [RESEARCH-0001](research/RESEARCH-0001-gemini-student-como-backend.md) | Usar a cota Gemini de estudante como backend de modelo | concluída |
| [RESEARCH-0002](research/RESEARCH-0002-linguagem-da-tui.md) | Vale fazer a TUI da SPEC-0003 em C/C++ (ou outra linguagem de baixo nível)? | concluída |
| [RESEARCH-0003](research/RESEARCH-0003-arquitetura-decode-vs-hx.md) | Arquitetura de referência do curso Decode vs. o `hx` de hoje | concluída |

## Conceitos

| Página | Resumo | Status |
|---|---|---|
| [Cuidados não óbvios](concepts/cuidados-nao-obvios.md) | Armadilhas que o código não deixa óbvias — hooks com privilégio total, opt-out do sandbox, orçamentos, custo de assinatura, id do Langfuse, .hx/ versionado, eval e proxy — e o porquê de cada uma. | vigente |
| [Estado atual do hx](concepts/estado-atual-do-hx.md) | O que o hx faz hoje (main @ bb65272 + Q61/Q62 da branch worktree-evals-ampliar), cada capacidade com o item da SPEC-0013, o arquivo ou o teste que a sustenta. | vigente |
| [Fila de trabalho](concepts/fila-de-trabalho.md) | O que falta fazer no hx, por ordem de prontidão — próximos passos, itens só com gatilho e o que está fora de escopo —, apontando para a spec ou o item que decide cada um. | vigente |
| [História do hx](concepts/historia-do-hx.md) | Cronologia condensada do hx — da pesquisa inicial à Fase 9 (SPEC-0013, até Q62) — com o ADR ou spec que registra cada virada. | vigente |
| [Limitações conhecidas](concepts/limitacoes-conhecidas.md) | O que o hx sabidamente não faz, só testou em simulação ou aceita como risco residual — sandbox, rede, retomada, hooks, workers, eval e distribuição. | vigente |
| [Publicar uma release estável](concepts/publicar-uma-release-estavel.md) | Passo a passo do operador para publicar uma release estável (tag vX.Y.Z) sem o workflow falhar por falta de secret. | rascunho |
| [Visão geral e por onde começar](concepts/visao-geral-e-por-onde-comecar.md) | O que é o hx, o princípio que guia cada decisão e o roteiro de uma sessão nova (agente ou humano); substitui o antigo HANDOFF.md como porta de entrada. | vigente |

## Outros

| ID | Título | Status |
|---|---|---|
| [docs/research — deliberações e pesquisas](research/README.md) | docs/research — deliberações e pesquisas | — |
| [Lacunas conhecidas — roadmap de curto e longo prazo](spec/ROADMAP-lacunas-conhecidas.md) | Lacunas conhecidas — roadmap de curto e longo prazo | — |
