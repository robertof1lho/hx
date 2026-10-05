// Desenho da tela evals: ¹ baselines | ² resumo | ³ casos (ou ³ A × B na comparação). Largura
// >= narrowWidth: lista à esquerda e resumo/casos à direita; abaixo disso as caixas ficam
// empilhadas. Usa os helpers de caixa do painel (frameBox/borderLabels) e nunca passa de m.width.
package main

import (
	"fmt"
	"sort"
	"strings"

	"github.com/charmbracelet/lipgloss"
)

var (
	colGood = lipgloss.Color("#5fd75f")
)

// evalBar: barra de `g` células para uma fração em que maior é melhor (verde ≥ 0,8; amarelo ≥ 0,5;
// vermelho abaixo). Sem terminal colorido o texto é o mesmo de Gauge.
func evalBar(frac float64, g int) string {
	col := colBad
	switch {
	case frac >= 0.8:
		col = colGood
	case frac >= 0.5:
		col = colWarn
	}
	cheio := []rune(Gauge(frac, g))
	n := 0
	for _, r := range cheio {
		if r == gaugeCheio {
			n++
		}
	}
	return colorS(col, string(cheio[:n])) + dimS(string(cheio[n:]))
}

func fmtOpt(p *float64, f func(float64) string) string {
	if v, ok := fv(p); ok {
		return f(v)
	}
	return "—"
}

func evalsDate(ts string) string {
	s := ts
	return formatLocal(&s)
}

func shortHx(hx string) string {
	if len(hx) > 7 {
		return hx[:7]
	}
	return hx
}

// --- layout -----------------------------------------------------------------------------

func (m model) renderEvals() string {
	w, h := m.painelSize()
	if m.showHelp {
		return m.centered(frameBox(w, h, borderLabels{left: colorS(colFocus, "ajuda — evals")},
			borderLabels{left: dimS("? ou Esc fecha")}, m.evalsHelpLines(), true))
	}
	var lines []string
	sumH := 11
	if m.width >= narrowWidth {
		leftW := clamp(w*3/10, 30, 46)
		rightW := w - leftW
		left := m.evalsListBox(leftW, h)
		sumH = clamp(sumH, 4, h-4)
		right := append(m.evalsSummaryBox(rightW, sumH), m.evalsLowerBox(rightW, h-sumH)...)
		for k := range left {
			lines = append(lines, left[k]+right[k])
		}
	} else {
		listH := clamp(len(m.evals.items)+2, 4, 7)
		sumH = clamp(sumH, 4, h-listH-4)
		lines = append(lines, m.evalsListBox(w, listH)...)
		lines = append(lines, m.evalsSummaryBox(w, sumH)...)
		lines = append(lines, m.evalsLowerBox(w, h-listH-sumH)...)
	}
	return m.centered(lines)
}

func (m model) evalsHelpLines() []string {
	return []string{
		" ajuda — evals",
		"",
		" j/k, ↑/↓    troca o baseline selecionado (busca o detalhe dele)",
		" g/G          primeiro/último baseline",
		" c            marca o selecionado como A; em outro baseline, c compara A × selecionado (B)",
		"              com a comparação aberta, mover a seleção refaz A × B; c no próprio A desmarca",
		" r            recarrega a lista",
		" Esc          fecha a comparação; outro Esc volta ao painel",
		" q            sai",
		"",
		" pass@1: fração de tentativas que passaram · pass^k: casos resolvidos em todas as tentativas / casos",
		" a TUI só observa: não executa ações.",
	}
}

func indentBody(lines []string, cw int) []string {
	body := make([]string, len(lines))
	for i, l := range lines {
		body[i] = " " + fit(l, cw)
	}
	return body
}

// --- ¹ baselines ------------------------------------------------------------------------

