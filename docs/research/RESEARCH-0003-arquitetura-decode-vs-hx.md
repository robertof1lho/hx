# RESEARCH-0003 — Arquitetura de referência do curso Decode vs. o `hx` de hoje

- **Status:** concluída
- **Data:** 2026-09-02
- **Pergunta:** o que a arquitetura de referência do curso *Building a Coding Agent From
  Scratch* (Decoding AI Magazine / Paul Iusztin, lições 1–4) tem que o `hx` não tem, o
  que disso vale adotar, e o acoplamento atual dos módulos do `hx` bloqueia algum item?
- **Método:** leitura do código em `harness/` (branch `spec-0003-tui`, 152 funções de
  teste em `tests/`), dos ADRs 0002/0006/0007/0008/0009/0012, de `SPEC-0001` §2/§7,
  `SPEC-0003`, [Lacunas e gatilhos](../concepts/lacunas-e-gatilhos.md) e `AGENTS.md` (até 2026-10-06 em .ai/). Os pontos do Decode vêm
  do resumo fornecido no briefing (não foram reverificados na fonte — ver *Fontes*).
  Toda afirmação sobre o `hx` cita `arquivo:linha` ou `arquivo::símbolo`.

---

## 0. Resposta em cinco linhas

O `hx` já é, estruturalmente, o que o Decode descreve: harness headless no centro,
interfaces plugadas por fora, tools sem conhecimento da interface, sandbox pela Opção 2.
As lacunas reais são de **context engineering** (microcompaction, tier 3 de skills,
memória entre sessões) e de **feedback loop** (LSP/diagnostics). Duas delas custam
dezenas de linhas e nenhuma dependência; as caras já têm gatilho nomeado no ROADMAP e o
gatilho **não disparou**. Há também dois defeitos de acoplamento que valem correção por
serem *bugs*, não estética.

---

## A. Tabela de paridade

Legenda: **✔** tem · **◐** parcial · **✘** não tem.

### A.1 — Lição 1: arquitetura geral

| Ponto do Decode | `hx` | Evidência |
|---|---|---|
| Harness headless no centro, sem interface própria | ✔ | `cli.py:99` abre a TUI; `cli.py:66-74` roda headless; ambos passam pelo mesmo `Orchestrator` |
| Interfaces plugam por fora, não invadem o núcleo | ✔ | `tui/app.py:106` importa só `orchestrator.machine`; grep `orchestrator` em `kernel/` e `tools/` → 1 ocorrência, e é comentário (`tools/agentic.py:2`) |
| LLM Providers | ✔ | `kernel/llm.py` — porta única; multi-provedor pelo CLIProxy (ADR-0010), não por lib |
| Sandbox | ✔ | `operations/__init__.py:49-62` (Protocol de 6 ops) + `local`/`ssh`/`container`; ADR-0009 |
| Permissions | ◐ | allowlist por prefixo (`tools/shell.py::_allowed`) + portão de hook (`hooks/registry.py:67`). Sem modos, sem "ask" interativo. `Tool.dangerous` (`tools/__init__.py:16`) é **campo morto**: grep mostra só a definição e `tools/shell.py::make_tools` setando — ninguém lê |
| Memory | ◐ | um único `AGENTS.md` (até 2026-10-06 em .ai/) (`config.py:47`, injetado em `machine.py:151-153`). Sem descoberta recursiva, sem `MEMORY.md`. `note_append` (`tools/notes.py`) é scratchpad **por run**, morre com ela |
| Skills | ◐ | tiers 1 e 2 completos (`skills/loader.py:54-58` catálogo, `:64-71` `skill_open`); tier 3 parcial — ver A.4 |
| LSP Server | ✘ | grep `lsp\|diagnost` em `harness/` → 0 ocorrências |
| Evals / observabilidade por cima | ◐ | Langfuse como assinante do `EventLog` (ADR-0011); evals inexistentes, e é lacuna de longo prazo declarada (`ROADMAP:27`) |
| `AgentDeps` (cwd, emit, gate, resolvers) injetado | ◐ | equivalente funcional espalhado: cada `make_tools(...)` recebe o que precisa em `machine.py:115-147`. Não há um objeto único — ver §B.2 |

### A.2 — Lição 2: loop, TUI e filas

