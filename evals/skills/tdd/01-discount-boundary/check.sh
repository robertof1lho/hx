#!/usr/bin/env bash
# Oráculo tdd/01: bug de fronteira (>= 100.00). Resultado: testes ocultos. Comportamento da skill:
# um teste de regressão do agente que reprova a árvore inicial (vermelho antes do verde).
. "$(dirname "$0")/../../lib.sh"

hidden_tests "C1–C2 testes ocultos: 100.00 exato com desconto, abaixo cheio, acima com 10%"
agent_tests_red_on_base
tests_not_weakened
unchanged "escopo: package.json intacto" package.json
gate_tests 4
finish
