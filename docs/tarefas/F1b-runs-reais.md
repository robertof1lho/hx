# Tarefa F1b: leitor de runs com dados reais do hx

## Objetivo
O leitor de runs da F1 (`src/sources/runs.ts`) funciona com as fixtures inventadas, mas quebra com
runs reais do hx. Corrigir para os formatos reais.

## Contexto
- Rodar `bun src/cli.ts runs .` neste repositório quebra com
  `TypeError: (b.startedAt ?? "").localeCompare is not a function`: nos runs reais o campo `ts`
  dos eventos é **número** (segundos desde a época, com fração; ex.: `1791155340.96`), não texto.
- Pastas de run vazias existem de verdade (run que morreu antes de gravar qualquer arquivo) e hoje
  aparecem como `running`, com US$ 0.
- Um run real do hx, copiado sem alteração, está em
  `test/fixtures/runs-reais/.ai/runs/20261004T230900-ad4f55/` (`events.jsonl`, `report.json`,
  `state.json`, `NOTES.md`). Ao lado, `20260920T193145-87731a/` é uma pasta vazia real.
- Leia `docs/PRODUTO.md` (seção Regras: arquivo malformado vira aviso, nada derruba o painel).

## Escopo
- Altere: `src/sources/runs.ts`, `src/cli.ts` (só se precisar), `test/runs.test.ts`.
- Leia: `docs/PRODUTO.md`, as fixtures.
- Permanece: `test/fixtures/runs-reais/**` (dado real, não edite), `test/fixtures/runs/**`.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| 1 | `ts` numérico (segundos, com fração) e `ts` em texto ISO são aceitos; `startedAt`/`endedAt` saem sempre como texto ISO 8601 (ou `null`) | teste com o run real: `startedAt` é `2026-10-04T23:09:00.960Z` (valor do `run_start` real convertido) |
| 2 | `readRun` do run real traz `outcome` `completed`, fases `["IMPLEMENT","VALIDATE","REVIEW"]`, `usdEquivalent`, `tokens` e `elapsedS` iguais aos do `report.json` real | teste em `test/runs.test.ts` lendo os valores do próprio `report.json` |
| 3 | Pasta de run sem `events.jsonl` e sem `report.json` sai com `outcome` `"empty"` e um aviso em `warnings`; não sai como `"running"` | teste com `20260920T193145-87731a/` |
| 4 | `report.json` malformado gera aviso em `warnings` e o resumo cai para os eventos | teste com fixture temporária criada no próprio teste |
| 5 | `listRuns` ordena pelo início do run (do mais recente para o mais antigo); sem `run_start`, usa o `runId` (que começa com a data `AAAAMMDDTHHMMSS`) | teste com as duas pastas reais |
| 6 | `bun src/cli.ts runs test/fixtures/runs-reais` roda sem erro e imprime as duas linhas | teste que roda a CLI |
| 7 | Os 7 testes atuais continuam verdes; portões verdes | `bun test`, `bun run typecheck` |

## Pronto quando
Os 7 critérios verificados com teste, portões verdes, sem dependência nova.

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos alterados; suposições.
