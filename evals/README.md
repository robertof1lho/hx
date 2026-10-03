# evals/

Suíte de regressão do hx (`hx eval`, SPEC-0013 Q11). Cada caso roda numa cópia
descartável do `os-study-planner` no commit fixo do arquivo `repo`; o veredito é só o
exit do `check.sh` (sem LLM).

## Casos da suíte `smoke`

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
bun src/cli.ts eval smoke --repeat 3 --baseline docs/evals/baseline-<sha>.json

# só os casos de código novos (~45 min)
bun src/cli.ts eval smoke --repeat 3 --only 06-plano-diario,07-fila-desempate,08-fila-resumo

# comparar duas rodadas (A = baseline, B = nova)
bun src/cli.ts eval --compare docs/evals/baseline-<sha>.json evals/results/<ts>.jsonl
```

O baseline `baseline-f05ae73.json` foi gerado com os oráculos antigos (só greps); não é
comparável com a suíte endurecida. Gere um novo.
