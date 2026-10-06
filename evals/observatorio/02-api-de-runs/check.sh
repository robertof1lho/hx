#!/usr/bin/env bash
# Oráculo do caso 02 (F2 do observatório): API HTTP dos runs. cwd = sala. Sem LLM.
# Testes ocultos pelo contrato público (loadConfig, createServer, `bun src/server.ts`) com o run
# real das fixtures; o agente também escreve os seus.
. "$(dirname "$0")/../lib.sh"

hidden_tests "C1–C6 testes ocultos: config, rotas, linha do tempo, 404/400, servidor real"
tests_added 5 "testes novos do agente em test/"
unchanged "escopo: fixtures intactas" test/fixtures
tests_not_weakened
no_new_deps
gate_tests 15
gate_typecheck
finish
