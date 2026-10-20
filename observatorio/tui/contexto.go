package main

import (
	"fmt"
	"strings"

	"github.com/charmbracelet/lipgloss"
)

// Uso do contexto por chamada (llm_call): `inTokens` sobre o limite do modelo. O limite é a
// janela declarada no catálogo do projeto (`contextWindow`), senão o teto da compactação
// (`compactAtTokens`), senão o padrão do hx (200000) — este último marcado como estimativa (≈),
// porque o run é antigo ou não declarou nenhum dos dois.

// contextDefaultLimit: teto padrão da compactação do hx (`[context] threshold_tokens`).
const contextDefaultLimit = 200000

// Limiares de cor do uso do contexto, em %: abaixo de contextWarnPct normal, até contextBadPct
// amarelo, acima vermelho.
const (
	contextWarnPct = 60
	contextBadPct  = 85
)

// contextBarWidth: células da barra curta da coluna de contexto.
const contextBarWidth = 6

// contextLimit: o limite usado para a % de `e` e se ele é estimado (padrão de 200000).
func contextLimit(e TimelineEvent) (limit int, estimate bool) {
	switch {
	case e.ContextWindow != nil && *e.ContextWindow > 0:
		return *e.ContextWindow, false
	case e.CompactAtTokens != nil && *e.CompactAtTokens > 0:
		return *e.CompactAtTokens, false
	}
	return contextDefaultLimit, true
}

// contextUsage: % (arredondada) do contexto usada pela chamada `e`; ok=false sem `inTokens`.
func contextUsage(e TimelineEvent) (pct int, estimate, ok bool) {
	if e.Kind != "llm_call" || e.InTokens == nil {
		return 0, false, false
	}
	limit, estimate := contextLimit(e)
	return (*e.InTokens*100 + limit/2) / limit, estimate, true
}

// contextLevel: 0 normal (< 60%), 1 amarelo (60–85%), 2 vermelho (> 85%).
func contextLevel(pct int) int {
	switch {
	case pct > contextBadPct:
		return 2
	case pct >= contextWarnPct:
		return 1
	}
	return 0
}

// contextStyle: o estilo da cor do nível de `pct`.
func contextStyle(pct int) lipgloss.Style {
	switch contextLevel(pct) {
	case 2:
		return lipgloss.NewStyle().Foreground(colBad)
	case 1:
		return lipgloss.NewStyle().Foreground(colWarn)
	}
	return lipgloss.NewStyle()
}

// contextBar: barra de contextBarWidth células cheias na proporção de `pct` (teto em 100%).
func contextBar(pct int) string {
	full := (min(pct, 100)*contextBarWidth + 50) / 100
	return strings.Repeat("█", full) + strings.Repeat("░", contextBarWidth-full)
}

// contextCellWidth: largura fixa da coluna de contexto ("100%≈██████").
const contextCellWidth = 5 + contextBarWidth

// contextCell: coluna de contexto da linha da aba "llm" — "NN%" (≈ quando o limite é o
// padrão) e a barra; colorida quando `colored`. Sem `inTokens`, espaços da mesma largura.
func contextCell(e TimelineEvent, colored bool) string {
	pct, estimate, ok := contextUsage(e)
	if !ok {
		return strings.Repeat(" ", contextCellWidth)
	}
	mark := " "
	if estimate {
		mark = "≈"
	}
	text := fmt.Sprintf("%3d%%%s%s", pct, mark, contextBar(pct))
	if !colored {
		return text
	}
	return contextStyle(pct).Render(text)
}

// formatLLMEventLine: a linha da aba "llm" — hora, símbolo, coluna de contexto e o resto da
// linha comum (tipo, agente, detalhe), truncada a `width`.
func formatLLMEventLine(e TimelineEvent, width int, colored bool) string {
	head := fmt.Sprintf("%s %s ", eventLocalTime(e.Ts), detailEventSymbol(e))
	cell := contextCell(e, colored)
	rest := width - lipgloss.Width(head) - contextCellWidth - 1
	if rest < 4 {
		return formatDetailEventLine(e, width)
	}
	// A linha comum (sem corte) começa com "HH:MM:SS <símbolo> "; troca esse começo pelo head
	// mais a coluna e corta o resto ao que sobra da largura.
	tail := strings.TrimPrefix(formatDetailEventLine(e, 1<<16), head)
	return head + cell + " " + truncate(tail, rest)
}

// contextPeakMinTask: colunas mínimas do nome do run no cabeçalho para o pico caber nele.
const contextPeakMinTask = 16

// ContextPeak: a chamada de maior uso do contexto do run.
type ContextPeak struct {
	Pct      int
	Agent    string
	Estimate bool
}

// contextPeak: o pico de uso do contexto entre as llm_call de `events`; ok=false sem nenhuma.
func contextPeak(events []TimelineEvent) (peak ContextPeak, ok bool) {
	for _, e := range events {
		pct, estimate, has := contextUsage(e)
		if !has || (ok && pct <= peak.Pct) {
			continue
		}
		peak, ok = ContextPeak{Pct: pct, Agent: e.Agent, Estimate: estimate}, true
	}
	return peak, ok
}

// contextPeakLabel: "contexto pico NN% · <agente>" (≈ quando estimado), sem cor.
func contextPeakLabel(p ContextPeak) string {
	mark := ""
	if p.Estimate {
		mark = "≈"
	}
	label := fmt.Sprintf("contexto pico %d%%%s", p.Pct, mark)
	if p.Agent != "" {
		label += " · " + p.Agent
	}
	return label
}
