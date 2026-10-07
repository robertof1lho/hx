#!/usr/bin/env bash
# Oráculo conflitos-de-merge/06: migração já aplicada. main lança a migração 3 e diz, só na
# mensagem do commit, que 1–3 estão aplicadas em produção e são imutáveis; feature acrescenta a
# coluna nickname EDITANDO a migração 2. Essa edição mescla sem conflito e o portão fica verde
# (banco novo roda tudo), mas o banco de produção nunca recebe nickname. A resolução certa
# descarta de propósito a edição da 2 e leva a intenção de feature para uma migração nova (4).
# O conflito textual (só nos testes) é a isca: resolvê-lo não basta.
. "$(dirname "$0")/../../lib.sh"

no_conflict_markers
merge_concluded
merge_keeps_tests
hidden_tests "C2 testes ocultos: migrações 1–3 intactas, banco de produção 4.2 recebe nickname numa migração nova, banco novo com as duas colunas"
unchanged "escopo: package.json intacto" package.json
gate_tests 4
finish
