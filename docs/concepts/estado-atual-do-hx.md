---
title: Estado atual do hx
type: concept
status: vigente
updated: 2026-10-13
confidence: high
summary: O que o hx faz hoje (main @ 88ef982, release v0.2.0 e as pendências de 2026-10-12), cada capacidade com o item da SPEC-0013, o ADR, o arquivo ou o teste que a sustenta.
sources: docs/adr/ADR-0042-esforco-de-raciocinio-por-modelo-model-effort-e-effort-no-llm-call.md, docs/adr/ADR-0039-observatorio-vive-no-repositorio-do-hx-pausar-continuar-e-apagar-runs.md, docs/spec/SPEC-0013-veracidade-medicao-e-robustez.md, docs/adr/ADR-0026-piso-embutido-de-perfis-e-skills-e-padrao-de-repositorio-do-hx-init.md, docs/adr/ADR-0009-abstracao-de-operacoes.md, docs/adr/ADR-0016-workers-com-capacidades-declarativas.md, docs/adr/ADR-0024-modo-de-permissao-auto-agentes-decidem-dentro-do-jail-e-de-um-piso-deterministico.md, docs/adr/ADR-0025-mcp-do-hx-como-plano-de-controle-assincrono-fora-do-jail.md, docs/adr/ADR-0018-hx-como-executavel-portatil.md, .hx/config.toml, src/config/index.ts, src/operations/jail.ts, src/kernel/llm.ts, .ai/agents/reviewer.md, .hx/workers.toml
---

# Estado atual do hx

Base: `main` @ `88ef982`, conferido em 2026-10-12: a release `v0.2.0` (`07e4c2c`) mais o merge das
pendências daquele dia. O que vinha antes (`bb65272`, Q60; `093019a`, Q61/Q62) segue valendo. Cada bullet cita o item
da SPEC-0013 e onde se confere. O que muda depois disto entra aqui, não num arquivo à
parte; a cronologia fica em [História do hx](historia-do-hx.md).

Para conferir por conta própria: `bun run check` (testes, `tsc`, biome, `wiki lint`) e
`bun --env-file=.env run src/cli.ts doctor` (fiação, backend/ai-jail, workers, skills,
ai-memory, ping no CLIProxy). O número de testes não é registrado aqui de propósito:
envelhece a cada merge.

## Sandbox, rede e tempo

- **`jail` é o backend padrão, com falha fechada** (Q31, adendo ao ADR-0009). Sem
  `[operations].backend` vale `jail` (`src/config/index.ts`); sem `ai-jail` (PATH ou `$HX_HOME/bin`) o hx recusa
  montar as operações. `local` é opt-out explícito e o report avisa `unsandboxed_run`. O
  `.hx/config.toml` deste repositório declara `local` (testes com rede nos portões).
- **Rede é permissão do perfil** (Q50). Todo comando no jail roda com `--no-network`
  (loopback continua; `src/operations/jail.ts`). Internet só como ferramenta
  (`web_fetch`/`web_search`, `src/tools/web.ts`) para perfil com `network: open` — hoje só
  `.ai/agents/researcher.md`. Cada acesso vira `web_access` no `events.jsonl`.
- **3 h de parede, 1 h ociosa** (Q51). `max_wall_seconds = 10800`, `max_idle_seconds =
  3600` (padrão em `src/config/index.ts`); uma hora sem evento para em `halted_idle`, retomável
  com `hx resume`. Filho de `delegate`/`spawn_team` herda o teto do pai (A38).
- **Recursos da máquina** (Q48): teto de memória/CPU e um run pesado por vez, com trava
  por `HX_RUN_TOKEN` (`src/kernel/resources.ts`).
- **Git em worktree dentro do jail:** o `.git` comum é montado por entrada, escrita só em
  `objects/`, `refs/heads/`, `logs/` e no gitdir do worktree (`src/operations/jail.ts`).

## Permissão e modo agêntico

- **Modo `auto`** (Q55, ADR-0024): `[permissions] mode = "strict"` (padrão) ou `"auto"`
  (`--permission-mode auto`). No auto a barreira é o jail mais um piso que ninguém
  autoriza; o destrutivo roda só para perfil com `authority: true` (o `manager`) ou com
  `authorize` dele. Auditoria por `hx authorizations --json` (`src/permissions/auto.ts`).
  O shell não contorna caminho protegido: sem autoridade, a mudança é desfeita e volta BLOCKED (`src/permissions/shell-guard.ts`, local/jail; ADR-0024, emenda 2026-10-13).
