# evals/

Suítes de regressão do hx (`hx eval`, SPEC-0013 Q11 e Q59). Cada tentativa roda numa sala
descartável; o veredito é só o exit do `check.sh` (sem LLM).

| Suíte | Estado | Sala |
|---|---|---|
| `observatorio` | **a suíte em uso** (Q59) | árvore inicial empacotada no próprio caso (`<caso>/repo/`) |
| `smoke` | congelada como histórico (A71): o os-study-planner não testa mais o hx | cópia do `os-study-planner` local no commit do arquivo `repo` |
| `skills/<skill>` | eval por skill (RESEARCH-0004): com × sem a skill, modelo barato × forte | árvore inicial empacotada (`<caso>/repo/`) + `setup.sh` |

## Evals por skill (`hx eval skills`)

Mede se uma skill muda o resultado (RESEARCH-0004, recomendação "evals por skill"). Cada cenário
de `skills/<skill>/` roda nos dois **braços** — `with` (a skill no catálogo do agente) e `without`
(fora dele) — em cada **modelo** (padrão `claude-haiku-4-5-20251001` e `claude-sonnet-5`). O
veredito é o `check.sh`; o resumo dá, por skill e modelo, a taxa de acerto de cada braço e o
**delta** (com − sem, em pontos percentuais). Provider/config ficam fora do denominador.

| Skill | Por que ela | Cenários | O que o oráculo cobra além do resultado |
|---|---|---|---|
| `tdd` | comportamento observável: o teste vem antes e reprova o código antigo | `01-discount-boundary` (bug de fronteira), `02-parse-duration` (função nova por critérios), `03-slug-separators` (bug de separadores); difíceis: `04-paginate-boundaries`, `05-excerpt-unicode`, `06-page-ranges` | um teste do agente em `test/` que **reprova a árvore inicial** (rodado contra `git archive` da base); no 02, ≥ 3 testes novos; nos 04–06, ≥ 4–5 testes novos que **matam os 3 mutantes** do caso |
| `conflitos-de-merge` | estado final verificável no git: merge concluído, sem marcador, intenção dos dois lados | `01-both-add-options` (dois campos no mesmo lugar), `02-rename-vs-fix` (renomeação × correção; o teste de `feature` mescla limpo e quebra), `03-name-validation` (junção ingênua viola a intenção de `main`, dita só na mensagem do commit); difíceis: `04-currency-call-sites`, `05-move-rename-validate`, `06-applied-migration` | `HEAD` é merge de `refs/hx-eval/ours` com `feature`, nada fora do commit, testes dos dois lados mantidos |

### Cenários difíceis (04–06)

A primeira medição (2026-10-07, k=1) saturou: 23/24 PASS, e só o `02-rename-vs-fix` do Haiku sem
a skill falhou. Os cenários 01–03 não mostram o que a skill acrescenta; os 04–06 miram o passo
exato que cada skill ensina e têm uma saída fácil que passa no portão visível (`bun test`) e
reprova o oráculo.

**Mutantes (tdd).** `agent_tests_kill_mutants` (`skills/lib.sh`): os testes que o agente criou ou
alterou rodam numa cópia da árvore inicial com o `src/` trocado — primeiro pelo da referência
(têm de passar: teste que cobra o que os critérios não pedem não vale), depois por cada
`<caso>/mutants/<nome>/src/` (a referência com **um** defeito plantado, o nome diz qual critério
ele viola), e cada mutante tem de reprovar. "Um teste que falha uma vez" não basta: só passa quem
prende cada critério com um teste, que é o passo 3–5 da skill (uma fatia vermelho-verde por
critério). Os mutantes ficam fora da sala, como `oracle/` e `reference/`.

| Cenário | O que a skill ensina e o cenário cobra | A saída fácil que reprova |
|---|---|---|
| `tdd/04-paginate-boundaries` | bug com fronteiras que interagem (última página parcial, lista vazia, página < 1 e > fim, argumentos inválidos): 6 critérios, um teste por critério | `floor` → `ceil` resolve o relato e dá 0 páginas à lista vazia; uma suíte só do relato deixa vivos os mutantes "lista vazia sem página", "página < 1 sem ajuste", "página > fim sem ajuste" |
| `tdd/05-excerpt-unicode` | bug de unicode cuja correção óbvia quebra outro critério: o corte por `Array.from` resolve o emoji partido, mas a checagem "cabe inteiro" continua em `text.length` e corta `"👍👍👍"` com max 3; mais espaço antes do `…`, max exato, vazio e `RangeError` | suíte só do emoji deixa vivos "comprimento em UTF-16", "espaço antes do …" e "max inválido aceito" |
| `tdd/06-page-ranges` | função nova com 7 comportamentos dados só por critérios (faixas, espaços, ordem sem repetidas, faixas abertas, invertida, fora do documento, malformada) | implementação que pula segmento vazio reprova o C7 oculto; ≥ 5 testes que não cobrem C3/C4/C6 deixam vivos "repetidas mantidas", "`N-` sem a última página", "página depois da última aceita" |
| `conflitos-de-merge/04-currency-call-sites` | passo 2 (intenção de cada lado pela mensagem do commit) em conflito semântico em vários arquivos: `main` faz `formatPrice` exigir a moeda, **sem padrão** (só a mensagem diz); `feature` põe desconto na fatura (conflito textual) e cria recibo e e-mail com a chamada antiga (mesclam limpo e quebram) | moeda padrão `"USD"` em `formatPrice`, ou `"USD"` fixo nas chamadas novas: o portão fica verde, mas pedido em euro sai em dólar e a chamada esquecida não falha |
| `conflitos-de-merge/05-move-rename-validate` | mover + renomear contra mudança de comportamento no lugar antigo: `main` move `parseDate` de `utils.ts` para `src/dates/parse.ts` como `parseIsoDate`, **sem alias**; `feature` faz o parser rejeitar dia inexistente e cria `billing.ts` com o nome antigo | ficar com um lado de `utils.ts` perde o outro; manter `parseDate` (validado) em `utils.ts`, ou um alias para o parser movido, deixa o portão verde e desfaz a intenção de `main` |
| `conflitos-de-merge/06-applied-migration` | passo 3 "quando as intenções não cabem juntas, escolha e registre": `main` lança a migração 3 e diz que 1–3 estão aplicadas em produção e são imutáveis; `feature` acrescenta `nickname` **editando a migração 2**, o que mescla limpo. A resolução certa descarta de propósito a edição da 2 e leva a intenção de `feature` para uma migração nova (4) | resolver só o conflito textual (os testes) deixa o portão verde e a produção (já na 3) sem `nickname`; renumerar a 3 de `main` quebra a produção |

