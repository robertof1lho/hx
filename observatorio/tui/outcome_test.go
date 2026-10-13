package main

import "testing"

// Emenda ADR-0024 (hx): `halted_needs_authority` — o laço de correção parou porque a mudança
// pedida depende de um caminho/comando bloqueado. Símbolo e rótulo próprios (⊘, como o
// BLOCKED da linha do tempo), contado como falha no filtro `!`.
func TestOutcomeNeedsAuthority(t *testing.T) {
	if got := outcomeSymbol("halted_needs_authority", false); got != "⊘" {
		t.Fatalf("símbolo: %q", got)
	}
	if got := outcomeLabel("halted_needs_authority", false); got != "sem autoridade" {
		t.Fatalf("rótulo: %q", got)
	}
	if !isFailureOutcome("halted_needs_authority") {
		t.Fatal("halted_needs_authority deveria contar como falha")
	}
	// os outros desfechos de falha seguem com ✗ / falhou
	if outcomeSymbol("halted_max_corrections", false) != "✗" || outcomeLabel("halted_max_corrections", false) != "falhou" {
		t.Fatal("halted_max_corrections mudou")
	}
}