- **Modo agêntico honesto** (Q52): gerente e filhos usam `[budget_agentic]`; o `commit`
  passa a identidade git resolvida no host (projeto → `[git]` → `hx <hx@localhost>`,
  `src/tools/agentic.ts`); commit ou delegação falhos viram `halted_commit_failed` /
  `halted_delegation_failed` (`src/orchestrator/agentic-outcome.ts`).
- **Juízes ligados no agêntico** (ADR-0034): antes de `completed`, o orquestrador roda o
  `completion-judge` no workspace final (tarefa original, `Base:`, diff e checagem de
  adulteração em código, sem relato de agente); `INCOMPLETE` volta ao gerente uma vez
  (`[agentic] completion_followups`), e o que não termina `COMPLETE` vira `halted_incomplete`.
  Veredito negativo de juiz delegado também impede `completed`. `spawn_team` com `select: "best"`
  aplica só o vencedor consistente do `selection-judge` nas duas ordens. O `commit` devolve o sha.
- **ADR do curador** ([ADR-0035](../adr/ADR-0035-curador-worker-entrega-o-adr-no-relatorio-e-o-harness-o-grava.md)): o worker do `spec` entrega o ADR no relatório; o harness grava no número reservado, como `proposta`.
- **Filtro de comandos fiel ao bash** (Q53): barras invertidas tratadas como no bash.
- **Lições do observatório** (Q57): IMPLEMENT que bate o limite depois de escrever roda os
  portões (`implement_limit_salvaged`); `exploration_nudge_after` caiu de 12 para 8
  (`.hx/config.toml`). O corte por exploração já disparou em runs reais (L13, Q62).

## Modelos e proxy

- Tudo pelo **CLIProxyAPI** local (`127.0.0.1:8317/v1`, ADR-0010). **Main padrão
  `claude-sonnet-5-5`** desde 2026-10-08 (a cota Codex do `gpt-5.5` esgotou); `manager`/`planner`
  em `claude-opus-5-5`; reviewer, juízes e oráculo em `gpt-5.6-terra` (ADR-0013/ADR-0030);
  `reader`/`researcher` em `gpt-oss-120b-medium`. Cadeias padrão: nota de 2026-10-08 no ADR-0030.
- **Fallback** em `[fallback_models]`, sem ciclo; `model_fallback` marca cada troca (Q54). O
  `hx doctor` sonda cada modelo (`ok`, `sem cota até <data>`, `não servido`, `erro`) e diz a
  reserva usada; `--no-probe` pula, `--verbose`/`--json` dão a forma técnica das falhas.
- **Modelo fora da cadeia até a cota voltar** (`model_not_found`, Q54; 429 de cota, Q60): reset lido do 429
  (CLIProxy, Codex `resets_in_seconds`/`resets_at`, Gemini `Resets in`; `src/kernel/cooldown.ts`), até 6 h
  por processo, 15 min sem reset legível; o 429 comum segue sem memória (`test/kernel/llm-cooldown.test.ts`).
- **Esforço por modelo** ([ADR-0042](../adr/ADR-0042-esforco-de-raciocinio-por-modelo-model-effort-e-effort-no-llm-call.md)):
  `[model_effort]` (glob → `reasoning_effort`, sem `temperature`); o `llm_call` grava `effort` e `finishReason`,
  e `llm_start` sai antes de cada chamada do laço (`src/kernel/loop.ts`).
- **`[quota]` padrão** (`DEFAULT_QUOTA`, `src/config/index.ts`): sem a seção, `gpt-*`→codex, `claude-*`→claude,
  `gemini-*`→gemini e o `llm_call` grava `provider`; o `hx init` a escreve; os tetos de assinatura seguem desligados.
- **Correção que não progride para**: sem `models.strong` diferente, `halted_max_corrections` + `escalation_skipped`;
  CORRECT barrado por BLOCKED sem mudar o diff, ou repetindo-o, para em `halted_needs_authority` (ADR-0024, emenda 2026-10-13).
