# SPEC-0003 — Modo interativo: TUI de terminal estilo Claude Code

- **Status:** implementada (o plano de execução foi removido em 2026-10-06; está no histórico git: `git log --all -- docs/superpowers`).
- **Data:** 2026-08-31
- **Escopo:** um REPL de terminal onde o usuário conversa com o agente `manager` e
  vê o time trabalhando em tempo real (eventos + streaming de token), com steering
  (Ctrl+C limpo e fila ao vivo) e validação determinística nas fronteiras de turno.
  O modo headless atual continua existindo, atrás de `--headless`.

---

## 1. Objetivo

Hoje `hx` é headless: uma tarefa entra, o `report.json` sai. Falta a experiência do
Claude Code — uma sessão viva onde você redireciona o agente, vê as tool calls
rolando, e a prosa aparecendo enquanto ele gera. Isso fecha a lacuna **Steering** do
`ROADMAP` e dispara o item **Presentation layer própria**.

O modo interativo **reusa** o `AgentLoop`, o `runner_for`, o `with_eager_skills`, o
`EventLog.subscribers` (SPEC-0002) e a máquina de gates. As mudanças no kernel são
aditivas — três parâmetros no `AgentLoop`, um modo de streaming no `LLMClient` — e
todos os defaults preservam o comportamento headless byte a byte.

### Critérios de aceitação (verificáveis)

| # | Critério | Como se verifica |
|---|---|---|
| C1 | `hx` sem args abre a TUI; `hx --headless "x"` roda o caminho de hoje | `test_cli_surface.py` |
| C2 | `AgentSession.send()` mantém `messages` entre chamadas | `test_session.py`: 2º `send` vê o histórico do 1º |
| C3 | Ctrl+C para o loop no início da próxima iteração, nunca no meio de uma tool call | `test_session.py`: `cancel` setado após tool call → retorno `interrupted`, tool não re-executa |
| C4 | Steering enfileirado é injetado como turno de usuário na fronteira | `test_session.py`: `steering.put` durante o loop → aparece `[steering]` em `messages` |
| C5 | Após settle, se o agente alterou arquivos no turno (`loop.mutated`), os gates rodam; falha re-executa o loop (limitado) | `test_session.py` com `FakeLLM` + gate falso |
| C6 | `LLMClient` com `on_chunk` streama deltas e ainda devolve o mesmo `LLMReply` | `test_llm_http.py`: servidor SSE falso |
| C7 | `on_chunk` sem `usage` no stream → tokens estimados, execução não quebra | `test_llm_http.py`: stream sem chunk de usage |
| C8 | `render.py` mapeia cada tipo de evento para um renderable | `test_render.py`: `Console(file=StringIO)` |
| C9 | A TUI roda sem TTY nos testes (pipe input + DummyOutput) | `test_tui_app.py` |
| C10 | Núcleo headless continua instalável e testável sem `prompt_toolkit`/`rich` | `pytest` verde com o extra `[interactive]` não instalado |
| C11 | Headless não regride | os 112 testes atuais passam sem edição de asserção |

### Fora de escopo (proposital)

- **Config cascade global→projeto, MCP** → SPEC-0004 (o gatilho do MCP disparou; fica
  logo depois desta).
- **Plugins** (bundle de skills+agents+hooks+mcp) → SPEC-0005.
- **Memória de longo prazo** (`<projeto>/.ai/memory/`, Akita `ai-memory` via MCP) → SPEC-0006;
  gatilho ("mesmo erro corrigido 3×") ainda não disparou.
- **Layout full-screen / mouse / painéis** (Textual). A TUI é scrollback, como o
  Claude Code.
- **Retomada de sessão após crash** — o `state.json` continua write-only (lacuna do
  ROADMAP, gatilho próprio).
- **Falar direto com `researcher`/`reviewer`** — você fala com o `manager`, assiste o
  resto.
- **As 6 falhas de teste de Windows** (`test_gates`, `test_search`) — shell POSIX,
  spec própria.

---

## 2. Decisões estruturais

