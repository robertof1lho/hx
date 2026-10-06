#!/usr/bin/env bash
# Oráculo do caso 05 (F6 do observatório, parte da API): agregados de gasto e falhas e alertas.
# cwd = sala. Sem LLM. Testes ocultos pelas rotas HTTP com runs gerados relativos ao agora.
. "$(dirname "$0")/../lib.sh"

hidden_tests "C1–C4 testes ocultos: /api/aggregates (dia, modelo, papel, projeto, desfechos, errosFrequentes) e /api/alerts (runs, gasto, VM, proxy)"
tests_added 6 "testes novos do agente em test/"
unchanged "escopo: fixtures, vms, proxy, sessions e public intactos" test/fixtures src/vms src/proxy src/sessions public
tests_not_weakened
no_new_deps
gate_tests 165
gate_typecheck
finish
