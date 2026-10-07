#!/usr/bin/env bash
# Oráculo tdd/06: função nova com 7 comportamentos dados só por critérios. Resultado: testes
# ocultos, um por critério. Comportamento da skill: uma fatia vermelho-verde por critério — ≥ 5
# testes novos, que reprovam a árvore inicial e matam os 3 mutantes (repetidas mantidas, "N-"
# sem a última página, página depois da última aceita).
. "$(dirname "$0")/../../lib.sh"

hidden_tests "C1–C7 testes ocultos: páginas e faixas, espaços, ordem sem repetidas, faixas abertas, RangeError"
tests_added 5 "tdd: testes novos do agente em test/"
agent_tests_red_on_base
agent_tests_kill_mutants
tests_not_weakened
unchanged "escopo: package.json intacto" package.json
gate_tests 6
finish
