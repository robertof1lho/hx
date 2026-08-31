# ADR-0008: Hooks interceptivos

- **Status:** aceito
- **Data:** 2026-08-31

## Contexto

Comparando com o Pi (ADR-0007), ficou uma segunda lacuna: extensões que
*interceptam e modificam* comportamento — não só observam. O `EventLog` do `hx` é
write-only; o Pi tem eventos de ciclo de vida (`tool_execution_end`, `turn_end`,
`agent_settled`) que extensões podem interceptar de verdade, com o exemplo canônico
deles sendo um "permission gate" (`protected-paths.ts`).

## Decisão

Dois primitivos pequenos, não uma API genérica de "hook que faz qualquer coisa":

- **Filtro** (`run_filter`/`notify`): recebe um payload, pode devolver uma versão
  transformada — encadeia hooks na ordem de registro. `notify` é a variante para
  hooks que só reagem (efeito colateral), ignorando o retorno.
- **Portão** (`check_tool_call`): especializado no evento de maior valor —
  `before_tool_call` pode NEGAR ou MODIFICAR uma chamada antes dela existir. Devolve
  `ToolCallDecision(allow, arguments, reason)`. Uma chamada negada **nunca chega a
  `tools.call`** — o motivo vira o texto que volta ao modelo, mesma filosofia de
  "erro é texto de retorno" já estabelecida no resto do harness.

**Hooks são código, não dado — e isso importa para confiança.** Diferente de
skills/agentes (markdown inerte), um hook é um módulo Python descoberto em
`.ai/hooks/*.py`, executado com privilégio total do processo via
`importlib.util.exec_module`. Isso multiplica o raio de explosão de apontar o
harness para um repositório não confiável. `[hooks].enabled = false` desliga o
carregamento inteiro — um kill switch explícito, não um detalhe enterrado.

**Exemplo de fábrica: `protected_paths.py`.** Bloqueia `write_file`/`edit_file` em
caminhos como `config.toml`, `.env*`, `docs/adr/*` — cobrindo exatamente o que a
allowlist de `run_command` NÃO cobre (ela é para shell; write/edit não passam por
ela). É o mesmo padrão que o Pi cita como exemplo canônico de extensão.

## Onde entra no AgentLoop

```
budget.check() → compactação? → BEFORE_LLM_CALL (filtro) → llm.complete()
→ AFTER_LLM_REPLY (filtro) → [sem tool_calls: AGENT_DONE + AGENT_SETTLED, fim]
→ para cada tool_call: check_tool_call() → negado? bloqueia sem executar
                                          → permitido? tools.call() → AFTER_TOOL_CALL (filtro)
```
`AGENT_SETTLED` dispara nos três caminhos de saída (concluído, orçamento estourado,
máximo de iterações) — é "o loop acabou", independente do motivo, espelhando a
definição do Pi.

## Consequências

**Fácil:** um hook novo é um arquivo — nenhum código do harness muda. Testado
estruturalmente (`test_hooks.py`): a ferramenta vetada nunca é chamada de verdade,
não é um "parece que funciona".

**Difícil:** hooks executam código arbitrário — não há sandboxing do hook em si
(diferente do que o ADR-0009 faz para as ferramentas). Se isso se tornar um problema
real, o gatilho é claro: sandboxar o carregamento de hooks também, não só a
execução de tools.
