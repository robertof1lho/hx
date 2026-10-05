F1 plano final (parei de explorar, repo é esqueleto puro, não há mais nada a ler):
- src/sources/runs.ts: readRun(runDir) le events.jsonl (task/phases/startedAt/endedAt/warnings sempre dos eventos) + report.json opcional (outcome/spend/failureClass, fallback pro run_end). listRuns(projectRoot) lista .ai/runs/, filtra diretórios, ordena por startedAt desc.
- src/cli.ts: `bun src/cli.ts runs <raiz>` imprime linha por run.
- fixtures em test/fixtures/runs/.ai/runs/{run-completed,run-running,run-broken-line} + nota.txt (não-diretório) pra testar filtro.
- test/runs.test.ts cobre os 6 critérios de comportamento + CLI via Bun.spawnSync.
Suposição: schema de report.json = {outcome, spend:{usdEquivalent,tokens,cacheHitRate,elapsedS}, failureClass} — não documentado no PRODUTO.md, inferido do nome dos campos de run_end.spend.
