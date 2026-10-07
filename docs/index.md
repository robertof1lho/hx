# Índice da wiki

<!-- Gerado por `hx wiki index`. Não edite à mão: o lint compara este texto. -->

Antes de criar uma página, procure aqui. Esquema e convenções: [WIKI.md](WIKI.md).
Histórico de operações: [log.md](log.md).

## ADRs

| ID | Título | Resumo | Status |
|---|---|---|---|
| [ADR-0001](adr/ADR-0001-um-unico-loop-de-agente.md) | Um único loop de agente, com perfis como dados | Existe um `AgentLoop`. | aceito |
| [ADR-0002](adr/ADR-0002-skills-com-divulgacao-progressiva.md) | Skills como arquivos com divulgação progressiva | Cada skill é uma pasta com `SKILL.md` e frontmatter `name`/`description`. | aceito |
| [ADR-0003](adr/ADR-0003-orquestrador-deterministico.md) | O orquestrador é código determinístico | A máquina de estados (`IMPLEMENT → VALIDATE → CORRECT ↺ → REVIEW → DONE`) é Python puro. | aceito |
| [ADR-0004](adr/ADR-0004-claude-por-assinatura-e-agente-nao-modelo.md) | Claude por assinatura é um agente, não um modelo | O perfil de agente ganha o campo `runtime`, com três valores: | substituído por ADR-0013 (a premissa "a assinatura não expõe completions" deixou de valer; o CLIProxy do ADR-0010 expõe Claude como modelo) |
| [ADR-0005](adr/ADR-0005-skills-importadas-eager-vs-lazy.md) | Skills importadas de terceiros, e a distinção eager/lazy | Importar por reescrita, não por cópia. | aceito |
| [ADR-0006](adr/ADR-0006-modo-agentic-orquestrador-e-o-modelo.md) | Modo agêntico — o orquestrador é o próprio modelo | Modo novo, adicionado ao lado do determinístico — nenhum dos dois substitui o outro. | aceito |
| [ADR-0007](adr/ADR-0007-compactacao-de-contexto.md) | Compactação de contexto | O gatilho é determinístico; o que fazer com o excesso usa um LLM. | aceito |
| [ADR-0008](adr/ADR-0008-hooks-interceptivos.md) | Hooks interceptivos | Dois primitivos pequenos, não uma API genérica de "hook que faz qualquer coisa": | aceito |
| [ADR-0009](adr/ADR-0009-abstracao-de-operacoes.md) | Abstração de operações (local/SSH/container) | `Protocol` pequeno (`harness/operations/`) com só o que as ferramentas realmente precisam: `read_text`, `write_text`, `exists`, `is_dir`, `list_entries`, `run`. | aceito |
| [ADR-0010](adr/ADR-0010-cliproxy-no-lugar-do-litellm.md) | CLIProxyAPI no lugar do litellm | `kernel/llm.py` deixa de usar `litellm` e passa a falar HTTP (`urllib.request`, stdlib) com o CLIProxy em `http://127.0.0.1:8317/v1`. | aceito |
| [ADR-0011](adr/ADR-0011-observabilidade-via-langfuse.md) | Observabilidade de uso dos modelos via Langfuse self-hosted | Langfuse self-hosted, integrado como plugin do `EventLog`, nunca dependência do núcleo. | aceito |
| [ADR-0012](adr/ADR-0012-modo-interativo-tui.md) | Modo interativo (TUI de terminal) | Threads, não asyncio. | substituído por SPEC-0005 (Bun é async-nativo; a decisão threads-vs-asyncio deixou de existir) |
| [ADR-0013](adr/ADR-0013-reviewer-via-cliproxy-nao-claude-p.md) | Reviewer via CLIProxy (Claude como modelo), não `claude -p` | `.ai/agents/reviewer.md` passa de `runtime: claude_agent` para `model: claude-sonnet-5`, com as nossas ferramentas (`read_file`, `grep`, `find_files`, `run_com… | aceito |
| [ADR-0014](adr/ADR-0014-worktree-dedicado-por-funcionalidade.md) | Funcionalidades e subagentes rodam em worktree git dedicado | Toda funcionalidade nova, port de fase (SPEC-000x) e execução de SDD acontece num worktree git dedicado, criado a partir do `main` atualizado, numa branch de f… | aceito |
| [ADR-0015](adr/ADR-0015-reescrita-typescript.md) | Reescrita em TypeScript (runtime Bun) | Reescrita completa em TS sob Bun, em 5 fases (SPEC-0005..0009), cada uma portando uma spec/ADR e passando pelos mesmos critérios de aceitação. | aceito — concluído em 2026-09-05 (SPEC-0005..0009 implementadas) |
| [ADR-0016](adr/ADR-0016-workers-com-capacidades-declarativas.md) | Workers com capacidades declarativas | O `hx` terá perfis vanilla versionados pelo produto. | aceito; emendado por ADR-0028 (teto de comandos e rede vem do projeto) |
| [ADR-0017](adr/ADR-0017-contrato-de-design-web-declarativo.md) | Contrato de design web declarativo | Projetos web podem declarar um contrato de design opcional em `<projeto>/.ai/design.md`. | aceito |
| [ADR-0018](adr/ADR-0018-hx-como-executavel-portatil.md) | HX como executável portável com auto-atualização | `hx` será compilado e distribuído como um binário portável (`hx` no PATH) que invoca o harness de qualquer projeto sem modificar o código do projeto. | aceito — 2026-10-01: `v0.1.0-rc1` publicada pelo `release.yml` (4 binários + `hx-harness-v0.1.0-rc1.tar.gz` + CHECKSUMS) e instalada de verdade por `hx init`. Pendente: publicar no NPM (só em release estável; exige o secret `NPM_TOKEN`). Emendado pelo ADR-0023 (2026-10-05): só Linux/Ubuntu, sem binários macOS nem Homebrew |
| [ADR-0019](adr/ADR-0019-llm-wiki-como-camada-de-conhecimento-do-projeto.md) | LLM wiki como camada de conhecimento do projeto | `docs/` passa a ser a wiki do projeto, com três camadas e operações determinísticas: | aceito |
| [ADR-0020](adr/ADR-0020-integracao-da-wiki-ao-fluxo-autonomo-de-implementacao-e-de-specs.md) | Integração da wiki ao fluxo autônomo de implementação e de specs | A wiki entra no fluxo em quatro pontos, todos no orquestrador (`src/orchestrator/machine.ts`, `src/workflows/`), ativos só quando o projeto tem `docs/index.md`… | aceito |
| [ADR-0021](adr/ADR-0021-fronteira-entre-as-camadas-de-memoria-do-agente.md) | Fronteira entre as camadas de memória do agente | Cada coisa tem uma camada dona. | aceito |
| [ADR-0022](adr/ADR-0022-ciclo-de-vida-da-memoria-do-ai-memory-microcompactacao-compactacao-por-conclusao-e-divisao-por-projeto.md) | Ciclo de vida da memória do ai-memory: microcompactação, compactação por conclusão e divisão por projeto | A memória segue o mesmo princípio da compactação de contexto (ADR-0007): o rascunho existe para virar página. | aceito (emendado em 2026-10-05: apagar histórico só com consentimento do operador) |
| [ADR-0023](adr/ADR-0023-suporte-so-a-ubuntu.md) | Suporte só a Ubuntu | O hx suporta só Linux, verificado no Ubuntu 24.04. | aceito; emendado por ADR-0027 (Windows x64 também é plataforma suportada) |
| [ADR-0024](adr/ADR-0024-modo-de-permissao-auto-agentes-decidem-dentro-do-jail-e-de-um-piso-deterministico.md) | Modo de permissão auto: agentes decidem dentro do jail e de um piso determinístico | `[permissions] mode = "strict" \| "auto"` (padrão `strict`, igual a antes) e, por run, `hx run\|resume --permission-mode auto`. | aceito |
| [ADR-0025](adr/ADR-0025-mcp-do-hx-como-plano-de-controle-assincrono-fora-do-jail.md) | MCP do hx como plano de controle assíncrono fora do jail | O servidor MCP é um plano de controle fino que roda fora do jail e nunca executa trabalho de modelo no próprio processo. | aceito |
| [ADR-0026](adr/ADR-0026-piso-embutido-de-perfis-e-skills-e-padrao-de-repositorio-do-hx-init.md) | Piso embutido de perfis e skills e padrão de repositório do hx init | Piso embutido. | aceito |
| [ADR-0027](adr/ADR-0027-executavel-para-windows-alem-de-linux.md) | Executável para Windows além de Linux | Plataformas: Linux x64/arm64 (primária, ADR-0023) e Windows x64. | aceito |
| [ADR-0028](adr/ADR-0028-teto-de-comandos-e-rede-dos-workers-vem-do-projeto.md) | Teto de comandos e rede dos workers vem do projeto | Os perfis vanilla deixam de fixar comandos e rede. | aceito |

## SPECs

| ID | Título | Resumo | Status |
|---|---|---|---|
| [SPEC-0001](spec/SPEC-0001-fiacao-inicial.md) | Fiação inicial do harness `hx` | Sair do Claude Code (harness fechado, ótimo, mas de outra pessoa) para um harness próprio e generalista, sem reconstruir o Claude Code. | implementado (fase 1) |
| [SPEC-0002](spec/SPEC-0002-cliproxy-e-observabilidade.md) | CLIProxy no lugar do litellm, e observabilidade via Langfuse | Hoje o núcleo depende de `litellm` para falar com qualquer provedor. | implementada (merge `faa50da`) e validada contra modelo real em 2026-08-31. |
| [SPEC-0003](spec/SPEC-0003-modo-interativo-tui.md) | Modo interativo: TUI de terminal estilo Claude Code | Hoje `hx` é headless: uma tarefa entra, o `report.json` sai. | implementada (o plano de execução foi removido em 2026-10-06; está no histórico git: `git log --all -- docs/superpowers`). |
| [SPEC-0004](spec/SPEC-0004-higiene-de-contexto-e-feedback-barato.md) | Higiene de contexto e feedback barato | A SPEC-0003 criou sessões interativas longas. | implementada em 2026-10-01 (adaptada ao TS): D1–D6 na T3a, D7–D9/D11 na T3b + fechamento, D10/D12 na T5; lint por `biome` no lugar do `ruff` |
| [SPEC-0005](spec/SPEC-0005-reescrita-typescript-fase-1.md) | Reescrita em TypeScript, Fase 1: núcleo e orquestrador determinístico | O `hx` provou seu valor no *design*, não na linguagem: 13 ADRs de decisões assentadas, 4 specs, 151 testes. | implementada |
| [SPEC-0006](spec/SPEC-0006-reescrita-typescript-fase-2.md) | Reescrita em TypeScript, Fase 2: observabilidade e avisos de orçamento | A Fase 1 já absorveu quase toda a SPEC-0002: `src/kernel/llm.ts` é `fetch` → CLIProxy com streaming SSE, custo estimado de `[prices]` e `providerFor` por glob. | implementada |
| [SPEC-0007](spec/SPEC-0007-reescrita-typescript-fase-3.md) | Reescrita em TypeScript, Fase 3: hooks, operations remotas e modo agêntico | A Fase 1 cortou de propósito três subsistemas que a SPEC-0001 previa e que o `reference/` Python implementa. | implementada |
| [SPEC-0008](spec/SPEC-0008-reescrita-typescript-fase-4.md) | Reescrita em TypeScript, Fase 4: TUI interativa (React Ink) | Dar ao `hx` a experiência do Claude Code: uma sessão viva no terminal — prompt sempre disponível, prosa e tool calls aparecendo ao vivo, `Ctrl+C` interrompe o… | implementada (branch ts-fase-4) |
| [SPEC-0009](spec/SPEC-0009-reescrita-typescript-fase-5.md) | Reescrita em TypeScript, Fase 5: compactação de contexto | O `AgentLoop` não tem hoje nenhuma proteção contra estourar a janela de contexto do modelo — uma tarefa longa o bastante (muitos ciclos de correção no modo det… | implementada |
| [SPEC-0010](spec/SPEC-0010-pilha-cc-hx-observabilidade.md) | Pilha CC + hx: o harness como motor de workflows delegáveis | Parar de escolher entre "Claude Code" e "`hx`" e usar os dois no papel em que cada um é melhor: | implementada — 6a–6d mergeadas (PRs #3–#9; 6d em `09a277f`); status corrigido em 2026-10-01 |
| [SPEC-0011](spec/SPEC-0011-workers-declarativos-e-delegacao-segura.md) | Fase 7: workers declarativos e delegação segura | Entregar workers com perfis vanilla, restrições declaradas por projeto e grants efêmeros por tarefa. | implementada (2026-10-01) — critérios F28–F37 cobertos em `test/workers/acceptance.test.ts` e testes vizinhos |
| [SPEC-0012](spec/SPEC-0012-contrato-de-design-web.md) | Fase 8a: contrato de design web declarativo | Permitir que um projeto declare, em `<projeto>/.ai/design.md`, a intenção visual, regras de layout, componentes, estados e restrições de acessibilidade de uma… | implementada (8a.1–8a.3; 8a.4 pendente) |
| [SPEC-0013](spec/SPEC-0013-veracidade-medicao-e-robustez.md) | Fase 9: veracidade, medição e robustez do harness | Entregar, em 5 ondas paralelizáveis, as melhorias consolidadas das duas pesquisas: primeiro não mentir, não vazar e saber o custo (onda 1), depois medir com ba… | parcial (2026-10-06) — no `main` (merge entre parênteses): ondas 1–5 (`957c720`); onda 6 (`a56a373`): Q40, Q42, Q43 (com Q43.5, `7fb49bf`), Q44 (`c0e6335`, `79cd937`, `1ee4127`) e Q47; Q31 (jail padrão, `e328ec1`); auditoria das ondas 1–5 corrigida em R1–R7 (`691b93e`…`7896c4d`, §12); Q48 (governança de memória/CPU, onda 7, `9d6e194`); Q49 (fim da run fecha a memória, onda 8, [ADR-0022](../adr/ADR-0022-ciclo-de-vida-da-memoria-do-ai-memory-microcompactacao-compactacao-por-conclusao-e-divisao-por-projeto.md), `1672ce5`); Q50 (rede como permissão do perfil, onda 9, `b9c88b2`); Q51 (limite de inatividade, onda 10, `3ed0fa4`); Q52 (modo agêntico honesto, onda 11, `88aa908`); Q53 (escapes do filtro de comandos, onda 12, `da6733f`); Q54 (medição por chamada e ruído do proxy, onda 13, `9c9f038`); Q55 (modo de permissão `auto`, onda 14, [ADR-0024](../adr/ADR-0024-modo-de-permissao-auto-agentes-decidem-dentro-do-jail-e-de-um-piso-deterministico.md), `ac3d1d8`); Q56 (MCP assíncrono, onda 15, [ADR-0025](../adr/ADR-0025-mcp-do-hx-como-plano-de-controle-assincrono-fora-do-jail.md), `1724560`); Q57 (lições dos runs do observatório, onda 16, `0be53db`); Q58 (`stream_options` recusado, onda 17, `e1a656a`); Q59 (suíte de eval `observatorio`, onda 18, `c171ffa`); Q60 (cota esgotada lembrada, onda 19, `bb65272`). Na branch `worktree-evals-ampliar` (`093019a`): Q61 (suíte observatorio com 6 casos, onda 20) e Q62 (pendências condicionadas medidas, A80: Q26 cascata, Q29, Q33 e Q46 fechados com dado). Pendentes: Q36, Q41 e Q35 seguem condicionados aos gatilhos da §11 (A80); o baseline k=3 dos 6 casos (Q61.5); M2 no caso 08 da smoke (congelada, A71) e o workflow `spec` real de M3 (§8.1). |
| [SPEC-0014](spec/SPEC-0014-portabilidade-generalizacao-e-robustez-do-hx.md) | Portabilidade, generalização e robustez do hx | O hx roda bem neste repositório, nesta máquina e com o CLIProxy deste operador. | proposta |
| [SPEC-0015](spec/SPEC-0015-integracao-com-github-revisao-de-pr-imagem-feedback-por-edicao-hooks-checkpoints-retomada-e-cliente-mcp.md) | Integração com GitHub, revisão de PR, imagem, feedback por edição, hooks, checkpoints, retomada e cliente MCP | O hx entrega um commit local validado e para aí. | proposta |
| [SPEC-0016](spec/SPEC-0016-ciclo-de-vida-ddd-que-fecha-com-a-documentacao-da-feature.md) | Ciclo de vida DDD que fecha com a documentação da feature | O hx cobre especificar (workflow `spec`), implementar e verificar (`implement`, portões, revisor), mas o ciclo não começa no domínio nem termina num registro d… | proposta |

## Pesquisas

| ID | Título | Resumo | Status |
|---|---|---|---|
| [RESEARCH-0001](research/RESEARCH-0001-gemini-student-como-backend.md) | Usar a cota Gemini de estudante como backend de modelo | Caminho mais viável para usar a cota de estudante como backend do harness: | concluída |
| [RESEARCH-0002](research/RESEARCH-0002-linguagem-da-tui.md) | Vale fazer a TUI da SPEC-0003 em C/C++ (ou outra linguagem de baixo nível)? | Manter a SPEC-0003: `prompt_toolkit` + `rich`, Python, in-process. | concluída |
| [RESEARCH-0003](research/RESEARCH-0003-arquitetura-decode-vs-hx.md) | Arquitetura de referência do curso Decode vs. o `hx` de hoje | O `hx` já é, estruturalmente, o que o Decode descreve: harness headless no centro, interfaces plugadas por fora, tools sem conhecimento da interface, sandbox p… | concluída |
| [RESEARCH-0004](research/RESEARCH-0004-repositorio-pronto-para-agentes-e-llm-wiki-referencias-e-recomendacoes.md) | Repositório pronto para agentes e LLM-wiki: referências e recomendações | Confiança alta nas recomendações de estrutura (as fontes convergem); média nas de medição (evals por skill ainda não existem no hx). | concluída |

## Conceitos

| Página | Resumo | Status |
|---|---|---|
| [Cuidados não óbvios](concepts/cuidados-nao-obvios.md) | Armadilhas que o código não deixa óbvias — hooks com privilégio total, opt-out do sandbox, orçamentos, custo de assinatura, id do Langfuse, .hx/ versionado, eval e proxy — e o porquê de cada uma. | vigente |
| [Entregar pelo GitHub com o hx](concepts/entregar-pelo-github-com-o-hx.md) | Como o hx abre PR rascunho no fim de um run (--pr, hx pr), parte de uma issue (--issue) e corrige a CI (hx fix-ci), sempre pelo CLI gh e só com portões verdes (SPEC-0015 G1–G4). | vigente |
| [Estado atual do hx](concepts/estado-atual-do-hx.md) | O que o hx faz hoje (main @ bb65272 + Q61/Q62 da branch worktree-evals-ampliar), cada capacidade com o item da SPEC-0013, o arquivo ou o teste que a sustenta. | vigente |
| [Fila de trabalho](concepts/fila-de-trabalho.md) | O que falta fazer no hx, por ordem de prontidão — próximos passos, itens só com gatilho e o que está fora de escopo —, apontando para a spec ou o item que decide cada um. | vigente |
| [História do hx](concepts/historia-do-hx.md) | Cronologia condensada do hx — da pesquisa inicial à Fase 9 (SPEC-0013, até Q62) — com o ADR ou spec que registra cada virada. | vigente |
| [Lacunas e gatilhos](concepts/lacunas-e-gatilhos.md) | Lacunas de arquitetura do hx que já fecharam, as que seguem abertas com o gatilho que as reabre, e as fases (6 a 9) que fecharam cada uma; o antigo ROADMAP de lacunas. | vigente |
| [Limitações conhecidas](concepts/limitacoes-conhecidas.md) | O que o hx sabidamente não faz, só testou em simulação ou aceita como risco residual — sandbox, rede, retomada, hooks, workers, eval e distribuição. | vigente |
| [Publicar uma release estável](concepts/publicar-uma-release-estavel.md) | Passo a passo do operador para publicar uma release estável (tag vX.Y.Z) sem o workflow falhar por falta de secret. | rascunho |
| [Usar o hx no GitHub Actions](concepts/usar-o-hx-no-github-actions.md) | Como rodar o hx na CI pela action composta da raiz (run, review, fix-ci), com um workflow de exemplo completo, e como o `hx review` avulso julga um PR ou um intervalo de commits. | vigente |
| [Visão geral e por onde começar](concepts/visao-geral-e-por-onde-comecar.md) | O que é o hx, o princípio que guia cada decisão e o roteiro de uma sessão nova (agente ou humano); substitui o antigo HANDOFF.md como porta de entrada. | vigente |

## Outros

| Página | Resumo | Status |
|---|---|---|
| [docs/research — deliberações e pesquisas](research/README.md) |  | — |
