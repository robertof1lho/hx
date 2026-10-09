# Tarefa F6: agregados e alertas — o que o Langfuse dava, a partir dos runs

## Objetivo
Com o Langfuse parado (2026-10-05), o observatório passa a ser o único lugar de análise: **gasto
ao longo do tempo** (por dia, modelo, papel de agente e projeto), **falhas mais comuns** e
**alertas** do que precisa de atenção agora — tudo lido dos `events.jsonl`/`report.json` dos runs
(inclusive dos worktrees) e das APIs que já existem (VMs, proxy, sessões).

## Contexto
- Runs: `src/sources/runs.ts` (`listRuns` já varre os worktrees; `readRun` soma o parcial de run
  em andamento). Eventos úteis: `llm_call` (`agent`, `model`, `requestedModel`, `inTokens`,
  `outTokens`, `cachedTokens`, `usd`, `durationMs` — os três últimos só em runs novos, Q54 do hx),
  `tool_call` (`tool`, `result` começando com `ERROR:`/`BLOCKED:`), `model_fallback`,
  `llm_error`, `delegate_done`/`child_done` (`ok`, `reason`), `run_end`/`agentic_run_end`
  (`outcome`, `failureClass`), `idle_limit`, `auto_blocked`, `authorization_granted`.
- Fixtures reais em `test/fixtures/runs-reais/` (vários runs, incluindo o agêntico e o recorte de
  payload). APIs existentes: `/api/vms`, `/api/proxies`, `/api/sessions` (estados e motivos).
- Os `events.jsonl` crescem rápido com `log_payloads` (6 MB em 12 min num run grande): leia
  **sem carregar o conteúdo dos payloads** (só os campos numéricos/curtos) e com cache por
  arquivo (tamanho + mtime).

## Escopo
- Crie: `src/aggregates/` (leitura incremental + agregação + regras de alerta), `test/aggregates.test.ts`,
  `tui/agregados*.go` (+ testes).
- Altere: `src/server.ts` (rotas), `tui/model.go` (tecla), `tui/client.go`, `tui/types.go`, e a
  borda superior do painel (`tui/painel_view.go`) só para o selo de alertas.
- Permanece: `src/vms/**`, `src/proxy/**`, `src/sessions/**`, `public/**`.

## Contrato
1. `GET /api/aggregates?dias=7` → `{ porDia: [{ dia, usd, tokens, runs, concluidos, falhos }],
   porModelo: [{ modelo, chamadas, usd, tokens, cacheHitRate, duracaoMediaMs|null, fallbacks }],
   porPapel: [{ agente, chamadas, usd }], porProjeto: [{ projeto, runs, usd }],
   desfechos: { <outcome>: n }, classesDeFalha: { <failureClass>: n },
   errosFrequentes: [{ chave, n, exemplo }] }` — `errosFrequentes` agrupa `ERROR:`/`BLOCKED:` de
   ferramenta e `llm_error` por chave estável (tipo + ferramenta + começo da mensagem sem números
   e caminhos, a mesma ideia do `errorGroup` da TUI).
2. `GET /api/alerts` → lista ordenada por gravidade `{ nivel: "critico"|"atencao", tipo, alvo,
   motivo, desde }`: run sem fim e sem evento há > 30 min; run `halted_*`/`failed_*` nas últimas
   24 h; proxy `degradado`/`fora`/`chave recusada` (conta com `usage_limit_reached` incluída);
   VM `degradada`/`inacessível`; gasto do dia acima de `[alertas] usd_dia` (padrão 20).
3. **TUI**: tecla `g` abre a tela **gastos**: caixas com sparkline/barras de US$ por dia (7 dias),
   tabela por modelo e por papel, desfechos e os erros mais frequentes. O painel (F5b) mostra na
   borda superior um selo `⚠ N` (número de alertas) e a tecla `a` abre a lista de alertas; `Esc`
   volta.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| 1 | Agregados por dia/modelo/papel/projeto batem com a soma dos `llm_call` das fixtures | `test/aggregates.test.ts` |
| 2 | `errosFrequentes` agrupa os erros reais das fixtures com contagem e exemplo | teste |
| 3 | Leitura não carrega payloads (`input`/`output`) e usa cache por arquivo | teste com leitor espião |
| 4 | Cada regra de alerta dispara com o caso real ou injetado e não dispara no caso normal | teste com relógio injetável |
| 5 | `g` abre gastos; `a` abre alertas; selo `⚠ N` na borda do painel | teste de `Update`/`View()` |
| 6 | Largura 90 e 200 sem linha estourada | teste do `View()` |
| 7 | Portões verdes | `bun test`, `bun run typecheck`, `bun run tui:vet`, `bun run tui:test` |

## Pronto quando
Os 7 critérios verificados com teste e os portões verdes.

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos criados/alterados; suposições.
