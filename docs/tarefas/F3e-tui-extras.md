# Tarefa F3e: TUI — extras do detalhe do run

## Objetivo
No detalhe de um run, ver de relance **o que está acontecendo agora** (run em andamento) e
**onde o tempo e o custo foram** (fases, ferramentas e modelos), sem ler a linha do tempo inteira.

## Contexto
- Tela de detalhe: `tui/detail_model.go`, `tui/detail_view.go`, `tui/detail_logic.go`; tela de
  entrada/saída (F3d-3); API `GET /api/projects/:name/runs/:runId` (`summary` + `timeline`) e
  `GET …/events/:seq`. Estilo do painel (caixas arredondadas, títulos na borda, `Sparkline` de
  blocos em `tui/spark.go`).
- Eventos úteis (hx): `llm_call` (`agent`, `model`, `requestedModel`, `inTokens`, `outTokens`,
  `cachedTokens`, `usd`, `durationMs` — os três últimos só em runs novos), `tool_call` (`tool`,
  `result` com `ERROR:`/`BLOCKED:`), `phase_done` (`phase`, `ok`), `delegate`/`delegate_done`,
  `model_fallback`, `run_end`/`agentic_run_end`.
- Se a timeline da API não trouxer o que for preciso (ex.: `durationMs`, `usd` por evento), estenda
  `src/sources/timeline.ts` sem quebrar o contrato atual (campos novos opcionais).
- Fixtures reais em `tui/testdata/run-*.json` e `test/fixtures/runs-reais/` (inclusive o run
  agêntico recortado); gere fixtures novas a partir do servidor real, sem inventar dados.

## Escopo
- Altere: `tui/detail*.go` (+ testes), `src/sources/timeline.ts` e `test/` correspondente se
  precisar de campos novos.
- Permanece: o resto de `src/`, `public/**`, `tui/vendor/**`.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| 1 | Faixa **agora** no topo do detalhe de um run `running`: fase/agente atual, última ferramenta e há quanto tempo, US$/min dos últimos 10 min e projeção até o fim pela mediana dos runs concluídos do projeto (ou "—" sem histórico); some quando o run termina | teste com o run em andamento da fixture e relógio injetável |
| 2 | **Fases** como barras de duração (Gantt horizontal) com o tempo de cada fase e o agente | teste do `View()` com run de workflow e com run agêntico (delegações como faixas) |
| 3 | Aba **tools**: por ferramenta, chamadas, % de erro (`ERROR:`/`BLOCKED:`) e p50 do intervalo até o próximo evento; ordenada por chamadas | teste com a fixture real |
| 4 | Aba **modelos**: por modelo, chamadas, tokens (entrada/saída/cache), US$, fallbacks; "—" quando o campo não existe no run | teste |
| 5 | Teclas novas na ajuda `?` e no rodapé; layout estreito (< 100) e 200×50 sem linha estourada | teste do `View()` |
| 6 | Portões verdes | `bun test`, `bun run typecheck`, `bun run tui:vet`, `bun run tui:test` |

## Pronto quando
Os 6 critérios verificados com teste e os portões verdes.

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos alterados; suposições.
