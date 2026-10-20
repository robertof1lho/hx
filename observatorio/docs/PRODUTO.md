# Observatório — painel local dos runs do hx e do ambiente

## Objetivo

Responder numa TUI local (Go, em `tui/`, sobre a API do `src/server.ts`): **o que o hx rodou, quanto custou, onde falhou, como foram os
evals e se os serviços locais estão de pé.** Uso pessoal, local, só leitura.

## Fontes de dados (somente leitura)

| Fonte | Onde | Formato |
|---|---|---|
| Runs do hx | `<raiz>/.ai/runs/<runId>/` de cada projeto configurado **e** de todo projeto que aparece no registro central do hx (`$HX_HOME/runs/index.jsonl`, padrão `~/.hx/runs/index.jsonl`): runs headless em qualquer pasta entram sem configurar nada | `events.jsonl` (um evento JSON por linha: `ts`, `runId`, `seq`, `kind`, …), `report.json` (com `finalMessage` nos runs agênticos), `state.json`; o índice tem uma linha `start` (runId, projectRoot, runDir, mode, task) e uma `end` (outcome) por run |
| Resultados de eval | `<raiz-do-hx>/evals/results/*.jsonl` | uma tentativa por linha: `suite`, `case`, `attempt`, `pass`, `outcome`, `failureClass`, `usdEquivalent`, `tokens`, `wall_s`, `oracleFailures?` |
| Baselines de eval | `<raiz-do-hx>/docs/evals/baseline-*.json` | `{ hx, suite, repeat, ts, summary, attempts[] }` |
| CLIProxy | `http://127.0.0.1:8317/v1/models` | 200 com `Authorization: Bearer $HX_PROXY_KEY` = autenticado; 401 = chave errada; erro de conexão = parado |
| Shim do hx (ADR-0046 do hx) | `http://127.0.0.1:8788/openai/v1/models` (`shim_url` em `[[proxies]]`; padrão só no proxy local) | qualquer resposta HTTP (401 sem chave inclusive) = de pé; 404 = outro serviço na porta (o `shim.service` antigo); erro de conexão = fora. Na ²proxy: `shim ● 8788 de pé` / `shim ✗ 8788 fora` |
| Contas do CLIProxy | gerência `/v0/management/auth-files` (com `key_env`); sem chave, os **nomes** dos arquivos do auth-dir (`auth_dir` em `[[proxies]]`, padrão `~/.cli-proxy-api` só no proxy local) | por provedor do `hx proxy login`: `codex-*` → openai, `claude-*` → claude, `antigravity-*` → gemini; o conteúdo dos arquivos nunca é lido e a ² rotula "arquivos do auth-dir, sem estado nem uso". Login vencido (a regex de `src/kernel/cooldown.ts` do hx na conta ou numa falha upstream dos últimos 15 min) aparece com ✗ e o comando: `login vencido · hx proxy login <provedor>` |
| Langfuse | `http://localhost:3000/api/public/health` | 200 = de pé |
| ai-memory | `http://127.0.0.1:49374/healthz` | 200 = de pé |
| Sessões do Claude Code (ADR-0040 do hx) | `$HX_HOME/cc-sessions/<sessionId>.json` (retrato gravado por `hx cc statusline`/`hx cc hook`), `<runDir>/cc-session.json` (ligação run ↔ sessão, com o retrato antes e depois) e as linhas `cc_session` do registro central | modelo, effort, custo, duração total e de API, tokens, linhas, série de custo; só metadados, nunca conteúdo |
| OpenTelemetry do Claude Code (ADR-0040 do hx, emenda de 2026-10-09) | `POST /v1/metrics` e `POST /v1/logs` (OTLP/HTTP JSON) no receptor local `127.0.0.1:4318` (`[otel] port`), gravados em `$HX_HOME/cc-otel/<sessionId>.json` | tokens (`input`/`output`/`cacheRead`/`cacheCreation`) e custo por modelo e `query_source` (principal, subagente, auxiliar); só contadores agregados, atributos fora da lista de permissão são descartados, nunca prompt nem conteúdo de ferramenta |
| Sistema | `/proc/loadavg`, `/proc/meminfo` | carga e memória disponível |
| VMs da Oracle | `ssh <alias>` com script de leitura fixo (`[[vms]]` em `observatorio.toml`) | seções `### nome`: `/proc`, `systemctl show`, `ss`, `journalctl`, `docker ps`/`stats`; segredos redigidos |
| Serviços desta máquina (`GET /api/local`) | `systemctl --user show` das unidades de `[local] units` (padrão: `cliproxy`, `hx-shim`, `shim`, `ai-memory`, `hx-memoria.timer`), sonda HTTP de cada uma (`[local.health]`) e `journalctl --user -u <unidade> -n 20` | estado, CPU (delta de `CPUUsageNSec`), memória, saúde (HTTP < 500 = de pé; 401 = exige chave), log redigido; ausente = "não instalado"; `shim.service` ativo junto do `hx-shim.service` = "⚠ legado" (ADR-0046 do hx); cache de 10 s. Na caixa ³ do painel, na VM `local`; `c` copia `journalctl --user -u <unidade> -f` |
| Banco do ai-memory (ADR-0022 do hx, emenda de 2026-10-19) | `$AI_MEMORY_DATA_DIR` ou `~/.local/share/ai-memory` (`[local] ai_memory_dir`): `db/memory.sqlite` + `-wal`, aberto por `bun:sqlite` com `{ readonly: true }` | tamanho do banco e do WAL, total de observações e fatia do `post-tool-use` no volume; só contagens, nunca o conteúdo de uma linha; ⚠ com WAL > 50 MB ou `post-tool-use` > 50%; contagens em cache por 60 s e volume por 10 min. Linha fixa no topo da caixa ³ e no detalhe do `ai-memory` |

