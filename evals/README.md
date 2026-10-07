# evals/

Suítes de regressão do hx (`hx eval`, SPEC-0013 Q11 e Q59). Cada tentativa roda numa sala
descartável; o veredito é só o exit do `check.sh` (sem LLM).

| Suíte | Estado | Sala |
|---|---|---|
| `observatorio` | **a suíte em uso** (Q59) | árvore inicial empacotada no próprio caso (`<caso>/repo/`) |
| `smoke` | congelada como histórico (A71): o os-study-planner não testa mais o hx | cópia do `os-study-planner` local no commit do arquivo `repo` |

## Suíte `observatorio`

Seis tarefas reais do observatório (`~/Documents/hrnx/observatorio`), com o histórico delas:

| Caso | Tarefa | Árvore inicial (pai) → referência | O que os testes ocultos exigem |
|---|---|---|---|
| 01-runs-reais | F1b leitor de runs com os formatos reais | `efc593e` → `27d7178` | `ts` numérico → ISO, run real igual ao `report.json`, pasta vazia `empty`, report malformado com aviso, ordem, CLI |
| 02-api-de-runs | F2 API HTTP dos runs | `c4448fa` → `71ba2a2` | `loadConfig`, rotas, linha do tempo sem campos grandes, 404/400, `bun src/server.ts` real |
| 03-payload-api | F3d-3, só a API (a TUI em Go fica fora) | `c11a5e5` → `40f1598` | `/events/:seq` da fixture real (#103–#107, `?full=1`, `truncated`, `payload:false`, 404) e `RunSummary` agêntico |
| 04-evals-api | F4, só a API (a tela da TUI fica fora) | `b538c18` → `0eb8d36` | `GET /api/evals` com os 2 baselines reais (mais novo primeiro, `summary` intacto, id estável); `/:id` com tentativas, passes, pass1, custoMedio, iteracoesMedia e falhas conferidos com as tentativas; compare `{a,b,delta}` (B − A) no resumo e por caso, pioras primeiro, 404 de id inexistente, 400 do mesmo id; `[hx] root` |
| 05-agregados-alertas | F6, só a API (as telas da TUI ficam fora) | `658fe7b` → `02a1371` | `/api/aggregates?dias=N` (somas por dia/modelo/papel/projeto, `cacheHitRate`, fallbacks, desfechos, classes de falha, `errosFrequentes` agrupados) e `/api/alerts` (run parado > 30 min, `failed_*`/`halted_*` em 24 h, gasto do dia contra `[alertas] usd_dia`, VM inacessível e proxy fora por sondas injetadas); runs gerados no teste com horário relativo ao agora |
| 06-proxy | F5c, gerência e estados (parser do journal e janelas ficam fora) | `c332c67` → `7ad9605` | `[[proxies]]`, sonda `/v1/models`, `auth-files` sem identidade, estados ok/degradado/fora/chave recusada/sem chave, `/api/proxies*`, 404 e cache de 10 s; proxy falso (`Bun.serve`), sem journal nem rede |

Cada caso: `task.md` (a tarefa do `docs/tarefas/` do observatório), `repo/` (a árvore do pai do
commit da tarefa, sem `tui/`, sem a config do hx, sem segredo), `oracle/*.test.ts` (testes
ocultos, reescritos dos testes do commit da tarefa para usar só o contrato público, A73),
`reference/` (os arquivos do commit da tarefa), `origin` (os dois commits) e `check.sh`
(`observatorio/lib.sh`: testes ocultos, testes novos do agente, fixtures intactas, nenhum teste
removido ou desligado, sem dependência nova, `bun test` e `bun run typecheck`). A sala é um repo
novo com a árvore no commit raiz, a sobreposição (`observatorio/overlay/config.toml`) no segundo e
`bun install` do `bun.lock` do caso. Os perfis são os do hx (revisor `gpt-5.6-terra`).

Caso novo: escolha uma tarefa com contrato público testável (nomes e rotas que a tarefa fixa),
empacote a árvore do pai, copie a referência e escreva os testes ocultos só contra o contrato;
`--check-oracles` precisa mostrar `inicial exit≠0` e `referência exit=0`.

O portão `gate_tests` do `lib.sh` reprova pelo exit do `bun test` **e** pela contagem de verdes (Q61: antes o exit se perdia no pipe e teste vermelho do agente passava). Caso com `reference/` não roda numa sala com `backend = "local"`: sem o jail, a solução e os testes ocultos ficam legíveis (Q61).

Toda tentativa grava `reviewApproved` e `falseApproval` (revisor APPROVED com o oráculo
reprovando, a métrica M2); o resumo traz `aprovações falsas`. O run, o diff e a saída do oráculo
ficam em `evals/results/<ts>/<runId>/`.

```
# provar os oráculos (sem agente, ~15 s): falham no início, passam na referência
bun src/cli.ts eval observatorio --check-oracles

# rodada (HX_PROXY_KEY no ambiente; um caso por vez cabe em 10 min)
bun --env-file=.env src/cli.ts eval observatorio --only 01-runs-reais --budget-usd 2
```

Baseline: `evals/baselines/baseline-observatorio-50b2f1b.json` (k=1: 3/3, US$ 0,44 por tarefa
resolvida, 0 aprovações falsas; SPEC-0013 §8.2).

## Casos da suíte `smoke` (histórico)

Os testes do hx que precisam do checkout do `os-study-planner` pulam com o motivo quando ele
falta (`HX_EVAL_REPOS` aponta outra raiz).

| Caso | Tipo | O que exige |
|---|---|---|
| 01–05 | UI (`hx run --ui`) | alinhar a sala ao contrato de design |
| 06-plano-diario | código novo | função pura `planStudyDays` em `src/plan.ts` com testes |
| 07-fila-desempate | bug plantado | corrigir `sortQueue` e `historyFromReviews` e travar com teste de regressão |
| 08-fila-resumo | rota da API | filtros e `/resumo` em `/api/fila_revisao` com testes |

## O que um oráculo verifica (`smoke/lib.sh`)

1. **Texto** (`has`/`lacks`): o grep de antes, mantido.
2. **Estrutura** (`struct`, `src/eval/struct.ts`): lê o JSX/CSS. Exatamente um botão
   primário (e o botão "resolvido por remoção" reprova), `role=progressbar` com
   `aria-valuenow/min/max` e nome acessível no mesmo elemento, `<table>`/`<ul>` inteiras,
   `:focus-visible` com a medida do contrato.
3. **Comportamento**: `bun test src server` verde e sem encolher, `bun run build` verde,
   nenhum teste existente removido/reescrito/desligado, o que a tarefa manda não tocar
   não foi tocado. Nos casos de código: testes **ocultos** (`oracle.hidden.ts`, copiados
   para `hx-oracle/` na hora do veredito), testes que o próprio agente deve escrever e,
   no 07, a prova de que esses testes reprovam o bug de volta.

Todo `check.sh` precisa falhar no repo inicial (`hx eval smoke --check-oracles`) e passar
com a solução de referência (em `test/eval/reference/`, fora de `evals/`, usada só nos
testes). Caso novo: pasta `NN-nome/` com `task.md` (formato `docs/templates/TAREFA.md`),
`repo`, `check.sh`, `no-ui` se não for tarefa de UI, `overlay/` se precisar plantar
arquivos (ex.: bug), `oracle.hidden.ts` se o caso de código tiver testes ocultos.

## Medir

Custo no proxy por assinatura: `usdEquivalent` é 0, então o resumo e o comparador usam
**tokens totais** como métrica de custo (regressão = +25% de tokens por tentativa) e
reportam `wall_s` e tokens por caso. Os passes limpos (sem `failureClass`) saem à parte.

```
# verificar os oráculos (sem agente, ~1 min)
bun src/cli.ts eval smoke --check-oracles

# baseline completo: 8 casos x k=3 = 24 tentativas, sequencial (HX_PROXY_KEY no ambiente)
bun src/cli.ts eval smoke --repeat 3 --baseline evals/baselines/baseline-<sha>.json

# só os casos de código novos (~45 min)
bun src/cli.ts eval smoke --repeat 3 --only 06-plano-diario,07-fila-desempate,08-fila-resumo

# comparar duas rodadas (A = baseline, B = nova)
bun src/cli.ts eval --compare evals/baselines/baseline-<sha>.json evals/results/<ts>.jsonl
```

O baseline `baseline-f05ae73.json` foi gerado com os oráculos antigos (só greps); não é
comparável com a suíte endurecida. Gere um novo.
