# Kitaru (ZenML): pesquisa para o observatório do hx

Data da pesquisa: 2026-10-05. Convenções: **[F]** é fato verificado, com URL ou caminho de código. **[I]** é inferência minha. "Não encontrado" quer dizer que procurei e não achei.

Fontes primárias usadas:
- Página do produto: https://www.zenml.io/product/kitaru
- Docs: https://docs.zenml.io/kitaru
- Repositório: https://github.com/zenml-io/kitaru (branch `develop`, clonado; tag `v0.21.0` também clonada)
- **UI compilada empacotada nos wheels do PyPI.** O código-fonte da UI fica em `zenml-io/zenml-frontend-monorepo`, que é privado (a API do GitHub devolve 404). O bundle, porém, vai dentro do wheel. Inspecionei:
  - v2: `kitaru==0.27.1`, bundle `kitaru-ui-v0.5.1`
  - v1: `kitaru==0.21.0`, bundle `kitaru-ui-v0.1.10`

  Desses bundles extraí as rotas TanStack Router, os textos da UI, os atalhos e os intervalos de polling (https://pypi.org/project/kitaru/).

---

## 0. Atenção: existem DOIS Kitarus

| | **Kitaru v1** (mar–jul 2026) | **Kitaru v2 / "the new Kitaru"** (ago 2026 →) |
|---|---|---|
| Proposta | Execução durável para agentes Python | Replay de traces de produção virando evals de regressão |
| Primitivas | `@flow`, `@checkpoint`, `kitaru.wait()`, replay a partir de checkpoint, retry, resume, cancel | Agent, Session, Node, Investigation, Cohort, Evaluator, Experiment, Replay, Job/Task, Worker |
| Fontes | Lançamento em 21/03/2026: https://www.zenml.io/blog/kitaru-open-source ; lançamento em 01/04/2026: https://www.zenml.io/blog/kitaru-launch ; Show HN: https://news.ycombinator.com/item?id=47520115 | Post de 18/08/2026: https://www.zenml.io/blog/introducing-the-new-kitaru ; página do produto atual |

- **[F]** A v2 diz: "Workers replace the old Stack concept" (https://www.zenml.io/blog/introducing-the-new-kitaru).
- **[F]** O CHANGELOG mostra o corte na série `0.22.0rc*` ("v2 SDK", "replacing the stale v1 CLI reference"). Ver https://github.com/zenml-io/kitaru/blob/develop/CHANGELOG.md.
- **[I]** Para o hx, a **v1 é a mais próxima em gestão de runs** (estados, wait/HITL, resume, retry, replay de checkpoint, diff). A **v2 é a mais próxima em revisão e comparação de sessões** (timeline de nodes, compare lado a lado, revisão com veredito por teclado, jobs). Vale aproveitar as duas.

---

## 1. O que é

### Posicionamento
- **[F] v2.** "Agent traces you can run, not just read" (descrição do repo, https://github.com/zenml-io/kitaru).
  - Na página do produto: "a debugger with a memory rather than another dashboard of spans". Ele convive com Langfuse/LangSmith, que continuam "your system of record" (https://www.zenml.io/product/kitaru).
- **[F] v1.** "durable execution for Python agents… not an agent framework or just tracing/observability", com "crash recovery, pause/resume for human/agent or webhook input, and replay from any checkpoint" (Show HN, https://news.ycombinator.com/item?id=47520115).

### Licença e modelo de negócio
- **[F]** Apache-2.0, self-hosted por padrão. Há versão gerenciada no ZenML Pro, com trial de 14 dias (página do produto; `gh api repos/zenml-io/kitaru` → `license: Apache-2.0`, 300 stars, criado em 2026-03-05).
- **[F]** Planos pagos a partir de US$ 399/mês por 500 execuções/mês (resultado de busca citando a ZenML; não verifiquei na página de preços).
- **[F]** A UI vem de um monorepo privado. O bundle compilado é distribuído no wheel Apache-2.0 (`FRONTEND-TESTING.md` no repo).

### Arquitetura
**v2 [F]:**
- Servidor FastAPI com SQL (alembic) e API REST `/api/v1/*`.
- **Workers** rodam no seu ambiente, fazem polling de tasks e executam replays, imports e avaliações.
- Há MCP server, CLI com saída JSON e skills para agentes de código (Claude Code, Codex, Cursor, Windsurf).
- Login local com `kitaru login --local` (Docker/Podman, localhost:8000).
- Fontes: README do repo; estrutura `src/kitaru/{server,worker,mcp,cli}`; https://www.zenml.io/blog/introducing-the-new-kitaru.

**v1 [F]:**
- Roda sobre o motor do ZenML: SQL, artifact store e "stacks" (local, Kubernetes, Vertex, SageMaker, AzureML, Modal).
- Dashboard próprio substituiu o do ZenML. O vocabulário foi reescrito: pipeline→flow, step→checkpoint, run→execution.
- Fontes: https://www.zenml.io/blog/kitaru-launch ; CHANGELOG (entrada "Native Kitaru terminal logging").

### O que cada versão rastreia
**v2 [F]:**
- **Sessões**: gravadas por adapter, importadas ou produzidas por replay.
- **Nodes**: `llm_call`, `tool_call`, `subagent_call`, `span`.
- **Avaliações, investigações, cohorts, experimentos, replays, jobs e tasks.**
- Fonte: https://docs.zenml.io/kitaru/core-concepts/agents-and-sessions.

**v1 [F]:**
- **Executions**, **checkpoint calls** (com histórico de tentativas), **waits pendentes**, **artifacts**, **logs** e **custo por checkpoint**.
- Fonte: `docs/book/guides/execution-management.md` @ v0.21.0, https://github.com/zenml-io/kitaru/blob/v0.21.0/docs/book/guides/execution-management.md.

### Recursos pedidos na tarefa

| Recurso | v1 | v2 |
|---|---|---|
| Execução durável | **[F]** sim | **[F]** não é o foco. O replay sempre reexecuta o agente desde o início: "There is no partial, mid-run cut point" (https://docs.zenml.io/kitaru/core-concepts/replay) |
| Checkpoints | **[F]** sim | **[F]** não |
| HITL | **[F]** `wait()` | **[F]** HITL virou *revisão humana* (veredito por sessão) |
| Replay | **[F]** sim | **[F]** sim |

---

## 2. Modelo de dados e ciclos de vida

### 2.1 v2: entidades (código em `src/kitaru/api_models/v1/*.py`, branch develop)

```
Agent ──< AgentVersion (run spec: command, cwd, env, secrets, timeout; capabilities: tools/MCP/skills; número 1,2,3 + display_version)
  │
  ├──< Session (origin: recorded|imported|replay; status; number por agente; agent_version_id; task_id; import_id;
  │        cost, tokens{input,output,cached_input,reasoning}, llm_call_count, tool_call_count, started/ended_at,
  │        external_id, imported_from, framework, adapter_version, error, metadata)
  │      └──< SessionNode (external_id, parent_external_id → árvore; links[{external_id, kind}]; trace_id;
  │               node_type: llm_call|tool_call|subagent_call|span; status; error; started/ended_at;
  │               inputs/outputs + seletores JSON-Pointer p/ texto, system prompt, reasoning;
  │               requested_model vs model (servido), model_provider, tokens, cost, model_params, tool_name, subagent_id)
  │      └──< Evaluation (evaluator × session → veredito tipado)
  │      └──< Annotation (seletor: node_id | path JSON-Pointer | span de caracteres)
  ├──< Investigation (status) ──< InvestigationSession (position, verdict, questions[key])
  ├──< Cohort ──< CohortVersion (imutável; delta add/remove sobre a anterior ou baseline_id)
  └──< Experiment (override: model/system prompt/user prompt/params; tool policy; evaluators — "locked on create")
          └──< ExperimentRun (cohort_version × agent_version) ──< Replay (1 por sessão; baseline_session → nova Session origin=replay)
Job ──< Task (kind: agent|evaluator|importer|analyzer) ← claimed por Worker (heartbeat)
Tag ── links ad hoc a sessions/cohorts/agent versions/experiments
```

Fontes [F]:
- `session.py`, `session_node.py`, `task.py`, `job.py`, `replay.py`, `experiment_run.py` e `investigation.py` no repo.
- https://docs.zenml.io/kitaru/core-concepts/cohorts
- https://docs.zenml.io/kitaru/core-concepts/experiments
- https://docs.zenml.io/kitaru/core-concepts/investigations

### 2.2 v2: estados (enums exatos, [F] código)

| Entidade | Estados | Terminais |
|---|---|---|
| Session / SessionNode | `in_progress`, `completed`, `failed` | completed, failed |
| Replay | `pending → evaluating → completed` / `failed` / `canceled` | os três últimos |
| ExperimentRun | `running`, `canceling`, `completed`, `failed`, `canceled` | — |
| Job | `pending`, `running`, `completed`, `failed`, `canceled` | — |
| Task | `pending`, `claimed`, `running`, `completed`, `skipped`, `failed`, `timed_out`, `canceled`, `abandoned` | todos menos pending, claimed e running |
| Investigation | `pending`, `in_progress`, `completed` | — |
| Veredito por sessão | `acceptable`, `problematic`, `uncertain` | — |
| Replayability de sessão importada | "ready" / "partial" / "unavailable" | Fonte: página do produto. Não achei como enum no código. |

**[F]** Os predicados de estado terminal na UI são estes (bundle `agents-*.js`):
- `Hv`, `Pw` e `Dg`: completed, failed e canceled.
- `Qw` (tasks): inclui skipped, timed_out e abandoned.

### 2.3 v1: estados e entidades ([F] `src/kitaru/_client/_models.py` @ v0.21.0)

- **`ExecutionStatus`:** `running`, `waiting`, `completed`, `failed`, `cancelled`.
  - O screenshot do dashboard tem filtros **All / Completed / Failed / Waiting / Sleeping / Cancelled**, ou seja, "Sleeping" também aparece na UI (https://github.com/zenml-io/kitaru/blob/develop/assets/dashboard.png).
- **Execution:** `exec_id`, `flow_name`, `status`, start/end, stack, checkpoint calls, `pending_wait` (name, question, schema), `failure` (origin, message), `checkpoint.attempts`, artifacts e spec congelada.
- **Replay:** gera uma *nova* execution com `original_exec_id`. Existe "three-way trust": Observed / Reproduced (replay sem override) / Forked (com um override).
  - Fonte: https://github.com/zenml-io/kitaru/blob/v0.21.0/docs/book/guides/replay-and-overrides.md

---

## 3. UI: telas com evidência

### 3.1 v2 (bundle `kitaru-ui-v0.5.1`, rotas extraídas do JS; [F] salvo indicação)

**Navegação** (layout `/_private/_navbar`, barra superior):
- **Agents**, **Sessions** (global), **Experiments**, **Evaluators**, **Jobs**, **Workers** e **Settings** (profile, api-keys, members, secrets).
- Existe "Home" com `HomeTabsContainer`.

**Rotas:**

| Rota | Tela | Evidência (textos da UI) |
|---|---|---|
| `/agents` | Lista de agentes, busca | "Search agents", "New agent", "Register your first agent", "Your workspace is ready for its first agent" |
| `/agents/$agentId/{sessions,cohorts,investigations,experiments,insights}` | Abas por agente | aba `tab:` com valores `sessions`, `cohorts`, `investigations`, `experiments`, `insights` |
| `/sessions` (`/agents/$id/sessions`) | **Lista de sessões** com filtros | "Search sessions", "Search by external id...", "All statuses", "All versions", "All kinds", "Time window" (Last hour / 24 hours / 7 days / 30 days), "Add condition" / "Remove condition", "Clear filters", "Columns" (o v1 também tinha). Colunas citadas no post: status, origin, version, cost, evaluator verdicts (https://www.zenml.io/blog/introducing-the-new-kitaru). Seleção leva a "Add to cohort" / "Create cohort" / "Compare sessions". |
| `/sessions/$sessionId?tab=trace\|evaluations\|replays` | **Detalhe da sessão** | Abas `trace`, `evaluations`, `replays`. No trace: visões **Thread**, **Timeline** ("Same nodes, laid out by when they ran.", "Timeline minimap", "Scroll timeline", zoom por teclado) e **Nodes** ("Filter nodes...", "Node detail", inspector redimensionável: "Resize the inspector", "Widen this pane"). Nodes têm Inputs/Outputs com "Formatted"/"Raw"/"JSON", "Requested model" vs "The served model", "Token usage", "Cache key", "Stack trace"/"Traceback". Botão **"Go to the first node that failed. Fix it before you read the ones after it."** Colapso de repetições: "`<tool>` ran N times with the same arguments" + "Hide repeats". Tempo morto: "Time not attributed to any node". Ao vivo: "Still running. Nodes are arriving." e "This session has started and its first node has not landed. The input is already recorded." Notas ancoradas: "Pick a node, or write a note on the whole session.", "What did this node get wrong?", "Show where this note is". Ações: "Copy session ID", "Replay". |
| `/sessions/compare` | **Comparar duas sessões** lado a lado | "Show only differences", "Swap sides", "Identical nodes dimmed. Nodes with no counterpart are marked.", "Each session beside the faded bar of its baseline session.", "Every field reads the same on both sides.", "One value per side, with the delta on the right." |
| `/agents/$id/cohorts/$cohortId/$tab` | Cohort (versões imutáveis) | "Versions are immutable once created", "Show versions", "No experiment has run this cohort's current version yet." |
| `/agents/$id/investigations/$invId/{review,summary}` | **Revisão humana** de sessões e resumo | Atalhos (ver 3.3); "VERDICTS", "Answered by", "Still open" |
| `/experiments`, `/experiments/new`, `/experiments/$id`, `/experiments/$id/run`, `/experiments/$id/compare` | Criar, rodar e comparar experimentos | "Define the experiment and lock on create.", "Pick a cohort version and an agent version.", "Tool policy" (History / Static / Passthrough / LLM, "On miss"), "Compare runs", "Pick exactly two runs", "Paired sessions", "Only in …", "Cancel run". Métricas lado a lado com delta: custo, latência, qualidade (página do produto mostra "−61%", "−3.9s", "0.73 → 0.81", "196 / 200 unchanged", "4 sessions need review") |
| `/jobs`, `/jobs/$jobId` | **Fila de trabalho** | "The units of work behind replays, imports and evaluations", "A job appears here for every replay, import and evaluation.", "Cancel job", "Cancel requested", "Attempt", "Elapsed", "Failing task", "Claimed", "Timed out", "Abandoned", "Stale policy failures" |
| `/workers`, `/workers/$workerId` | Workers | "Processes that poll for tasks and run them, reporting a heartbeat while they stay alive", "Last seen", "Idle", "The work this worker claimed" |
| `/evaluators`, `/evaluators/$id` | Avaliadores (código Python versionado) | "Definition", "Registration", "Open evaluator" |
| `/insights` | Insights (padrões de falha via LLM) | "Analyze with AI — Sent to OpenAI to find failures and patterns. Not used for training." (opcional no import) |

**Atualização ao vivo [F]:**
- A UI usa **polling de 3 s** (`refetchInterval` = `3e3`) enquanto houver item não terminal na lista. O polling para quando todos os itens estão em estado terminal.
- Listas vazias fazem polling a cada 5 s (`5e3`).
- Há um hook `use-manual-refresh`.
- Não encontrei WebSocket nem SSE no bundle.

**Layout e estilo [F]:** fontes Inter e JetBrains Mono; Monaco/CodeBlock para payloads; painéis redimensionáveis.

### 3.2 v1 (screenshot + bundle `kitaru-ui-v0.1.10`, [F])

**Rotas:**
- `/flows`
- `/flows/$flowId/v/$version/$tab` (abas)
- `/flows/$flowId/v/$version/executions/$executionId`
- `/executions/$executionId`
- `/flows/{flow}/v/{version}/compare?executions=id1,id2,id3` (compare de N execuções; URL documentada em `replay-and-overrides.md` @ v0.21.0)

**Página do flow** (screenshot https://github.com/zenml-io/kitaru/blob/develop/assets/dashboard.png):
- Breadcrumb "Flows › content_pipeline" com badge ACTIVE.
- Abas **Overview · Transitions · Execution · Logs · Cost · Diff**.
- KPIs no topo: EXECUTIONS 126, SUCCESS RATE 73%, AVG COST $0.040, AVG DURATION 10.2s. Na barra: RUNS, FAILURES, AVG COST.
- Chips de status: All / Completed / Failed / Waiting / Sleeping / Cancelled. Mais dois selects ("all"), busca "#number…" e botão "Columns".
- Tabela com colunas **EXECUTION (#n) · STATUS (badge) · DURATION · COST · TOKENS · CONFIG (prod/dev) · DATE · TRIGGER (schedule/manual/webhook) · ⋯ (menu de ações)**.

**Detalhe da execução** (strings do bundle):
- "Execution timeline": barra horizontal de checkpoints clicáveis, colorida por tipo.
- "Close checkpoint details".
- **"Replay from this checkpoint"**: botão por checkpoint, com confirmação "This will trigger a replay of the execution." e "Replaying...".
- "Retry"/"Retrying".
- Painel de wait: "Expand wait input panel"/"Collapse wait input", "Submit", "Failed to resolve wait condition".
- Estado pausado: "Execution paused" e **"Resume by running this command in your Kitaru CLI:"** `kitaru executions resume --exec-id <id>`. Ou seja, o resume após timeout *não* era um botão; a UI mostrava o comando.
- "Download logs", "Copy all logs", "Download artifact", "Execution deleted".
- Polling da lista de flows: 5 s.

**HITL na UI [F]:** "The UI shows all executions in `waiting` status with the question and expected schema. You can provide input directly from the UI." (`docs/book/concepts/wait-and-input.md` @ v0.21.0). A doc tem um `TODO: add screenshot`.

### 3.3 Teclado ([F], bundle v2)

**Tela de revisão de investigação:**

| Tecla | Ação |
|---|---|
| `k` / `→` | Próxima sessão |
| `j` / `←` | Sessão anterior |
| `1` | Veredito `acceptable` |
| `2` | Veredito `problematic` |
| `3` | Veredito `uncertain` |
| `n` | Nova nota no trecho selecionado |
| `s` | Avançar (handler `W\|\|ge()`; **[I]** provavelmente "skip"/"save") |
| `Esc` | Fecha o editor |
| `Cmd/Ctrl+Enter` | Envia |

Os atalhos são ignorados quando o foco está em input ou textarea.

**Timeline:**
- `+`/`=` e `-`/`_` dão zoom; `0` reseta.
- Setas, PageUp/PageDown e Home/End (com Shift) navegam.

Não encontrei paleta de comandos nem atalhos globais de navegação.

---

## 4. Ações operacionais

### v2: endpoints de mutação chamados pela UI ([F], extraídos do bundle)
- **Cancelar:** `POST /jobs/{id}/cancel` ("Cancel job") e `POST /experiment-runs/{id}/cancel` ("Cancel run"). Há o estado intermediário `canceling` ("Cancel requested"). Se o job já terminou: "That job had already finished, so there was nothing to cancel."
- **Rodar experimento:** `POST /experiments/{id}/runs` ("Create and run", "Start run").
  - A UI também mostra o comando CLI equivalente: "Or run it from your terminal. Same result either way." + "Copy CLI command".
- **Importar:** `POST /imports`.
- **Criar cohort e versão:** `POST /cohorts`, `POST /cohorts/{id}/versions`.
- **Anotar e dar veredito:** `POST/PATCH/DELETE /annotations`, `PATCH /investigations/{id}/sessions/{sid}`.
- **Replay de uma sessão:** o botão "Replay" **não executa**. Ele abre um diálogo "Replay session — Paste this prompt to your coding agent" com um prompt pronto. A execução fica para o agente de código, via CLI ou MCP (`kitaru replay create`).
- **Não existe na v2:** pause, resume, retry de passo, nem fork a partir de um passo (o replay é sempre do começo). Aprovação de saída também não existe; o gate é veredito humano e o CI sobre uma cohort congelada.

### v1 (CLI, SDK e MCP; [F] `execution-management.md` @ v0.21.0)
CLI:
```
kitaru executions list|get|logs [--follow]|statistics
kitaru executions input <id> --value … | --abort | --interactive
kitaru executions resume <id>
kitaru executions replay <id> --at <checkpoint|call-id> --flow-overrides … --checkpoint-overrides …
kitaru executions retry <id>
kitaru executions cancel <id>
kitaru executions diff <orig> <replay…>
kitaru executions diff-matrix <a> <b> …
```

Semântica:
- **retry** retoma a *mesma* execution falha.
- **replay** cria uma *nova* execution: os checkpoints antes de `--at` reaproveitam a saída gravada e o resto roda de novo. Overrides possíveis: input, output, code e model.
- **resume** sobe um novo runner depois que o `wait` passou do timeout. O wait em si "never expires".
- `kitaru executions get` de uma execução falha imprime um **comando de replay pronto para copiar**, com o primeiro call-id falho.
- Divergência: `KitaruDivergenceError` quando a sequência de chamadas muda antes da âncora. Ele "fails loudly rather than reproduce faithfully".
- Diff: deltas sempre calculados como **replay − original**, para tokens e custo. O valor `null` significa "não dá para calcular com confiança".
- MCP: `kitaru_executions_resume` e `kitaru_executions_abort_wait` (CHANGELOG).

**[F]** Na UI v1 existiam: replay a partir de um checkpoint, retry, submit de wait e download de logs e artifacts. O resume aparecia só como comando CLI exibido na tela.

---

## 5. O que difere de Langfuse e LangSmith

- **[F]** "They tell you what happened: traces you read, dashboards you check. Kitaru re-runs what happened." (página do produto)
- **[F]** "Kitaru has a relationship with your codebase, not just your traces." O AgentVersion guarda o *run spec* (comando, cwd, env), e os workers reexecutam o agente real no seu ambiente. Os avaliadores são funções Python versionadas no repo (https://www.zenml.io/blog/introducing-the-new-kitaru).
- **[F]** Tool policies (`history` / `static` / `passthrough` / `llm`, `on_miss`) deixam reexecutar sem efeito colateral: "nothing touches real systems". Primeiro roda um "Replay unchanged before you change anything" (https://docs.zenml.io/kitaru/core-concepts/replay).
- **[F]** Cohorts versionadas e imutáveis, mais experimentos com "one change" travado na criação. O resultado é atribuição causal, não só observação.
- **[F]** Ele importa de Langfuse, LangSmith, Braintrust, Logfire, Phoenix, MLflow e JSONL nativo (https://docs.zenml.io/kitaru/import-your-traces/import-your-traces).
  - A página do produto também cita "Claude Code, Gemini CLI (via session log imports)". **Não encontrei** esse importer nas docs nem em `plugins/packages/`. Existe apenas um adapter `claude-agent-sdk`.
- **[F]** Foi pensado para ser operado *por agentes de código*: skills, MCP e CLI com JSON. A UI frequentemente entrega um prompt ou comando em vez de executar.
- **[F] v1.** Controle de execução (wait/resume/retry/replay de checkpoint) que Langfuse e LangSmith não têm, porque são somente leitura.

---

## 6. O que vale trazer para o observatório (todas as linhas são [I])

| Ideia Kitaru | Equivalente no hx |
|---|---|
| Lista de runs com chips de status, KPIs no topo (contagem, taxa de sucesso, custo médio, duração média), colunas configuráveis e coluna "Trigger" (v1) | `run_end.outcome/spend/tokens` → chips por outcome. "Trigger" corresponde a `hx run`, `hx run --ui` ou `resume`. |
| Estados explícitos: `waiting`/paused é distinto de `failed`. Estado intermediário `canceling` / "Cancel requested" | halted/interrupted/resumable como estados de primeira classe, e um "cancel solicitado" separado de "cancelado" |
| Detalhe da sessão com 3 visões do mesmo dado: **Thread / Timeline / Nodes**, mais inspector redimensionável | `events.jsonl` → thread (llm_call/tool_call), timeline com fases (`phase_done`) e árvore manager→filhos (`delegate`/`child_done` ≈ `subagent_call`) |
| "Go to first failed node", colapso de "ran N times with the same arguments", "Time not attributed to any node" | Detectar loops de tool e tempo ocioso (relevante para o limite de inatividade da Q51) |
| `requested_model` vs `model` servido; tokens com cached/reasoning; custo por node somando no total | Usar os campos de `llm_call`; mostrar quando o proxy trocou o modelo |
| Live: "Still running. Nodes are arriving.", polling de 3 s só enquanto não terminal | Fazer tail do `events.jsonl` (SSE no Bun, ou polling no TUI Go) e parar no `run_end` |
| Compare de duas sessões: "Show only differences", "Swap sides", nodes idênticos esmaecidos, delta à direita | Comparar a run original com a run após `hx resume`, ou duas tentativas da mesma tarefa |
| A ação gera **comando CLI copiável** ("Resume by running this command…", "Copy CLI command", prompt para o agente) | Botões "copiar `hx resume <id>`" em vez de executar a partir da UI: menos risco, mesma ergonomia |
| Replay v1: nova execução que aponta para a original (`original_exec_id`), com three-way trust (observed/reproduced/forked) | Gravar `resumed_from` no `run_start` e mostrar a linhagem das runs |
| Revisão rápida por teclado (j/k, 1/2/3 para veredito, n para nota) e notas ancoradas em node ou trecho | Triagem de runs no TUI Bubble Tea: veredito e nota por run, persistidos fora do `events.jsonl` |
| Fila de Jobs/Tasks com tentativas, `timed_out`, `abandoned` e workers com heartbeat | Visão de filhos do modo agêntico, onde "abandoned" corresponde a um filho que parou sem `child_done` |

---

## 7. Não encontrado
- Screenshots ou vídeo da UI v2. O "90 seconds" da página do produto não tem link; o post menciona descrições de tela, mas não consegui baixar as imagens. Também não encontrei uma screenshot da UI de wait da v1 (a doc tem um TODO).
- Discussão relevante no HN ou no Reddit: o Show HN teve 2 pontos e 1 comentário sem conteúdo útil.
- WebSocket/SSE, paleta de comandos e atalhos globais na UI.
- Pause manual de uma execução em andamento (na v1 só se pausa via `wait()` no código).
- Fork a partir de um passo no meio da run, na v2.
- Importer de logs de sessão do Claude Code ou Gemini CLI no repo (apenas a alegação na página do produto).