Eventos relevantes de `events.jsonl`: `run_start` (`task`), `phase_done` (`phase`, `ok`),
`llm_call` (`model`, `inTokens`, `outTokens`, `usd`), `tool_call` (`tool`, `result` começando
com `ERROR:`/`BLOCKED:`; runs antigos usam `ERRO`/`BLOQUEADO`), `validation` (`passed`), `review` (`approved`), `run_interrupted`,
`run_end` (`outcome`, `spend` com `usdEquivalent`, `tokens`, `cacheHitRate`, `elapsedS`).
Um run sem `run_end` está em andamento ou foi morto.

## Arquitetura

- **Só TUI + API, sem interface web.** A interface é a TUI em Go (Bubble Tea), em `tui/`;
  `tui/launcher.go` sobe `bun src/server.ts` quando a API não responde (`--spawn`). O servidor
  Bun (`Bun.serve`) é só API: rotas `GET /api/...`; qualquer rota fora de `/api` responde 404
  em JSON. Bun puro: nenhuma dependência de runtime no lado TypeScript.
- `src/sources/` — leitores puros de arquivos (recebem caminhos; nada de caminho fixo).
- `src/vms/`, `src/proxy/`, `src/sessions/`, `src/aggregates/` — coletores e agregados, com
  SSH, `fetch`, journal e leitores de `/proc` **injetáveis** (testáveis sem rede).
- `src/server.ts` — rotas `GET /api/...` (backend da TUI); porta padrão `4317`. Três ações sobre
  um run passam pelo CLI do hx (ADR-0039 do hx): `POST /api/projects/<p>/runs/<id>/pause`,
  `POST …/continue` e `DELETE /api/projects/<p>/runs/<id>[?force=1]`, com resposta `{ ok, message }`.
- Sessões do Claude Code e gastos (ADR-0040 do hx): `GET /api/cc-sessions[/<id>]` (sessões com os
  runs do hx que começaram e o total CC + hx; o detalhe do run traz `ccSession`), `GET
  /api/gastos?period=today|24h|7d|all` (total, delta, CC, hx por desfecho, por modelo com série
  horária, mais caros, desperdício), `GET|POST /api/gastos/resumo[?force=1]` (resumo e até 3
  sugestões por um modelo barato pelo proxy do hx; só números agregados; histórico em
  `$HX_HOME/observatorio/resumos.jsonl` com memória compactada) e `GET /api/gastos/resumos`. O
  hub de sessões ativas usa os projetos configurados mais os do registro central. `[gastos]` no
  `observatorio.toml` escolhe o modelo, as reservas, o limiar, o orçamento e a janela.
- Receptor OTLP (emenda de 2026-10-09 do ADR-0040): sobe com a API (também no `hx observatorio
  serve`) em porta própria, só localhost, corpo ≤ 1 MB, sem dependências. `cc-sessions` e `gastos`
  usam os tokens e o custo por modelo do OTel quando a sessão os tem (`fonte: "otel"`, com a
  divisão por `query_source`) e a statusline como reserva (`fonte: "statusline"`). `hx cc install
  --otel` liga a telemetria no `.claude/settings.json` do projeto.
