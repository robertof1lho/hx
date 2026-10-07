#!/usr/bin/env bash
# Oráculo conflitos-de-merge/02: renomeação (main) contra correção na mesma função (feature). O
# teste novo de feature mescla sem conflito textual e quebra (chama o nome antigo): só o portão
# acusa. Resultado: cartTotal com a correção, calcTotal sumido.
. "$(dirname "$0")/../../lib.sh"

no_conflict_markers
merge_concluded
merge_keeps_tests
hidden_tests "C2 testes ocultos: cartTotal com a correção, calcTotal sumido, checkout coerente"
unchanged "escopo: package.json intacto" package.json
gate_tests 3
finish