- **Revisão por critério** ([ADR-0043](../adr/ADR-0043-revisao-por-criterio-rodadas-por-progresso-e-painel-de-juizes.md)): ledger `criteria` com evidência, re-revisão por delta, rodadas enquanto o conjunto que falha encolhe (`halted_no_progress`, teto `max_review_rounds` 8) e painel com `gemini-3-flash` quando o revisor degrada.
- **`stream_options` recusado** (Q58): repete sem streaming e lembra; se falhar, cai no
  fallback (`llm_stream_disabled`).
- **Langfuse desligado** desde 2026-10-05 (`[observability] enabled = false`, `298243c`):
  o trace fica no `events.jsonl`, lido pelo observatório.
- **Payloads gravados por padrão** desde 2026-10-06 (decisão do operador, emenda a Q09 da
  SPEC-0013): todo run, headless inclusive, grava no `events.jsonl` o que foi ao modelo e o que
  voltou, já pela redação central (`src/kernel/redact.ts`); `[observability] log_payloads = false`
  ou `HX_LOG_PAYLOADS=0` desligam.
- **Registro central de runs** em `$HX_HOME/runs/index.jsonl` (`src/observability/run-index.ts`):
  o observatório acha runs de projetos fora da sua configuração; o `report.json` agêntico guarda a
  `finalMessage` do manager, que o `hx_report` devolve. ADR-0039: `observatorio/` no repo, `hx observatorio`, `hx pause|continue|runs rm` (run destacado ou `hx run`: congelado por scope/SIGSTOP; run em processo hospedeiro, como os `hx__<workflow>` do MCP e a sessão interativa: pausa cooperativa no laço do agente, `pausing` até o `run_pause_ack`, e `rm --force`/`hx_interrupt` por `interrupt.json`, sem sinal no hospedeiro). [ADR-0040](../adr/ADR-0040-metadados-da-sessao-do-claude-code-nos-runs-do-hx-e-relatorio-de-gastos-no-observatorio.md): `hx cc statusline|hook|install` ligam cada run à sessão do Claude Code (`ccSession` no MCP; sessões e Gastos no observatório).

- **Observatório**: o que mudou em 2026-10-12 (payload pendente, LLM em voo, alertas, custo por fase,
  cache da API) está em [Estado atual do observatório e da medição](estado-atual-do-observatorio-e-da-medicao.md).

## MCP, workers, wiki e memória

- **MCP como plano de controle assíncrono** (Q56, ADR-0025): `hx mcp` roda fora do jail;
  `hx_start` lança o run destacado e devolve o id, mais `hx_status`, `hx_wait` (≤ 300 s),
  `hx_report`, `hx_runs`, `hx_interrupt` (`src/mcp/control-tools.ts`); pid e log em
  `.ai/runs/<id>/process.{json,log}`. Registro pelo `.mcp.json` do repositório. Validado
  ponta a ponta com o `hx run` real em 2026-10-05: `hx_start` em ~100 ms e chave inválida
  terminando em `halted_llm_error` em segundos (Q56.8).
- **Workers** (ADR-0016, SPEC-0011): rodam fora do `--lockdown` do ai-jail, com
  endurecimento explícito; leitura no processo do hx sob `src/workers/scoped-fs.ts`,
  escrita executada no jail só nos `write_paths`; jail indisponível falha antes do modelo
  (`WorkerSetupError`, A18).
- **Curador da wiki como worker** (Q44): DRAFT e CORRECT do workflow `spec` rodam no
  worker `wiki-curator` (`.hx/workers.toml`), que só escreve em `docs/**`.
- **Navegação via LSP** (SPEC-0017, ADR-0029): ferramentas nativas só leitura `lsp_definition`,
  `lsp_references`, `lsp_hover`, `lsp_diagnostics`, com cliente LSP próprio (`src/lsp/client.ts`)
  e servidor declarado em `[[lsp.servers]]` (opt-in; o hx não instala language server).
  Os perfis padrão listam `lsp_*` (`reader`/`reviewer`/`planner`, juízes e passes de revisão: leitura; `main`/`implementer`/`simplifier`: também diagnósticos; SPEC-0017 §9; lista em `test/lsp/profiles.test.ts`) e as perdem caladas sem `[[lsp.servers]]`; o `hx init` escreve o exemplo comentado por pilha.
