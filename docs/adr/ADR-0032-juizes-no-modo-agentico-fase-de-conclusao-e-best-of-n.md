# ADR-0032: Juízes no modo agêntico: fase de conclusão e best-of-N

- **Status:** aceito
- **Data:** 2026-10-08
- **Relacionados:** ADR-0006 (orquestrador é o modelo), ADR-0030 (juízes fora da família do
  implementador), ADR-0031 (revisão inconclusiva não aprova), SPEC-0013 (Q30, Q34, Q52)

## Contexto

Os perfis `completion-judge` e `selection-judge` existem (ADR-0030), mas só rodavam quando o
`manager` os chamava por `delegate`. Três lacunas sobravam no `--agentic`:

1. O run terminava `completed` pelo que o gerente e os filhos relatavam, desde que o último
   `commit` passasse e nenhuma delegação tivesse falhado (Q52). Um `REJECTED` do `reviewer` ou um
   `INCOMPLETE` do `completion-judge`, seguido de um `commit` verde, também acabava `completed`.
2. O `spawn_team` com `isolation: "worktree"` aplica **todos** os patches. Não havia modo "gerar N
   tentativas da mesma tarefa e aplicar uma": o gargalo do best-of-N é a seleção (7–15 p.p. entre
   o oráculo e o escolhido), e juízes LLM têm viés de posição de até 14 p.p.
3. O `commit` não devolvia o sha que criou; o perfil do gerente pedia o hash "quando conhecido".

O desenho completo e as fontes estão em `pesquisas/agentes/juizes/DESENHO.md` (§7, R1, R2, R7,
R8), fora deste repositório.

## Decisão

1. **Fase de conclusão (R1).** Quando o gerente termina bem e o livro do desfecho daria
   `completed`, o orquestrador roda o `completion-judge` sobre o workspace final
   (`src/orchestrator/completion.ts`), via `runStructured` (schema validado). Ligado por padrão
   quando o perfil existe; `[agentic] completion_judge = false` desliga.
   - `COMPLETE` → `completed`.
   - `INCOMPLETE` → o `missing` volta ao gerente como um turno de follow-up na mesma conversa, até
     `[agentic] completion_followups` vezes (padrão 1); depois, julga de novo.
   - `INCOMPLETE` depois dos follow-ups, `BLOCKED` ou juiz que falha (erro do provedor, schema,
     iterações, `BLOCKED:` por família, ADR-0030) → novo desfecho **`halted_incomplete`** (classe
     `agent`, ou a do erro HTTP), com `incomplete.judge = {verdict, missing?, reason?}` no
     `report.json` e no `agentic_run_end`. `verdict` é `INCOMPLETE`, `BLOCKED` ou `FAILED`.
2. **Sem narrativa (R8).** O juiz recebe só a tarefa original em `<task>`, `Base:` (HEAD no início
   do run, lido pelo `Operations`), o diff desde a base (commits do gerente incluídos, arquivos
   novos incluídos) e a checagem de adulteração. Nenhum relatório ou transcript de agente.
3. **Adulteração em código (R7).** `src/validation/tamper.ts` classifica cada arquivo do diff como
   `test`, `oracle`, `gate_config` ou `ci` e lista as linhas adicionadas que pulam ou isolam teste
   (`.skip`, `.only`, `xit`, `@pytest.mark.skip`…). A lista vai ao juiz e ao evento
   `completion_tamper_check`; o juiz decide se a mudança é legítima.
4. **Veredito delegado conta.** `delegate_done`/`child_done` levam `verdict` quando o relatório
   tem um: JSON com `verdict` (`COMPLETE`/`INCOMPLETE`/`BLOCKED`) de qualquer perfil, ou
   `APPROVED`/`REJECTED` na 1ª linha só de perfil com `avoid_family: implementer`. O
   `AgenticLedger` guarda o último veredito por agente; negativo pendente → `halted_incomplete`,
   e o `commit` posterior não o cobre. Um veredito positivo posterior do mesmo agente limpa.
5. **Best-of-N (R2): `spawn_team` com `select: "best"`.** Sem ferramenta nova. Todas as
   atribuições têm a MESMA `task` (os agentes podem variar); exige worktree e o perfil
   `selection-judge`, senão erro antes de qualquer filho rodar.
   - Cada candidato roda no próprio worktree; os portões rodam em código em cada um; quem falha,
     não muda nada ou termina com falha sai antes do juiz.
   - Os sobreviventes recebem ids neutros embaralhados (`C1`…; `random` injetável, semente fixa
     nos testes) e são movidos (`git worktree move`) para um diretório de juízo com
     `patches/<id>.patch`; as sondas do juiz ficam em `<id>/hx-probes/` e somem com o diretório.
   - O juiz é chamado duas vezes, a segunda com a ordem invertida. Só o mesmo id nas duas é
     aplicado; discordância, `NONE` nas duas, id desconhecido, juiz que falha ou patch que não
     aplica → nada aplicado, e a ferramenta devolve `ERROR: best-of-N applied nothing: <motivo>`.
   - Evento `selection` (`applied`, `reason`, `winners`, `discarded`). O livro do desfecho ignora
     os `child_done` dos candidatos (`candidate: true`) e conta a seleção como a delegação
     `spawn_team:select`: uma seleção sem vencedor sem outra posterior que aplique →
     `halted_delegation_failed`.
6. **Sha no commit.** O `commit` devolve `ok: committed sha <sha completo> — <portões>`; sem sha
   legível, `(sha unknown: …)`.

## Alternativas consideradas
| Alternativa | Por que não |
|---|---|
| Ferramenta nova `spawn_candidates` | Exige catálogo, lint, TUI, `run_inspect` e exportador da memória; o modo cabe no `spawn_team`, que já tem worktree, gasto por filho e limpeza |
| Reusar `halted_delegation_failed` para o juiz | Mistura "o trabalho delegado não terminou" com "um juiz disse que a tarefa não está pronta"; o operador e o `hx eval` precisam distinguir |
| Juiz falho → `completed` com aviso | Falha aberta; o desenho exige falhar fechado (T6) |
| Aceitar o vencedor da 1ª chamada quando as duas discordam | O viés de posição é o motivo da troca de ordem; discordância é falta de evidência |
| Passar o relatório do gerente ao juiz sob "alegações" | O R8 permite, mas o juiz já lê o workspace e roda os testes; o relato só ancora o veredito |

## Consequências

- Todo run `--agentic` com o perfil `completion-judge` paga uma (ou duas, com follow-up) rodada
  do juiz; `[agentic] completion_judge = false` volta ao comportamento anterior.
- `halted_incomplete` é um desfecho novo: TUI, `hx eval`, GitHub e o handoff da memória o tratam
  como qualquer desfecho diferente de `completed` (falha). Não é retomável pelo `hx resume`, que só
  retoma workflows.
- Best-of-N custa N candidatos + 2 chamadas do juiz, com 30% do orçamento divididos por N+2.
- Adiado: `[models].judge` e fallback fora da família (R4), medir FPR/FNR do juiz no `hx eval`
  (R6), `write_paths` do `selection-judge` no jail (R9) e o fallback "melhor por execução com
  `confidence: low`" quando as duas ordens discordam (R2) — hoje discordância não aplica nada.
- Revisar se `halted_incomplete` aparecer em runs que o oráculo do `hx eval` aprova (falso
  negativo do juiz) ou se a discordância entre ordens for frequente.
