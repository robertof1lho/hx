// Etapa fora do normal: o card marca a etapa concluída que levou (⏱) ou custou (US$) muito mais que
// a mediana da mesma etapa nos runs terminados recentes do projeto (`baseline` de cada etapa, de
// src/sources/step-baseline.ts). Só com amostra suficiente e razão alta, para não virar ruído.
package main

import (
	"strconv"
	"strings"
)

const (
	// baselineMinN: ocorrências mínimas da etapa na amostra para comparar.
	baselineMinN = 5
	// baselineMinRatio: a partir de quantas vezes a mediana o card marca a etapa.
	baselineMinRatio = 2.0
	// Pisos absolutos: etapa curta ou barata demais não é marcada (2× de 3 s não diz nada).
	baselineMinMs  = 10_000.0
	baselineMinUsd = 0.01
)

// formatRatio: 2.34 → "2,3×"; 3.0 → "3×".
func formatRatio(r float64) string {
	t := strconv.FormatFloat(r, 'f', 1, 64)
	t = strings.TrimSuffix(t, ".0")
	return strings.Replace(t, ".", ",", 1) + "×"
}

// stepBaselineRatios: a razão da duração e do custo sobre a mediana; 0 quando não marca.
func stepBaselineRatios(s RunStep) (dur, usd float64) {
	b := s.Baseline
	if b == nil || b.N < baselineMinN || s.Status == "running" {
		return 0, 0
	}
	if s.DurationMs != nil && *s.DurationMs >= baselineMinMs && b.DurationMs != nil && *b.DurationMs > 0 {
		if r := *s.DurationMs / *b.DurationMs; r >= baselineMinRatio {
			dur = r
		}
	}
	if s.Usd >= baselineMinUsd && b.Usd != nil && *b.Usd > 0 {
		if r := s.Usd / *b.Usd; r >= baselineMinRatio {
			usd = r
		}
	}
	return dur, usd
}

// stepBaselineLine: `⏱ 2,3× a mediana do IMPLEMENT · US$ 3× a mediana (12 runs)`; "" sem marca.
// Compacto (tela estreita): `⏱ 2,3× · US$ 3× a mediana`.
func stepBaselineLine(s RunStep, compact bool) string {
	dur, usd := stepBaselineRatios(s)
	if dur == 0 && usd == 0 {
		return ""
	}
	var parts []string
	if dur > 0 {
		p := "⏱ " + formatRatio(dur)
		if !compact {
			p += " a mediana do " + s.Name
		}
		parts = append(parts, p)
	}
	if usd > 0 {
		p := "US$ " + formatRatio(usd)
		if !compact {
			p += " a mediana"
		}
		parts = append(parts, p)
	}
	line := strings.Join(parts, " · ")
	if compact {
		return colorS(colWarn, line+" a mediana")
	}
	return colorS(colWarn, line) + dimS(" ("+plural(s.Baseline.N, "ocorrência", "ocorrências")+")")
}
