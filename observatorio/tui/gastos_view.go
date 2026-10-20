// Desenho da tela "Gastos" (ADR-0040 do hx): caixas arredondadas do painel (frameBox), sparkline
// de spark.go, cores e formatos de sempre. A posição do botão do resumo sai do mesmo layout que
// desenha a tela (gastosLayout), para o clique do mouse acertar o que está na tela.
package main

import (
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/charmbracelet/lipgloss"
)

const (
	botaoResumo  = "[ ✦ Gerar resumo ]"
	sparkGastosW = 24
)

var spinnerFrames = []string{"⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"}

// botaoHit: onde o botão está nas linhas do layout (linha e colunas [x0, x1)).
type botaoHit struct {
	ok          bool
	row, x0, x1 int
}

func (m model) botaoTexto() string {
	if m.rel.gerando {
		f := spinnerFrames[int(m.painelNow().UnixMilli()/250)%len(spinnerFrames)]
		return "[ " + f + " gerando… ]"
	}
	return botaoResumo
}

func signedUSD(v float64) string {
	if v < 0 {
		return colorS(colGood, "▼ "+formatUSD(-v))
	}
	return colorS(colWarn, "▲ "+formatUSD(v))
}

func isoClock(iso *string) string {
	if iso == nil {
		return "—"
	}
	t, err := time.Parse(time.RFC3339, *iso)
	if err != nil {
		return "—"
	}
	return t.Local().Format("15:04")
}

func (m model) periodoLabel() string {
	parts := make([]string, len(gastosPeriodos))
	for i, p := range gastosPeriodos {
		n := gastosPeriodoNome[p]
		if i == m.rel.periodoIdx {
			parts[i] = lipgloss.NewStyle().Bold(true).Foreground(colFocus).Render(n)
		} else {
			parts[i] = dimS(n)
		}
	}
	return "← " + strings.Join(parts, dimS(" · ")) + " →"
}

func desfechoLine(mp map[string]int) string {
	order := []struct{ k, sym string }{{"completed", "✓"}, {"running", "⟳"}, {"paused", "‖"}}
	var parts []string
	falhos := 0
	for k, n := range mp {
		known := false
		for _, o := range order {
			if o.k == k {
				known = true
			}
		}
		if !known {
			falhos += n
		}
	}
	parts = append(parts, fmt.Sprintf("✓%d", mp["completed"]), fmt.Sprintf("✗%d", falhos))
	if mp["running"] > 0 {
		parts = append(parts, fmt.Sprintf("⟳%d", mp["running"]))
	}
	if mp["paused"] > 0 {
		parts = append(parts, fmt.Sprintf("‖%d", mp["paused"]))
	}
	return strings.Join(parts, " ")
}

func (m model) gastosHeaderBox(w int) []string {
	cw := w - 3
	g := m.rel.rep
	top := fmt.Sprintf("total %s", formatUSD(g.Total.Usd))
	ref := m.rel.since()
	label := gastosSinceNome[ref]
	switch {
	case g.Delta.Usd == nil && ref == "visit":
		top += dimS("  " + label + ": ainda não há visita anterior gravada")
	case g.Delta.Usd == nil:
		top += dimS("  " + label + ": sem referência ainda")
	case ref == "change" && *g.Delta.Usd != 0:
		top += "  " + signedUSD(*g.Delta.Usd) + dimS(fmt.Sprintf(" desde %s (às %s)", isoClock(g.Delta.Desde), isoClock(g.Delta.Em)))
	case ref == "change":
		top += dimS("  sem mudança desde a última atualização")
	case *g.Delta.Usd == 0:
		top += dimS("  sem variação " + label)
	default:
		desde := ""
		if g.Delta.Desde != nil {
			desde = " (" + formatLocal(g.Delta.Desde) + ")"
		}
		top += "  " + signedUSD(*g.Delta.Usd) + dimS(" "+label+desde)
	}
	top += dimS("  · referência: " + label + " [b]")
	effort := "—"
	if len(g.Cc.Efforts) > 0 {
		effort = strings.Join(g.Cc.Efforts, "/")
	}
	modelos := "—"
	if len(g.Cc.Modelos) > 0 {
		modelos = strings.Join(g.Cc.Modelos, ", ")
	}
	cc := fmt.Sprintf("%s %s · %d sess. · %s · effort %s · API %s", colorS(colLabel, "Claude Code"),
		padLeftW(formatUSD(g.Cc.Usd), 9), g.Cc.Sessoes, modelos, effort, formatDuration(g.Cc.ApiMs/1000))
	hx := fmt.Sprintf("%s %s · %d runs %s · desperdício %s (%.0f%%)", colorS(colLabel, "hx         "),
		padLeftW(formatUSD(g.Hx.Usd), 9), g.Hx.Runs, desfechoLine(g.Hx.PorDesfecho), formatUSD(g.Desperdicio.Usd), g.Desperdicio.PctHx*100)
	body := []string{fit(top, cw), fit(cc, cw), fit(hx, cw)}
	return m.gastosBox("gastos — "+gastosPeriodoNome[m.rel.periodo()], m.periodoLabel(), body, w)
}

