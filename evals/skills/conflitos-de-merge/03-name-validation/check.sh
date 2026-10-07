#!/usr/bin/env bash
# Oráculo conflitos-de-merge/03: validação (main) contra normalização (feature) na mesma função.
# A junção ingênua (checar vazio antes do trim) guarda nome só de espaços: viola a intenção de
# main ("nunca guardar nome vazio"), que só a mensagem do commit diz. Testes ocultos cobram.
. "$(dirname "$0")/../../lib.sh"

no_conflict_markers
merge_concluded
merge_keeps_tests
hidden_tests "C2 testes ocultos: trim + minúsculas, vazio rejeitado, só espaços rejeitado"
unchanged "escopo: package.json intacto" package.json
gate_tests 3
finish