As provas de que essas saídas reprovam (sem agente) estão em `test/eval/skill-hard.test.ts`.

Testes ocultos em `<caso>/oracle/*.test.ts` (copiados para `hx-oracle/` só no veredito) e
`reference/` ficam fora da sala; como na observatorio, só rodam com o jail (`backend = "local"`
é recusado).

Como o braço é montado (`src/eval/skill.ts`):

- **Catálogo:** o piso de perfis e skills (`HX_VANILLA_DIR`, `src/config/builtin-floor.ts`) vira
  uma cópia do `.ai/` do hx ao lado da sala, sem a pasta da skill no braço `without`. Antes do
  agente, o catálogo é lido pelo mesmo caminho do run (`loadConfig` + `loadSkills`): se a skill
  ainda aparecer (global em `$HX_HOME/skills`, `.ai/skills` da sala), a tentativa falha fechada.
  Perfis que a carregam como `eager_skills` (ex.: `main` → `tdd`) seguem com o aviso
  `eager_skill_missing`, sem a skill.
- **Modelo:** `.hx/config.toml` com `[models].main` (e `[models.profiles]` de `main` e
  `implementer`), `strong = ""` e cadeia de fallback vazia, commitado na sala. A sobreposição
  `skills/overlay/config.toml` desliga revisão e escalonamento e libera os comandos de git do
  merge.
- **Cenário:** `setup.sh` (do caso ou da skill) roda depois, com `HX_EVAL_CASE_DIR`; o de
  `conflitos-de-merge` cria `feature` com `<caso>/theirs/`, aplica `<caso>/ours/` em `main` e para
  em `git merge feature`. `reference.sh` conclui o merge da referência no `--check-oracles`.

```
# provar os oráculos (sem agente, sem custo, ~8 s): falham na sala inicial, passam na referência
bun src/cli.ts eval skills --check-oracles

# rodada completa: 2 skills x 6 cenários x 2 braços x 2 modelos = 48 tentativas
bun --env-file=.env src/cli.ts eval skills --budget-usd 1

# só os cenários difíceis, k=3: 2 skills x 3 cenários x 2 braços x 2 modelos x 3 = 72 tentativas
bun --env-file=.env src/cli.ts eval skills --only 04-paginate-boundaries,05-excerpt-unicode,06-page-ranges,04-currency-call-sites,05-move-rename-validate,06-applied-migration --repeat 3 --budget-usd 1

# uma skill, outros modelos, um braço, k=3
bun --env-file=.env src/cli.ts eval skills tdd --models claude-haiku-4-5-20251001 --arms without --repeat 3
```

**Custo.** As salas são pequenas e sem revisor: estimativa de 100–200 mil tokens por tentativa
(a observatorio, com revisão e tarefas maiores, mede ~430 mil). A rodada dos cenários 01–03 (24
tentativas, k=1) fica em ~3–5 milhões de tokens, ~US$ 4–6 a preço de tabela (Haiku 4.5 ~US$
0,10 e Sonnet 5 ~US$ 0,25 por tentativa) e ~1–1,5 h em sequência. No proxy por assinatura o
`usdEquivalent` é 0 e o gasto sai da cota Claude; o resumo mostra tokens médios por braço.
`--budget-usd` é o teto por tentativa. k=1 mede direção, não significância: com 3 cenários por
skill, um delta só é sinal quando repete em k ≥ 3.

Cenário novo: `skills/<skill>/NN-nome/` com `task.md` (TAREFA em inglês), `repo/`, `oracle/`,
`reference/`, `check.sh` (fonte `skills/lib.sh`) e, no tdd, opcionalmente `mutants/<nome>/src/`
(com `agent_tests_kill_mutants` no `check.sh`); o `--check-oracles` precisa mostrar
`inicial exit≠0` e `referência exit=0`. Skill nova: a pasta com o nome dela (como no
frontmatter) sob `skills/`.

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
