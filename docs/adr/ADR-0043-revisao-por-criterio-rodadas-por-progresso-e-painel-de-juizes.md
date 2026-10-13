# ADR-0043: Revisão por critério, rodadas por progresso e painel de juízes

- **Status:** aceito
- **Data:** 2026-10-13
- **Relacionados:** ADR-0024, ADR-0030, ADR-0031, ADR-0032

## Contexto
Os runs finance-plan `20261013T010245-02bffc` (t32) e `20261013T010250-0cf6b3` (t30), ambos do
`implement` sem gerente, revisaram 4 vezes cada. Em todas as revisões o revisor verificou de novo
todos os critérios do zero (N1…N6 e C1 no t32; o mesmo no t30, com A7), embora só C1 (A7 no t30)
falhasse em cada uma. O laço parou no teto fixo `max_correction_loops = 3`. O teto não olhava se a
rodada tinha progredido: corta um run que estava convergindo e deixa girar um que já parou.

No mesmo dia, toda revisão rodou em `claude-opus-5-5`, a família do implementador
(`model_family_degraded`, ADR-0030 `prefer`). O `gpt-5.6-terra` estava sem cota até 2026-10-31 e
o Gemini Pro até 2026-10-15. A revisão aprovava sem nenhum juiz independente.

Sondagem de 2026-10-13 pelo CLIProxy local:

| Modelo | Resultado |
|---|---|
| `gemini-3-flash` | responde e chama ferramenta certo (1,1 s, `read_file` com argumentos válidos) |
| `gemini-3.8-flash-high` | sem cota |
| `gemini-3.6-flash-high`, `gemini-3.7-flash-high` | 404 |
| `gpt-oss-120b-medium` | passa numa chamada isolada com ferramenta, mas travou como juiz em laço longo (run b53543) |

A emenda de 2026-10-13 do ADR-0024 já cobre outro caso: o ponto que falha depende de uma ação
bloqueada (`halted_needs_authority`). Esta decisão trata do laço quando o bloqueio não é a causa.

## Decisão
A revisão do `implement` passa a ser por critério e com evidência. As rodadas de correção seguem
enquanto o conjunto de critérios que falham encolhe. Quando o revisor roda sem independência de
família, aprovar exige dois juízes.

**Ledger por critério** (`src/prompts/review.ts`, `src/workflows/ledger.ts`):
- O revisor termina a resposta com um bloco ```` ```criteria ````. O bloco tem uma linha JSON
  `{id, verdict: met|unmet|partial, evidence}` por critério da tarefa e uma por achado bloqueante
  (`S1`, `S2`…). A 1ª linha `APPROVED`/`REJECTED` continua.
- Um `unmet`/`partial` sem `arquivo:linha` na evidência é inválido. O revisor recebe um pedido de
  conserto, uma vez só. O que continuar sem evidência vira `met`, com o evento
  `review_invalid_rejection`. Um `REJECTED` sem nenhuma linha que falha recebe o mesmo
  tratamento. O ledger decide: aprovado exatamente quando nenhuma linha falha com evidência.
- O ledger fica em `state.data.reviewLedger` (vai ao `state.json`, sobrevive ao `hx resume`). Ele
  guarda, por revisão, o número, o veredito, os ids que falham e a árvore git revisada
  (`git write-tree` numa cópia do índice), e, por critério, o histórico de vereditos e evidências.
  Cada revisão com ledger emite `review_ledger`.
- Um revisor sem bloco `criteria` (perfil antigo ou de projeto) segue o caminho legado, valendo
  só a 1ª linha.

**Re-revisão por delta:** da 2ª revisão em diante, o pedido ao revisor ganha o bloco
`## Re-review`. O bloco traz o ledger anterior (primeiro as linhas que falham, com a revisão desde
a qual falham) e o diff desde a revisão anterior, calculado contra a árvore gravada nela. O
revisor confirma primeiro cada linha que falhava. Depois faz um passe curto de regressão: só
sinaliza uma linha atendida que o delta tocou ou quebrou. O diff inteiro continua no pedido. O
handoff do CORRECT ganha `## Failing criteria`: cada critério que falha, há quantas revisões e a
evidência do revisor. A seção do ADR-0024 com o que já foi bloqueado continua.

