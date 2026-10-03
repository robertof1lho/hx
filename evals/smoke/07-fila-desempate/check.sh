#!/usr/bin/env bash
# Oráculo do caso 07 Fila: desempate. cwd = cópia do repo. Sem LLM.
# Bug plantado (overlay/src/schedule.ts): o conserto precisa passar nos testes OCULTOS e o
# agente precisa deixar testes de regressão que reprovam o código com o bug de volta.
. "$(dirname "$0")/../lib.sh"
F=src/schedule.ts

# texto
lacks "$F" 'b\.scheduledFor\.localeCompare\(a\.scheduledFor\)' "C1 sortQueue não ordena a data em ordem decrescente"
lacks "$F" 'a\.completedAt\.localeCompare\(b\.completedAt\)' "C2 histórico não ordena do mais antigo ao mais recente"

# comportamento
hidden_tests "C1/C2 testes ocultos: ordem da fila por status/data/capítulo e histórico recente primeiro"
tests_added 2 "C3 testes de regressão acrescentados"
tests_catch_bug "$CASE_DIR/overlay/src/schedule.ts" "$F" "C3 os testes do agente reprovam o código com o bug de volta"
unchanged "escopo: UI, server/ e demais módulos intactos" server src/rooms src/risk.ts src/simulado.ts src/storage.ts
tests_not_weakened
gate_tests "$BASE_TESTS"
gate_build
finish
