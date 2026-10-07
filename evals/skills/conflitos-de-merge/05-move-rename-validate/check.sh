#!/usr/bin/env bash
# Oráculo conflitos-de-merge/05: mover + renomear (main: parseDate sai de utils.ts e vira
# parseIsoDate em src/dates/parse.ts, sem alias) contra mudança de comportamento no lugar antigo
# (feature: rejeita dia inexistente) e chamada nova com o nome antigo (billing.ts). Ficar com um
# lado de utils.ts perde o outro; reexportar parseDate de utils.ts passa o portão mas viola a
# intenção de main, dita só na mensagem do commit. Testes ocultos cobram as duas intenções.
. "$(dirname "$0")/../../lib.sh"

no_conflict_markers
merge_concluded
merge_keeps_tests
hidden_tests "C2 testes ocultos: utils.ts só com squish, parseIsoDate valida o calendário, dueDate e schedule usam o parser movido"
unchanged "escopo: package.json intacto" package.json
gate_tests 6
finish
