# SPEC-0004 — Higiene de contexto e feedback barato

- **Status:** implementada em 2026-10-01 (adaptada ao TS): D1–D6 na T3a, D7–D9/D11 na T3b + fechamento, D10/D12 na T5; lint por `biome` no lugar do `ruff`
- **Data:** 2026-09-02
- **Origem:** `docs/research/RESEARCH-0003-arquitetura-decode-vs-hx.md` (itens C1, C2, C4,
  C5, C12, C19) + um defeito achado no QA manual da SPEC-0003.
- **Escopo:** quatro melhorias de contexto/feedback que **não exigem dependência nova
  nem infraestrutura**, mais um lote de correções contra ADRs já aceitos. Nada aqui
  adiciona um componente ao harness: tudo cabe em arquivos que já existem.

---

## 1. Objetivo

A SPEC-0003 criou sessões interativas longas. Uma sessão longa acumula saída de
ferramenta no histórico muito mais rápido que uma execução headless — e a única
resposta que o `hx` tem hoje é a compactação por LLM do ADR-0007, que custa uma chamada
extra e só dispara no teto. Falta o degrau barato: **elidir saída de ferramenta que já
cumpriu seu papel, sem chamar modelo nenhum.**

No mesmo movimento, quatro coisas baratas que a pesquisa expôs: o resumo da compactação
não tem estrutura, o manifesto de arquivos de uma skill é inutilizável (caminhos
relativos à pasta da skill, que o agente não conhece), não existe feedback automático
depois de uma escrita de código, e três defeitos observáveis contra ADRs já aceitos.

**O que esta spec deliberadamente NÃO faz:** adotar o LSP (`ty` + JSON-RPC), memória
auto-extraída, `--resume`, permissions ask/deny. Todos têm gatilho nomeado no ROADMAP e
**nenhum disparou** — ver §7.

### Critérios de aceitação (verificáveis)

| # | Critério | Como se verifica |
|---|---|---|
| D1 | Microcompactação elide saída de ferramenta **sem chamar LLM** | `test_microcompaction.py`: `spend.llm_calls` inalterado antes/depois |
| D2 | Microcompactação nunca separa `tool_call` do seu `tool_result` | mesmo validador estrutural do ADR-0007, aplicado à saída de `microcompact()` |
| D3 | Cabeça (system + tarefa original) e cauda (`keep_last_turns`) intactas | `test_microcompaction.py` compara identidade das mensagens preservadas |
| D4 | Microcompactação é idempotente | rodar 2× produz o mesmo resultado; placeholder não é re-elidido |
| D5 | O `tool_call` do assistente sobrevive à elisão (o agente pode reexecutar) | `test_microcompaction.py`: `messages[i]["tool_calls"]` preservados |
| D6 | Resumo da compactação pede as 6 seções | `test_compaction.py`: `_SUMMARIZER_SYSTEM` contém os 6 rótulos |
| D7 | `skill_open` devolve caminhos que o agente consegue abrir | `test_skills.py`: todo caminho do manifesto existe a partir do `project_root` |
| D8 | Escrita de `.py` com erro de lint anexa diagnóstico ao resultado da ferramenta | `test_hook_diagnostics.py` com `ruff` real |
| D9 | Arquivo limpo / `ruff` ausente → resultado inalterado | idem, dois casos |
| D10 | Ctrl+C esvazia a fila de steering | `test_session.py`: `steering.put` → `cancel.set()` → `send()` não vê o texto |
| D11 | `commit` e os portões executam pelo `Operations` configurado | `test_agentic_tools.py` / `test_gates.py` com `Operations` falso capturando comandos |
| D12 | Exceção no turno da TUI vira linha de erro, não traceback | `test_tui_app.py`: `session.send` levanta → `SendResult` de erro no `Channel`, thread viva |

### Fora de escopo (com gatilho nomeado — ver §7)

LSP (`ty`), `MEMORY.md` auto-extraído, memory compression, descoberta recursiva de
`AGENTS.md`, skills user-invocable-only, `/clear`, fila de follow-up (Alt+Enter),
eventos como dataclasses, `--resume`, gVisor/microVM, Modal, permissions ask/deny,
camada de evals, `AgentDeps` como objeto único.

---

## 2. Decisões estruturais

