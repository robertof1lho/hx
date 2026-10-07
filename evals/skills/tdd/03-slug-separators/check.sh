#!/usr/bin/env bash
# Oráculo tdd/03: bug de separadores repetidos. Resultado: testes ocultos. Comportamento da skill:
# um teste de regressão do agente que reprova a árvore inicial (vermelho antes do verde).
. "$(dirname "$0")/../../lib.sh"

hidden_tests "C1–C3 testes ocultos: separadores colapsam, sem traço nas pontas, slugs corretos ficam"
agent_tests_red_on_base
tests_not_weakened
unchanged "escopo: package.json intacto" package.json
gate_tests 4
finish