func (m model) evalsListBox(w, h int) []string {
	e := m.evals
	rows := h - 2
	cw := w - 3
	var lines []string
	sel := e.idx
	switch {
	case e.err != nil && !e.loaded:
		lines = wrapLines("", "erro ao carregar evals: "+e.err.Error(), cw, func(s string) string { return colorS(colBad, s) })
	case !e.loaded:
		lines = []string{dimS("carregando…")}
	case len(e.items) == 0:
		lines = []string{dimS("(nenhum baseline de evals)")}
	default:
		for i, it := range e.items {
			mark := " "
			if it.ID == e.markA {
				mark = "A"
			}
			cursor := " "
			if i == e.idx {
				cursor = "▸"
			}
			p1 := fmtOpt(it.Summary.Pass1, func(v float64) string { return fmt.Sprintf("%3.0f%%", v*100) })
			row := cursor + mark + " " + padRight(shortHx(it.Hx), 7) + " " + evalsDate(it.Ts) + " " + p1
			switch {
			case i == e.idx:
				row = styleSelected.Render(padRight(fit(row, cw), cw))
			case it.ID == e.markA:
				row = colorS(colWarn, row)
			}
			lines = append(lines, row)
		}
		if e.err != nil {
			lines = append(lines, "", colorS(colBad, "erro: "+e.err.Error()))
		}
	}
	// janela vertical que mantém a seleção visível
	if len(lines) > rows && rows > 0 {
		start := sel - rows + 1
		if start < 0 {
			start = 0
		}
		lines = lines[start:]
		if len(lines) > rows {
			lines = lines[:rows]
		}
	}
	top := borderLabels{left: lipgloss.NewStyle().Bold(true).Foreground(colFocus).Render("¹ baselines")}
	if len(e.items) > 0 {
		top.right = dimS(fmt.Sprintf("%d/%d", e.idx+1, len(e.items)))
	}
	bottom := borderLabels{left: dimS("j/k selecionar ─ c marcar A")}
	if e.markA != "" {
		bottom.left = colorS(colWarn, "A="+shortHxByID(e, e.markA)) + dimS(" ─ c compara ─ c em A desmarca")
	}
	return frameBox(w, h, top, bottom, indentBody(lines, cw), true)
}

func shortHxByID(e evalsState, id string) string {
	for _, it := range e.items {
		if it.ID == id {
			return shortHx(it.Hx)
		}
	}
	return id
}

// --- ² resumo ---------------------------------------------------------------------------

func sortedFalhas(f map[string]int) string {
	if len(f) == 0 {
		return "—"
	}
	keys := make([]string, 0, len(f))
	for k := range f {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, len(keys))
	for i, k := range keys {
		parts[i] = fmt.Sprintf("%s:%d", k, f[k])
	}
	return strings.Join(parts, " ")
}

func (m model) evalsSummaryBox(w, h int) []string {
	cw := w - 3
	top := borderLabels{left: colorS(colLabel, "² resumo")}
	it, ok := m.evalSelected()
	if !ok {
		return frameBox(w, h, top, borderLabels{}, indentBody([]string{dimS("—")}, cw), false)
	}
	s := it.Summary
	d, hasDetail := m.evals.details[it.ID]
	total := len(s.Cases)
	if total == 0 && hasDetail {
		total = len(d.Casos)
	}
	label := func(l string) string { return dimS(padRight(l, 17)) }
	g := clamp(cw-17-20, 6, 24)

	lines := []string{
		lipgloss.NewStyle().Bold(true).Render(shortHx(it.Hx)) + dimS(fmt.Sprintf("  %s ×%d  %s", it.Suite, it.Repeat, evalsDate(it.Ts))),
		label("tentativas") + fmt.Sprintf("%d tentativas (%d válidas)", s.Attempts, s.Valid) +
			dimS("  passes ") + func() string {
			if s.Passes != nil {
				return fmt.Sprint(*s.Passes)
			}
			return "—"
		}(),
	}
	if v, ok := fv(s.Pass1); ok {
		lines = append(lines, label("pass@1")+evalBar(v, g)+fmt.Sprintf(" %.3f (%.1f%%)", v, v*100))
	} else {
		lines = append(lines, label("pass@1")+"—")
	}
	// pass^k: casos resolvidos em TODAS as tentativas (summary.passK) sobre o total de casos.
	if v, ok := fv(s.PassK); ok && total > 0 {
		lines = append(lines, label("pass^k")+evalBar(v/float64(total), g)+fmt.Sprintf(" %.0f/%d casos", v, total))
	} else if ok {
		lines = append(lines, label("pass^k")+fmt.Sprintf("%.0f casos", v))
	} else {
		lines = append(lines, label("pass^k")+"—")
	}
	lines = append(lines,
		label("US$/resolvido")+fmtOpt(s.UsdPerResolved, formatUSD),
		label("tokens/resolvido")+fmtOpt(s.TokensPerResolved, func(v float64) string { return formatTokens(int(v)) }),
	)
	if v, ok := fv(s.CacheHitRate); ok {
		lines = append(lines, label("cache")+evalBar(v, g)+" "+formatCachePct(v))
	} else {
		lines = append(lines, label("cache")+"—")
	}
	lines = append(lines,
		label("iterações")+fmtOpt(s.IterationsMean, func(v float64) string { return fmt.Sprintf("%.1f", v) }),
		label("falhas")+sortedFalhas(s.FailureClasses),
	)
	if err := m.evals.detailErr[it.ID]; err != nil {
		lines = append(lines, colorS(colBad, "erro ao carregar detalhe: "+err.Error()))
	}
	if len(lines) > h-2 {
		lines = lines[:h-2]
	}
	return frameBox(w, h, top, borderLabels{}, indentBody(lines, cw), false)
}