**D1 — Threads, não `asyncio`.** O workload é I/O-bound (99% do wall-clock esperando
o LLM e subprocessos). Uma thread bloqueada em `urlopen` custa desprezível. `asyncio`
exigiria reescrever `AgentLoop`, `LLMClient`, `compaction`, `runners`, `spawn_team` e
toda função de ferramenta, e apagar o design de `Spend._lock` + `ThreadPoolExecutor`
que acabou de estabilizar. Ver ADR-0012.

**D2 — A TUI é camada de apresentação. Nunca importa de `kernel/`.** Ela consome
`AgentSession` e o `Channel` (ambos em `orchestrator/`), e assina o `EventLog`. Mesma
disciplina do exportador Langfuse (ADR-0011).

**D3 — `AgentSession` é a sessão viva.** Nova classe em `orchestrator/session.py` que
possui a lista `messages` (sobrevive entre inputs), um `AgentLoop` do perfil `manager`,
o `cancel` (threading.Event), a `steering` (queue.Queue) e o `on_chunk`. `send(texto)`
roda até assentar ou o cancel disparar. O `AgentLoop.run()` de hoje fica intocado para
o headless.

**D4 — Execução híbrida: loop vivo + gates no settle.** É a lógica
`IMPLEMENT→VALIDATE→CORRECT` da `machine.py`, mas disparada por *assentamento do
agente* em vez de estados fixos, e só quando houve mutação. Limitada por
`budget.max_correction_loops`.

**D5 — Streaming é aditivo no `LLMClient`.** `complete(..., on_chunk=None)` — `None` é
o caminho de hoje. Callable liga `"stream": true` + `stream_options.include_usage`. O
parser monta `content` (→ `on_chunk` por delta) e `tool_calls` (acumulado, sem
callback por fragmento) e devolve o mesmo `LLMReply`.

**D6 — `prompt_toolkit`/`rich` vão para o extra `[interactive]`, não para
`dependencies`.** O caminho headless/CI continua com **zero dependência** fora da
stdlib. `hx` sem o extra imprime a instrução de instalação e sai.

---

## 3. Arquitetura da fiação

```
  thread principal (TUI)                     thread worker (agente)
  ──────────────────────                     ──────────────────────
  prompt_toolkit PromptSession               AgentSession.send(texto)
    + patch_stdout()                           └─ AgentLoop(manager,
    · input sempre viva                              cancel=Event,
    · keybindings                                    on_chunk=fn,
        │                                             steering=Queue)
        │  submeter (ocioso)  ── start ──────────►    for i in iterações:
        │  submeter (ocupado) ── steering.put ──►       cancel.is_set()? → interrupted
        │  Ctrl+C ── cancel.set() ──────────────►       spend.check(budget)
        │                                               compaction?
        ▼                                               drena steering → [steering] user
  console.print(render(...))  ◄── Channel ────         llm.complete(on_chunk) → chunks
    (worker imprime sob patch_stdout)         ◄──      tool_calls → EventLog → subscriber
                                              ◄──      (settle) → run_gates() se mutou
```

Um único `EventLog` com dois assinantes possíveis: o exportador Langfuse (SPEC-0002,
se `[observability].enabled`) e o *bridge* da TUI (empurra `rec` para o `Channel`).

---

## 4. O que muda, por arquivo

