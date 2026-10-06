#!/usr/bin/env bash
# Oráculo do caso 01 (F1b do observatório): leitor de runs com os formatos reais do hx.
# cwd = sala. Sem LLM. Testes ocultos com as fixtures reais; o agente também escreve os seus.
. "$(dirname "$0")/../lib.sh"

hidden_tests "C1–C6 testes ocultos: ts numérico, run real, pasta vazia, report malformado, ordem, CLI"
tests_added 4 "testes novos do agente em test/"
unchanged "escopo: fixtures reais intactas" test/fixtures
unchanged "escopo: só runs.ts, cli.ts e testes mudam em src/" src ":!src/sources/runs.ts" ":!src/cli.ts"
tests_not_weakened
no_new_deps
gate_tests 7
gate_typecheck
finish