// --- ³ casos | ³ A × B ------------------------------------------------------------------

func (m model) evalsLowerBox(w, h int) []string {
	if m.evals.showCmp {
		return m.evalsCompareBox(w, h)
	}
	return m.evalsCasesBox(w, h)
}

func (m model) evalsCasesBox(w, h int) []string {
	cw := w - 3
	top := borderLabels{left: colorS(colLabel, "³ casos")}
	bottom := borderLabels{left: dimS("esc painel ─ q sai ─ ? ajuda")}
	it, ok := m.evalSelected()
	if !ok {
		return frameBox(w, h, top, bottom, nil, false)
	}
	d, has := m.evals.details[it.ID]
	if !has {
		msg := dimS("carregando…")
		if err := m.evals.detailErr[it.ID]; err != nil {
			msg = colorS(colBad, "erro ao carregar detalhe: "+err.Error())
		}
		return frameBox(w, h, top, bottom, indentBody([]string{msg}, cw), false)
	}
	nameW, attN := 8, 0
	for _, c := range d.Casos {
		if n := lipgloss.Width(c.Case); n > nameW {
			nameW = n
		}
		if len(c.TentativasDetalhe) > attN {
			attN = len(c.TentativasDetalhe)
		}
	}
	nameW = clamp(nameW, 8, 24)
	attW := clamp(2*attN-1, 10, 40)
	hdr := dimS(padRight("caso", nameW) + " " + padRight("tentativas", attW) + " " + padRight("pass1", 5) + " " +
		padRight("custo", 8) + " " + padRight("iter", 5) + " falhas")
	lines := []string{hdr}
	for _, c := range d.Casos {
		marks := make([]string, len(c.TentativasDetalhe))
		for i, a := range c.TentativasDetalhe {
			if a.Pass {
				marks[i] = colorS(colGood, "✓")
			} else {
				marks[i] = colorS(colBad, "✗")
			}
		}
		lines = append(lines, padRight(truncate(c.Case, nameW), nameW)+" "+padRight(strings.Join(marks, " "), attW)+" "+
			padRight(fmtOpt(c.Pass1, func(v float64) string { return fmt.Sprintf("%.2f", v) }), 5)+" "+
			padRight(fmtOpt(c.CustoMedio, formatUSD), 8)+" "+
			padRight(fmtOpt(c.IteracoesMedia, func(v float64) string { return fmt.Sprintf("%.1f", v) }), 5)+" "+
			sortedFalhas(c.Falhas))
	}
	return frameBox(w, h, top, bottom, indentBody(lines, cw), false)
}

// --- A × B ------------------------------------------------------------------------------

// evalMetric: formatação de uma métrica e o sentido em que ela melhora.
type evalMetric struct {
	name         string
	cell         func(float64) string // valor A/B
	delta        func(float64) string // magnitude do delta (sem sinal)
	higherBetter bool
	cellW        int
}

func f2(v float64) string { return fmt.Sprintf("%.2f", v) }
func f1(v float64) string { return fmt.Sprintf("%.1f", v) }
func tok(v float64) string {
	return formatTokens(int(v + 0.5))
}

var (
	metricPass1  = evalMetric{"pass1", f2, f2, true, 5}
	metricCusto  = evalMetric{"custo US$", f2, f2, false, 5}
	metricIter   = evalMetric{"iter", f1, f1, false, 5}
	metricTokens = evalMetric{"tokens/res", tok, tok, false, 6}
	metricCache  = evalMetric{"cache", func(v float64) string { return fmt.Sprintf("%.0f%%", v*100) },
		func(v float64) string { return fmt.Sprintf("%.1fpp", v*100) }, true, 5}
	metricPassK = evalMetric{"pass^k", func(v float64) string { return fmt.Sprintf("%.0f", v) },
		func(v float64) string { return fmt.Sprintf("%.0f", v) }, true, 5}
)

