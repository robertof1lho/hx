# Débitos técnicos — Control Center (TUI) e observabilidade

> Registro vivo, não um ADR. Atualizado conforme itens são fechados (mover para
> "Fechados") ou novos são identificados. Origem: sessão de 2026-09-04 — revisão do
> Control Center não commitado (`src/tui/control-center.tsx`, `providers.ts`,
> `widgets.tsx`) e da deliberação de orquestração Claude Code + `hx`
> (`docs/superpowers/specs/2026-09-04-orquestracao-claude-code-hx-design.md`).

## Abertos

| # | Débito | Onde | Sintoma / risco | Sugestão |
|---|---|---|---|---|
| 1 | Teste com ANSI não removido antes de comparar substring | `test/tui/control-center.test.tsx:248` | `toContain("› ◌ pausada user-run")` falha porque o frame real tem códigos de cor ANSI entre `›` e `◌ pausada` (`Text bold color="cyan"` seguido de `Text color="gray"`). Falso-negativo — o componente está correto, o teste não está. `bun test` fica com 1 fail de 186. | Ou usar um helper que remove ANSI (`withoutAnsi`, já existe em `src/tui/render.ts`, reaproveitar) antes do `toContain`, ou comparar por regex tolerante a códigos de escape no meio. |
| 2 | Lista de sessões da `ControlCenter` não atualiza sozinha | `src/tui/control-center.tsx` — `refresh()` só roda uma vez, no mount (`useEffect(() => void refresh(), [refresh])`, sem `setInterval`) | Uma sessão nova (por exemplo, delegada por um Claude Code externo via `hx run --agentic`) só aparece se você reabrir a tela ou usar uma tecla de atualizar — que hoje só existe na tela de métricas (`r`), não na tela de sessões. Documentado como limitação real em `docs/superpowers/specs/2026-09-04-orquestracao-claude-code-hx-design.md` §5.1(b). | Adicionar polling leve (`setInterval` de poucos segundos chamando `refresh()`) na tela de sessões, ou pelo menos o mesmo bind de `r` que a tela de métricas já tem. |
| 3 | `Orchestrator.openSession()` ignora `manager.runtime` | `src/orchestrator/machine.ts::openSession` | Constrói sempre um `AgentLoop` cru, mesmo que o perfil `manager` tenha `runtime: "claude_agent"` — diferente de `runnerFor()` (usado pelo caminho headless), que despacha corretamente por `runtime`. Resultado: a sessão AO VIVO da TUI nunca pode ser potencializada por `claude -p` de verdade, mesmo configurando o perfil pra isso. Documentado como cenário (c), fora de escopo, em §5.1 do doc de orquestração. | Se o cenário (c) for perseguido: fazer `openSession()` despachar como `runnerFor()` faz, E dar a `ClaudeAgentRunner` o contrato de streaming/`cancel`/`steering` que só o `AgentLoop` tem hoje (item 4). |
| 4 | `ClaudeAgentRunner` não implementa o contrato de sessão viva | `src/kernel/runners.ts::ClaudeAgentRunner` | Só sabe rodar `claude -p` do início ao fim, bloqueante, uma vez — sem `onChunk` (streaming), sem checar `cancel` no meio, sem drenar `steering`. Pré-requisito do item 3, se algum dia for construído. | Nenhuma ainda — depende de decisão sobre o item 3. |
| 5 | Sessão interativa (`openSession`) não é rastreada pelo `LangfuseExporter` | `src/observability/langfuse.ts` + `src/orchestrator/machine.ts::openSession` | `openSession()` só emite `session_open` (sem `task`) e não tem um evento de fechamento equivalente a `run_end`/`agentic_run_end` — a sessão fica viva entre vários `send()`s. O exportador não tem hoje um jeito de abrir/fechar uma trace por sessão (só por run inteiro). Consequência: nenhuma chamada feita dentro da TUI interativa chega ao Langfuse, mesmo com `[observability].enabled = true`. | Desenhar: cada `send()` como uma trace própria (mais simples, mas fragmenta a conversa), ou uma trace pai aberta em `session_open` e atualizada a cada `SendResult` (mais fiel, mais trabalho). Decisão pendente — não é bounded como o item 6 foi. |
| 6 | `[budget_agentic]` com todos os tetos rígidos desligados por padrão, combinado com delegação externa | `config.toml` (`[budget_agentic]`, commit `936bfb5`) | Se um Claude Code externo delega uma subtarefa via `hx run --agentic`, hoje NADA no `hx` para a subtarefa por custo/tempo/chamadas — só os limiares suaves (`warn_usd=2.0`/`warn_tokens=1.5M`) avisam e seguem; `max_subagent_depth=3` é a única guarda estrutural ligada. O Claude Code, do lado dele, não vê nem limita nada (pra ele é uma tool call opaca). Documentado em detalhe na conversa de 2026-09-04 (não é bug de código, é risco de configuração-padrão interagindo com um uso ainda não existente). | Antes de usar o padrão de delegação de verdade: religar pelo menos `max_wall_seconds` e `max_usd` em `[budget_agentic]` para valores reais, não deixar em 0. |

## Revisão whole-branch de 2026-09-05 (branch `wip/control-center` rebaseada em `main`)

