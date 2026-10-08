# ADR-0031: Revisão inconclusiva não aprova e turno final sem ferramentas no limite

- **Status:** aceito
- **Data:** 2026-10-08
- **Relacionados:** ADR-0007 (emenda do limite de exploração), SPEC-0013 (Q02, Q03, Q36, Q61)
- **Emenda:** SPEC-0013 Q02 (o desfecho `completed_unreviewed` deixa de ser produzido)

## Contexto

Três defeitos empurravam o revisor (e outros agentes que só leem) para aprovações sem verificação:

1. O limite de exploração valia para qualquer agente com uma ferramenta `mutates: true`, e o
   `run_command` é `mutates` (para permissão). O revisor, o `reader` via `delegate` e o worker
   `test-runner` recebiam, depois de 8 leituras, "make the edit now with write_file/edit_file" —
   ferramentas que eles não têm — e, para o revisor, a saída "already satisfied" sem ferramentas
   puxava para a aprovação. Em 20 leituras o run parava com `exploration_limit`.
2. A fase REVIEW tratava revisão inconclusiva (limite, orçamento) e revisão sem
   `APPROVED`/`REJECTED` na 1ª linha como `approved: true`, com desfecho `completed_unreviewed`
   (SPEC-0013 Q02). O `hx fix-ci`, o relatório do GitHub e o fechamento de memória contavam esse
   desfecho como entregue.
3. O prompt do turno final do revisor (Q61) mandava "reprovar só quando o que viu contradiz",
   o oposto da regra do perfil e da skill de revisão ("sem evidência file:line = não atendido").

Além disso, um agente que batia em `max_iterations` devolvia só "iteration limit reached": o pai
(`delegate`, `spawn_team`, workflows) perdia o que ele já tinha feito.

## Decisão

1. **O limite de exploração vale só para quem escreve arquivo.** A ferramenta declara
   `writesFiles: true` (`write_file`, `edit_file`); `mutates` continua com o sentido de permissão
   e de efeito (Q28, Q03). Em fase confinada (PLAN, `confineWrites`), a ferramenta leva o
   `writeScope` e o aviso pede "write the plan file (<caminho>)", não "make the edit".
2. **Revisão sem veredito não é aprovação.** A fase REVIEW liga sempre o turno final de veredito
   (`finalVerdict`, qualquer que seja o perfil), e ele vale para os dois limites (iterações e
   exploração). Se mesmo assim não houver veredito válido, `reviewChange` devolve
   `approved: false` com status `inconclusive` ou `no_verdict`, e o run termina com o desfecho
   novo **`halted_unreviewed`** (classe `agent`): gates verdes, mudança não revisada, sem CORRECT
   (não há notas a corrigir), sem fechar a wiki. É retomável: `hx resume` volta ao REVIEW.
3. **Turno final: sem evidência vista = não atendido.** O critério sem file:line já visto neste
   run é não atendido, e o veredito é `REJECTED`.
4. **`final_report: true` no perfil** dá a qualquer agente um último turno sem ferramentas no
   limite de iterações ou de exploração, pedindo o relatório normal com o inacabado marcado. O
   resultado continua `ok: false` com o motivo do limite (`max_iterations`/`exploration_limit`):
   só a saída muda. Perfil com `output_schema` recebe o pedido do JSON do schema dizendo que não
   terminou; como o resultado é `ok: false`, o `runStructured` nunca o devolve como sucesso.
   `final_verdict` vence quando os dois estão ligados.

## Alternativas consideradas
| Alternativa | Por que não |
|---|---|
| Manter `completed_unreviewed` e só mudar o sentido para "revisão desligada/pulada" | A revisão desligada já sai `completed` com `review.status = disabled/skipped` (Q02.3); reaproveitar o nome confundiria report.json antigos, em que ele significa "aprovado sem veredito" |
| Mandar a revisão sem veredito para o CORRECT | Não há notas a corrigir: o implementador receberia um "REJECTED" vazio e o laço gastaria correções à toa |
| Excluir só o revisor do limite de exploração (por nome) | Deixa de fora o `reader` e o `test-runner`, e cada perfil novo que só lê teria de entrar na lista |
| Turno final com `ok: true` para `final_report` | O IMPLEMENT e o `runStructured` tratariam um agente que não concluiu como concluído — o sucesso falso que se quer evitar |

## Consequências

- Uma revisão que não decide para o run em vez de entregá-lo: o operador vê `halted_unreviewed`
  e retoma (`hx resume`) ou revisa à mão. O `hx eval` passa a contar essas tentativas com classe
  `agent`, não como passe limpo.
- `completed_unreviewed` segue aceito pelos consumidores (resume, GitHub, memória, TUI) só para
  report.json antigos.
- Uma chamada de LLM a mais por agente com a marca que bate no limite.
- Revisar se aparecerem runs `halted_unreviewed` frequentes: sinal de `max_iterations` curto no
  revisor ou de diff grande demais para uma revisão só.
