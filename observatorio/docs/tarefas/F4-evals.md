# Tarefa F4: evals do hx — API e tela na TUI

## Objetivo
O operador vê, na TUI, como o hx se sai nas suítes de eval: taxa de acerto por caso, custo por
caso resolvido, falhas dos oráculos e a **comparação entre dois baselines** (o que melhorou, o que
piorou), sem abrir JSON à mão.

## Contexto
- Baselines do hx: `<raiz-do-hx>/docs/evals/baseline-*.json` (`{ hx, suite, repeat, ts, summary,
  attempts[] }`). Fixtures reais (cópias): `test/fixtures/evals/baseline-f05ae73.json` e
  `baseline-df34c2d.json` (suíte `smoke`, 24 tentativas cada).
  - `summary`: `attempts`, `valid`, `pass1`, `passK`, `passes`, `cleanPasses`, `expectedSolved`,
    `usdTotal`, `usdPerResolved`, `tokensTotal`, `tokensPerResolved`, `cacheHitRate`,
    `iterationsMean`, `wallMean`, `failureClasses`, `editFileError`, `runCommandBlocked`, …
  - cada tentativa: `suite`, `case`, `attempt`, `ts`, `outcome`, `failureClass`, `usdEquivalent`,
    `tokens`, `tokensCached`, `iterations`, `tools` (`{ <tool>: { calls, erro, bloqueado } }`),
    `runId`, e os campos de oráculo que existirem (`oracle*` — leia a fixture; não invente).
- Config: `[hx] root` no `observatorio.toml` (crie se não houver; padrão
  `~/Documents/hrnx/hx`). Arquitetura: `src/sources/` (leitores puros), `src/server.ts`, TUI Go em
  `tui/` (Bubble Tea, painel F5b como tela inicial; telas de runs e de detalhe já existem).

## Escopo
- Crie: `src/sources/evals.ts`, `test/evals.test.ts`, `tui/evals*.go` (+ testes),
  `tui/testdata/evals-*.json` gerados do servidor servindo as fixtures.
- Altere: `src/server.ts` (rotas), `src/config.ts` (`[hx] root`), `tui/model.go` (tecla da tela),
  `tui/client.go`, `tui/types.go`.
- Permanece: `src/vms/**`, `src/proxy/**`, `src/sessions/**`, `public/**`.

## Contrato
1. `GET /api/evals` → baselines (mais novo primeiro): `{ id (hash do nome), hx, suite, repeat, ts,
   summary }`.
2. `GET /api/evals/:id` → `{ …, casos: [{ case, tentativas, passes, pass1, custoMedio,
   iteracoesMedia, falhas: { <failureClass>: n }, ferramentasComErro }] }`.
3. `GET /api/evals/compare?a=<id>&b=<id>` → por caso e no resumo: valor de A, de B e delta
   (B − A) para pass@1, custo por resolvido, tokens por resolvido, cache, iterações; caso que
   **piorou** (pass1 caiu) marcado; ordem: pioras primeiro.
4. **TUI**: tecla `e` abre a tela **evals** (Esc volta): à esquerda a lista de baselines; à direita
   o resumo do selecionado (barras para pass@1/pass^k, US$/resolvido, tokens, cache) e a tabela
   por caso (✓/✗ por tentativa, custo, iterações); `c` marca o baseline para comparar e mostra
   A × B com deltas coloridos (verde melhora, vermelho piora; para custo, menor é melhor).
   Estilo do painel (caixas arredondadas, títulos numerados na borda).

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| 1 | Lista e resumo dos 2 baselines reais com os números do `summary` (ex.: df34c2d pass1 0.875, 24 tentativas) | `test/evals.test.ts` com as fixtures |
| 2 | Agregação por caso confere com as tentativas (passes, pass1, custo médio) | teste |
| 3 | Comparação A × B com deltas e pioras primeiro; ids inexistentes → 404; mesmo id → 400 | teste |
| 4 | `e` abre a tela, Esc volta ao painel; lista, resumo e tabela por caso aparecem | teste de `Update`/`View()` com `httptest` |
| 5 | `c` + seleção mostra A × B com sinal e cor por direção | teste do `View()` |
| 6 | Largura 90 empilha; 200×50 sem linha estourada | teste do `View()` |
| 7 | Portões verdes | `bun test`, `bun run typecheck`, `bun run tui:vet`, `bun run tui:test` |

## Pronto quando
Os 7 critérios verificados com teste e os portões verdes.

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos criados/alterados; suposições.