Revisão APPROVE-WITH-FIXES. Itens **bloqueantes** endereçados numa fix wave antes do
merge (debt #1 e #2 fechados ali):

- **C1** `refresh()` re-varria o filesystem por evento (tinha `live` nas deps do
  `useCallback`) — merge do live record movido pro render, `refresh` só depende de
  `[services]`.
- **C2** dois `openSession()` no mesmo processo vazavam eventos entre canais e o
  `record.id` era `orch.runId` pros dois — `openSession()` passou a devolver
  `unsubscribe`, a `ControlCenter` faz dispose do canal/subscriber da sessão
  anterior, cada sessão viva ganha id distinto.
- **C3** `refresh()` sem try/catch → tela em branco permanente se um run dir
  sumisse — `refresh` ganhou `catch` + estado de erro visível; `LocalSessionProvider.list()`
  guarda cada run dir com `try/catch → []`.
- **I1** `AgentSession.send()` deixava um turno de usuário pendurado em falha
  (`[system, user, user]` na retry, bloco de contexto perdido) — o `catch` agora
  faz `messages.pop()` e restaura `hadUserTurn` se era o primeiro turno.
- **I2/I3** `/model` fazia coisas diferentes nas duas telas — passou a ser sempre
  de sessão; `setDefaultModel` também sobrescreve o `model:` fixado no perfil
  `manager` (antes era no-op silencioso se o perfil pinasse modelo).
- Limpeza: guarda `basename(id) !== id` no `provider.delete()`; stubs
  `ClaudeMetricsProvider`/`LangfuseMetricsProvider` (throw incondicional, nunca
  construídos) removidos; painel "LANGFUSE OBSERVABILITY" renomeado pra deixar
  claro que é contagem local; `exitTimer` limpo no unmount; testes 1–5 da
  `control-center.test.tsx` movidos pra fixture `mkdtempSync`.

**Diferidos** (follow-up com nota de rastreio, não bloqueiam o merge):

| # | Item | Onde |
|---|---|---|
| 7 | `Ctrl+C` pra sair não espera o `session.send()` em voo — uma tool call (ex. `run_command` no meio de um write) pode aterrissar depois da UI sumir. Repetição do finding I3 da revisão da Fase 4. | `src/tui/control-center.tsx` (handler de Ctrl+C) |
| 8 | Minors da revisão: deps do effect de modo-mouse re-escrevem `[?1000h` a cada mudança de estado + terminal fica em SGR/alt-screen se o processo morrer anormalmente; `truncate(s, n<=1)` estoura o `padEnd` em terminal muito estreito; `withoutAnsi` só trata CSI, não OSC. | `src/tui/control-center.tsx`, `src/tui/widgets.tsx`, `src/tui/render.ts` |
| 9 | `App` (REPL simples da Fase 4) virou código morto de produção — `mountApp` renderiza `ControlCenter`. Mantido como fallback; decisão de manter/apagar pendente. | `src/tui/app.tsx` |
| 10 | **Ruling (parked):** o rollback do `AgentSession.send()` levou 3 rounds — round 3 usa a flag `advanced` (só trunca se nenhum `loop.run()` teve sucesso ainda; se já rodou, preserva o histórico mutado). Sharp edge residual: se um `loop.run()` de iteração ≥2 lançar DEPOIS que o `AgentLoop` empurrou um `assistant` com `tool_calls` mas ANTES dos `role:"tool"` (janela estreita — hook lançando no meio do loop de tools), o turno parcial sobrevive e a próxima chamada à API pode dar 400 por `tool_calls` órfãos. Pré-existente do `AgentLoop` (turnos parciais), não regressão; falhas comuns (`LLMError`, gate) não deixam turno de tool parcial. Fix futuro: `catch` no `AgentLoop` fechando turnos parciais, ou poda de `assistant.tool_calls` sem `tool_result` no `continueFrom`. | `src/kernel/loop.ts`, `src/orchestrator/session.ts` |

Itens #3–#6 abaixo (ainda abertos) foram confirmados pela revisão como **fora de
escopo desta branch** — pré-existentes em `main`, ficam pra "Fases 6+".

## Fechados

| Débito | Como foi fechado | Onde |
|---|---|---|
| **#1** Teste com ANSI não removido antes de comparar substring (`control-center.test.tsx:248`) | `withoutAnsi` exportado de `render.ts`, asserção passa por ele | fix wave da revisão de 2026-09-05 |
| **#2** Lista de sessões da `ControlCenter` não atualizava sozinha | Merge do live record no render (C1) + `r` bindado na tela de sessões | fix wave da revisão de 2026-09-05 |
| `LangfuseExporter` não capturava o modo agêntico (`agentic_run_start`/`agentic_run_end`) — nomes de evento diferentes do caminho determinístico, `if (kind === "run_start")` nunca casava, `llm_call` subsequente descartado silenciosamente | Exportador passou a casar `run_start`\|`agentic_run_start` e `run_end`\|`agentic_run_end` (mesmos campos `task`/`outcome`/`spend` nos dois caminhos) | `src/observability/langfuse.ts`, `test/observability/langfuse.test.ts` (2026-09-04) |
| `Orchestrator.runWorkflow()` e `Orchestrator.run()` duplicavam a fiação do `Ctx` (agent/gates/sh) — mesmo corpo copiado nos dois métodos, introduzido junto com a Fase 6a (registry de workflows + runner genérico) | Extraído `Orchestrator["executeWorkflow"]` privado: monta o `Ctx` uma única vez, `runWorkflow()` e `run()` delegam a ele. `test/workflows/runner.test.ts` ganhou os 4 testes de erro (F5/F6) que faltavam. | `src/orchestrator/machine.ts`, `test/workflows/runner.test.ts` (2026-09-10, `docs/superpowers/plans/2026-09-10-fase-6a-runner-declarativo.md`) |
