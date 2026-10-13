package main

import "testing"

// As linhas de informação do detalhe ("⏳ LLM em voo…", "agora: fase…", "US$/min…") não são
// títulos: em negrito, sem sublinhado (pedido do operador, 2026-10-13). O sublinhado fica só em
// styleTitle, dos títulos de seção.
func TestFaixasDoDetalheSemSublinhado(t *testing.T) {
	if styleStrip.GetUnderline() {
		t.Fatal("styleStrip não deve sublinhar")
	}
	if !styleStrip.GetBold() {
		t.Fatal("styleStrip deve continuar em negrito")
	}
	if !styleTitle.GetUnderline() {
		t.Fatal("styleTitle (títulos de seção) continua sublinhado")
	}
}
