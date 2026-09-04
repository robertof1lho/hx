# ADR-0012: Modo interativo (TUI de terminal)

- **Status:** substituído por SPEC-0005 (Bun é async-nativo; a decisão threads-vs-asyncio deixou de existir)
- **Data:** 2026-09-01

## Contexto

O `hx` nasceu headless (SPEC-0001): uma tarefa entra, o `report.json` sai. Falta a
experiência do Claude Code — sessão viva, redirecionar o agente, ver as tool calls
e a prosa aparecendo ao vivo. O `ROADMAP` já listava **Steering** como lacuna de
curto prazo e **Presentation layer própria** como fora de escopo sem gatilho; esta
spec dispara os dois.

## Decisão

**Threads, não asyncio.** O workload é I/O-bound (99% do tempo esperando o LLM e
subprocessos). Uma thread bloqueada em `urlopen` custa desprezível. `asyncio`
exigiria reescrever `AgentLoop`, `LLMClient`, `compaction`, `runners`, `spawn_team`
e toda função de ferramenta, e jogar fora o design de `Spend._lock` +
`ThreadPoolExecutor` recém-estabilizado.

**A TUI é apresentação — nunca importa de `kernel/`.** Consome `AgentSession` e
`Channel` (em `orchestrator/`) e assina o `EventLog`. Mesma disciplina do
exportador Langfuse (ADR-0011).

**`AgentSession` (`orchestrator/session.py`) é a sessão viva.** Possui a lista
`messages` que sobrevive entre os inputs; envolve um `AgentLoop` do perfil
`manager` com `cancel` (threading.Event), `steering` (queue.Queue) e `on_chunk`. O
`AgentLoop.run()` headless fica intacto — os três parâmetros são keyword com
default que reproduz o comportamento atual.

**Execução híbrida.** Quando o agente assenta e alterou arquivos (`loop.mutated`),
`AgentSession` roda `run_gates()` e realimenta a falha como turno de usuário, até
`max_correction_loops` — a lógica `IMPLEMENT→VALIDATE→CORRECT` da máquina de
estados, mas disparada por assentamento em vez de estados fixos. O `commit`
(ferramenta do `manager`, ADR-0006) mantém a garantia própria.

**Steering: Ctrl+C limpo + fila ao vivo.** Ctrl+C seta `cancel` → o loop retorna
`interrupted` no topo da próxima iteração, nunca no meio de uma tool call;
`messages` fica intacta. Digitar com o worker vivo enfileira `[steering] …`,
injetado na próxima fronteira de turno sem parar o agente. 2× Ctrl+C em ~1s sai.

**`prompt_toolkit`/`rich` em `[project.optional-dependencies].interactive`.** O
caminho headless/CI continua instalável com zero dependência (`[dependencies]`
segue `[]`). `hx` sem os extras imprime a instrução de instalação.

## Alternativas consideradas

| Opção | Prós | Contras | Por que não |
|---|---|---|---|
| Subprocesso + protocolo JSONL | isolamento forte | 2 interpretadores, serialização IPC por evento, steering-via-stdin desajeitado | isolamento não compensa para ferramenta local de 1 usuário |
| Reescrita async | cancelamento nativo, streaming natural | reescreve o kernel inteiro e toda assinatura de ferramenta | YAGNI; ganho de runtime desprezível para I/O-bound |
| Textual (full-screen) | painéis, mouse | é "app", não o scrollback do Claude Code; mais peso | `rich.Live` + `prompt_toolkit` dá a sensação certa com menos |

## Consequências

**Fácil:** um segundo front-end (web, por ex.) é outro consumidor de
`AgentSession`/`Channel`, sem tocar o kernel. Headless e TUI compartilham
`Orchestrator`, `runner_for`, `with_eager_skills`.

**Difícil:** a TUI em si (UX de terminal com thread worker) não é testável como o
resto — `render.py` é função pura e coberto; a fiação de teclas usa
`create_pipe_input`/`DummyOutput`; a sensação fina fica em teste manual.

**Risco assumido:** Ctrl+C durante um subprocess de ferramenta (`pytest` num
`run_command`) não mata o subprocess — o `cancel` só age na fronteira de iteração,
então o subprocess termina e aí o loop para. Documentado; SIGINT propagado fica
como gatilho futuro.

---

> **Atualização (2026-09-04):** portado para TypeScript/React Ink na SPEC-0008 (Fase 4 da reescrita TS). `AgentSession`/`Channel` agora são assíncronos (event loop), não threads — ver ADR-0015.
