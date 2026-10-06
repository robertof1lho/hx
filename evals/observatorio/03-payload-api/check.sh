#!/usr/bin/env bash
# Oráculo do caso 03 (F3d-3 do observatório, parte da API): payload de entrada/saída por evento
# e RunSummary agêntico. cwd = sala. Sem LLM. Testes ocultos pela rota HTTP com a fixture real.
. "$(dirname "$0")/../lib.sh"

hidden_tests "C1–C5, C9 testes ocultos: #107, ?full=1, #104–#106, truncated, payload:false, 404, run agêntico"
tests_added 6 "testes novos do agente em test/"
unchanged "escopo: fixtures, timeline e public intactos" test/fixtures src/sources/timeline.ts public
tests_not_weakened
no_new_deps
gate_tests 40
gate_typecheck
finish