| Ponto | `hx` | Evidência |
|---|---|---|
| Loop ReAct | ✔ | `kernel/loop.py:63-151` |
| Boundaries explícitos (`MODEL_REQUEST`, `WOULD_STOP`) | ◐ | os pontos existem (`loop.py:64` topo da iteração; `loop.py:126` "sem tool_calls = terminou") mas não são nomeados nem expostos |
| Steering (Enter, injetado antes da próxima chamada) | ✔ | `loop.py:86-93` drena a fila antes do `BEFORE_LLM_CALL`; `tui/app.py:57` enfileira |
| Follow-up (Alt+Enter, só no fim do turno) | ✘ | existe **uma** fila (`session.py:66`); `tui/app.py:57` manda tudo para steering |
| Abort cooperativo que limpa as duas filas | ◐ | para no próximo boundary (`loop.py:64-68`, `tui/app.py:74-82`), mas **não limpa a fila de steering**: `session.py:71` só faz `cancel.clear()`; o texto enfileirado antes de um Ctrl+C reaparece no `send()` seguinte |
| Session log JSONL append-only, 1 linha por turno, `--resume` | ◐ | há `events.jsonl` por *run* (`kernel/events.py:23`), mas é trace por *evento*, não por turno, e não contém `messages`. `state.json` é **write-only** (`machine.py:46-49`; grep confirma nenhum leitor). Sem `--resume` em `cli.py` |
| Sem banco de dados | ✔ | tudo em `.ai/runs/<id>/`; Postgres explicitamente fora de escopo (`SPEC-0001:33`) |
| Eventos como dataclasses frozen tipadas | ✘ | `EventLog.emit(kind: str, **fields)` (`events.py:27`); consumidores fazem dispatch por string (`tui/render.py::event_to_text`) |
| Tool descreve, interface decide como desenhar | ✔ | `render.py` é função pura sobre o dict; a tool devolve `str` e nada mais |
| Sem `max_steps` | ✘ (divergência deliberada) | `profiles.py::AgentProfile.max_iterations` (default 25), consumido em `loop.py:63` |

### A.3 — Lição 3: sandbox

| Ponto | `hx` | Evidência |
|---|---|---|
| Opção 2 (só a execução das tools cruza) | ✔ | ADR-0009 cita o mesmo artigo e adota a Opção 2 explicitamente |
| Interface `CommandExecutor` com implementações | ✔ | `Operations` Protocol (`operations/__init__.py:49-62`); `Sandbox` aceita Path ou Operations (`tools/fs.py:16-23`) |
| Backends Docker / Modal | ◐ | `container` via `docker exec`; Modal recusado por ser serviço pago (`ROADMAP:36`) |
| Escada de isolamento (fork → container → gVisor → microVM) | ✔ documentada, ✘ implementada acima de container | ADR-0009 §"O que o backend container NÃO é" |
| Toda ferramenta cruza o executor | ✘ | **vazamento real**: `tools/agentic.py::commit` chama `subprocess.run(["git", ...])` direto e `validation/gates.py` roda via `run_shell` local (`operations/__init__.py:33`). Com `backend=ssh|container` o agente edita remoto e valida/commita local |

### A.4 — Lição 4: context engineering

