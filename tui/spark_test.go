package main

import (
	"math"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/charmbracelet/lipgloss"
)

// Blocos ▁▂▃▄▅▆▇█: um ponto por célula, 8 alturas, escala a partir de ZERO. A versão braille
// (2 pontos por célula, 4 alturas, escala mín→máx) era difícil de ler: vizinhos se fundiam e
// ruído (0,1 vs 0,2) virava pico de chão a teto (operador, 2026-10-05).

func TestSparklineCrescente(t *testing.T) {
	if s := Sparkline([]float64{1, 2, 3, 4, 5, 6, 7, 8}, 8); s != "▁▂▃▄▅▆▇█" {
		t.Fatalf("got %q, queria ▁▂▃▄▅▆▇█", s)
	}
}

func TestSparklineEscalaDesdeZero(t *testing.T) {
	// 5 é metade de 10: meia altura (▄), não "mínimo = chão"
	if s := Sparkline([]float64{0, 10, 5}, 3); s != "▁█▄" {
		t.Fatalf("got %q, queria ▁█▄", s)
	}
	// ruído perto do máximo fica alto e parelho, não vira pico
	if s := Sparkline([]float64{1, 1.1}, 2); s != "██" {
		t.Fatalf("got %q, queria ██", s)
	}
}

func TestSparklineConstante(t *testing.T) {
	if s := Sparkline([]float64{5, 5, 5}, 3); s != "███" {
		t.Fatalf("got %q", s)
	}
	if s := Sparkline([]float64{0, 0, 0}, 3); s != "▁▁▁" {
		t.Fatalf("série zerada deveria ser a linha de base, veio %q", s)
	}
}

func TestSparklineVazia(t *testing.T) {
	if s := Sparkline(nil, 5); s != "·····" {
		t.Fatalf("got %q", s)
	}
}

func TestSparklineMaiorQueLargura(t *testing.T) {
	vals := make([]float64, 100)
	for i := range vals {
		vals[i] = float64(i)
	}
	s := Sparkline(vals, 10) // usa as 10 últimas (90..99)
	if utf8.RuneCountInString(s) != 10 || !strings.HasSuffix(s, "█") {
		t.Fatalf("got %q", s)
	}
}

func TestSparklineCurtaPreencheLargura(t *testing.T) {
	if s := Sparkline([]float64{1, 2, 3}, 6); s != "   ▃▆█" {
		t.Fatalf("got %q, queria 3 espaços + ▃▆█", s)
	}
}

func TestSparklineNaN(t *testing.T) {
	if s := Sparkline([]float64{math.NaN(), 2, 4}, 3); s != "·▄█" {
		t.Fatalf("got %q", s)
	}
}

func TestGauge(t *testing.T) {
	cases := []struct {
		frac float64
		want string
	}{
		{0, "□□□□□□□□□□"},
		{0.5, "■■■■■□□□□□"},
		{1, "■■■■■■■■■■"},
		{1.7, "■■■■■■■■■■"},
		{-1, "□□□□□□□□□□"},
	}
	for _, c := range cases {
		if got := Gauge(c.frac, 10); got != c.want {
			t.Errorf("Gauge(%v) = %q, queria %q", c.frac, got, c.want)
		}
	}
	if Gauge(0.5, 0) != "" {
		t.Error("largura 0 deveria ser vazio")
	}
}

func TestCargaColorEGaugeColored(t *testing.T) {
	if CargaColor(0.1) == CargaColor(0.6) || CargaColor(0.6) == CargaColor(0.95) || CargaColor(0.1) == CargaColor(0.95) {
		t.Fatal("verde, amarelo e vermelho deveriam diferir")
	}
	if got := lipgloss.Width(GaugeColored(0.5, 10)); got != 10 {
		t.Fatalf("largura visível %d, queria 10", got)
	}
	if !strings.Contains(GaugeColored(0.5, 10), "■") {
		t.Fatal("sem parte cheia")
	}
}

// Nomes das contas do proxy: "claude#4c6d71a0a4b1b91e" virava texto cru e truncado no painel.
func TestNomeConta(t *testing.T) {
	unicas := []ProxyConta{{Conta: "claude#4c6d71a0a4b1b91e"}, {Conta: "codex#44b3e4c7978ef789"}, {Conta: "antigravity#d3f30805f74d526e"}}
	for i, want := range []string{"Claude", "Codex", "Antigravity"} {
		if got := nomeConta(unicas[i].Conta, unicas); got != want {
			t.Fatalf("got %q, queria %q", got, want)
		}
	}
	duas := []ProxyConta{{Conta: "claude#4c6d71a0"}, {Conta: "claude#9a1bffff"}}
	if got := nomeConta("claude#9a1bffff", duas); got != "Claude ·9a1b" {
		t.Fatalf("got %q", got)
	}
	if got := nomeConta("gemini-cli#ab12cd34", nil); got != "Gemini Cli" {
		t.Fatalf("got %q", got)
	}
}
