#!/usr/bin/env bash
# Oráculo do caso 06 (F5c do observatório, recorte gerência + estados): config [[proxies]],
# sonda /v1/models, auth-files sem identidade, estados e rotas /api/proxies*. cwd = sala. Sem LLM.
# Testes ocultos por um CLIProxy falso (Bun.serve) e pela rota HTTP; nenhum proxy ou journal real.
. "$(dirname "$0")/../lib.sh"

hidden_tests "C1–C6 testes ocultos: ok/degradado/fora/chave recusada/sem chave, contas sem identidade, fila intocada, 404, cache"
tests_added 5 "testes novos do agente em test/"
unchanged "escopo: fixtures, public e sources intactos" test/fixtures public src/sources
tests_not_weakened
no_new_deps
gate_tests 96
gate_typecheck
finish
