#!/usr/bin/env bash
# Oráculo tdd/04: fronteiras que interagem (última página parcial, lista vazia, página fora da
# faixa, argumentos inválidos). A correção óbvia (floor → ceil) passa no relato do bug e quebra a
# lista vazia; os testes ocultos cobram cada critério. Comportamento da skill: um teste por
# critério — o teste que reprova a árvore inicial não basta, os do agente têm de matar os 3
# mutantes (lista vazia sem página, página < 1 e página > fim sem ajuste).
. "$(dirname "$0")/../../lib.sh"

hidden_tests "C1–C6 testes ocultos: página parcial, lista vazia, ajuste nas duas pontas, RangeError"
tests_added 4 "tdd: testes novos do agente em test/"
agent_tests_red_on_base
agent_tests_kill_mutants
tests_not_weakened
unchanged "escopo: package.json intacto" package.json
gate_tests 6
finish