**Rodadas por progresso** (CORRECT_CHECK):
1. `halted_needs_authority` (emenda do ADR-0024) é avaliado primeiro e vence.
2. Teto de segurança: `[budget] max_review_rounds` (padrão 8) rodadas de correção no run, de
   portão ou de revisão. Atingido, o run sai em `halted_max_corrections` com o evento
   `correction_cap`.
3. Quando o CORRECT_CHECK vem de uma REVIEW que reprovou pelo ledger, o número de critérios que
   falham é comparado com o da revisão anterior que também reprovou pelo ledger:
   - se caiu estritamente, segue;
   - se não caiu, é uma parada (`review_stalled`). O mesmo conjunto, ou outro do mesmo tamanho ou
     maior, conta como parada. Na primeira parada o CORRECT seguinte escala para `models.strong`,
     uma vez (`max_model_escalations`), quando este existe e é diferente do modelo atual. Sem
     escalonamento possível, o run sai em `halted_no_progress`, e o motivo nomeia os critérios
     que ainda falham e desde qual revisão (`noProgress` no report).
4. Portão vermelho, ou reprovação sem ledger, mantém o teto fixo: `max_correction_loops` rodadas
   seguidas desse tipo, depois o escalonamento, depois `halted_max_corrections`. O contador zera a
   cada revisão que reprova pelo ledger. É aqui que `max_correction_loops` continua valendo.

**Painel de dois juízes** (`src/orchestrator/review.ts`): quando o LLMClient serve o revisor com a
família do implementador (`model_family_degraded` desse agente durante a revisão), o mesmo pedido
vai a um segundo juiz. Ele é o primeiro modelo de `[models] panel_reviewer` (padrão
`["gemini-3-flash"]`, `[]` desliga) que cumpre todas estas condições:
- tem família conhecida e diferente da do juiz degradado;
- não está na memória de cota do LLMClient (`unavailable`);
- conclui com veredito e sem degradar.

As regras do painel:
- A aprovação exige que os dois aprovem.
- Cada juiz passa pela regra de evidência.
- Os ledgers se fundem: um critério falha se qualquer juiz o reprova com evidência, e as
  evidências vão juntas, marcadas com o juiz.
- O painel emite `review_panel {judges, verdicts, approved}`, e o report ganha `reviewPanels`.
- Sem segundo juiz utilizável, fica a revisão degradada única, com o aviso de sempre e o evento
  `review_panel_unavailable`.
- Quando o revisor volta a ser servido pela outra família, o painel não roda.

## Alternativas consideradas
| Alternativa | Por que não |
|---|---|
| Subir `max_correction_loops` | Mantém o defeito: o teto continua cego ao progresso e só gasta mais rodadas paradas |
| Parar só com o mesmo conjunto exato em duas revisões | Uma troca de critério do mesmo tamanho (C1 sai, C2 entra) giraria sem fim até o teto de segurança |
| Reprovação sem evidência continua reprovando | É o laço que se quer evitar: o implementador não tem o que corrigir e repete a rodada |
| Painel sempre ligado | Dobra o custo da revisão quando a família independente já julga |
| `gpt-oss-120b-medium` como segundo juiz | Travou como juiz em laço longo (run b53543) |
| Re-revisão só com o diff do delta | O revisor perde o contexto para a regressão; o delta vai junto do diff inteiro |

## Consequências
- O revisor gasta menos rodadas confirmando o que já passou. O implementador sabe quais critérios
  falham há várias revisões e que precisa mudar de abordagem.
- Um run que converge passa do antigo teto de 3 correções. Um run parado para na 2ª revisão sem
  queda, ou na 3ª quando há `models.strong`.
- O revisor precisa produzir o bloco `criteria`. Um perfil de projeto sem ele cai no caminho
  legado, com teto fixo.
- A fusão dos ledgers depende de os dois juízes usarem os mesmos ids. A tarefa com tabela
  `Criteria` garante isso; sem tabela, os ids `C1…` dos dois juízes podem não casar.
- O observatório mostra `review_ledger` (`1/7 falhando (C1 há 3 rodadas)`) e `review_panel` na aba
  review do detalhe do run.
- Revisar quando: a família independente voltar em definitivo (o painel fica raro), ou quando os
  evals mostrarem que a regra "estritamente menos" para runs que convergiriam.