| Arquivo | Mudança | Risco |
|---|---|---|
| `harness/kernel/llm.py` | `complete(..., *, on_chunk=None)`. Com callable: `stream:true` + `stream_options.include_usage`, parser SSE que monta `content` e `tool_calls`, fallback de `usage` estimado. | **médio** — parser de streaming com tool_calls fragmentados |
| `harness/kernel/loop.py` | `__init__(..., cancel=None, on_chunk=None, steering=None)`. `cancel.is_set()` no topo da iteração → `AgentResult(reason="interrupted")`, `messages` preservada. `steering` drenada na fronteira → `{"role":"user","content":"[steering] "+m}`, emite `steering_injected`. `on_chunk` repassado ao `complete`. `self.mutated: bool` setado quando roda tool `mutates=True`. | baixo — condições novas em pontos existentes |
| `harness/orchestrator/session.py` | **Novo.** `AgentSession` (possui `messages`, roda `send()`, orquestra gates no settle) + `Channel` (wrapper de `queue.Queue` + tipos de mensagem). | médio — é a peça central nova |
| `harness/orchestrator/machine.py` | `Orchestrator` ganha `open_session() -> AgentSession` reusando `runner_for`/`with_eager_skills`/`registry`. `run()`/`run_agentic()` intocados. | baixo |
| `harness/tui/__init__.py` | **Novo.** vazio/re-export. | — |
| `harness/tui/app.py` | **Novo.** `run_tui(cfg, initial_task=None)` — abre `AgentSession`, registra o *bridge* `EventLog`→`Channel` (`lambda rec: channel.put(("event", rec))`) como assinante, `PromptSession`, render loop, keybindings, gestão das threads worker. | médio — UX |
| `harness/tui/render.py` | **Novo.** `event_to_renderable(kind, payload) -> RenderableType`. Funções puras. | baixo |
| `harness/cli.py` | `hx` sem subcomando e sem `--headless` → `run_tui`. `hx "texto"` → seed. `run`/`check`/`doctor` mantidos. `--headless` no parser raiz. | baixo |
| `pyproject.toml` | `[project.optional-dependencies] interactive = ["prompt_toolkit>=3", "rich>=13"]`. | — |
| `docs/adr/ADR-0012-*.md` | **Novo.** | — |
| `README.md`, [Lacunas e gatilhos](../concepts/lacunas-e-gatilhos.md) | seção "Modo interativo"; Steering → Fechadas; fila SPEC-0004/0005/0006. | — |

---

## 5. Contratos novos

### `LLMClient.complete(messages, tools=None, model=None, *, on_chunk=None)`

- `on_chunk=None` → idêntico a hoje.
- `on_chunk: Callable[[str], None]` → corpo ganha `"stream": true` e
  `"stream_options": {"include_usage": true}`. Lê a resposta SSE (`data: {json}\n\n`,
  termina em `data: [DONE]`). Para cada chunk:
  - `choices[0].delta.content` não-vazio → `on_chunk(content)` e acumula.
  - `choices[0].delta.tool_calls[i].function.arguments` → concatena por índice `i`
    (fragmentos parciais); `.id`/`.name` chegam no primeiro fragmento de cada `i`.
  - chunk final com `usage` → usa. **Ausente** → estima
    `output_tokens ≈ len(texto_acumulado)//4`, `input_tokens = 0`, emite evento
    `usage_estimated` no log. `cost_usd` calculado igual (de `[prices]`).
- Retorno: o mesmo `LLMReply(content, tool_calls, raw, usage, provider)`.
- `LLMError` em qualquer falha de conexão/HTTP, como hoje.

### `AgentLoop.__init__(..., cancel=None, on_chunk=None, steering=None)`

- `cancel`: objeto com `.is_set() -> bool` (um `threading.Event`). Checado no topo de
  cada iteração, imediatamente após `spend.check`. Setado → `return AgentResult(False,
  "interrompido pelo usuário", i, "interrupted")`; `self.messages` fica no objeto.
- `steering`: `queue.Queue[str]`. Antes de montar o próximo turno, `while not
  steering.empty(): messages.append({"role":"user","content":"[steering] "+q})` e
  `log.emit("steering_injected", text=q[:200])`.
- `on_chunk`: repassado a `self.llm.complete`.
- `self.mutated`: `False` no início de `run()`, vira `True` quando `_execute_tool_call`
  roda uma ferramenta com `mutates=True`.
- `run()` passa a guardar `self.messages = messages` (hoje é local) para o
  `AgentSession` continuar de onde parou.

### `AgentSession` (`orchestrator/session.py`)

```python
class AgentSession:
    def __init__(self, orch: Orchestrator): ...
    messages: list[dict]              # vivo entre send()
    cancel: threading.Event
    steering: queue.Queue[str]

    def send(self, text: str) -> SendResult:
        """Anexa {role:user, content:text}, roda o AgentLoop do 'manager' até
        assentar OU cancel disparar. Se assentou e loop.mutated: roda run_gates();
        gate falho → injeta '[validação falhou] <feedback>' e re-roda, até
        budget.max_correction_loops. Devolve SendResult(outcome, gate_report)."""
```

`SendResult.outcome ∈ {settled, interrupted, halted_budget, halted_max_corrections}`.

### `Channel` (`orchestrator/session.py`)

Wrapper fino de `queue.Queue`. Itens: `("event", rec)`, `("chunk", str)`,
`("send_result", SendResult)`. A TUI drena; o worker/`EventLog`-bridge põe.

