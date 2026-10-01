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
| 9 | `App` (REPL simples da Fase 4) virou código morto de produção — `mountApp` renderiza `ControlCenter`. Mantido como fallback; decisão de manter/apagar pendente. | `src/tui/app.tsx` |

Itens #3–#6 abaixo (ainda abertos) foram confirmados pela revisão como **fora de
escopo desta branch** — pré-existentes em `main`, ficam pra "Fases 6+".

## Fechados

| Débito | Como foi fechado | Onde |
|---|---|---|
| **#6** `[budget_agentic]` com todos os tetos rígidos desligados, combinado com delegação externa | `max_usd = 5.0` e `max_wall_seconds = 3600` religados no `config.toml`; guarda em `test/repo-config.test.ts` | 2026-10-01 |
| **#1** Teste com ANSI não removido antes de comparar substring (`control-center.test.tsx:248`) | `withoutAnsi` exportado de `render.ts`, asserção passa por ele | fix wave da revisão de 2026-09-05 |
| **#10** Turno parcial: exceção no meio do loop de tools deixava `assistant.tool_calls` órfãos no histórico reaproveitado por `continueFrom` (400 na próxima chamada) | `AgentLoop` envolve a execução das tools em `try/catch`: ao lançar, `closePartialTurn` empurra um `role:"tool"` sintético (`ERRO: turno interrompido…`) para cada `tool_call` sem resultado e relança. Resultados já obtidos ficam; a sanitização por iteração continua como rede. Teste `#10 — turno parcial…` em `test/kernel/loop.test.ts` | `src/kernel/loop.ts`, commit `bd3690a` (2026-10-01) |
| **#2** Lista de sessões da `ControlCenter` não atualizava sozinha | Merge do live record no render (C1) + `r` bindado na tela de sessões | fix wave da revisão de 2026-09-05 |
| **#7** `Ctrl+C` pra sair não esperava o `session.send()` em voo | Saída (2º Ctrl+C ou fim do stdin) aborta o `cancel` e aguarda o turno assentar via `settleInFlight`, com teto `exitTimeoutMs` (padrão 5 s); em seguida solta a sessão viva (`unsubscribe` do `openSession`) antes de desmontar | `src/tui/control-center.tsx`, `src/tui/terminal.ts` — commits `d747dad`, `9760a39` |
| **#8** Minors: `[?1000h` reescrito a cada estado; terminal preso em SGR/alt-screen em morte anormal; `truncate(s, n<=1)`; `withoutAnsi` sem OSC | Effect de modo-mouse separado do handler; `installTerminalRestore` em `exit`/`SIGINT`/`SIGTERM`/exceção não tratada; `truncate` devolve `""` para `n<=0`; `withoutAnsi` remove OSC (BEL/ST) | `src/tui/control-center.tsx`, `src/tui/terminal.ts`, `src/tui/app.tsx`, `src/tui/widgets.tsx`, `src/tui/render.ts` — commit `d747dad` |
| `LangfuseExporter` não capturava o modo agêntico (`agentic_run_start`/`agentic_run_end`) — nomes de evento diferentes do caminho determinístico, `if (kind === "run_start")` nunca casava, `llm_call` subsequente descartado silenciosamente | Exportador passou a casar `run_start`\|`agentic_run_start` e `run_end`\|`agentic_run_end` (mesmos campos `task`/`outcome`/`spend` nos dois caminhos) | `src/observability/langfuse.ts`, `test/observability/langfuse.test.ts` (2026-09-04) |
| **#5** Sessão interativa (`openSession`) não era rastreada pelo `LangfuseExporter` | Trace pai por sessão: `openSession()` emite `session_open` com `sessionId` (1ª sessão = `runId`, seguintes `runId#n`), `session_turn_start`/`session_turn_end` em volta de cada `send()` e `session_close` (idempotente) no `unsubscribe`. O exportador abre a trace em `session_open`, um span `session_turn#n` por turno, pendura `llm_call`/`llm_error` sob o turno aberto e fecha + faz flush em `session_close`. Validado contra o Langfuse 4.36 local. Ressalva: o shim só conhece `runId`, então correlaciona apenas com a 1ª sessão do processo; e a TUI precisa chamar `unsubscribe` ao sair para a trace fechar | commit `4b1b6df` — `src/observability/langfuse.ts`, `src/orchestrator/machine.ts::openSession`, `test/observability/langfuse-session.test.ts`, `test/orchestrator/open-session.test.ts` (2026-10-01) |
