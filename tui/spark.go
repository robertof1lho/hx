// Primitivas de desenho do painel: sparkline braille, barra de medidor e cor por carga.
package main

import (
	"math"
	"strings"

	"github.com/charmbracelet/lipgloss"
)

// Bits braille por coluna, de baixo para cima (nível 1 = ponto de baixo).
// Coluna esquerda: pontos 7,3,2,1; direita: 8,6,5,4.
var (
	brailleEsq = [4]rune{0x40, 0x04, 0x02, 0x01}
	brailleDir = [4]rune{0x80, 0x20, 0x10, 0x08}
)

const (
	brailleBase = '\u2800'
	sparkVazio  = '·'
	sparkMargem = '\u2800' // célula braille em branco: preenche à esquerda séries curtas
	gaugeCheio  = '■'
	gaugeVazio  = '□'
)

func colunaBraille(col [4]rune, nivel int) rune {
	var bits rune
	for i := 0; i < nivel && i < 4; i++ {
		bits |= col[i]
	}
	return bits
}

func validoSpark(v float64) bool { return !math.IsNaN(v) && !math.IsInf(v, 0) }

// Sparkline desenha a série em `width` células braille; cada célula = 2 amostras
// (esquerda, direita), 4 níveis de altura (⣀ ⣤ ⣶ ⣿ quando as duas colunas têm o mesmo nível).
//
//   - Escala própria da série: mínimo → nível 1, máximo → nível 4 (só amostras válidas).
//   - Série constante: nível 1 uniforme (linha baixa).
//   - Série com mais de 2*width amostras: usa as ÚLTIMAS 2*width (as mais recentes).
//   - Série mais curta que 2*width: células em branco (U+2800) à esquerda completam a largura.
//   - NaN/Inf (ausente): coluna sem pontos; célula com as duas amostras ausentes vira `·`.
//   - Série vazia (ou width <= 0 → ""): `·` repetido `width` vezes.
//
// A largura do resultado é sempre `width` runes.
func Sparkline(values []float64, width int) string {
	if width <= 0 {
		return ""
	}
	if len(values) == 0 {
		return strings.Repeat(string(sparkVazio), width)
	}
	if len(values) > 2*width {
		values = values[len(values)-2*width:]
	}
	lo, hi := math.Inf(1), math.Inf(-1)
	for _, v := range values {
		if validoSpark(v) {
			lo = math.Min(lo, v)
			hi = math.Max(hi, v)
		}
	}
	nivel := func(v float64) int {
		if !validoSpark(v) {
			return 0
		}
		if hi == lo {
			return 1
		}
		n := 1 + int((v-lo)/(hi-lo)*4)
		if n > 4 {
			n = 4
		}
		return n
	}
	cells := (len(values) + 1) / 2
	var b strings.Builder
	b.WriteString(strings.Repeat(string(sparkMargem), width-cells))
	for i := 0; i < len(values); i += 2 {
		l := values[i]
		r := math.NaN()
		if i+1 < len(values) {
			r = values[i+1]
		}
		if !validoSpark(l) && !validoSpark(r) {
			b.WriteRune(sparkVazio)
			continue
		}
		b.WriteRune(brailleBase | colunaBraille(brailleEsq, nivel(l)) | colunaBraille(brailleDir, nivel(r)))
	}
	return b.String()
}

// Gauge desenha uma barra de `width` células: `■` para a parte cheia (frac arredondado) e `□`
// para a vazia. frac é limitado a [0,1]; NaN conta como 0.
func Gauge(frac float64, width int) string {
	if width <= 0 {
		return ""
	}
	if !validoSpark(frac) || frac < 0 {
		frac = 0
	}
	if frac > 1 {
		frac = 1
	}
	cheio := int(math.Round(frac * float64(width)))
	return strings.Repeat(string(gaugeCheio), cheio) + strings.Repeat(string(gaugeVazio), width-cheio)
}

// CargaColor devolve a cor da carga: verde (< 0,5), amarelo (< 0,8), vermelho (≥ 0,8).
func CargaColor(frac float64) lipgloss.Color {
	switch {
	case !validoSpark(frac) || frac < 0.5:
		return lipgloss.Color("#5fd75f")
	case frac < 0.8:
		return lipgloss.Color("#ffd75f")
	default:
		return lipgloss.Color("#ff5f5f")
	}
}

// GaugeColored é Gauge com a parte cheia na cor de CargaColor e a vazia em cinza.
// Sem terminal colorido o resultado é o mesmo texto de Gauge.
func GaugeColored(frac float64, width int) string {
	g := []rune(Gauge(frac, width))
	cheio := 0
	for _, r := range g {
		if r == gaugeCheio {
			cheio++
		}
	}
	on := lipgloss.NewStyle().Foreground(CargaColor(frac)).Render(string(g[:cheio]))
	off := lipgloss.NewStyle().Foreground(lipgloss.Color("#585858")).Render(string(g[cheio:]))
	return on + off
}