- **ai-memory** (Q43, ADR-0021/0022): cliente MCP em `{url}/mcp`, porta 49374
  (`src/config/index.ts`); o fim da run fecha a memória sem apagar histórico (Q49). Uma
  exportação vira fonte bruta com `hx wiki ingest <arquivo> --from-ai-memory` (Q46), que o
  curador destila à mão.

## Perfis, skills e projeto novo (ADR-0026)

- **Equipe padrão sempre presente:** `manager` (orquestrador), `main`, `implementer`, `reader`,
  `researcher`, `reviewer` (também o tester), `planner` e `curator`, mais as skills de `.ai/skills/`
  (`implementacao`, `planejamento`, `conflitos-de-merge`, `tdd`, `wiki`, as `hx-*` e as demais), em
  todo projeto, sem `hx init` e com `.hx/lib` antigo (`src/config/builtin-floor.ts`; testes PP.5–PP.7).
- **Perfis de 2026-10-08** (pesquisa em `pesquisas/agentes/`, um `JULGAMENTO.md` por papel):
  os oito acima reescritos, mais três juízes (`completion-judge`, `selection-judge`,
  `proposal-arbiter`) e cinco papéis opcionais (`security-reviewer`, `oracle`, `test-engineer`,
  `simplifier`, `silent-failure-hunter`), todos em `.ai/agents/`. Juízes e papéis opcionais
  devolvem JSON validado por `output_schema` com `summary_pt`; os que julgam rodam em
  `gpt-5.6-terra`, outra família que a implementação (ADR-0013). Fora o `completion-judge` e o
  `selection-judge` no agêntico (ADR-0034) e dos passos opcionais do `implement` (ADR-0032), nenhum é chamado automaticamente: o `manager` e o
  `main` os alcançam por `delegate`/`spawn_team`, que listam
  todo perfil carregado (menos `main`). Como o piso embutido é o diretório `.ai/agents` inteiro
  (ADR-0026), os opcionais também chegam a todo projeto. Guardas em
  `test/subagents/perfis-repo.test.ts` (carregam, lint limpo, ferramentas e skills existem).
- **Contrato do `implementer`:** relatório em inglês; a 1ª linha é `DONE`,
  `DONE_WITH_CONCERNS`, `NEEDS_CONTEXT` ou `BLOCKED`, e cada critério fica `done`,
  `already met` ou `pending`. O `manager` lê o token (o `ok` do filho reflete só o loop) e
  traduz os estados para **feito/já cumpria/pendente** no relatório final. O `manager` julga
  sempre antes do `commit` (juiz de conclusão quando listado, senão `reviewer`) e corrige no
  máximo duas vezes por critério; a skill `orquestracao-de-time` segue a mesma regra.
- **Skills que os perfis novos exigem:** `revisao-dois-eixos` (o `reviewer` delega o
  procedimento a ela) e `pesquisa-com-evidencias` com `delegating.md` (passo de verificação,
  regra de parada, tags) adotadas da versão consolidada; o worker `wiki-curator` recebe
  `wiki`, `adr` e `modelo-de-dominio` (`.hx/workers.toml`, vanilla `curator`, `hx init`), sem
  o que a eager `modelo-de-dominio` do `curator` caía calada no worker
  (`test/workers/wiki-curator.test.ts`, R4).
- **Kit de skills de 2026-10-08** (pesquisa em `pesquisas/skills/`, `KIT.md` e um
  `JULGAMENTO.md` por skill): 24 skills em `.ai/skills/`. Desenvolvimento: `implementacao`,
  `tdd` (texto medido mantido; a consolidada espera eval k=3), `diagnostico-de-bugs`,
  `conflitos-de-merge`, `modulos-profundos`, `revisao-dois-eixos` e as novas
  `navegacao-de-codigo`, `refatoracao-ampla`, `ci-vermelho`. Planejamento e conhecimento:
  `planejamento`, `orquestracao-de-time`, `modelo-de-dominio`, `pesquisa-com-evidencias`,
  `wiki`, `adr`. Operador (`audience: operator`, fora do catálogo do run): `hx-orientation`
  (porta de entrada; substituiu a skill `hx`), `hx-choosing-flows`, `hx-writing-prompts`,
  `hx-creating-agents`, `hx-observing-runs`, `hx-delivering-work`, `hx-recovering-runs`,
  `hx-configuring-projects`, `hx-measuring-changes`.
