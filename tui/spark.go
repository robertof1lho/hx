// Primitivas de desenho do painel: sparkline de blocos, barra de medidor e cor por carga.
package main

import (
	"math"
	"strings"

	"github.com/charmbracelet/lipgloss"
)

const (
	sparkVazio  = '·' // amostra ausente (NaN/Inf) ou série vazia
	sparkMargem = ' ' // à esquerda, quando a série é mais curta que a largura
	gaugeCheio  = '■'
	gaugeVazio  = '□'
)

// sparkBlocos: 8 alturas, de baixo para cima. ▁ também é a linha de base (valor zero).
var sparkBlocos = []rune("▁▂▃▄▅▆▇█")

var (
	sparkCor  = lipgloss.NewStyle().Foreground(lipgloss.Color("#5fafd7"))
	sparkZero = lipgloss.NewStyle().Foreground(lipgloss.Color("#4e4e4e"))
)

func validoSpark(v float64) bool { return !math.IsNaN(v) && !math.IsInf(v, 0) }

// Sparkline desenha a série em `width` células de bloco (▁▂▃▄▅▆▇█): um ponto por célula, 8
// alturas, escala a partir de ZERO até o máximo da série — metade do máximo é meia altura, e
// ruído perto do máximo fica parelho (a versão braille, 2 pontos por célula e escala mín→máx,
// fundia vizinhos e transformava 0,1 vs 0,2 em pico; operador, 2026-10-05).
//
//   - Valor ≤ 0: ▁ cinza (linha de base). Positivo: altura ceil(v/máx·8), na cor de destaque.
//   - Mais amostras que `width`: usa as ÚLTIMAS `width` (as mais recentes).
//   - Menos amostras: espaços à esquerda completam a largura.
//   - NaN/Inf: `·`. Série vazia: `·` repetido. Largura do resultado: sempre `width` runes
//     (sem terminal colorido, o texto é só os blocos).
func Sparkline(values []float64, width int) string {
	if width <= 0 {
		return ""
	}
	if len(values) == 0 {
		return strings.Repeat(string(sparkVazio), width)
	}
	if len(values) > width {
		values = values[len(values)-width:]
	}
	hi := 0.0
	for _, v := range values {
		if validoSpark(v) && v > hi {
			hi = v
		}
	}
	var b strings.Builder
	b.WriteString(strings.Repeat(string(sparkMargem), width-len(values)))
	for _, v := range values {
		switch {
		case !validoSpark(v):
			b.WriteRune(sparkVazio)
		case v <= 0 || hi <= 0:
			b.WriteString(sparkZero.Render(string(sparkBlocos[0])))
		default:
			n := int(math.Ceil(v / hi * float64(len(sparkBlocos))))
			if n < 1 {
				n = 1
			}
			if n > len(sparkBlocos) {
				n = len(sparkBlocos)
			}
			b.WriteString(sparkCor.Render(string(sparkBlocos[n-1])))
		}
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

// nomeConta: "claude#4c6d71a0a4b1b91e" → "Claude". O id (pseudônimo do auth_index) só aparece,
// curto ("Claude ·4c6d"), quando há mais de uma conta do mesmo provedor na lista.
func nomeConta(conta string, todas []ProxyConta) string {
	prov, id, _ := strings.Cut(conta, "#")
	var b strings.Builder
	for i, parte := range strings.FieldsFunc(prov, func(r rune) bool { return r == '-' || r == '_' }) {
		if i > 0 {
			b.WriteByte(' ')
		}
		r := []rune(parte)
		b.WriteString(strings.ToUpper(string(r[0])) + string(r[1:]))
	}
	nome := b.String()
	if nome == "" {
		nome = conta
	}
	mesmos := 0
	for _, c := range todas {
		if p, _, _ := strings.Cut(c.Conta, "#"); p == prov {
			mesmos++
		}
	}
	if mesmos > 1 && id != "" {
		curto := []rune(id)
		if len(curto) > 4 {
			curto = curto[:4]
		}
		nome += " ·" + string(curto)
	}
	return nome
}