- Referência do delta de Gastos: `GET /api/gastos?since=change|period|yesterday|visit` (última
  mudança, início do período, ontem 00:00, última vez que abri) e `POST /api/gastos/visita` (a TUI
  grava o total de cada período ao sair, em `$HX_HOME/observatorio/ultima-visita.json`).
- TUI: `g` abre Gastos (←/→ período, `r`/clique no botão gera o resumo, `R` força, `h` histórico,
  j/k e Enter abrem um run caro, `b` troca a referência do delta, `A` abre o dashboard); `A` no painel ou em
  Gastos abre o dashboard de agregados dos últimos 10 dias (por projeto, agentes, ferramentas e skills com taxa
  de falha; `p` alterna geral → cada projeto → geral, com `GET /api/aggregates?projeto=`), e Esc volta a quem o
  abriu (painel ou Gastos); os agregados só aparecem ali. A borda de baixo da primeira caixa visível do painel
  resume as falhas de 7 dias (`GET /api/aggregates?dias=7`, pedido ao abrir e no máximo a cada 60 s): `7d: runs ✗
  12% (3/25) · ferramentas ✗ 2,1% · LLM ✗ 0,4%` (✓ em 0, – sem denominador), encurtado até caber (tira a dica de
  teclas se preciso) e ausente enquanto carrega ou no erro; `C` abre as sessões do Claude Code; o
  detalhe do run tem a caixa "Sessão do Claude Code". O mouse fica ligado (só cliques). Na lista de
  runs, `B` agrupa por branch/worktree (cabeçalho com branch, worktree, runs, US$ e `● principal`,
  `✓ integrada` ou `○ em aberto`); a lista da API traz `mainCheckout` e `branchMerged` (`git merge-base
  --is-ancestor` da ponta do worktree contra o HEAD do checkout principal, com cache por par de shas).
- Aba **etapas** do detalhe do run (`8`; abre por padrão nos runs de workflow): um card por etapa num trilho
  vertical — fase do workflow ou, num run agêntico, delegação — com agentes, modelos, chamadas, ferramentas,
  tokens, custo e erros, e o que a etapa decidiu: portões (✓/✗/–), veredito e juízes da revisão, critérios,
  laço de correção e a próxima fase (`→`, ou `↻` quando o laço volta). Num run agêntico o trilho é a árvore
  das delegações (gerente → implementer → reviewer, recuo por profundidade com `├──`/`└──`/`│`; irmãos com
  janelas sobrepostas, como os filhos de um `spawn_team`, levam `∥`). Na tela larga, à direita, os eventos da
  etapa selecionada; `j/k` escolhe, `Enter` abre a etapa na aba "tudo". Os dados vêm de `steps` no detalhe do
  run (`src/sources/steps.ts`, montado dos eventos brutos e guardado no cache junto da linha do tempo).
- Caixa **⁴sessões** do painel: cada run do hx ativo mostra `projeto · nome` (o nome curto do run: último
  `run_named`, senão o derivado da tarefa), o mini-trilho do fluxo (`I✓V✗C✓V▶`) e a etapa atual (`▶ etapa
  (agente)`, ou `‖ pausado`); `GET /api/sessions` traz `name`, `stage`, `phases`, `phaseOk` e `paused` em cada
  sessão hx (mesmas regras do resumo do run). Sessões do Claude Code ficam sem essas colunas. No modo `!` (runs
  concluídos) entra o trilho final com ✓/✗. Em caixa estreita o trilho é a primeira coluna a sair; a etapa só
  sai depois de tokens, sparkline e cache.
- Tela **ao vivo** (`V` no painel e na tela de runs): um card por run em andamento de todos os projetos
  (`GET /api/runs/live`: os runs `running` e os pausados, com `project`, `inFlight` e `lastTool`; fica de
  fora o run mudo há mais de um dia sem pausa, o mesmo corte do alerta `run_abandonado`). O card mostra
  projeto, nome, ⎇ branch, ⏱ tempo, `▶ etapa (agente)`, o mini-trilho, a chamada em voo ou a última
  ferramenta, o último evento (⏸ mudo há mais de 3 min) e US$; ‖ marca o pausado. 1 coluna abaixo de 100
  colunas, 2 até 159, 3 acima; atualiza a cada 2 s; Enter abre o detalhe do run e Esc volta.