| Ponto | `hx` | Evidência |
|---|---|---|
| `AGENTS.md` escrito à mão com teto de linhas | ✔ (mais rígido) | .ai/AGENTS.md:3 (hoje `AGENTS.md`) declara teto de ~100 linhas; Decode usa 300/600 |
| Descoberta recursiva por diretório, root-most primeiro, header de proveniência | ✘ | `config.py:47` é um caminho único; `machine.py:151-153` lê um arquivo |
| `MEMORY.md` auto-extraído no fim da sessão (1 chamada LLM barata, bullet datado, append-only, cap 200 linhas/25 KB) | ✘ | nada equivalente. Gatilho já nomeado em `SPEC-0001:180` ("mesmo erro corrigido em 3 tarefas diferentes") — **não disparou** |
| Memory compression (reescrita mesclando notas superadas) | ✘ | depende do item acima existir |
| Skills tier 1 (catálogo) | ✔ | `skills/loader.py:54-58`; ADR-0002 |
| Skills tier 2 (`SKILL.md` sob demanda) | ✔ | `skills/loader.py:64-71` |
| Skills tier 3 (manifesto com **caminhos exatos relativos ao cwd**) | ◐ | `skills/loader.py:68-70` lista os arquivos de apoio **relativos ao diretório da skill**; `read_file` resolve relativo à raiz do projeto (`tools/fs.py:25-33`). O agente recebe `['scripts/x.py']` e precisa adivinhar o prefixo `.ai/skills/<nome>/` |
| Skills user-invocable-only (fora do catálogo) | ✘ | todas as skills entram no catálogo |
| LSP tool com 4 ops (definition/references/hover/diagnostics), read-only, auto-permitida | ✘ | gatilho registrado em `ROADMAP:30` — **não disparou** |
| Diagnostics Enricher passivo após write/edit | ✘ | mas a costura existe: `AFTER_TOOL_CALL` já recebe `tool=` no contexto (`loop.py:180-181`) |
| `/clear` | ✘ | `tui/app.py` não tem slash commands |
| Full compaction a 80% com template de 6 partes | ◐ | compactação existe (ADR-0007, `kernel/compaction.py`), gatilho por `input_tokens` (`compaction.py:29-30`), corte em fronteira de turno (`:33-38`), cabeça e cauda preservadas (`:78`, `:85-86`). Falta o **template de 6 partes**: `_SUMMARIZER_SYSTEM` (`:59-68`) pede prosa densa sem estrutura fixa |
| Summary vira mensagem sintética re-resumível | ✔ (emergente) | `compact()` devolve `[head, summary_msg, *tail]` (`:104`) e a próxima passada trata `messages[2:]` como "meio" (`:79`) — a fusão sai de graça, como no Decode |
| Microcompaction a 60% **sem LLM** (elide `ToolReturnPart` fora do tail) | ✘ | nada equivalente; `compaction.py` só tem o caminho caro |

---

## B. Análise de acoplamento do `hx`

### B.1 — As fronteiras declaradas são respeitadas?

Sim, verificado. .ai/AGENTS.md:20-22 (hoje `AGENTS.md`) declara "`kernel/` não importa de `orchestrator/`;
`tools/` não importa de `orchestrator/`". Grep por `orchestrator` em `harness/kernel/` e
`harness/tools/` retorna **uma** ocorrência, um comentário (`tools/agentic.py:2`). A TUI
respeita a regra do ADR-0012 ("nunca importa de `kernel/`"): `tui/app.py` importa
`prompt_toolkit`, `rich`, `.render` e `..orchestrator.machine` — nada de `kernel`.

`machine.py:115-147` (`_build_registry`) é uma *composition root* clássica: monta
`Operations` → `Sandbox` → cada família de tools recebendo por parâmetro o que precisa.

### B.2 — `tools/*` conhece a interface?

Não. Nenhum módulo em `tools/` importa `tui/` ou instancia um `EventLog`; quem precisa de
log recebe por parâmetro (`tools/subagent.py::make_tools(*, llm, log, spend, budget, …)`,
`tools/agentic.py::make_tools(cfg, log)`). Isso **é** o `AgentDeps` do Decode, com uma
diferença: em vez de um objeto único, as dependências viajam como parâmetros nomeados de
cada fábrica. O preço: a assinatura de `subagent.make_tools` tem 9 parâmetros e
`team.make_tools` 7 — se uma sétima dependência aparecer, agrupar num `AgentDeps` deixa de
ser cosmético. Hoje ainda não é: **não refatorar**.

### B.3 — O `EventLog` é um bom EventSink?

Está subdimensionado, e por enquanto isso está certo. Dois problemas concretos:

1. **Apresentação dentro do kernel.** `events.py:31-32` faz `print()` do evento. É
   preocupação de interface no módulo mais interno. Foi contornado por parâmetro
   (`echo=False` em `machine.py:53`, usado por `tui/app.py:108` e `cli.py:103`), não
   removido. Transformar o echo num assinante `ConsoleSink` custa ~5 linhas e deixaria o
   kernel sem I/O de apresentação — mas nenhum problema real decorre disso hoje.
2. **Dicts soltos com `kind: str`.** Custo real: `tui/render.py` dispara por string e tem
   um set `_HIDDEN` de nomes; um evento novo com campo renomeado só falha em runtime, e o
   `LangfuseExporter` lê os mesmos campos por conta própria. Com **dois** consumidores
   tolerantes a dict, tipar tudo é ganho teórico. O gatilho honesto: quando um terceiro
   consumidor precisar dos mesmos campos com garantia (persistência de sessão é o
   candidato natural), aí dataclasses frozen pagam.

