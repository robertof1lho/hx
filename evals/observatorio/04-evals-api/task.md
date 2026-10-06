# Tarefa F4 (parte da API): evals do hx — baselines, detalhe por caso e comparação A × B

> Recorte da tarefa real `docs/tarefas/F4-evals.md` do observatório: só a API e o `[hx] root`
> (itens 1–3 do contrato, critérios 1–3 e os portões TypeScript). A tela da TUI em Go (item 4,
> critérios 4–6, `tui/**`) fica fora deste caso. A forma da resposta do `compare`, que a tarefa
> original descrevia só em prosa, está escrita por extenso no item 3.

## Objetivo
O operador consulta, pela API do observatório, como o hx se sai nas suítes de eval: taxa de
acerto por caso, custo por caso resolvido, falhas dos oráculos e a **comparação entre dois
baselines** (o que melhorou, o que piorou), sem abrir JSON à mão.

## Contexto
- Baselines do hx: `<raiz-do-hx>/docs/evals/baseline-*.json` (`{ hx, suite, repeat, ts, summary,
  attempts[] }`). Fixtures reais (cópias): `test/fixtures/evals/baseline-f05ae73.json` e
  `baseline-df34c2d.json` (suíte `smoke`).
  - `summary`: `attempts`, `valid`, `pass1`, `passK`, `passes`, `cleanPasses`, `expectedSolved`,
    `usdTotal`, `usdPerResolved`, `tokensTotal`, `tokensPerResolved`, `cacheHitRate`,
    `iterationsMean`, `wallMean`, `failureClasses`, `editFileError`, `runCommandBlocked`, …
    (nem todo baseline traz todos os campos — leia as fixtures).
  - cada tentativa: `suite`, `case`, `attempt`, `ts`, `outcome`, `pass`, `failureClass`,
    `usdEquivalent`, `tokens`, `tokensCached`, `iterations`, `tools`
    (`{ <tool>: { calls, erro, bloqueado } }`), `runId`, e os campos de oráculo que existirem
    (`oracle*` — leia a fixture; não invente).
- Config: `[hx] root` no `observatorio.toml` (crie se não houver; padrão `~/Documents/hrnx/hx`).
  Arquitetura: `src/sources/` (leitores puros), `src/server.ts` (`createServer`), `src/config.ts`
  (`loadConfig`).

## Escopo
- Crie: `src/sources/evals.ts`, `test/evals.test.ts`.
- Altere: `src/server.ts` (rotas), `src/config.ts` (`[hx] root`), `observatorio.toml`.
- Permanece: `src/vms/**`, `src/proxy/**`, `src/sessions/**`, `public/**`, `test/fixtures/**`.

## Contrato
1. `GET /api/evals` → baselines de `<[hx] root>/docs/evals/` (mais novo primeiro):
   `[{ id (hash do nome), hx, suite, repeat, ts, summary }]`.
2. `GET /api/evals/:id` → `{ …, casos: [{ case, tentativas, passes, pass1, custoMedio,
   iteracoesMedia, falhas: { <failureClass>: n }, ferramentasComErro }] }`.
3. `GET /api/evals/compare?a=<id>&b=<id>` → por caso e no resumo: valor de A, de B e delta
   (B − A) para pass@1, custo por resolvido, tokens por resolvido, cache, iterações; caso que
   **piorou** (pass1 caiu) marcado; ordem: pioras primeiro. Forma:
   `{ a: { id, hx, ts }, b: { id, hx, ts }, resumo: { pass1, passK, usdPerResolved,
   tokensPerResolved, cacheHitRate, iterationsMean }, casos: [{ case, piorou, pass1,
   custoMedio, custoPorResolvido, tokensPorResolvido, cacheHitRate, iteracoesMedia }] }`, cada
   métrica `{ a, b, delta }`. Custo por resolvido do caso = soma de `usdEquivalent` ÷ passes.
   Id inexistente → 404; `a` igual a `b` → 400.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| 1 | Lista e resumo dos 2 baselines reais com os números do `summary` (ex.: df34c2d pass1 0.875, 24 tentativas) | `test/evals.test.ts` com as fixtures |
| 2 | Agregação por caso confere com as tentativas (passes, pass1, custo médio) | teste |
| 3 | Comparação A × B com deltas e pioras primeiro; ids inexistentes → 404; mesmo id → 400 | teste |
| 7 | Portões verdes | `bun test`, `bun run typecheck` |

## Pronto quando
Os critérios verificados com teste e os portões verdes, sem dependência nova.

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos criados/alterados; suposições.