// signedDelta devolve o delta com sinal ("+0.12", "−0.12", "0") colorido pela direção: verde
// quando melhora, vermelho quando piora (conforme higherBetter); neutro quando zero ou ausente.
func (mt evalMetric) signedDelta(d EvalDelta) string {
	v, ok := fv(d.Delta)
	if !ok {
		return dimS("—")
	}
	if v == 0 {
		return dimS("0")
	}
	if v > 0 {
		txt := "+" + mt.delta(v)
		if mt.higherBetter {
			return colorS(colGood, txt)
		}
		return colorS(colBad, txt)
	}
	txt := "−" + mt.delta(-v)
	if mt.higherBetter {
		return colorS(colBad, txt)
	}
	return colorS(colGood, txt)
}

func (mt evalMetric) val(p *float64) string { return fmtOpt(p, mt.cell) }

func (m model) evalsCompareBox(w, h int) []string {
	cw := w - 3
	e := m.evals
	top := borderLabels{left: lipgloss.NewStyle().Bold(true).Foreground(colFocus).Render("³ A × B")}
	bottom := borderLabels{left: dimS("esc volta ao resumo ─ j/k muda B ─ c em A desmarca")}
	if e.cmpErr != nil {
		return frameBox(w, h, top, bottom, indentBody(wrapLines("", "erro ao comparar: "+e.cmpErr.Error(), cw,
			func(s string) string { return colorS(colBad, s) }), cw), false)
	}
	if e.cmp == nil {
		return frameBox(w, h, top, bottom, indentBody([]string{dimS("comparando…")}, cw), false)
	}
	c := e.cmp
	top.right = dimS("A ") + colorS(colWarn, shortHx(c.A.Hx)) + dimS("  B ") + lipgloss.NewStyle().Bold(true).Render(shortHx(c.B.Hx))

	lines := []string{dimS(padRight("resumo", 17) + padRight("A", 9) + padRight("B", 9) + "Δ")}
	row := func(label string, mt evalMetric, d EvalDelta) {
		lines = append(lines, padRight(label, 17)+padRight(mt.val(d.A), 9)+padRight(mt.val(d.B), 9)+mt.signedDelta(d))
	}
	r := c.Resumo
	row("pass@1", metricPass1, r.Pass1)
	row("pass^k (casos)", metricPassK, r.PassK)
	row("US$/resolvido", metricCusto, r.UsdPerResolved)
	row("tokens/resolvido", metricTokens, r.TokensPerResolved)
	row("cache", metricCache, r.CacheHitRate)
	row("iterações", metricIter, r.IterationsMean)
	lines = append(lines, "")

	nameW := 8
	for _, k := range c.Casos {
		if n := lipgloss.Width(k.Case); n > nameW {
			nameW = n
		}
	}
	nameW = clamp(nameW, 8, 20)
	const markW = 9
	pick := func(k EvalCompareCase, mt evalMetric) EvalDelta {
		switch mt.name {
		case "pass1":
			return k.Pass1
		case "custo US$":
			return k.CustoMedio
		case "iter":
			return k.IteracoesMedia
		case "tokens/res":
			return k.TokensPorResolvido
		}
		return k.CacheHitRate
	}
	all := []evalMetric{metricPass1, metricCusto, metricIter, metricTokens, metricCache}
	var metrics []evalMetric
	used := nameW + 1 + markW
	for _, mt := range all {
		tw := mt.cellW + 1 + mt.cellW + 1 + 7 + 1
		if used+tw > cw && len(metrics) > 0 {
			break
		}
		metrics = append(metrics, mt)
		used += tw
	}
	h1 := padRight("caso", nameW) + " " + padRight("", markW)
	h2 := padRight("", nameW) + " " + padRight("", markW)
	for _, mt := range metrics {
		tw := mt.cellW + 1 + mt.cellW + 1 + 7 + 1
		h1 += padRight(mt.name, tw)
		h2 += padRight("A", mt.cellW+1) + padRight("B", mt.cellW+1) + padRight("Δ", 8)
	}
	lines = append(lines, dimS(h1), dimS(h2))
	for _, k := range c.Casos {
		mark := padRight("", markW)
		if k.Piorou {
			mark = padRight(colorS(colBad, "▼ piorou"), markW)
		}
		ln := padRight(truncate(k.Case, nameW), nameW) + " " + mark
		for _, mt := range metrics {
			d := pick(k, mt)
			ln += padRight(mt.val(d.A), mt.cellW+1) + padRight(mt.val(d.B), mt.cellW+1) + padRight(mt.signedDelta(d), 8)
		}
		lines = append(lines, ln)
	}
	return frameBox(w, h, top, bottom, indentBody(lines, cw), false)
}
