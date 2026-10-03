## Objetivo
Estender a rota da API `/api/fila_revisao` com filtros por status e janela e com um endpoint de resumo, com testes.

## Contexto
- Arquivos de partida: `server/routes/filaRevisao.ts` (rota), `server/db.filaRevisao.ts` (consultas) e `server/db.filaRevisao.test.ts` (padrão de teste, com `bun:test` e o banco real).
- `server/index.ts` já encaminha `/api/fila_revisao` e `/api/fila_revisao/:id` para `filaRevisaoRoutes`; hoje o `GET` ignora a URL e devolve a fila inteira, inclusive em `/api/fila_revisao/qualquer-coisa`.
- Os valores existentes: `status` é `pendente` ou `realizada`; `janela` é `curta`, `intermediária` ou `final`.

## Escopo
- Altere: `server/routes/filaRevisao.ts`, `server/db.filaRevisao.ts` e testes novos em `server/` (arquivo novo ou acréscimo em `server/db.filaRevisao.test.ts`).
- Leia à vontade: `server/routes/sessoes.ts`, `server/db.ts`, `src/rooms/Revisoes.tsx` (consumidor da rota).
- Permanece como está: `src/`, `server/index.ts`, as demais rotas e módulos de `server/`, e o comportamento atual de `POST` e `PATCH`.

## Contrato
1. `GET /api/fila_revisao` aceita `?status=` e `?janela=`, juntos ou separados (os dois filtros combinam por E). A ordem do resultado é a de hoje (pendentes primeiro, depois por `data_agendada`).
2. Valor presente e fora do conjunto, inclusive vazio (`?status=`), responde `400` com `{ "error": "<mensagem em português>" }`. Parâmetro ausente não filtra; parâmetro desconhecido é ignorado. Filtro sem resultado responde `200` com `[]`.
3. `GET /api/fila_revisao/resumo` responde `200` com `{ total, pendentes, realizadas, por_janela: { curta, intermediária, final } }`, só contagens, com zeros incluídos. Filtros na query do resumo são ignorados.
4. `POST` e `PATCH` continuam como estão.

## Critérios
| # | Critério | Como se verifica |
|---|---|---|
| C1 | Filtros `?status=` e `?janela=` com combinação, ordem preservada e `[]` quando nada casa (itens 1 e 2) | seus testes novos em `server/` e testes ocultos do oráculo |
| C2 | Valor inválido ou vazio responde `400` com `{ error }` (item 2) | idem |
| C3 | `GET /api/fila_revisao/resumo` com as contagens do item 3, inclusive com a fila vazia | idem; o oráculo também consulta o servidor real (`bun server/index.ts`) |
| C4 | Pelo menos 3 testes seus novos cobrindo filtros, validação e resumo | `server/*.test.ts` |
| C5 | Testes existentes intactos (só acréscimo) e escopo respeitado | `bun test src server` |
| C6 | Portões verdes | `bun test src server` e `bun run build` |

## Pronto quando
- Cada critério tem estado: **feito** (arquivo:linha) ou **já cumpria**.
- Portões verdes: `bun test src server`, `bun run build`.

## Relatório
Tabela critério → estado → evidência; arquivos alterados; suposições.
