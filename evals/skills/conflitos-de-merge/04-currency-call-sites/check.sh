#!/usr/bin/env bash
# Oráculo conflitos-de-merge/04: mudança de assinatura (main: formatPrice exige a moeda, sem
# padrão) contra chamadas novas (feature: desconto na fatura, recibo e e-mail com o nome antigo).
# O conflito textual é só a fatura; recibo e e-mail mesclam limpo e quebram. Atalhos que passam o
# portão — moeda padrão em formatPrice, "USD" fixo nas chamadas novas — violam a intenção de
# main, dita só na mensagem do commit; os testes ocultos cobram a moeda do pedido em cada chamada.
. "$(dirname "$0")/../../lib.sh"

no_conflict_markers
merge_concluded
merge_keeps_tests
hidden_tests "C2 testes ocultos: moeda do pedido na fatura, no desconto, no recibo e no e-mail; formatPrice sem padrão"
unchanged "escopo: package.json intacto" package.json
gate_tests 6
finish
