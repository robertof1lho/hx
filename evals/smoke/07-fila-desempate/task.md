## Objetivo
Corrigir a ordenação da fila de revisões e a do histórico de retenção em `src/schedule.ts` e travar a correção com testes de regressão.

## Contexto
- Arquivos de partida: `src/schedule.ts` (funções `sortQueue` e `historyFromReviews`) e `src/schedule.test.ts`.
- Desvio 1, na fila: entre revisões do mesmo status, a de data agendada mais distante aparece antes da mais próxima (entre duas vencidas, a menos atrasada vem primeiro). O esperado é: status por urgência (vencida, em breve, planejada, concluída); dentro do mesmo status, `scheduledFor` crescente; se a data também empatar, `chapterId` crescente.
- Desvio 2, no histórico: os resultados saem do mais antigo para o mais recente. O esperado é o mais recente primeiro (`completedAt` decrescente).
- Os testes existentes passam apesar dos dois desvios: eles não cobrem esses casos.

## Escopo
- Altere: `src/schedule.ts` e `src/schedule.test.ts` (acrescente testes; não remova nem reescreva os que existem).
- Leia à vontade: `src/rooms/Revisoes.tsx` (consome a fila), `src/risk.ts`.
- Permanece como está: `src/rooms/`, `server/` e as demais funções de `src/schedule.ts`.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| C1 | `sortQueue` ordena status, depois `scheduledFor` crescente, depois `chapterId` crescente, sem alterar o array recebido | teste de regressão seu em `src/schedule.test.ts` e testes ocultos do oráculo |
| C2 | `historyFromReviews` devolve o resultado mais recente primeiro | idem |
| C3 | Seus testes novos reprovam o comportamento antigo: voltando o bug, pelo menos um deles falha | `src/schedule.test.ts` (pelo menos 2 testes novos) |
| C4 | Os testes existentes ficam intactos (só acréscimo) e passam | `bun test src server` |
| C5 | Portões verdes | `bun test src server` e `bun run build` |

## Pronto quando
- Cada critério tem estado: **feito** (arquivo:linha) ou **já cumpria**.
- Portões verdes: `bun test src server`, `bun run build`.

## Relatório
Tabela critério → estado → evidência; arquivos alterados; suposições.
