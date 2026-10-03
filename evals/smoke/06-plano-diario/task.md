## Objetivo
Criar a função pura `planStudyDays`, que distribui os capítulos pendentes pelos dias de estudo até a prova, com testes de unidade.

## Contexto
- Arquivos de partida: `src/schedule.ts` (datas ISO e funções puras no estilo do projeto), `src/risk.ts` e `src/risk.test.ts` (padrão de teste com `bun:test`).
- O módulo novo é `src/plan.ts`; os testes novos ficam em `src/plan.test.ts`.
- As datas (`datas`) são textos ISO opacos: a função não as interpreta nem as ordena.

## Escopo
- Altere: crie `src/plan.ts` e `src/plan.test.ts`.
- Leia à vontade: `src/schedule.ts`, `src/risk.ts`, `src/risk.test.ts`.
- Permanece como está: todo o resto, em especial `src/rooms/`, `server/` e os testes existentes.

## Contrato

```ts
export type Prioridade = 'alta' | 'média' | 'baixa' | 'integração'
export type PendingChapter = { id: string; ordem: number; prioridade: Prioridade; minutos: number }
export type DayPlan = { data: string; capitulos: string[]; minutos: number }
export type StudyPlan = { dias: DayPlan[]; sobra: string[] }
export function planStudyDays(pending: PendingChapter[], datas: string[], minutosPorDia: number): StudyPlan
```

Regras, na ordem em que se aplicam:

1. **Ordem de alocação:** prioridade `alta`, depois `média`, depois `integração`, depois `baixa`. Dentro da mesma prioridade, `ordem` crescente; se empatar, `id` em ordem lexicográfica crescente (`a` antes de `b`).
2. **`dias`** tem exatamente um item por data de `datas`, na ordem recebida, inclusive dias sem capítulo (`capitulos: []`, `minutos: 0`).
3. **Cada capítulo**, na ordem de alocação, vai para o primeiro dia (na ordem de `dias`) em que `minutos` do dia + `minutos` do capítulo `<= minutosPorDia` (limite inclusivo). Um capítulo nunca é dividido.
4. **Capítulo maior que `minutosPorDia`** não cabe em dia nenhum pela regra 3: ele ocupa sozinho o primeiro dia que ainda esteja vazio (o `minutos` do dia passa do limite) e nenhum outro capítulo entra nesse dia depois.
5. **Sem dia disponível**, o `id` do capítulo vai para `sobra`, na ordem de alocação.
6. Dentro de um dia, `capitulos` segue a ordem em que foram alocados; `minutos` é a soma.
7. **Entradas inválidas:** `minutosPorDia` ou o `minutos` de algum capítulo que não seja um número finito maior que 0 lança `RangeError`.
8. A função é pura: não altera `pending` nem `datas` (podem estar congelados), não lê relógio, não usa aleatoriedade e não faz E/S.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| C1 | `planStudyDays` implementa as regras 1 a 6 | testes ocultos do oráculo e os seus testes em `src/plan.test.ts` |
| C2 | Regras 7 e 8: `RangeError` nas entradas inválidas; função pura que não muta a entrada | idem |
| C3 | Pelo menos 4 testes seus em `src/plan.test.ts` cobrindo ordem, first-fit, sobra e capítulo maior que o limite | `src/plan.test.ts` |
| C4 | Os testes existentes continuam como estão e passam; nenhuma outra área é tocada | `bun test src server` |
| C5 | Portões verdes | `bun test src server` e `bun run build` |

## Pronto quando
- Cada critério tem estado: **feito** (arquivo:linha) ou **já cumpria**.
- Portões verdes: `bun test src server`, `bun run build`.

## Relatório
Tabela critério → estado → evidência; arquivos alterados; suposições.