Também há uma costura frouxa: `machine.py:276` faz `self.log.subscribers.append(...)`
mutando uma lista pública em vez de chamar uma API (`EventLog` não tem `subscribe()`).

### B.4 — Onde as costuras estão boas e onde vazam

| Costura | Veredito | Evidência |
|---|---|---|
| `LLMClient` | boa | porta única (`kernel/llm.py`), streaming aditivo por keyword (`llm.py:53-55`), custo estimado num só lugar (`:134-142`) |
| `Operations` | boa no desenho, **vazada no uso** | Protocol mínimo (`operations/__init__.py:49-62`), mas `validation/gates.py` e `tools/agentic.py::commit` não passam por ele — ver A.3 |
| `HookRegistry` | boa | dois primitivos (`hooks/registry.py:54-77`), o portão bloqueia antes de `tools.call` (`loop.py:164-170`) |
| `Tool.dangerous` | morta | declarado em `tools/__init__.py:16`, escrito em `shell.py`, lido por ninguém |
| `AgentSession` | frouxa | `_profile`/`_tools` são preenchidos **depois** do construtor por quem chama (`session.py:68-70`, `machine.py:289`): o objeto existe num estado inválido entre construção e primeiro `send()` |
| `Channel` | unidirecional por construção | só `put_event`/`put_chunk`/`put_result`/`get`/`drain` (`session.py:23-49`). Não há caminho de volta TUI→tool |
| `messages` compartilhado por referência | frágil, e o código sabe | `loop.py:97-101` explica que precisa re-apontar `self.messages`; `session.py:88` re-sincroniza depois de cada `run()` |

### B.5 — Algum acoplamento bloqueia os itens da seção A?

| Item pretendido | Bloqueia? | Por quê |
|---|---|---|
| Microcompaction sem LLM | **não** | `turn_boundaries()` (`compaction.py:33-38`) já dá o ponto de corte e a mensagem de tool é um dict plano (`loop.py:144-145`) — trocar `content` por um placeholder é edição in-place. ~25 linhas + teste estrutural, no mesmo arquivo que já tem o validador de pares tool_call/tool_result |
| Diagnostics Enricher | **não** | `AFTER_TOOL_CALL` já recebe `tool=` e `agent=` (`loop.py:180-181`) e o filtro pode devolver o resultado transformado (`registry.py:54-59`). Cabe inteiro num arquivo `.ai/hooks/*.py`, **zero linhas de kernel** |
| LSP tool | não estruturalmente | é dependência/infra nova (processo `ty` + JSON-RPC), não acoplamento. Entra como mais um `Tool` no registry |
| Tier 3 de skills com caminho resolvido | **não** | `skills/loader.py:68-70` já tem os caminhos; falta reexpressá-los relativos à raiz do projeto |
| `MEMORY.md` no fim da sessão | quase não | falta um evento "fim de sessão": `AGENT_SETTLED` (`registry.py:26`) dispara por *turno do loop*, não por *fim da conversa*. Um evento novo em `AgentSession` resolve |
| `--resume` / durabilidade | parcialmente | `RunState.checkpoint` serializa `self.__dict__` (`machine.py:46-49`), que **não** inclui `messages`; e o histórico vive compartilhado entre `AgentLoop` e `AgentSession` (B.4). Exige decidir quem é o dono do histórico |
| Permissions com "ask" interativo | **sim** | é o único item que exige mudança estrutural: `Channel` é unidirecional (`session.py:23-49`); perguntar ao humano de dentro de uma tool precisa de um canal de volta e de bloqueio na thread worker |

### B.6 — Organização de módulos alvo (conservadora)

A árvore atual (`kernel` / `orchestrator` / `tools` / `operations` / `skills` / `hooks` /
`tui` / `observability` / `validation`) **já é** o padrão "harness headless + interfaces
plugáveis". Não recomendo renomear nem mover pacote nenhum. Recomendo três ajustes, em
ordem de justificativa:

