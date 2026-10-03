#!/usr/bin/env bash
# Oráculo do caso 08 Fila: filtros e resumo. cwd = cópia do repo. Sem LLM.
# Extensão de rota da API: testes OCULTOS (handler e servidor real) exigem o contrato; o
# agente também precisa escrever os seus; o resto do servidor e a UI ficam intactos.
. "$(dirname "$0")/../lib.sh"

# texto
has server/routes/filaRevisao.ts 'resumo' "C3 a rota trata /resumo"
has server/routes/filaRevisao.ts 'searchParams|URLSearchParams' "C1 a rota lê a query string"

# comportamento
hidden_tests "C1/C2/C3 testes ocultos: filtros, 400, resumo, e as rotas pelo servidor real"
tests_added 3 "C4 testes novos acrescentados em server/"
unchanged "escopo: UI e módulos de servidor fora da rota intactos" src server ":!server/routes/filaRevisao.ts" ":!server/db.filaRevisao.ts" ":!server/*.test.ts"
tests_not_weakened
gate_tests "$BASE_TESTS"
gate_build
finish