---

## 6. Execução híbrida — ciclo de um `send()`

```
send("adiciona validação de e-mail no cadastro")
 │
 ├─ messages.append({role:user, content:...})
 ├─ loop: AgentLoop(manager).run(...) até settle | cancel
 │    · streaming de prosa → Channel("chunk")
 │    · tool_calls (grep/read/edit/run_command/delegate/spawn_team) → EventLog → Channel("event")
 │    · fronteira de turno → drena steering
 │
 ├─ settle. loop.mutated?
 │    ├─ não → SendResult("settled"); volta ao prompt
 │    └─ sim → run_gates(cfg.gates, project_root)  [na thread worker]
 │             ├─ passou → SendResult("settled")
 │             └─ falhou E correções < max_correction_loops:
 │                  messages.append({role:user, content:"[validação falhou]\n"+feedback})
 │                  correções += 1 ; volta ao loop
 │             └─ falhou E esgotou → SendResult("halted_max_corrections", report)
 │
 └─ TUI mostra resumo (outcome, gasto, gates) e volta ao prompt
```

O `commit` (ferramenta do `manager`, ADR-0006) mantém a garantia própria dele — roda
`run_gates` internamente e recusa se falhar, independente do que a sessão fez. O
`reviewer` continua sendo escolha do `manager` via `delegate`/`spawn_team`.

---

## 7. Steering

| Ação | Mecânica | Efeito |
|---|---|---|
| **Ctrl+C** (agente rodando) | keybinding → `session.cancel.set()` | Loop retorna `interrupted` no topo da próxima iteração. Nunca corta tool call no meio. `messages` intacta. TUI: `⏸ interrompido`. Próximo `send()` continua. |
| **Ctrl+C** (ocioso) ou **2× em ~1s** | — | Sai da TUI (`patch_stdout` restaurado, `session.cancel.set()` por garantia). |
| **Enter com agente rodando** | `session.steering.put(texto)` | TUI mostra `⏳ na fila: <texto>`. Injetado como `[steering] <texto>` na próxima fronteira. Agente não para. |
| **Enter ocioso** | `session.send(texto)` em nova thread worker | — |

`cancel` é reusado a cada `send()` (`.clear()` no início). A `steering` persiste na
sessão (uma fila só).

---

## 8. A TUI

### Render (`render.py` — `event_to_renderable`)

| kind / fluxo | Renderable |
|---|---|
| `chunk` | texto no bloco "assistente falando", incremental |
| `tool_call` | `● {tool}  {args resumidos}` (dim, 1 linha) |
| resultado de tool | indentado, dim, ≤2 linhas, truncado |
| `agent_start` (depth>0) | `↳ {agent}  «{task}»` |
| `llm_call` | spinner + `· {agent} · iteração {i}` (transiente) |
| `steering_injected` | `→ [steering] {text}` |
| `validation` | painel `sintaxe ✓  lint ✓  testes ✗` |
| `budget_warning` | amarelo `⚠ {limit} — ${usd} estimado` |
| `budget_stop` / `halted_*` | vermelho, com o motivo |
| `send_result` | resumo compacto: outcome, gasto (`spend.to_dict`), gates |

### Keybindings

`Enter` enviar/enfileirar · `Alt+Enter` nova linha · `Ctrl+C` interromper (2× = sair) ·
`Ctrl+D` sair (linha vazia) · `Ctrl+L` limpar scrollback · `↑`/`↓` histórico
(`~/.hx/history` via `FileHistory`).

### CLI

`hx` → TUI · `hx "texto"` → TUI + seed · `hx --headless "texto"` / `hx run "texto"` →
headless de hoje · `hx check` / `hx doctor` intocados. Sem `prompt_toolkit`/`rich`
instalados, `hx` (TUI) imprime `pip install -e ".[interactive]"` e sai com código 1.

---

## 9. Dependências

`pyproject.toml`:

```toml
[project.optional-dependencies]
dev = ["pytest>=8", "ruff>=0.6", "mypy>=1.11"]
observability = ["langfuse>=2,<4"]
interactive = ["prompt_toolkit>=3", "rich>=13"]
```

