package main

import (
	"errors"
	"strings"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/muesli/termenv"
)

func semCor(t *testing.T) {
	t.Helper()
	prev := lipgloss.ColorProfile()
	lipgloss.SetColorProfile(termenv.Ascii)
	t.Cleanup(func() { lipgloss.SetColorProfile(prev) })
}

func taxasFixture() TaxasErro {
	return TaxasErro{
		RunsEncerrados: 25, RunsFalhos: 3, TaxaFalhaRuns: fptr(0.12),
		ChamadasFerramenta: 1000, ErrosFerramenta: 21, TaxaErroFerramenta: fptr(0.021),
		ChamadasLlm: 500, ErrosLlm: 2, TaxaErroLlm: fptr(0.004),
	}
}

func TestPainelResumoDeFalhasAusenteAteCarregar(t *testing.T) {
	semCor(t)
	m := painelModel(t, 120, 40)
	if v := m.View(); strings.Contains(v, "7d:") {
		t.Fatalf("sem dados o resumo não aparece:\n%s", v)
	}
	m = apply1(m, painelTaxasMsg{taxas: taxasFixture()})
	v := m.View()
	want := "7d: runs ✗ 12% (3/25) · ferramentas ✗ 2,1% · LLM ✗ 0,4%"
	if !strings.Contains(v, want) {
		t.Fatalf("painel sem %q:\n%s", want, v)
	}
	// erro depois: o resumo some
	m = apply1(m, painelTaxasMsg{err: errors.New("fora do ar")})
	if v := m.View(); strings.Contains(v, "7d:") {
		t.Errorf("no erro o resumo some:\n%s", v)
	}
}

func TestPainelResumoDeFalhasSimbolos(t *testing.T) {
	semCor(t)
	m := painelModel(t, 200, 40)
	tx := taxasFixture()
	tx.TaxaErroLlm = fptr(0)
	tx.TaxaErroFerramenta = nil
	m = apply1(m, painelTaxasMsg{taxas: tx})
	v := m.View()
	for _, want := range []string{"runs ✗ 12%", "ferramentas –", "LLM ✓ 0,0%"} {
		if !strings.Contains(v, want) {
			t.Errorf("sem %q:\n%s", want, v)
		}
	}
}

func TestPainelResumoDeFalhasLarguras(t *testing.T) {
	semCor(t)
	for _, w := range []int{60, 80, 120, 200} {
		m := painelModel(t, w, 40)
		m = apply1(m, painelTaxasMsg{taxas: taxasFixture()})
		v := m.View()
		agAssertWidths(t, "painel-taxas", v, w)
		if w >= 80 && !strings.Contains(v, "7d: runs ✗ 12%") {
			t.Errorf("w=%d: a forma mínima do resumo deveria caber:\n%s", w, v)
		}
	}
}

// O Init pede /api/aggregates?dias=7; o tick só repete depois de 60 s.
func TestPainelResumoDeFalhasBuscaEIntervalo(t *testing.T) {
	srv, queries := dashServer(t)
	now := time.Date(2026, 10, 19, 12, 0, 0, 0, time.UTC)
	m := newPainelModel(NewClient(srv.URL), func() time.Time { return now })
	m.width, m.height = 120, 40
	var got *TaxasErro
	for _, c := range m.painelInitCmds() {
		done := make(chan tea.Msg, 1)
		go func() { done <- c() }()
		select {
		case msg := <-done:
			if tm, ok := msg.(painelTaxasMsg); ok {
				m = apply1(m, tm)
				got = m.painel.taxas
			}
		case <-time.After(300 * time.Millisecond):
		}
	}
	if got == nil {
		t.Fatalf("o Init deveria buscar os agregados do painel")
	}
	if q := queries(); len(q) != 1 || q[0] != "dias=7" {
		t.Fatalf("pedido esperado dias=7 (geral): %v", q)
	}
	pede := func() bool {
		tm, _ := m.onPainelTick()
		m = tm.(model)
		return !m.painel.taxasPedido.IsZero() && m.painel.taxasPedido.Equal(now)
	}
	pede() // 1º tick só marca a hora
	now = now.Add(30 * time.Second)
	if pede() {
		t.Errorf("30 s depois não pede de novo")
	}
	now = now.Add(31 * time.Second)
	if !pede() {
		t.Errorf("61 s depois pede de novo")
	}
}