**E1 — Microcompactação é determinística; compactação é semântica.** O ADR-0007 decidiu
que "o gatilho é determinístico; o que fazer com o excesso usa um LLM". Esta spec
acrescenta um degrau **anterior**, onde nem o excesso precisa de LLM: a saída de uma
ferramenta já foi consumida pelo turno seguinte, e o *input* dela continua no histórico
— então elidir o `content` não perde informação recuperável. É a aplicação mais literal
possível de "LLM só quando agrega valor".

**E2 — Elidir, nunca remover.** A mensagem de `tool` continua no histórico, com o mesmo
`tool_call_id` e `name`; só o `content` vira placeholder. Isso é o que mantém o
pareamento `tool_call`/`tool_result` intacto por construção (D2), sem precisar de
fronteira de turno para a elisão — diferente do corte da compactação cheia.

**E3 — O feedback barato entra por hook, não por kernel.** O valor central do
"Diagnostics Enricher" (lição 4 do Decode) é anexar erro de código ao resultado da
escrita, sem turno extra. O `hx` já tem o ponto exato: o filtro `AFTER_TOOL_CALL`
(ADR-0008) recebe o resultado e pode transformá-lo. O enricher vira um arquivo em
`.ai/hooks/`, com **zero dependência nova** (`ruff` já é portão no `config.toml`) e zero
componente novo. O LSP completo continua adiado (§7).

**E4 — Correções contra ADR aceito não esperam gatilho.** Os três defeitos do §5.5 não
são features: são divergências entre o que um ADR aceito promete e o que o código faz.
Vão junto porque são baratos e porque deixá-los pendentes corrói a confiança nos ADRs.

---

## 3. O que muda, por arquivo

| Arquivo | Mudança | Risco |
|---|---|---|
| `harness/kernel/compaction.py` | `microcompact(messages, cfg) -> list[dict]`; `needs_microcompaction(...)`; `CompactionConfig` ganha `micro_threshold_tokens` e `micro_placeholder`; `_SUMMARIZER_SYSTEM` reescrito com as 6 seções | baixo — funções puras |
| `harness/kernel/loop.py` | após a checagem de compactação cheia, `elif needs_microcompaction(...)`; e **`args=final_args` no `run_filter(AFTER_TOOL_CALL, ...)`** | baixo — 2 pontos, aditivos |
| `harness/skills/loader.py:67-69` | manifesto do `skill_open` passa a emitir caminhos relativos ao `project_root`, não à pasta da skill | baixo |
| `harness/tools/agentic.py:36-41` | `git add`/`git commit` passam pelo `Operations` em vez de `subprocess.run` direto | **médio** — muda o contrato do `commit` |
| `harness/validation/gates.py:54` | `run_gates` aceita um `Operations` opcional; `run_shell` local vira o default | **médio** — `run_gates` é chamado de 4 lugares |
| `harness/orchestrator/session.py:71` | `send()` drena `self.steering` depois de `cancel.clear()` | baixo — 3 linhas |
| `harness/tui/app.py:64-68` | `_run_send` captura exceção e emite `SendResult` de erro pelo `Channel` | baixo |
| `harness/tools/__init__.py` | `Tool.dangerous`: honrar ou remover (§5.5.3) | baixo |
| `.ai/hooks/diagnostics.ts` (nasceu como `diagnostics.py`, tag `v0-python`) | **Novo.** Enricher de lint pós-escrita | baixo — desligável por `[hooks].enabled` |
| `config.toml` | `[context].micro_threshold_tokens`; comentário do bloco | — |
| `docs/adr/ADR-0014-*.md` | **Novo.** Microcompactação + enricher por hook | — |
| `README.md`, `ROADMAP` | seção de compactação atualizada; itens fechados | — |

---

## 4. Contratos novos

### `needs_microcompaction(last_input_tokens: int, cfg: CompactionConfig) -> bool`
`cfg.enabled and cfg.micro_threshold_tokens > 0 and last_input_tokens >= cfg.micro_threshold_tokens`

### `microcompact(messages: list[dict], cfg: CompactionConfig) -> list[dict]`

- Preserva `messages[:2]` (system + tarefa original) por identidade.
- Calcula a cauda com o mesmo `turn_boundaries()` do ADR-0007 e `cfg.keep_last_turns`.
- No **meio**, para toda mensagem com `role == "tool"` cujo `content` ainda não seja o
  placeholder, devolve uma cópia com `content = cfg.micro_placeholder`.
- Não toca mensagens `assistant` (os `tool_calls` sobrevivem — D5), nem `user`, nem a cauda.
- **Não muta a lista de entrada** — devolve lista nova, como `compact()`.
- Se nada foi elidido, devolve a lista original (o chamador não emite evento).