Ambas puro-Python, sem extensão C. `[project.dependencies]` permanece `[]`.

---

## 10. Testes

| Unidade | Como |
|---|---|
| `AgentSession` (`test_session.py`) | `FakeLLM` headless — `send()` acumula `messages`; `cancel` após tool call → `interrupted` sem re-executar; `steering.put` no meio → `[steering]` em `messages`; gate falso falha → re-roda, esgota em `max_correction_loops` |
| `LLMClient` streaming (`test_llm_http.py` +) | servidor SSE falso — `on_chunk` chamado por delta de `content`; `tool_calls` fragmentados montados; `LLMReply` final igual ao não-streaming; **stream sem `usage` → `usage_estimated` + execução ok** |
| `Channel` (`test_session.py`) | put/get, tipos |
| `render.py` (`test_render.py`) | `Console(file=StringIO)` — cada kind → substring esperada |
| `tui/app.py` (`test_tui_app.py`) | `prompt_toolkit.input.create_pipe_input()` + `DummyOutput` — teclas → `send`; Ctrl+C → `cancel.set()`; digitar com worker vivo → `steering.put` |
| headless (regressão) | os 112 testes atuais passam sem editar asserção (C11) |

Suíte inteira offline, sem TTY, sem os extras `interactive`/`observability` instalados
(os testes de streaming usam servidor `http.server`; os de TUI usam pipe input — nenhum
importa `rich`/`prompt_toolkit` de verdade… **exceto** `test_render.py` e
`test_tui_app.py`, que são marcados para pular se o extra não estiver instalado —
`pytest.importorskip`).

---

## 11. ADR-0012 — Modo interativo (TUI)

Registra: threads-não-asyncio e o raciocínio I/O-bound; TUI como apresentação que
nunca importa `kernel/`; `AgentSession` em `orchestrator/`; execução híbrida (loop
vivo + gates no settle); steering = Ctrl+C limpo + fila; headless preservado atrás de
`--headless`; `prompt_toolkit`/`rich` em extra, `[dependencies]` segue vazio. Fecha a
lacuna **Steering** do `ROADMAP`; dispara **Presentation layer própria**.

---

## 12. Riscos conhecidos

| Risco | Mitigação nesta spec | Mitigação futura |
|---|---|---|
| Parser de streaming diverge do que o CLIProxy emite (tool_calls fragmentados, `usage`) | `test_llm_http.py` fixa o contrato com servidor falso; fallback de `usage` estimado; spike na Task 1 contra o proxy real | matriz por provedor quando um 2º entrar |
| `patch_stdout()` + thread worker embaralha a saída | Aider usa esse exato padrão em produção há anos; render só na thread principal via `Channel`, worker só faz `Channel.put` | — |
| Ctrl+C durante subprocess de tool (`pytest` num `run_command`) não interrompe o subprocess | `cancel` só age na fronteira de iteração — o subprocess termina, depois o loop para. Documentado. | timeout por tool já existe; SIGINT propagado como gatilho futuro |
| `AgentSession` viva acumula `messages` sem limite | compactação (ADR-0007) já roda dentro do `AgentLoop` — vale para a sessão igual | resumo de sessão em arquivo (curto prazo, se preciso) |
| TUI vira o caminho não-testável de sempre | `render.py` puro + `create_pipe_input`/`DummyOutput` cobrem a fiação; UX fina é manual | — |
| Dois Ctrl+C rápidos vs. um Ctrl+C legítimo | janela de ~1s explícita; 1º sempre interrompe o agente, 2º só sai se dentro da janela | configurável se incomodar |

---

## 13. Fila de specs (atualiza o ROADMAP)

| Spec | Tema | Depende de |
|---|---|---|
| **0003** (esta) | Modo interativo TUI | — |
| 0004 | Config cascade global→projeto + MCP | — |
| 0005 | Plugins (bundle skills+agents+hooks+mcp) | 0004 |
| 0006 | Memória de longo prazo (`<projeto>/.ai/memory/`, Akita `ai-memory` via MCP) | 0004; gatilho "mesmo erro 3×" |
| — | Retomada de sessão após crash (`state.json` lido) | gatilho próprio (execução longa cai) |
| — | Consertar as 6 falhas POSIX de Windows em `gates.py`/`search.py` | spec própria |