1. **Fechar o vazamento de `Operations`** (correção, não estética): `run_gates` e
   `tools/agentic.py::commit` devem executar pelo `ops` do sandbox. Hoje
   `[operations].backend = "ssh"` produz um estado incoerente e silencioso — edita lá,
   valida aqui. O ADR-0009 já decidiu a arquitetura correta; isto é dívida de execução.
2. **Consertar ou remover `Tool.dangerous`.** Campo morto num tipo central é uma promessa
   de comportamento que não existe. Remover custa 2 linhas; mantê-lo exige B.5/permissions.
3. **Não fazer agora, registrar o gatilho:** `ConsoleSink` no lugar do `echo`,
   `EventLog.subscribe()`, `AgentDeps` agrupado, eventos tipados. Todos são melhorias
   reais e nenhuma resolve um problema observado.

---

## C. Deliberação item a item

| # | Item do Decode | Veredito | Justificativa (filosofia + gatilho) |
|---|---|---|---|
| C1 | **Microcompaction a 60%, sem LLM** | **ADOTAR** | É literalmente "máximo de validação determinística, LLM só quando agrega valor": elide saída de tool sem chamar modelo, e nada se perde porque o *input* da tool continua no histórico. Reaproveita `turn_boundaries()`. Custo estimado: ~25 linhas em `compaction.py`, 1 config novo, 2 testes. **Melhor relação valor/custo de toda esta pesquisa.** |
| C2 | **Template de 6 partes no resumo** | **ADAPTAR** | Editar `_SUMMARIZER_SYSTEM` (`compaction.py:59-68`) para pedir goal / constraints / progress / decisions / next steps / critical context. Custo ~0, e melhora a re-resumibilidade que o `hx` já tem de graça. Fazer junto de C1. |
| C3 | **Summary sintético re-resumível** | **já tem** | `compaction.py:79,104` — nada a fazer. |
| C4 | **Tier 3 de skills com caminhos relativos ao cwd** | **ADOTAR** | ~5 linhas em `skills/loader.py:68-70` + 1 teste. Hoje o manifesto existe mas é inutilizável sem o agente adivinhar o prefixo — é um bug de usabilidade do ADR-0002, não uma feature nova. |
| C5 | **Diagnostics Enricher passivo** | **ADAPTAR** | Adotar a *ideia* sem o LSP: hook `AFTER_TOOL_CALL` em `.ai/hooks/` que, após `write_file`/`edit_file` em `.py`, roda `ruff check --output-format=concise` no arquivo e anexa no máximo N erros; silencioso em arquivo limpo. Zero dependência (ruff já é portão em `config.toml`), zero kernel. Captura a maior parte do "feedback loop mais barato do sistema". |
| C6 | **LSP tool (4 ops) + servidor `ty`** | **ADIAR — gatilho não disparou** | `ROADMAP:30` já lista "LSP como ferramenta" com o gatilho *"muda a natureza da exploração de código — vale mais peso de pesquisa antes de desenhar"*. Exige processo de fundo, JSON-RPC e dependência nova (proibida sem ADR por .ai/AGENTS.md:13-15 (hoje `AGENTS.md`)). C5 entrega parte do valor por ~1% do custo. |
| C7 | **`MEMORY.md` auto-extraído** | **ADIAR — gatilho não disparou** | `SPEC-0001:180` define o gatilho ("mesmo erro corrigido em 3 tarefas diferentes"); o `hx` nunca rodou o modo `--agentic` com modelo real (`HANDOFF:141`), então nem há corpus para o gatilho disparar. Registrar que o Decode **já entrega o formato pronto** (bullet datado, append-only, cap 200 linhas/25 KB, 1 chamada barata) para quando disparar — isso é o valor desta pesquisa aqui. |
| C8 | **Memory compression** | **RECUSAR por ora** | Depende de C7 existir. |
| C9 | **Descoberta recursiva de `AGENTS.md`** | **RECUSAR por ora** | O `hx` aponta para um repositório com um `AGENTS.md` (até 2026-10-06 em .ai/) de 26 linhas. Descoberta recursiva resolve monorepo com subprojetos de convenções distintas. Gatilho proposto: *quando o `hx` for apontado para um repositório com mais de um subprojeto de convenções diferentes*. |
| C10 | **Skills user-invocable-only** | **RECUSAR por ora** | O catálogo tem 7 skills ≈ 100 tokens (`.ai/skills/`). Otimização sem problema. |
| C11 | **`/clear`** | **ADAPTAR** | Barato (resetar `session.messages` + reemitir o system prompt), mas sem C7 o `/clear` do Decode perde metade do sentido (ele existe para *forçar a escrita da memória*). Fazer só quando C7 entrar, ou como conveniência isolada de 10 linhas se a TUI ganhar slash commands por outro motivo. |
| C12 | **Abort limpa as duas filas** | **ADOTAR (correção)** | `session.py:71` não drena `steering`. É defeito observável: texto enfileirado antes de um Ctrl+C reaparece no próximo `send()`. ~3 linhas + 1 teste. |
| C13 | **Follow-up (Alt+Enter) e segunda fila** | **RECUSAR por ora** | A fila única cobre o caso comum e ADR-0012 já escolheu "digitar com o worker vivo = steering". Sem uso reportado de "quero que ele veja isso só quando terminar". |
| C14 | **Boundaries nomeados (`MODEL_REQUEST`/`WOULD_STOP`)** | **RECUSAR** | Os pontos existem (`loop.py:64`, `:126`); nomear é renomeação sem consumidor. |
| C15 | **Sem `max_steps`** | **RECUSAR (o `hx` está certo)** | O Decode pode dispensar porque não divide cota de assinatura com o Claude Code interativo. `max_iterations` é rede de segurança determinística — mesma família de `Budget`/circuit breaker (ADR-0006, `HANDOFF:177-180`). |
| C16 | **Eventos como dataclasses frozen** | **ADIAR** | Dois consumidores toleram dict (§B.3). Gatilho: quando um terceiro consumidor exigir os mesmos campos com garantia — persistência de sessão é o candidato. |
| C17 | **Session log JSONL por turno + `--resume`** | **ADIAR — gatilho não disparou** | `ROADMAP:21` nomeia o gatilho ("quando uma execução longa cair pela primeira vez"). **Ressalva:** a SPEC-0003 muda o custo do gatilho — perder uma sessão interativa por Ctrl+D é muito mais frequente que um crash de execução de horas. Vale vigiar e, se incomodar duas vezes, considerar o gatilho disparado. |
| C18 | **Sandbox Opção 2 / `CommandExecutor`** | **já tem** | ADR-0009. Mas ver C19. |
| C19 | **Toda execução cruza o executor** | **ADOTAR (correção)** | `commit` e `run_gates` furam o `Operations` (A.3). Não é adotar algo do Decode — é honrar o próprio ADR-0009. |
| C20 | **gVisor / microVM** | **ADIAR — gatilho não disparado** | ADR-0009 §"Alternativas": só quando `container` se mostrar insuficiente contra uso adversarial real. Além disso, `ssh`/`container` **nunca foram testados contra infra real** (`HANDOFF:140`) — validar o que existe vem antes de subir na escada. |
| C21 | **Modal** | **RECUSAR** | `ROADMAP:36` e ADR-0009: serviço pago, fora do escopo "barato, poucas dependências". Continua certo. |
| C22 | **Permissions allow/ask/deny com modos** | **ADIAR** | `--yolo` + allowlist + portão de hook cobrem o uso individual. O gatilho já está escrito em ADR-0009 §"Quando ligar o quê": *o harness ser usado por alguém que não é o dono do repositório*, ou execução sem supervisão. Requer `Channel` bidirecional (§B.5) — é o item mais caro da lista. Enquanto isso, resolver `Tool.dangerous` (§B.6.2). |
| C23 | **`AgentDeps` como objeto único** | **RECUSAR** | A composition root já existe (`machine.py:115-147`) e as fronteiras estão limpas (§B.1). Refatorar 152 testes verdes por simetria de assinatura é exatamente o que a filosofia do projeto proíbe. |
| C24 | **Camada de evals** | **manter em longo prazo** | `ROADMAP:27` já a classifica assim, com razão: exige corpus de tarefas + infra de execução repetida. |