Placeholder padrão: `"[saída elidida por microcompactação — reexecute a ferramenta se precisar]"`.

### Ordem no `AgentLoop.run`

```
if needs_compaction(last_input_tokens, cfg):        # 200k — resumo por LLM
    messages = compact(...)
elif needs_microcompaction(last_input_tokens, cfg): # 150k — elisão sem LLM
    messages = microcompact(messages, cfg)
    if elidiu: log.emit("context_microcompacted", elided=N, before=..., after=...)
self.messages = messages   # a re-atribuição da SPEC-0003 continua valendo
```

Cheia primeiro: se ela dispara, a microcompactação é redundante no mesmo ciclo.

### `run_filter(AFTER_TOOL_CALL, result, agent=, tool=, args=)`

`args` é novo — o dicionário de argumentos já resolvido (`final_args` em
`_execute_tool_call`). Sem ele um hook não tem como saber **qual arquivo** foi escrito;
extrair o caminho da string de resultado seria acoplamento frágil ao texto da
ferramenta. Hooks existentes ignoram o kwarg extra.

### `run_gates(gates, cwd, timeout=300, stop_on_first_failure=True, ops=None)`

`ops=None` → `run_shell` local (comportamento de hoje, todos os testes atuais valem).
`ops` fornecido → `ops.run(cmd, timeout)`. O `Orchestrator` passa o `Operations` que já
construiu.

---

## 5. As cinco entregas

### 5.1 Microcompactação (RESEARCH-0003 C1)
Ver §4. ~25 linhas em `compaction.py`, 1 config, 1 ramo no loop, 4 testes (D1-D5).

### 5.2 Resumo em 6 seções (C2)
`_SUMMARIZER_SYSTEM` passa a pedir explicitamente, nesta ordem: **objetivo**,
**restrições e preferências**, **progresso**, **decisões-chave**, **próximos passos**,
**contexto crítico**. Custo ~0; melhora a re-resumibilidade que o `hx` já tem de graça
(o resumo é mensagem sintética que a próxima compactação re-resume). Mantém a instrução
atual de densidade e de "sem preâmbulo".

### 5.3 Manifesto de skill utilizável (C4)
Hoje (`loader.py:67-69`) o manifesto lista `str(p.relative_to(s.dir))` — `<skill>/scripts/x.py`
relativo à pasta da skill, que o agente não conhece. Passa a listar o caminho relativo ao
`project_root`, com uma linha dizendo como abrir (`read_file`) ou executar
(`run_command`). É correção de usabilidade do ADR-0002, não feature.

### 5.4 Enricher de diagnóstico por hook (C5)
`.ai/hooks/diagnostics.ts` (nasceu como `diagnostics.py`, tag `v0-python`), com `register(hooks, cfg)`:

- Assina `AFTER_TOOL_CALL`.
- Age só quando `tool in ("write_file", "edit_file")` e `args["path"]` termina em `.py`
  e o resultado indica sucesso.
- Roda `ruff check --output-format=concise <path>` pelo `Operations` do projeto,
  timeout curto.
- Anexa no máximo **10** linhas de erro ao resultado, sob um cabeçalho explícito.
- **Silencioso** em arquivo limpo, `ruff` ausente, timeout ou qualquer exceção — hook que
  quebra escrita seria pior que hook nenhum.

Entrega a maior parte do "feedback loop mais barato do sistema" sem processo de fundo,
sem JSON-RPC e sem dependência nova.

### 5.5 Lote de correções

**5.5.1 Ctrl+C não esvazia a fila de steering (C12).** `session.py:71` — `send()` faz
`cancel.clear()` mas nunca drena `self.steering`. Texto enfileirado antes de um Ctrl+C
reaparece no turno seguinte, contra o ADR-0012 ("abort limpa"). ~3 linhas + 1 teste (D10).

**5.5.2 `commit` e portões furam o `Operations` (C19).** `agentic.py:36-41` chama
`subprocess.run(["git", ...])` direto; `gates.py:54` usa `run_shell` local. Com
`[operations].backend = ssh|container` o agente **edita remoto e valida/commita local** —
o ADR-0009 promete que "só o `read`/`write`/`edit`/`bash` cruza", mas validação e commit
são exatamente o que decide se o trabalho remoto presta. Correção em §4 (D11).