- Aba **critérios** do detalhe do run (`0`): um item por critério da revisão por critério (ADR-0043 do hx) com
  o status final (✓/✗/–), a rodada em que passou (ou há quantas rodadas falha), o trilho por rodada e onde os
  juízes do painel discordaram; sem ledger, a aba explica por quê. Os dados vêm de `criteria` no detalhe do run
  (`src/sources/criteria.ts`: `review_ledger` + `review_panel` + as tabelas das notas do `review`; `null` sem
  ledger), guardado no cache junto da linha do tempo.
- `src/cli.ts` — os mesmos dados no terminal.
- Configuração em `observatorio.toml` (raízes de projetos, raiz do hx, porta); a chave do
  proxy só por variável de ambiente `HX_PROXY_KEY`.

## Regras

- **Nunca** ler `.env`, `config.yaml` do proxy nem imprimir/servir a chave. Do auth-dir só os
  nomes dos arquivos; o auth-dir vem de `auth_dir` no `observatorio.toml`, nunca do `config.yaml`.
- O resumo de gastos manda ao modelo só números agregados, ids curtos de run, desfechos, nomes de
  projeto e os resumos anteriores: nunca tarefa, prompt, código, caminho ou conteúdo de arquivo.
- Só leitura: o observatório nunca escreve nas fontes. Pausar, continuar e apagar um run é o hx
  que faz (`hx pause|continue|runs rm`, argv explícito); a TUI usa `p` e `d` (com `y/N`).
- Remover um projeto também é o hx (`hx projects rm <raiz> [--runs] [--force]`, `hx projects show`;
  ADR-0039 do hx): na lista de projetos da TUI, `d` tira o projeto do observatório (os runs ficam no
  disco), `D` tira e apaga os runs (só `.ai/runs`; com runs vivos, pede uma segunda confirmação) e
  `H` lista os ocultos (Enter mostra de novo). Esquecidos e ocultos saem de `GET /api/projects`;
  `GET /api/projects?hidden=1` os lista. Esquecer um projeto git leva junto os worktrees dele
  (`git worktree list --porcelain` na raiz, mesmo fora da pasta): somem da lista e, com `--runs`,
  têm os runs apagados; raiz que não existe mais cai no comportamento de só esconder a raiz.
- Erros agrupados do detalhe do run: cada grupo guarda a contagem e todas as ocorrências distintas
  (seq, hora, mensagem completa), no máximo 50 por grupo, com a nota "+N" para o excedente. Com o
  painel focado (Tab), Enter abre o grupo numa lista de ocorrências (j/k movem), Esc fecha, `y`
  copia só a ocorrência selecionada; com o grupo fechado, `y` copia o grupo com todas as ocorrências
  e `Y` copia o run com todos os grupos (cada um com as ocorrências).
- Arquivo malformado (linha JSON quebrada, run sem `report.json`) não derruba nada: vira um
  aviso no item afetado.
- Testes com `bun:test` e fixtures congeladas em `test/fixtures/` (sem depender da máquina).

## Roteiro (cada item é uma tarefa para o hx)

| # | Entrega |
|---|---|
| F1 | Leitor de runs: `RunSummary` a partir de `events.jsonl`/`report.json` + `bun src/cli.ts runs <raiz>` |
| F2 | API: `GET /api/runs`, `GET /api/runs/:id` (linha do tempo de eventos) |
| F3 | ~~Interface web: lista de runs e detalhe com linha do tempo~~ — **removida na F7** |
| F3b | TUI: projetos → runs → linha do tempo no terminal (também por `ssh`/`tmux` num servidor); começou em Ink e hoje é a TUI Go em `tui/` |
| F4 | Evals: tentativas, taxa de aprovação por caso, `oracleFailures`, comparação entre baselines |
| F5 | Saúde do ambiente: sondas do CLIProxy, Langfuse, ai-memory e sistema; VMs da Oracle (`planner`, `oficina`) pela Tailscale com SSH somente leitura (carga, memória, disco, serviços) e alerta de risco de recuperação por ociosidade do Always Free (CPU, rede e memória < 20% no p95 por 7 dias); `GET /api/health`; cartão na TUI |
| F6 | Agregados e alertas: custo por dia, falhas mais comuns, run sem `run_end` há mais de 30 min |
| F7 | Remoção da interface web: só TUI + API |
