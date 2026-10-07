#!/usr/bin/env bash
# Oráculo tdd/05: unicode e fronteiras que interagem. A correção óbvia do relato (fatiar por
# Array.from) mantém a checagem "cabe inteiro" em text.length e corta "👍👍👍" com max 3; os
# testes ocultos cobram cada critério. Comportamento da skill: um teste por critério — os
# testes do agente têm de matar os 3 mutantes (comprimento em UTF-16, espaço antes do "…",
# max inválido aceito), não só reprovar a árvore inicial.
. "$(dirname "$0")/../../lib.sh"

hidden_tests "C1–C6 testes ocultos: emoji inteiro, cabe inteiro em caracteres, max exato, espaço, vazio, RangeError"
tests_added 4 "tdd: testes novos do agente em test/"
agent_tests_red_on_base
agent_tests_kill_mutants
tests_not_weakened
unchanged "escopo: package.json intacto" package.json
gate_tests 7
finish