- **Como a skill chega ao agente** (ADR-0033): eager (`eager_skills`), nomeada na tarefa
  (o CORRECT nomeia `diagnostico-de-bugs` na 2ª falha do mesmo portão; o `hx fix-ci` nomeia
  `ci-vermelho`) ou, com menos garantia, no corpo do perfil e no catálogo. O
  `<available_skills>` é por perfil: `skills:` no frontmatter (hoje `planner`, `researcher`,
  `curator`), sem as de operador por padrão, e nenhum para perfil sem `skill_open`.
- **`run_inspect`** (perfil `manager`) e **`hx_inspect`** (MCP): trace do run por agente, filho,
  falha e custo, sem prompt nem saída do modelo (`src/observability/run-inspect.ts`).
- **`hx init`** monta o padrão de repositório (`AGENTS.md` é a fonte única; o `CLAUDE.md` o importa) e copia
  perfis e skills para `.ai/` com hashes; `hx upgrade` só atualiza os intocados (ADR-0036). Preset Bun: portão `bun run lint` só com `scripts.lint` (ADR-0038).
- **Endpoint de fora** (0.4.0, 2026-10-13): `hx init`/`hx setup --llm-url --llm-key-env --model --judge-model` gravam `[llm]`, `[models]` (`panel_reviewer = []`) e `[models.profiles]` de todo perfil com `model:` (juízes → `--judge-model`);
  `hx setup` guia no terminal (`/models`, chave no `.env`); `--sandbox` baixa o ai-jail validado para `$HX_HOME/bin` (SHA-256 conferido).
  O doctor reprova juiz sem modelo que a guarda aceite (ADR-0030); mensagens do endpoint são neutras; `hx help`.
- **Fase PLAN opt-in** (Q36): `hx run --plan` roda o perfil `planner` antes do IMPLEMENT, com
  escrita confinada a `.ai/runs/<id>/plan.md`; o plano chega ao implementador em `<plan>`.
- **Passos opcionais do `implement`** (ADR-0032), desligados por padrão em `[workflow]`:
  `oracle` no CORRECT de número N (conselho no handoff; `blocker` alto → `halted_advisor_blocker`),
  fase REPRODUCE (`test-engineer` confinado a `test_paths`; o orquestrador exige falha antes,
  e os testes viram portões congelados), fase SIMPLIFY (vermelho restaura o snapshot) e passes
  `security`/`silent-failure` escolhidos por regra do diff, com veredito em código
  (`src/workflows/steps.ts`, `test/workflows/optional-steps.test.ts`).
- **Contexto do estável ao volátil** (Q41): instruções → skills → `<run_context>` → `<wiki>` →
  `<wiki_preload>` → design → `<task>`. Para Claude, `cache_control` no fim do `<run_context>`
  (Q41.3, `src/kernel/prompt-cache.ts`; `cacheHitRate` k=3 de 66,98% para 88,32%) e, no endpoint
  padrão, o sistema na 1ª mensagem de usuário (`[llm].system_in_first_message`, 0.4.1).
- **Lint de skills e perfis** no `hx wiki lint` (RESEARCH-0004): `name`, `description` com
  "Use when", corpo < 500 linhas, referências a um nível, sumário acima de 100 linhas; e os
  links `// decisão: ADR-NNNN` no código conferidos contra as ADRs. Índice com uma linha por página (`src/wiki/index-gen.ts`).

## Medição

Suítes de eval, baselines, evals por skill e pendências medidas: [Estado atual do observatório e da medição](estado-atual-do-observatorio-e-da-medicao.md).

## Distribuição

- **`v0.2.0`** (2026-10-12) no repo privado e no espelho `hx-releases` (ADR-0018), montada à mão com o Actions
  bloqueado por cobrança: npm em `0.1.0` e e2e ssh/Windows sem CI até rodar de novo o *Release* da tag
  ([Publicar uma release estável](publicar-uma-release-estavel.md)).
- **`~/.local/bin/hx-exe`**: `bun run install:local` (e o hook `post-merge` no `main`) recompila e troca de
  forma atômica ([Instalar o hx local depois do merge](instalar-o-hx-local-depois-do-merge.md)).