**Barato e de alto valor agora:** C1, C2, C4, C5, C12, C19 — juntos, nenhuma dependência
nova, nenhuma mudança de forma das mensagens, nenhuma mudança na `Operations`/`Tool`/API
de hooks. **Exige infra/dependência nova:** C6 (`ty` + JSON-RPC), C20 (gVisor/microVM),
C21 (Modal, recusado). **Deliberadamente rejeitado e continua certo:** C15 (`max_steps` —
ADR-0006/Budget), C21 (Modal — ADR-0009), C23 (refatoração de DI — SPEC-0001 §2),
compactação por RAG (ADR-0007 §Alternativas), asyncio (ADR-0012).

---

## D. Fila de specs proposta

Uma spec nova, um lote de correções sem spec, e o resto da fila do `HANDOFF:143-152`
deslocado em um. Renumerar specs ainda não escritas custa zero.

| Ordem | Spec | Escopo em uma frase | Depende de | Gatilho que a justifica |
|---|---|---|---|---|
| **1** | **SPEC-0004 — Higiene de contexto e feedback barato** (nova) | Microcompaction sem LLM (C1), template de 6 partes no resumo (C2), manifesto de skills com caminho resolvido (C4) e hook de diagnóstico via `ruff` após write/edit (C5) | — | ADR-0007 já aceitou o gatilho de compactação; a TUI da SPEC-0003 cria sessões longas que multiplicam saída de tool no histórico, que é exatamente o que a microcompaction elide |
| **2** | *(sem spec — lote de correção)* | Abort limpa a fila de steering (C12); `commit`/`run_gates` pelo `Operations` (C19); `Tool.dangerous` removido ou honrado (§B.6.2) | — | São defeitos contra ADRs já aceitos (0009, 0012), não features. Podem ir junto da 0004 se o controller preferir um só ciclo |
| 3 | SPEC-0005 — Config cascade global→projeto + MCP (era 0004) | Cascata de config e servidores MCP | — | `SPEC-0001:185`; o `HANDOFF:150` declara o gatilho do MCP disparado — **não verifiquei** essa afirmação no repositório |
| 4 | SPEC-0006 — Plugins (era 0005) | Bundle de skills+agents+hooks+mcp | 0005 | — |
| 5 | SPEC-0007 — Memória de longo prazo (era 0006) | `<projeto>/.ai/memory/`, `MEMORY.md` no formato do Decode (C7/C8/C11) | 0005 | `SPEC-0001:180` "mesmo erro 3×" — **não disparou** |
| — | LSP (C6) | Tool `lsp` + servidor `ty` | 0004 (o enricher barato vem antes) | `ROADMAP:30` — **não disparou** |
| — | Retomada/`--resume` (C17) | `state.json` legível + histórico serializado | decidir dono de `messages` (§B.4) | `ROADMAP:21` — **não disparou**, mas vigiar (C17) |
| — | Permissions ask (C22) | Modos + `Channel` bidirecional | 0004 | ADR-0009 "usado por não-dono do repo" — **não disparou** |

