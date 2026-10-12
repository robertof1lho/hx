package main

import (
	"math"
	"strings"
	"testing"
	"unicode/utf8"
)

// Barras horizontais em oitavos de célula (▏▎▍▌▋▊▉█): 8x a resolução de ■□ — 0,56 e 0,5 de uma
// barra de 4 células deixam de ser iguais.

func TestHBarOitavos(t *testing.T) {
	cases := []struct {
		frac float64
		want string
	}{
		{0, "    "},
		{0.5, "██  "},
		{0.5625, "██▎ "}, // 2,25 células
		{1, "████"},
		{1.7, "████"},
		{-1, "    "},
		{math.NaN(), "    "},
		{0.01, "▏   "}, // valor positivo nunca some
	}
	for _, c := range cases {
		if got := HBar(c.frac, 4); got != c.want {
			t.Errorf("HBar(%v) = %q, queria %q", c.frac, got, c.want)
		}
	}
	if HBar(0.5, 0) != "" {
		t.Fatal("largura 0 deveria ser vazia")
	}
	for _, f := range []float64{0, 0.13, 0.37, 0.99, 1} {
		if n := utf8.RuneCountInString(HBar(f, 7)); n != 7 {
			t.Fatalf("HBar(%v, 7) tem %d runes", f, n)
		}
	}
}

func TestHSpanBordasFracionarias(t *testing.T) {
	cases := []struct {
		a, b float64
		want string
	}{
		{0, 0.5, "██  "},
		{0.5, 1, "  ██"},
		{0.125, 0.5, "▐█  "}, // começa no meio da 1ª célula
		{0, 0.3125, "█▎  "},  // termina a 1/4 da 2ª célula
		{0.25, 0.25, " ▏  "}, // duração zero ainda aparece
	}
	for _, c := range cases {
		if got := hSpan(c.a, c.b, 4); got != c.want {
			t.Errorf("hSpan(%v, %v) = %q, queria %q", c.a, c.b, got, c.want)
		}
	}
	if n := utf8.RuneCountInString(hSpan(0.33, 0.71, 13)); n != 13 {
		t.Fatalf("hSpan com %d runes, queria 13", n)
	}
}

func TestSparkEscalaRotulo(t *testing.T) {
	if got := sparkEscala([]float64{1, 42, 7}, func(v float64) string { return "x" }); !strings.Contains(got, "↑x") {
		t.Fatalf("rótulo sem o máximo: %q", got)
	}
	var lido float64
	sparkEscala([]float64{1, 42, math.NaN(), 7}, func(v float64) string { lido = v; return "" })
	if lido != 42 {
		t.Fatalf("máximo lido %v, queria 42", lido)
	}
	if got := sparkEscala(nil, func(float64) string { return "x" }); got != "" {
		t.Fatalf("série vazia não tem rótulo: %q", got)
	}
	if got := sparkEscala([]float64{0, 0}, func(float64) string { return "x" }); got != "" {
		t.Fatalf("série zerada não tem rótulo: %q", got)
	}
}