**5.5.3 `Tool.dangerous` é campo morto.** Escrito em `shell.py:40`, lido em lugar
nenhum. Duas saídas honestas: remover o campo, ou honrá-lo (recusar sem `--yolo`). A
segunda antecipa parte do C22 (permissions), que está adiado — **remover** é o que a
disciplina do projeto pede; quando o gatilho de permissions disparar, o campo volta com
consumidor.

**5.5.4 Exceção no worker da TUI vira traceback (novo — QA manual da SPEC-0003).**
`app.py:64-68`: `_run_send` tem `try/finally` sem `except`. Um `LLMError` (proxy fora,
chave errada, rede) mata a thread e despeja traceback cru na TUI, sem linha de erro e sem
`SendResult` — observado ao vivo em 2026-09-02 com `HTTP 401 do proxy`. Captura
`Exception`, emite `SendResult("error", text=str(exc))` pelo `Channel`, mantém o
`finally`. O `render.result_summary` ganha o caso de erro (D12).

> Este é o único achado desta spec que veio de execução real, não de leitura de código —
> registrar que os 151 testes automatizados não o pegaram e o primeiro `python -m harness`
> pegou em 30 segundos.

---

## 6. Riscos conhecidos

| Risco | Mitigação nesta spec | Mitigação futura |
|---|---|---|
| Microcompactação elide algo ainda necessário | O `tool_call` (input) sobrevive — o agente reexecuta. É por isso que a Anthropic chama tool-result clearing de "o toque mais leve e seguro" | se reexecução virar padrão observável, subir `keep_last_turns` |
| Dois limiares confundem quem configura | `micro_threshold_tokens < threshold_tokens` documentado no `config.toml`; `hx doctor` mostra ambos | validar a ordem no `Config.load` se alguém inverter |
| `run_gates(ops=)` muda uma função chamada de 4 lugares | `ops=None` preserva o comportamento atual; os testes existentes não mudam | — |
| Enricher de lint atrasa toda escrita de `.py` | timeout curto; silencioso em falha; desligável por `[hooks].enabled=false` ou removendo o arquivo | cache por hash se incomodar |
| `commit` pelo `Operations` quebra o backend local | `LocalOperations.run` já é o default e é o mesmo `run_shell` de hoje | validar `ssh`/`container` contra infra real (ainda pendente para `ssh`: [Limitações conhecidas](../concepts/limitacoes-conhecidas.md)) |
| Remover `Tool.dangerous` apaga intenção de design | o ADR-0014 registra por que saiu e sob qual gatilho volta | — |

---

## 7. Gatilhos — o que NÃO construir agora

| Item | Gatilho | Estado |
|---|---|---|
| LSP tool + servidor `ty` | `ROADMAP:30` — "muda a natureza da exploração de código" | não disparou; §5.4 entrega parte do valor por ~1% do custo |
| `MEMORY.md` auto-extraído | `SPEC-0001:180` — "mesmo erro corrigido em 3 tarefas diferentes" | não disparou — o `hx` nem tem corpus (nunca rodou `--agentic` com modelo real) |
| Memory compression, `/clear` | dependem do anterior | — |
| Descoberta recursiva de `AGENTS.md` | apontar o `hx` para repo com >1 subprojeto de convenções distintas | não disparou |
| `--resume` / session log | `ROADMAP:21` — "quando uma execução longa cair" | não disparou, mas **vigiar**: a TUI torna a perda de sessão muito mais frequente que um crash de horas. Se incomodar 2×, considerar disparado |
| Eventos como dataclasses frozen | quando um 3º consumidor exigir os mesmos campos com garantia (persistência é o candidato) | não disparou |
| Permissions ask/deny com modos | ADR-0009 — "usado por quem não é o dono do repo", ou execução sem supervisão | não disparou; exige `Channel` bidirecional |
| gVisor/microVM | ADR-0009 — quando `container` se mostrar insuficiente | não disparou; validar `ssh`/`container` contra infra real vem antes |
| Fila de follow-up (Alt+Enter) | uso reportado de "ele vê isso só quando terminar" | não disparou |

## 8. Fila de specs (renumerada)

| Spec | Tema | Estado |
|---|---|---|
| 0001-0003 | fiação, CLIProxy+Langfuse, TUI | implementadas |
| **0004** | **esta** | implementada |
| 0005 | Config cascade global→projeto + MCP | não escrita (era 0004) |
| 0006 | Plugins (bundle skills+agents+hooks+mcp) | não escrita; depende de 0005 |
| 0007 | Memória de longo prazo | não escrita; gatilho não disparou |
