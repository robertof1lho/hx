# Tarefa F1: leitor de runs do hx

## Objetivo
Transformar a pasta de um run do hx (`.ai/runs/<runId>/`) num resumo tipado e listar os runs de
um projeto no terminal.

## Contexto
- Leia `docs/PRODUTO.md` (seção "Fontes de dados": eventos de `events.jsonl` e campos do
  `report.json`) e `AGENTS.md`.
- O repositório só tem o esqueleto: nenhum código de produto ainda.

## Escopo
- Crie `src/sources/runs.ts` com:
  - `type RunSummary = { runId, task, outcome, phases, usdEquivalent, tokens, cacheHitRate, elapsedS, startedAt, endedAt, failureClass, warnings }`
    (`outcome` é `"running"` quando não há `run_end`; `phases` são as fases de `phase_done` em ordem;
    `task` é a primeira linha não vazia da tarefa de `run_start`, sem `#`, até 80 caracteres).
  - `readRun(runDir: string): RunSummary` — usa `report.json` quando existe e cai para os eventos
    (`run_end.spend`) quando não existe.
  - `listRuns(projectRoot: string): RunSummary[]` — todos os runs de `<projectRoot>/.ai/runs/`,
    do mais recente para o mais antigo.
- Crie `src/cli.ts` com `bun src/cli.ts runs <projectRoot>`: uma linha por run com runId,
  outcome, USD (4 casas), tokens e a tarefa.
- Testes em `test/runs.test.ts` com fixtures em `test/fixtures/runs/` (crie pelo menos 3 runs:
  um concluído, um em andamento sem `run_end`, um com linha JSON quebrada no `events.jsonl`).

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| 1 | `readRun` de um run concluído traz outcome, fases em ordem, USD equivalente, tokens, cacheHitRate e duração do `report.json` | teste em `test/runs.test.ts` |
| 2 | Run sem `run_end` e sem `report.json` sai com `outcome = "running"` e sem lançar erro | teste |
| 3 | Linha JSON quebrada é ignorada e registrada em `warnings`; o resto do run é lido | teste |
| 4 | Pasta sem `report.json` usa `run_end.spend` dos eventos | teste |
| 5 | `listRuns` ordena do mais recente para o mais antigo e ignora entradas que não são pastas | teste |
| 6 | `bun src/cli.ts runs <raiz>` imprime uma linha por run | teste que roda a CLI sobre as fixtures |
| 7 | Portões verdes | `bun test` e `bun run typecheck` |

## Pronto quando
Os 7 critérios verificados, portões verdes, sem dependência nova.

## Relatório
Tabela critério → estado → evidência (arquivo:linha); arquivos criados; suposições.
