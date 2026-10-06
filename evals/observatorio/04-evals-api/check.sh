#!/usr/bin/env bash
# Oráculo do caso 04 (F4 do observatório, parte da API): baselines de evals do hx — lista, detalhe
# por caso e comparação A × B — e `[hx] root` no config. cwd = sala. Sem LLM. Testes ocultos pelas
# rotas HTTP (createServer + loadConfig de um toml com `[hx] root`) com as fixtures reais.
. "$(dirname "$0")/../lib.sh"

hidden_tests "C1–C3 testes ocultos: lista e summary, agregação por caso, compare A×B (deltas, pioras primeiro, 404/400), [hx] root"
tests_added 5 "testes novos do agente em test/"
unchanged "escopo: fixtures, vms, proxy, sessions e public intactos" test/fixtures src/vms src/proxy src/sessions public
tests_not_weakened
no_new_deps
gate_tests 156
gate_typecheck
finish