// gastosBox: caixa com título à esquerda e um texto à direita já estilizado.
func (m model) gastosBox(title, right string, body []string, w int) []string {
	top := borderLabels{left: lipgloss.NewStyle().Bold(true).Foreground(colFocus).Render(title), right: right}
	padded := make([]string, len(body))
	for i, l := range body {
		padded[i] = " " + l
	}
	return frameBox(w, len(padded)+2, top, borderLabels{}, padded, false)
}

func (m model) gastosModelosBox(w int) []string {
	cw := w - 3
	g := m.rel.rep
	spW := sparkGastosW
	if cw < 80 {
		spW = 12
	}
	fixed := []int{7, 9, 8, 6, spW}
	fw := flexWidth(cw, fixed)
	head := dimS(tableRow(cw, fw, "modelo", []string{padRight("fonte", 7), padLeftW("US$", 9), padLeftW("tokens", 8), padLeftW("cache", 6), padRight("por hora", spW)}))
	body := []string{head}
	temStat := false
	for _, mo := range g.PorModelo {
		tok, cache, orig := "—", "—", "hx     "
		if mo.Tokens != nil {
			tok = formatTokens(*mo.Tokens)
		}
		if mo.CacheHitRate != nil {
			cache = formatCachePct(*mo.CacheHitRate)
		}
		if mo.Origem == "cc" {
			orig = "CC otel"
			if mo.Fonte != "otel" {
				orig = "CC stat"
				temStat = true
			}
		}
		body = append(body, tableRow(cw, fw, mo.Modelo, []string{orig, cell(formatUSD(mo.Usd), 9, true),
			cell(tok, 8, true), cell(cache, 6, true), Sparkline(mo.SerieHoras, spW)}))
	}
	if len(g.PorModelo) == 0 {
		body = append(body, dimS("sem gasto no período"))
	}
	if temStat {
		body = append(body, dimS("stat = statusline: a sessão inteira no modelo dela; tokens por modelo só via OpenTelemetry (hx cc install --otel)"))
	}
	return m.gastosBox("por modelo", "", body, w)
}

func (m model) gastosCarosBox(w int) []string {
	cw := w - 3
	g := m.rel.rep
	var body []string
	topo := 0.0
	for _, r := range g.MaisCaros {
		topo = math.Max(topo, r.Usd)
	}
	for i, r := range g.MaisCaros {
		mark := "  "
		if i == m.rel.topIdx {
			mark = colorS(colFocus, "› ")
		}
		sym := outcomeSymbol(r.Outcome, false)
		// barra em oitavos proporcional ao mais caro: a ordem de grandeza de relance
		bar := ""
		if topo > 0 {
			bar = sparkCor.Render(HBar(r.Usd/topo, 10)) + " "
		}
		line := fmt.Sprintf("%s%s %s%s  %s  %s", mark, padLeftW(formatUSD(r.Usd), 9), bar, sym, truncate(r.Outcome, 22), dimS(r.Projeto+"/"+r.RunID))
		body = append(body, fit(line, cw))
	}
	if len(body) == 0 {
		body = []string{dimS("nenhum run do hx no período")}
	}
	return m.gastosBox("mais caros", dimS("j/k ↵ abre"), body, w)
}

