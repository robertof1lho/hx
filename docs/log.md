# Log da wiki

Registro cronológico, só de acréscimos. Cada entrada: `## [data] operação | mensagem`.
Escreva com `hx wiki log <operação> "<mensagem>"`; não edite entradas antigas.

## [2026-10-03] edit | criada docs/adr/ADR-0019-llm-wiki-como-camada-de-conhecimento-do-projeto.md
## [2026-10-03] edit | criada docs/adr/ADR-0020-integracao-da-wiki-ao-fluxo-autonomo-de-implementacao-e-de-specs.md
## [2026-10-03] edit | criada docs/adr/ADR-0021-fronteira-entre-as-camadas-de-memoria-do-agente.md
## [2026-10-03] decision | ADR-0004 substituído por ADR-0013; ADR-0010 emendado por ADR-0013; caminhos citados atualizados (zera avisos do lint)
## [2026-10-03] edit | criada docs/concepts/publicar-uma-release-estavel.md
## [2026-10-05] edit | criada docs/adr/ADR-0022-ciclo-de-vida-da-memoria-do-ai-memory-microcompactacao-compactacao-por-conclusao-e-divisao-por-projeto.md
## [2026-10-05] edit | SPEC-0013 ganha Q49 (onda 8, fim da run fecha a memória) e A25–A32
## [2026-10-05] edit | criada docs/adr/ADR-0023-suporte-so-a-ubuntu.md
## [2026-10-05] edit | criada docs/adr/ADR-0024-modo-de-permissao-auto-agentes-decidem-dentro-do-jail-e-de-um-piso-deterministico.md
## [2026-10-05] edit | criada docs/adr/ADR-0025-mcp-do-hx-como-plano-de-controle-assincrono-fora-do-jail.md
## [2026-10-06] edit | criada docs/concepts/visao-geral-e-por-onde-comecar.md
## [2026-10-06] edit | criada docs/concepts/historia-do-hx.md
## [2026-10-06] edit | criada docs/concepts/estado-atual-do-hx.md
## [2026-10-06] edit | criada docs/concepts/limitacoes-conhecidas.md
## [2026-10-06] edit | criada docs/concepts/fila-de-trabalho.md
## [2026-10-06] edit | criada docs/concepts/cuidados-nao-obvios.md
## [2026-10-06] edit | HANDOFF.md substituído pelas páginas de conceito visao-geral-e-por-onde-comecar, historia-do-hx, estado-atual-do-hx, limitacoes-conhecidas, fila-de-trabalho e cuidados-nao-obvios; referências vivas atualizadas
## [2026-10-06] edit | criada docs/research/RESEARCH-0004-repositorio-pronto-para-agentes-e-llm-wiki-referencias-e-recomendacoes.md
## [2026-10-06] edit | criada docs/adr/ADR-0026-piso-embutido-de-perfis-e-skills-e-padrao-de-repositorio-do-hx-init.md
## [2026-10-06] decision | ADR-0026 aceito: piso embutido de perfis e skills, AGENTS.md na raiz como fonte única, hx init monta padrão de repositório com wiki; RESEARCH-0004 registra as referências; planos de docs/superpowers removidos
## [2026-10-07] spec | criada docs/spec/SPEC-0014-portabilidade-generalizacao-e-robustez-do-hx.md
## [2026-10-07] edit | criada docs/adr/ADR-0027-executavel-para-windows-alem-de-linux.md
## [2026-10-07] edit | criada docs/adr/ADR-0028-teto-de-comandos-e-rede-dos-workers-vem-do-projeto.md
## [2026-10-07] decision | Payloads de LLM gravados por padrão em todo run, headless inclusive (emenda a Q09 da SPEC-0013, decisão do operador); log_payloads = false ou HX_LOG_PAYLOADS=0 desligam
## [2026-10-07] spec | criada docs/spec/SPEC-0015-integracao-com-github-revisao-de-pr-imagem-feedback-por-edicao-hooks-checkpoints-retomada-e-cliente-mcp.md
## [2026-10-07] spec | criada docs/spec/SPEC-0016-ciclo-de-vida-ddd-que-fecha-com-a-documentacao-da-feature.md
## [2026-10-07] edit | criada docs/concepts/usar-o-hx-no-github-actions.md
## [2026-10-07] edit | criada docs/concepts/entregar-pelo-github-com-o-hx.md
## [2026-10-07] edit | Limpeza do repo (q67-r): baselines em evals/baselines/, gatilhos-q62 em evals/tools/, roadmap vira o conceito lacunas-e-gatilhos, config deste repo em .hx/config.toml e .hx/workers.toml; README sem duplicar o INSTALL
## [2026-10-07] spec | SPEC-0014, SPEC-0015 e SPEC-0016 implementadas na branch worktree-perfis-padrao-skill-hx (frentes paralelas mescladas, suíte 1584/0)
## [2026-10-07] edit | run 20261007T105559-261b5e atualizou docs/spec/SPEC-0017-navegacao-de-codigo-via-lsp.md
## [2026-10-07] edit | criada docs/adr/ADR-0029-lsp-como-ferramenta-nativa-fora-do-cliente-mcp-generico.md
## [2026-10-07] spec | SPEC-0017 implementada
## [2026-10-07] edit | onda 2026-10-07: Q35 (guarda), Q36, Q41, Q46, M3, SPEC-0017/ADR-0029, lint de skills e links de ADR, evals por skill; SPEC-0012 8a.4 finalizado
## [2026-10-08] edit | criada docs/adr/ADR-0030-juizes-nunca-caem-na-familia-do-implementador.md
## [2026-10-08] edit | criada docs/adr/ADR-0031-revisao-inconclusiva-nao-aprova-e-turno-final-sem-ferramentas-no-limite.md
## [2026-10-08] edit | criada docs/adr/ADR-0032-passos-opcionais-do-implement-oracle-reproduce-simplify-e-passes-de-revisao.md
## [2026-10-08] edit | criada docs/adr/ADR-0033-como-as-skills-chegam-aos-agentes-dentro-do-run.md
## [2026-10-08] edit | criada docs/adr/ADR-0034-juizes-no-modo-agentico-fase-de-conclusao-e-best-of-n.md
## [2026-10-08] edit | criada docs/adr/ADR-0035-curador-worker-entrega-o-adr-no-relatorio-e-o-harness-o-grava.md
## [2026-10-08] edit | criada docs/adr/ADR-0036-perfis-e-skills-como-arquivos-editaveis-do-projeto-com-manifesto-de-hashes.md
## [2026-10-08] edit | criada docs/adr/ADR-0037-onboarding-guiado-com-hx-onboard.md
## [2026-10-08] edit | criada docs/adr/ADR-0038-ambiente-do-projeto-pronto-antes-do-primeiro-run-presets-de-pilha-setup-das-dependencias-com-rede-pelo-harness-e-commit-hx-init.md
## [2026-10-09] edit | criada docs/adr/ADR-0039-observatorio-vive-no-repositorio-do-hx-pausar-continuar-e-apagar-runs.md
## [2026-10-09] edit | criada docs/adr/ADR-0040-metadados-da-sessao-do-claude-code-nos-runs-do-hx-e-relatorio-de-gastos-no-observatorio.md
## [2026-10-09] edit | criada docs/adr/ADR-0041-tui-do-observatorio-embutida-no-binario-do-hx.md
## [2026-10-12] edit | criada docs/adr/ADR-0042-esforco-de-raciocinio-por-modelo-model-effort-e-effort-no-llm-call.md
## [2026-10-12] edit | criada docs/concepts/instalar-o-hx-local-depois-do-merge.md
## [2026-10-13] edit | criada docs/concepts/estado-atual-do-observatorio-e-da-medicao.md
## [2026-10-13] edit | criada docs/adr/ADR-0043-revisao-por-criterio-rodadas-por-progresso-e-painel-de-juizes.md
## [2026-10-14] edit | criada docs/concepts/carta-do-hx.md
## [2026-10-14] edit | created docs/adr/ADR-0044-deterministic-integration-of-approved-runs-and-cleanup-of-finished-worktrees.md
## [2026-10-19] edit | created docs/adr/ADR-0045-hx-setup-manages-cliproxy-and-with-consent-the-user-s-claude-code-statusline.md
## [2026-10-19] edit | created docs/adr/ADR-0046-the-anthropic-shim-moves-into-hx-and-fronts-every-model-provider.md
## [2026-10-20] edit | created docs/adr/ADR-0047-render-model-markdown-in-the-observatorio-tui-with-glamour.md
## [2026-10-21] edit | created docs/adr/ADR-0048-model-prices-and-context-windows-refresh-weekly-from-the-litellm-catalog.md
