package main

import (
	"math"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/charmbracelet/lipgloss"
)

func TestSparklineCrescente(t *testing.T) {
	s := Sparkline([]float64{1, 2, 3, 4, 5, 6, 7, 8}, 4)
	r := []rune(s)
	if len(r) != 4 {
		t.Fatalf("largura %d, queria 4: %q", len(r), s)
	}
	if r[0] != '⣀' {
		t.Fatalf("primeiro deveria ser ⣀ (nível 1 nas duas colunas)... veio %q", string(r[0]))
	}
	if r[3] != '⣿' {
		t.Fatalf("último deveria ser ⣿, veio %q", string(r[3]))
	}
	if r[3] <= r[0] {
		t.Fatalf("último não é mais alto que o primeiro: %q", s)
	}
}

func TestSparklineAlturasBraille(t *testing.T) {
	// 4 níveis, duas amostras iguais por célula: ⣀ ⣤ ⣶ ⣿
	got := Sparkline([]float64{0, 0, 1, 1, 2, 2, 3, 3}, 4)
	if got != "⣀⣤⣶⣿" {
		t.Fatalf("got %q, queria ⣀⣤⣶⣿", got)
	}
}

func TestSparklineConstante(t *testing.T) {
	s := Sparkline([]float64{5, 5, 5, 5, 5, 5}, 3)
	if s != "⣀⣀⣀" {
		t.Fatalf("série constante deveria ser nível baixo uniforme, veio %q", s)
	}
}

func TestSparklineVazia(t *testing.T) {
	if s := Sparkline(nil, 5); s != "·····" {
		t.Fatalf("got %q", s)
	}
	if s := Sparkline([]float64{}, 3); s != "···" {
		t.Fatalf("got %q", s)
	}
}

func TestSparklineMaiorQueLargura(t *testing.T) {
	vals := make([]float64, 100)
	for i := range vals {
		vals[i] = float64(i)
	}
	s := Sparkline(vals, 10)
	if utf8.RuneCountInString(s) != 10 {
		t.Fatalf("largura %d, queria 10", utf8.RuneCountInString(s))
	}
	// usa as últimas 20 amostras: crescente, termina no máximo
	r := []rune(s)
	if r[9] != '⣿' || r[0] >= r[9] {
		t.Fatalf("esperava a cauda crescente, veio %q", s)
	}
}

func TestSparklineCurtaPreencheLargura(t *testing.T) {
	s := Sparkline([]float64{1, 2, 3}, 6)
	if utf8.RuneCountInString(s) != 6 {
		t.Fatalf("largura %d: %q", utf8.RuneCountInString(s), s)
	}
}

func TestSparklineNaN(t *testing.T) {
	s := Sparkline([]float64{math.NaN(), math.NaN(), 1, 2}, 2)
	r := []rune(s)
	if len(r) != 2 || r[0] != '·' || r[1] == '·' {
		t.Fatalf("got %q", s)
	}
	if Sparkline([]float64{math.NaN(), math.NaN()}, 1) != "·" {
		t.Fatalf("só NaN deveria virar ·")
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