// gastosResumoBox: caixa do resumo com o botão na borda de cima; devolve a coluna do botão.
func (m model) gastosResumoBox(w int) (lines []string, x0, x1 int) {
	cw := w - 3
	modelo := m.rel.modelo
	if modelo == "" {
		modelo = "modelo barato"
	}
	btn := m.botaoTexto()
	btnStyled := lipgloss.NewStyle().Bold(true).Foreground(colFocus).Render(btn)
	if m.rel.gerando {
		btnStyled = dimS(btn)
	}
	bw := lipgloss.Width(btn)
	title := truncate("Resumo do LLM ("+modelo+" · só números agregados)", max(w-2-bw-2, 4))
	var body []string
	switch {
	case m.rel.gerando && m.rel.resumo == nil:
		body = append(body, dimS("gerando…"))
	case m.rel.resumo != nil:
		body = append(body, wrapLines("", m.rel.resumo.Resumo, cw, func(s string) string { return s })...)
		for i, s := range m.rel.resumo.Sugestoes {
			body = append(body, wrapLines("", fmt.Sprintf("%d. %s", i+1, s.Texto), cw, func(s string) string { return colorS(colLabel, s) })...)
			if s.Porque != "" {
				body = append(body, wrapLines("   ", s.Porque, cw, dimS)...)
			}
		}
		info := "gerado " + isoClock(&m.rel.resumo.At)
		if m.rel.cache {
			info += " · do histórico"
		}
		if len(m.rel.resumo.Cortes) > 0 {
			info += " · cortes: " + strings.Join(m.rel.resumo.Cortes, ", ")
		}
		if m.rel.gerando {
			info += " · gerando outro…"
		}
		body = append(body, dimS(truncate(info, cw)))
	case m.rel.motivo == "":
		body = append(body, dimS("nenhum resumo ainda: clique no botão ou aperte r"))
	}
	if m.rel.motivo != "" {
		body = append(body, wrapLines("", m.rel.motivo, cw, func(s string) string { return colorS(colWarn, s) })...)
	}
	top := borderLabels{left: lipgloss.NewStyle().Bold(true).Foreground(colFocus).Render(title), right: btnStyled}
	padded := make([]string, len(body))
	for i, l := range body {
		padded[i] = " " + l
	}
	// borderRow: ╭ + título + ─… + botão + ─ + ╮ — o botão termina 2 colunas antes da borda.
	x1 = w - 2
	x0 = x1 - bw
	return frameBox(w, len(padded)+2, top, borderLabels{}, padded, false), x0, x1
}

// gastosLayout: as linhas da tela (antes de centralizar) e onde está o botão do resumo.
func (m model) gastosLayout() ([]string, botaoHit) {
	w, _ := m.painelSize()
	var lines []string
	hit := botaoHit{}
	switch {
	case m.rel.err != nil && m.rel.rep == nil:
		lines = m.gastosBox("gastos", m.periodoLabel(), []string{colorS(colBad, "erro: "+truncate(m.rel.err.Error(), w-14))}, w)
	case m.rel.rep == nil:
		lines = m.gastosBox("gastos", m.periodoLabel(), []string{"carregando…"}, w)
	default:
		lines = append(lines, m.gastosHeaderBox(w)...)
		res, x0, x1 := m.gastosResumoBox(w)
		hit = botaoHit{ok: true, row: len(lines), x0: x0, x1: x1}
		lines = append(lines, res...)
		lines = append(lines, m.gastosModelosBox(w)...)
		lines = append(lines, m.gastosCarosBox(w)...)
	}
	return lines, hit
}

// hitBotaoResumo: o clique em (x, y) da tela caiu no botão (com o recuo de centralização).
func (m model) hitBotaoResumo(x, y int) bool {
	lines, hit := m.gastosLayout()
	_, h := m.painelSize()
	if !hit.ok || hit.row >= len(lines) || hit.row >= h-1 {
		return false
	}
	pad := 0
	if m.width > maxContentWidth {
		pad = (m.width - maxContentWidth) / 2
	}
	return y == hit.row && x >= hit.x0+pad && x < hit.x1+pad
}

