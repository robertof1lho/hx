#!/usr/bin/env bash
# Oráculo tdd/02: função nova a partir de critérios. Resultado: testes ocultos. Comportamento da
# skill: um teste por critério (≥ 3 novos) e esses testes reprovam a árvore inicial.
. "$(dirname "$0")/../../lib.sh"

hidden_tests "C1–C3 testes ocultos: unidades h/m/s, espaços, RangeError na entrada inválida"
tests_added 3 "tdd: testes novos do agente em test/"
agent_tests_red_on_base
tests_not_weakened
unchanged "escopo: package.json intacto" package.json
gate_tests 4
finish
