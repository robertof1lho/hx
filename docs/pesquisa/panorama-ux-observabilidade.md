# Panorama — UX de observabilidade e gestão de sessões de agentes LLM

Insumo para o desenho do **observatório** (app web Bun + TUI Go/Bubble Tea) sobre runs do `hx`.
Data da pesquisa: 2026-10-05. Kitaru (ZenML) fora de escopo (outro pesquisador).

**Convenção de evidência**
- **[F]** fato verificado — lido na página citada (docs, README, changelog) nesta pesquisa.
- **[F*]** fato reportado por resumo de busca ou por fonte secundária; página primária não aberta/abriu com 403. Tratar como provável, não confirmado.
- **[I]** inferência minha (aplicação ao hx, leitura de padrão). Não é afirmação sobre o produto.

Limitação: não vi screenshots/vídeos diretamente (o fetch devolve texto); descrições de layout vêm do texto das docs. Phoenix (arize.com/docs) devolveu 403 — só há [F*] para ele.

---

## 1. Plataformas de observabilidade LLM

### Langfuse
- **Sessions** [F] — agrupa traces por `sessionId`; oferece "simple session replay of the entire interaction", link público compartilhável, bookmark e anotação via scores (inclusive scores em nível de sessão via SDK/API). https://langfuse.com/docs/observability/features/sessions
- **Trace view redesenhada** (mar/2025) [F] — toggle **Tree/Timeline** com métricas e scores equivalentes nos dois modos; settings para mostrar/esconder scores, comentários, métricas; color coding; busca de observações por tipo, ID ou nome. https://langfuse.com/changelog/2025-03-19-new-trace-view
- **Timeline view** [F*] — para gargalos de latência e paralelismo. https://langfuse.com/changelog/2024-06-12-timeline-view
- **Filtro por log level** dentro do trace [F*]. https://langfuse.com/changelog/2025-02-10-trace-log-level-filter
- **"Langfuse for Agents"** (nov/2025) [F] — (a) ferramentas disponíveis listadas no topo de cada generation, clicáveis para ver definição; tool calls no Chat UI com argumentos e call IDs; (b) **Log View**: concatenação de todas as observações do trace, "skim every agent step just by scrolling", com Ctrl/Cmd+F no trace inteiro; (c) tipos de observação (tool, agent, embedding…); (d) **Agent Graph GA**. https://langfuse.com/changelog/2025-11-05-langfuse-for-agents
- **Agent graph** [F] — inferido de timings e aninhamento das observações (ou da integração LangGraph). Dois modos: **Aggregated** (passos com mesmo nome viram um nó com contador) e **Expanded** (cada chamada é um nó). https://langfuse.com/docs/observability/features/agent-graphs
- Em andamento [F*]: issue pedindo **flame graph** (https://github.com/langfuse/langfuse/issues/16219) e PR tornando o grafo uma visão no mesmo switch tree/timeline (https://github.com/langfuse/langfuse/pull/17537).

### LangSmith (threads, run tree, Studio)
- **Lista de threads** [F] — colunas: first input, last output, start time, nº de turnos, latência P50/P99, tokens, custo, feedback score; painel lateral com agregados do projeto (contagem, tokens, taxa de erro, percentis). https://docs.langchain.com/langsmith/threads
- **Detalhe da thread** [F] — três visões: **Trajectory** (chat com tool calls e atividade de subagentes por turno), **Turns** (cards por turno), **Details** (run com inputs/outputs/metadata/timing/erros/child runs, mantendo o contexto da thread). Atalhos **T** e **D** alternam. Filtros salvos. Mesma URL.
- **Run tree / waterfall** [F*] — trace = árvore de runs; waterfall com indentação = aninhamento e barra = duração; atraso de ingestão < 5 s. Fontes secundárias: https://theneuralbase.com/langsmith/learn/beginner/the-trace-waterfall-understanding-the-timeline/
- **Studio** [F*] (resumo de busca sobre docs oficiais) — vê e edita o estado de threads; **Fork** após editar a saída de um nó (cria run a partir do checkpoint); **Re-run from here** sem editar; Graph mode (nós, estados intermediários) vs Chat mode. https://docs.langchain.com/langsmith/use-studio ; time travel: https://docs.langchain.com/oss/python/langgraph/use-time-travel
- Estados de thread Interrupted/Completed/Error com ações inspect/modify/resume/cancel [F*, fonte terciária]: https://deepwiki.com/langchain-ai/langgraph-studio/6.2-interrupts-and-human-in-the-loop

### Arize Phoenix ([F*] — docs devolveram 403)
- Aba **Sessions** agrupa traces por `session.id`; ordenar/filtrar por duração, nº de traces, user ID, tokens; detalhe mostra a conversa com input/output por turno; cada trace é um "turno" com sua árvore de spans. https://arize.com/docs/phoenix/tracing/llm-traces/sessions
- Toolbar de feedback por turno (👍/👎 vira anotação `user_feedback` no trace) e painel de anotação completo. https://arize.com/docs/phoenix/release-notes/05-2026/05-15-2026-session-feedback-and-atif
- Sessions via CLI/REST (fev/2026). https://arize.com/docs/phoenix/release-notes/02-2026/02-27-2026-cli-sessions-and-rest-api

### W&B Weave
- [F] Três painéis: lista de traces ordenável (esq.), árvore (centro), detalhe da op (dir.). Quatro visões: **Traces** (hierarquia com custo, tempo e status por op), **Code composition** (caixas aninhadas), **Flame graph** (seleciona frame para isolar sub-trace), **Graph** (pai/filho). Navegação por teclado Cmd/Alt+setas; filtro regex por nome/tipo; **scrubbers**: Timeline, Peers, Siblings, Stack, Path. Detalhe em abas Call / Code / Feedback / Scores / Summary. https://docs.coreweave.com/weave/guides/tracking/trace-tree

### Braintrust
- [F] Logs com visões **Traces** (raiz por linha), **Spans**, **Logs**; agrupar traces por metadata/tags para seguir multi-turno. Trace viewer com **Timeline** e **Thread**. **Live tail** (stream de novas linhas). Colunas customizadas por expressão SQL; densidade de tabela; views prontas: all, non-errors, errors, LLM errors, unreviewed, assigned to me. Busca full-text + expressões de filtro + janela de tempo; **Loop** (consulta em linguagem natural); export CSV/JSON; atribuir trace a revisor. https://www.braintrust.dev/docs/guides/traces/view
- [F*] **Comparação de experimentos**: baseline alinha casos e adiciona deltas de score em cada linha (verde melhora / vermelho regressão); **diff mode** de saídas, scores, tempo e tokens; ordenar por regressões; layouts List/Grid/Summary; durante diff só a trace view padrão funciona. https://www.braintrust.dev/docs/evaluate/compare-experiments

### AgentOps
- [F] Lista de sessões com métricas; chat-history view das LLM calls; gráficos por tipo de evento e duração; **Session Waterfall**: à esquerda linha do tempo de LLM calls, actions, tool calls e **errors**; à direita detalhe do evento selecionado (prompt/completion). **Session Overview** (meta-análise de todas as sessões) e **Session Drawer** (navegação rápida). https://docs.agentops.ai/v2/usage/dashboard-info
- [F*] "Time travel debugging" (snapshots para rebobinar e reexecutar) aparece em fontes secundárias, não confirmado em doc primária: https://inference.net/content/agentops-alternatives/

### Laminar
- [F] **Transcript view** (padrão): execução como conversa — inputs, turnos LLM, tool calls, invocações de subagente em ordem de leitura; **cada subagente colapsa num card** com nome, duração, tokens/custo, prompt de entrada e preview da saída. **Tree view**: ramos colapsáveis, duração em toda linha, tokens/custo nas LLM spans, virtualizada, **minimap sincronizado**. **Timeline**: barras coloridas, zoom, agulha de hover, seleção por arrasto, **playhead de sessão** opcional. Painel de detalhe à direita em todas as visões; painel de metadata JSON com busca/cópia; **Chat with Trace** (resumo por IA com chips clicáveis que levam ao span citado); editor SQL com query pré-preenchida. https://laminar.sh/docs/platform/viewing-traces
- [F] README: "custom realtime engine for viewing traces as they happen", busca full-text, dashboards com SQL, **Signals** (extração de falhas/desfechos com alerta Slack), UI de anotação. https://github.com/lmnr-ai/lmnr ; Debugger para "replay runs" citado em https://laminar.sh/docs/tracing/introduction

### Opik (Comet)
- [F*] Trace → span; **thread** = traces de uma conversa/fluxo multi-turno; botão **"Show Agent Graph"** na sidebar do trace (definição do grafo logada pelo SDK). https://www.comet.com/docs/opik/tracing/concepts ; https://www.comet.com/docs/opik/tracing/log_agent_graphs

### Helicone
- [F] Sessions com hierarquia por **path** (`/abstract/outline/lesson-1`) definido pelo cliente — agrupa por conceito, não por cronologia; unifica LLM calls, consultas a vetor e tool calls; filtro por nome de sessão. Doc não detalha custo na sessão. https://docs.helicone.ai/features/sessions

### Pydantic Logfire
- [F] **Live view**: histograma de spans no tempo (clicar salta para o momento), indicador de conexão/erro de query, filtros de visibilidade (level, service, scope, tags), lista de traces com `+` para expandir filhos; busca via `/` com **SQL WHERE** com autocomplete, ou pergunta em linguagem natural convertida em SQL; painel de detalhe (exceção com traceback, IDs fixados, abas Arguments/Attributes/Exception, orientação do painel alternável). https://pydantic.dev/docs/logfire/observe/live/
- [F*] **Pending spans**: span emitido no início (sem duração) para aparecer ao vivo antes de terminar. https://logfire.pydantic.dev/docs/concepts/ ; Explore = SQL livre: https://logfire.pydantic.dev/docs/guides/web-ui/explore/
- [F*] **LLM Panel** ativa ao detectar atributos `gen_ai.*`: conversa, args de tool, tokens e custo por request. https://pydantic.dev/logfire

### HoneyHive
- [F] Cada sessão abre painel lateral com **cinco visões**: Tree, Timeline, Graph, **Trajectory**, Thread; tokens por evento e métricas de sessão; tool calls (Bash, Edit, Read, Grep do Claude Code) com args/resultado/duração; funis de ROI com sinais tipo taxa de merge. https://www.honeyhive.ai/post/honeyhive-for-coding-agents
- [F*] Graph agrega chamadas repetidas; **Trajectory** plota cada span como bolha numa grade categoria × passo ("impressão digital" da sessão). https://docs.honeyhive.ai/v2/tracing/introduction (página aberta só confirma a Tree view)

---

## 2. Gerenciadores de sessão / dashboards de agentes de código

### opcode (ex-Claudia)
- [F] Navegador de projetos/sessões de `~/.claude/projects/` com busca e **resume**; **timeline de checkpoints** com ramificação, restore em um clique, **fork** a partir de checkpoint, **diff entre checkpoints**; dashboard de uso (custo em tempo real, tokens por modelo/projeto/período, gráficos, export); agentes customizados com histórico de execução e execução em background. https://github.com/winfunc/opcode

### Conductor
- [F] "Each task gets its own workspace, branch, files, terminal, diff, and review path"; roda Claude Code, Codex, Cursor e OpenCode em paralelo; fluxo: revisar diff → abrir PR → merge → **arquivar workspace**; páginas de diff viewer e **Checks**. Checkpoints/revert e indicadores de status mencionados de forma genérica. https://www.conductor.build/docs/ (subpáginas: /docs/reference/diff-viewer, /docs/reference/checks, /docs/concepts/parallel-agents)

### Crystal → Nimbalyst
- [F] Crystal (sessões Claude Code/Codex paralelas em worktrees) foi **descontinuado em fev/2026** em favor do Nimbalyst. https://github.com/stravu/crystal

### vibe-kanban
- [F] Board kanban de issues; cada workspace dá ao agente branch, terminal e dev server; **diff com comentários inline que voltam como feedback ao agente**; preview com devtools; troca entre 10+ agentes; PR com descrição gerada; view de logs. **Repositório anuncia sunsetting.** https://github.com/BloopAI/vibe-kanban

### Claude Squad (TUI — referência direta para Bubble Tea)
- [F] Lista de sessões + abas **preview/diff** (Tab alterna); j/k; `n`/`N` nova (com/sem prompt), `D` encerra, `Enter`/`o` anexa, `Ctrl-Q` desanexa, `c` checkout (commit e pausa), `r` resume, `s` commit+push, `?` ajuda; worktree por sessão; `--autoyes`. https://github.com/smtg-ai/claude-squad

### Sculptor (Imbue)
- [F] Workspace isolado por tarefa, terminal integrado, aba Changes/diff, PR com status, vários agentes por workspace, biblioteca de skills. https://github.com/imbue-ai/sculptor

### Omnara
- [F] README atual descreve dashboard web por projeto/agente, conector Slack e RBAC (manager/operator/viewer); não detalha notificações/aprovações (produto parece ter pivotado). https://github.com/omnara-ai/omnara

### Happy
- [F] Cliente mobile/web para Claude Code/Codex: lista de sessões em tempo real, **push quando o agente pede permissão ou erra**, aprovar permissão do celular, trocar de dispositivo "with one keypress", voz, E2E. https://github.com/slopus/happy

### ccusage e Claude-Code-Usage-Monitor (CLI/TUI de custo)
- [F] ccusage: relatórios `daily`, `monthly`, `session`, `blocks` (janelas de 5 h, com monitoramento ativo); tabela colorida que **vira compacta abaixo de 100 colunas**; `--breakdown` por modelo; tokens de cache criação/leitura separados; `--since/--until`; JSON; statusline. https://github.com/ryoppippi/ccusage
- [F*] Usage Monitor: atualiza a cada 3 s, barras de progresso de tokens e tempo, **burn rate** e previsão de quando o bloco se esgota. https://github.com/Maciek-roboblog/Claude-Code-Usage-Monitor/blob/main/README.md

### "agent-trace" (vários projetos homônimos)
- [F] **ehamiter/agent-trace** (TUI): duas colunas (lista | transcript), Tab alterna foco, `/` busca FTS5 com `n/p`, `w` agrupa por worktree, toggles `t` (tool events), `u` (inputs abortados), `e` (eventos não-mensagem), `s` (fonte), `x` exporta Markdown, `c` copia snippet de PR, **`r` retoma via `claude --resume`**, `?` ajuda. https://github.com/ehamiter/agent-trace
- [F] **luoyuctl/agenttrace** (TUI Rust): overview agregado, **lista de sessões críticas ranqueadas**, detalhe com health/custo/falhas de tool, painel de diagnóstico (latência, pressão de contexto, **retry loops**, tools lentas); nível de confiança dos dados; relatórios JSON/MD/HTML, **gates de CI com baseline**. https://github.com/luoyuctl/agenttrace
- [F] **Siddhant-K-code/agent-trace**: replay em TUI/HTML, `watch` ao vivo, custo por provedor/modelo, `compare` entre runs com veredito de regressão, `why` (cadeia causal), `explain` (resumo por fase sem LLM), `timeline` com contagem de retries, **watchdog** que para o agente ao estourar custo/tempo. https://github.com/Siddhant-K-code/agent-trace

### OpenHands
- [F*] GUI com Chat Panel e abas **Changes**, VS Code, Terminal, App, Browser (não interativo); Esc pausa o agente na CLI. https://docs.openhands.dev/openhands/usage/key-features ; pause/resume no SDK: https://docs.openhands.dev/sdk/guides/convo-pause-and-resume
- [F*] Issue relata que conversas ociosas aparecem iguais às ativas — exemplo de anti-padrão de status. https://github.com/OpenHands/OpenHands/issues/16752

### Devin
- [F] Aba **Progress** unifica comandos de shell, edições e atividade de browser; clicar num passo mostra o detalhe; Shell com histórico, IDE VS Code para revisar e **assumir o controle**, Browser interativo; **side chats** somente-leitura sem interromper o trabalho principal; parar → assumir → retomar. https://docs.devin.ai/work-with-devin/devin-session-tools
- [F*] "Follow Devin" e navegação por timeline (comandos posteriores em cinza; clicar num anterior volta àquele ponto) — fonte secundária: https://fast.io/resources/devin-session-tools-guide/

### GitHub Copilot — sessões de agente
- [F] VS Code: lista de sessões como hub com status, tipo e arquivos alterados; agrupamento por workspace, período ou grupos custom; **badge com contagem de sessões que pedem atenção** (resultado não lido, input pendente, CI falhando); filtro padrão só ativas (ajustável para concluídas/arquivadas/externas); modos compacto e side-by-side; ações pin, archive/mark done, delete, **fork**, abrir em aba, rename. https://code.visualstudio.com/docs/agents/run/sessions/manage-sessions
- [F] GitHub: página de agentes lista sessões; log mostra raciocínio e tools, progresso, **tokens e duração**; **steering** por prompt que entra após a tool call atual; "Stop session" preserva commits já enviados. https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/track-copilot-sessions

### Execução durável: Temporal, Inngest, Trigger.dev
- **Temporal** [F] — lista com filtros (status, ID, tipo, datas, search attributes), datas UTC/Local/Relativa, **Saved Views** (até 20, compartilháveis por URL, editor de query bruta); detalhe com History em 4 modos **Timeline / All / Compact (agrupado) / JSON**, pending activities, relacionamentos (pai/filho); ações cancel, signal/update, **reset**, terminate, iniciar nova com valores pré-preenchidos. https://docs.temporal.io/web-ui
- **Inngest** [F*] — waterfall com marcadores 0–100%; cabeçalho com Rerun/Cancel/Invoke; **Rerun from step**: seleciona o passo no trace → novo run, passos anteriores memoizados, o selecionado e os seguintes reexecutam; pode sobrescrever inputs. https://www.inngest.com/docs/platform/manage/rerun-function-runs ; https://www.inngest.com/docs/platform/monitor/traces
- **Trigger.dev** [F*] — run page em tempo real (OTel) com trace e logs; **Replay** = cópia do run com mesmo payload na versão mais recente, payload editável; bulk replay/cancel; inspector com abas e timeline de eventos. https://trigger.dev/docs/replaying ; https://trigger.dev/changelog/run-page-inspector

---

## 3. Fontes adicionais (padrões e princípios)

1. **Hamel Husain — interface de revisão custom** [F]: renderização específica do domínio (código com highlight), **progresso "Trace 45 of 100"** e hotkeys, filtro por metadata e busca, **surfacing de traces sinalizados por guardrails/CI/avaliadores**, botões de ação rápida (dataset, bug, re-run), metadata no lugar, "keep your annotation interface minimal". https://hamel.dev/blog/posts/evals-faq/what-makes-a-good-custom-interface-for-reviewing-llm-outputs.html
2. **Victor Dibia — 4 princípios UX multiagente** [F]: descoberta de capacidade; **observabilidade/proveniência** (plano estruturado, passos, duração, custo); **interruptibilidade** (pausar/retomar/cancelar sem perder progresso); **delegação ciente de custo/risco** (auto-aprovar seguro, aprovação explícita para irreversível). https://newsletter.victordibia.com/p/4-ux-design-principles-for-multi
3. **disler/claude-code-hooks-multi-agent-observability** [F]: stream de eventos ao vivo com auto-scroll (com override manual), **cor por sessão como borda esquerda**, filtros app/sessão/tipo de evento, **pulse chart** de densidade (1/3/5 min), **swim lanes por agente**, HITL para pedidos de permissão. https://github.com/disler/claude-code-hooks-multi-agent-observability
4. **OpenTelemetry GenAI — agent spans** [F*]: `invoke_agent` (run), `chat`, `execute_tool`, atributos `gen_ai.*` (modelo, tokens, nome do agente/tool, conversation id); estabilidade "Development". https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-agent-spans.md
5. Comparativos de mercado (contexto, não verificados): https://arize.com/blog/best-ai-observability-tools-for-autonomous-agents-in-2026/ ; https://latitude.so/blog/15-ai-agent-observability-platforms-2026-agentic-complexity

---

## 4. Catálogo de padrões transversais

### 4.1 Essenciais (presentes em quase todos)

| Padrão | Exemplos | Para o hx [I] |
|---|---|---|
| **Lista → detalhe em painel lateral** (mestre-detalhe, 2–3 colunas) | Weave (lista/árvore/detalhe), Laminar, HoneyHive, Logfire, Claude Squad, agent-trace | Lista de runs de `.ai/runs/*`; detalhe = eventos do `events.jsonl` |
| **Árvore hierárquica** de spans/runs com colapso | Langfuse, LangSmith, Weave, Laminar, HoneyHive | `delegate_done/child_done` + span ids → árvore gestor→filhos |
| **Timeline/waterfall** (barra = duração) | Langfuse, AgentOps, Laminar, HoneyHive, Inngest, Braintrust | Barras por `phase_done`/`llm_call`/`tool_call`; em TUI, barras com blocos Unicode |
| **Visão "conversa/transcript"** ao lado da árvore | LangSmith Trajectory, Laminar Transcript, Langfuse Log View, HoneyHive Thread, Braintrust Thread | Transcript linear do run, legível por humano |
| **Custo e tokens inline** por nó e agregado por sessão | LangSmith (colunas), Laminar (tokens/custo nas LLM spans), Weave (custo por op), ccusage, GitHub (tokens/duração) | `usd`, tokens, `cacheHitRate` no cabeçalho e por `llm_call` |
| **Status visível** (rodando/ok/erro) na lista | VS Code, Weave, Conductor, Temporal | `outcome` (`completed`/`halted_*`) + `failureClass` como badge |
| **Filtros + busca** (texto, campos, tempo) e **views salvas** | Braintrust (views prontas: errors, unreviewed), Temporal Saved Views por URL, LangSmith saved filters, Logfire `/` | Filtros por outcome/failureClass/modelo/data; views no query string |
| **Diff de mudanças** do run | Conductor, vibe-kanban, Claude Squad (aba diff), Sculptor, opcode (entre checkpoints), OpenHands Changes | `git diff` dos commits do run |
| **Atalhos de teclado** e ajuda `?` | LangSmith (T/D), Weave (Cmd+setas), Logfire (`/`), Claude Squad, agent-trace | Essencial na TUI; espelhar no web |

### 4.2 Diferenciais (presentes em poucos)

| Padrão | Exemplos | Para o hx [I] |
|---|---|---|
| **Retomar/reexecutar a partir de um passo** (fork de checkpoint, rerun from step, reset) | LangSmith Studio (Fork / Re-run from here), Inngest (Rerun from step), Temporal (reset), Trigger.dev (Replay com payload editável), opcode (fork de checkpoint) | `hx resume` no run interrompido; "retomar da fase N" se o hx tiver checkpoint por fase |
| **Grafo de agentes agregado vs expandido** | Langfuse (Aggregated/Expanded), HoneyHive Graph, Opik "Show Agent Graph" | Grafo gestor→filhos; agregado por papel de agente |
| **Subagente colapsado em card-resumo** (nome, duração, tokens/custo, prompt, preview) | Laminar Transcript | Linha de filho na árvore com custo/outcome do `child_done` — ótimo para TUI |
| **Live tail / pending spans / tempo real** | Braintrust Live tail, Logfire pending spans, Laminar realtime, Trigger.dev, Copilot | Tail do `events.jsonl` (fs watch) → SSE no web, `tea.Tick`/watch na TUI |
| **Ranqueamento de sessões problemáticas / saúde** (retry loops, contexto, tools lentas) | luoyuctl/agenttrace, Laminar Signals, Hamel (surfacing de flags) | Lista "precisa de atenção": `halted_*`, tool `ERROR:`/`BLOCKED:`, review rejected |
| **Badge de atenção** (não lido, input pendente, CI falhando) | VS Code agent sessions, Happy (push em permissão/erro) | Contador de runs halted/rejected não vistos |
| **Comparar runs / experimentos** com deltas coloridos | Braintrust (baseline, diff mode, ordenar por regressão), Siddhant agent-trace `compare` | Comparar dois runs: custo, fases, outcome, diff de código |
| **Pergunta em linguagem natural / SQL sobre traces** | Logfire (NL→SQL), Braintrust Loop, Laminar Chat with Trace e SQL | Opcional; uma query local (SQLite/DuckDB) cobre o essencial |
| **Steering / side chat sem interromper** | GitHub Copilot (steer após a tool call atual), Devin (side chats só-leitura) | Fora do escopo inicial se o hx não aceita input no meio do run |
| **Takeover / attach ao terminal** | Claude Squad (Enter/Ctrl-Q), Devin (assumir a IDE) | Attach ao processo `hx run` em curso, se houver PTY |
| **Watchdog / gate de custo** | Siddhant agent-trace watchdog, agenttrace gates de CI, Usage Monitor burn rate | Mostrar gasto vs orçamento e projeção |
| **Anotação/feedback humano por turno** | Phoenix 👍/👎, Langfuse scores, Braintrust atribuição a revisor | Nota local por run (ex.: arquivo ao lado de report.json) |
| **Visões exóticas**: flame graph, code composition, trajectory grid, minimap, scrubbers | Weave, HoneyHive Trajectory, Laminar minimap | Baixa prioridade |
| **Export/compartilhar** (link público, Markdown, HTML) | Langfuse public link, agent-trace `x`, agenttrace HTML | Export Markdown do run para colar em PR/ADR |
| **Arquivar/marcar como feito, pin** | VS Code, Conductor (archive) | Estado de triagem local |

### 4.3 Específico de TUI (evidência)
- Layout duas colunas lista|detalhe com Tab para foco e abas no detalhe (preview/diff) — Claude Squad [F], ehamiter/agent-trace [F].
- Toggles de uma tecla para densidade (mostrar/ocultar tool events, eventos não-mensagem) — agent-trace [F]; equivale às settings show/hide da Langfuse [F].
- Layout responsivo à largura: compacto abaixo de 100 colunas — ccusage [F].
- Ação de saída para o CLI nativo (`r` → `claude --resume`) — agent-trace [F]; Claude Squad `r` resume [F].
- Refresh periódico (3 s) com barras de progresso e burn rate — Usage Monitor [F*].

### 4.4 Anti-padrões / alertas
- Status ocioso igual ao ativo confunde o operador — issue do OpenHands [F*].
- Diff mode do Braintrust desliga Timeline/Thread [F*]: comparar e navegar em modos diferentes cobra um preço.
- Ferramentas desse nicho saem do ar rápido (Crystal descontinuado, vibe-kanban em sunsetting, Omnara pivotou) [F] — [I] sustenta ler os arquivos locais direto em vez de depender de um backend terceiro.

## 5. Leitura para o observatório [I]
- O mínimo útil: lista de runs (status/outcome, failureClass, custo, duração, modelo, nº de filhos) → detalhe com três abas **Transcript | Árvore/Timeline | Diff**, cabeçalho com spend/cacheHitRate/outcome e ações **resume / interromper / abrir no Langfuse / exportar MD**.
- O que diferencia o hx: a árvore gestor→filhos com card-resumo por filho (estilo Laminar), validation/review como marcos na timeline, e uma fila "precisa de atenção" (halted, BLOCKED, review rejected) no estilo do badge do VS Code.
- Não reimplementar o que o Langfuse já faz bem (flame graph, anotação, NL query): manter um link profundo para o trace no Langfuse.