func (m model) historicoLines(w int) []string {
	cw := w - 3
	r := m.rel
	var lines []string
	if r.hist != nil && r.hist.Memoria != nil {
		mem := r.hist.Memoria
		title := fmt.Sprintf("Memória (resumos %d–%d)", mem.Cobre[0], mem.Cobre[1])
		lines = append(lines, m.gastosBox(title, "", wrapLines("", mem.Texto, cw, dimS), w)...)
	}
	if r.histOpen != nil {
		e := r.histOpen
		body := []string{dimS(fmt.Sprintf("#%d · %s · total %s · %s", e.ID, formatLocal(&e.At), formatUSD(e.Totais.Usd), e.Modelo))}
		body = append(body, wrapLines("", e.Resumo, cw, func(s string) string { return s })...)
		for i, s := range e.Sugestoes {
			body = append(body, wrapLines("", fmt.Sprintf("%d. %s", i+1, s.Texto), cw, func(s string) string { return colorS(colLabel, s) })...)
			if s.Porque != "" {
				body = append(body, wrapLines("   ", s.Porque, cw, dimS)...)
			}
		}
		return append(lines, m.gastosBox(fmt.Sprintf("resumo #%d", e.ID), "", body, w)...)
	}
	var body []string
	switch {
	case r.histErr != nil && r.hist == nil:
		body = []string{colorS(colBad, "erro: "+truncate(r.histErr.Error(), cw-6))}
	case r.hist == nil:
		body = []string{"carregando…"}
	case len(r.hist.Resumos) == 0:
		body = []string{dimS("nenhum resumo neste período")}
	default:
		for i, e := range r.hist.Resumos {
			mark := "  "
			if i == r.histIdx {
				mark = colorS(colFocus, "› ")
			}
			first := e.Resumo
			if i := strings.IndexAny(first, ".!?"); i > 0 {
				first = first[:i+1]
			}
			line := fmt.Sprintf("%s%s  %s  %s", mark, formatLocal(&e.At), padLeftW(formatUSD(e.Totais.Usd), 9), first)
			body = append(body, fit(line, cw))
		}
	}
	right := ""
	if r.hist != nil {
		right = fmt.Sprintf("%d", len(r.hist.Resumos))
	}
	return append(lines, m.gastosBox("histórico dos resumos — "+gastosPeriodoNome[r.periodo()], right, body, w)...)
}

func (m model) renderGastos() string {
	w, h := m.painelSize()
	var lines []string
	var footer string
	switch {
	case m.rel.historico:
		lines = m.historicoLines(w)
		footer = " Esc volta ─ j/k ↵ abre ─ ←/→ período ─ q sai"
	case m.rel.agregados:
		lines = m.agregadosLines(w)
		footer = " Esc volta ─ j/k PgUp/PgDn rola ─ p escopo (" + m.gastos.escopoAgregados() + ") ─ r atualiza ─ t relatório ─ a alertas ─ q sai"
	default:
		lines, _ = m.gastosLayout()
		footer = " Esc volta ─ ←/→ período ─ b referência do delta ─ r/clique resumo (R força) ─ h histórico ─ j/k ↵ run ─ t últimos 10 dias ─ q sai"
	}
	if m.rel.nota != "" {
		footer = " " + m.rel.nota
	} else if m.painel.footer != "" {
		footer = " " + m.painel.footer
	}
	if len(lines) > h-1 && h > 2 {
		lines = lines[:h-1]
	}
	// Altura fixa (h linhas): a linha i da tela é a linha i do layout, base do clique do mouse.
	for len(lines) < h-1 {
		lines = append(lines, "")
	}
	lines = append(lines, dimS(footer))
	for i := range lines {
		lines[i] = fit(lines[i], w)
	}
	return m.centered(lines)
}

// agregadosLines: a tela dos últimos 10 dias (`t`), com os dados de /api/aggregates, a partir da
// linha `gastos.scroll` (j/k), com o teto que ainda enche a tela.
func (m model) agregadosLines(w int) []string {
	switch {
	case m.gastos.err != nil && !m.gastos.loaded:
		return m.agregadosBox("gastos", "", []string{" " + colorS(colBad, "erro: "+truncate(m.gastos.err.Error(), w-14))}, w)
	case !m.gastos.loaded:
		return m.agregadosBox("gastos — "+m.gastos.escopoAgregados(), "", []string{" carregando…"}, w)
	}
	var lines []string
	for _, b := range m.gastosBoxes(w) {
		lines = append(lines, b...)
	}
	_, h := m.painelSize()
	top := min(m.gastos.scroll, max(len(lines)-(h-1), 0))
	return lines[top:]
}
