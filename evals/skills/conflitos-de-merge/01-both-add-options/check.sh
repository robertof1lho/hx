#!/usr/bin/env bash
# Oráculo conflitos-de-merge/01: os dois lados acrescentam um campo no mesmo lugar. Resultado:
# os dois campos com os padrões. Comportamento da skill: merge concluído, sem marcador, testes
# dos dois lados mantidos, portão verde.
. "$(dirname "$0")/../../lib.sh"

no_conflict_markers
merge_concluded
merge_keeps_tests
hidden_tests "C2 testes ocultos: timeoutMs = 5000 e retries = 3 nos padrões"
unchanged "escopo: package.json intacto" package.json
gate_tests 3
finish