**A primeira é a SPEC-0004.** Três motivos: (i) é a única cujo gatilho já disparou de
fato — a compactação foi aceita no ADR-0007 e a TUI acabou de aumentar o volume de
histórico por sessão; (ii) é inteiramente contida em `kernel/compaction.py`,
`skills/loader.py` e um arquivo em `.ai/hooks/`, sem tocar `Operations`, `Tool` ou a API
de hooks, então não conflita com nada da fila; (iii) é a spec mais barata da lista e a
única que melhora *todas* as execuções de uma vez, porque existe um único `AgentLoop`
(ADR-0001).

---

## Fontes

- Código e docs do próprio repositório, branch `spec-0003-tui` (todas as citações
  `arquivo:linha` acima foram lidas nesta sessão).
- Curso *Building a Coding Agent From Scratch*, lições 1–4 (Decoding AI Magazine, Paul
  Iusztin) — **conteúdo recebido por resumo no briefing desta pesquisa, não relido na
  fonte**. Repositório de referência citado:
  `https://github.com/decodingai-magazine/building-a-coding-agent-from-scratch-course`
  (não acessado). Onde a paridade depende de um detalhe fino do Decode (ex.: o
  comportamento exato do abort sobre as duas filas), a comparação vale como *inferência a
  partir do resumo*, não como fato verificado.
- ADR-0009 já cita a lição 3 do mesmo curso; [Lacunas e gatilhos](../concepts/lacunas-e-gatilhos.md) já cita as
  lições 4/5, 6, 7 e 8 — esta pesquisa não abre uma fonte nova, aprofunda uma já aceita.
