package main

// Dashboard da tela de runs: a coluna da direita se divide em dashboard (ferramentas, agentes,
// skills e falhas dos últimos gastosDias dias) em cima e o Resumo do run selecionado embaixo.
// Escopo: foco em Projetos = geral (todos os projetos); foco na lista de runs = o projeto
// selecionado. Enter abre o detalhe do run, que ocupa a tela inteira como antes.

import (
	"fmt"
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
)

// runsDashTTL: com a tela de runs aberta, o dashboard é buscado de novo depois disso.
const runsDashTTL = 30 * time.Second

// runsDashState: separado do `gastos` (dashboard do `A`), para as duas telas não disputarem escopo.
type runsDashState struct {
	agg     *Aggregates
	projeto string // escopo de `agg` ("" = geral)
	err     error
	// noAr: há pedido sem resposta, do escopo `pedido`.
	noAr   bool
	pedido string
	// respondido / em: escopo e hora da última resposta (com ou sem erro), para o TTL.
	respondido string
	temResp    bool
	em         time.Time
}

type runsDashMsg struct {
	agg     Aggregates
	err     error
	projeto string
}

func fetchRunsDashCmd(c *Client, projeto string) tea.Cmd {
	return func() tea.Msg {
		a, err := c.AggregatesProjeto(gastosDias, projeto)
		return runsDashMsg{agg: a, err: err, projeto: projeto}
	}
}

// runsDashEscopo: o projeto selecionado com o foco na lista de runs; senão geral ("").
func (m model) runsDashEscopo() string {
	if m.focus == focusRuns {
		if p, ok := m.currentProject(); ok {
			return p.Name
		}
	}
	return ""
}

// ensureRunsDash: na tela de runs, busca quando o escopo mudou ou a última resposta passou do TTL.
func (m model) ensureRunsDash() (model, tea.Cmd) {
	if m.screen != screenMain || m.client == nil || m.clock == nil {
		return m, nil
	}
	esc := m.runsDashEscopo()
	d := &m.runsDash
	if d.noAr && d.pedido == esc {
		return m, nil
	}
	if !d.noAr && d.temResp && d.respondido == esc && m.clock().Sub(d.em) < runsDashTTL {
		return m, nil
	}
	d.noAr, d.pedido = true, esc
	return m, fetchRunsDashCmd(m.client, esc)
}

func (m model) onRunsDash(msg runsDashMsg) (tea.Model, tea.Cmd) {
	d := &m.runsDash
	if !d.noAr || msg.projeto != d.pedido {
		return m, nil // resposta de um escopo que a tela já deixou
	}
	d.noAr = false
	d.respondido, d.temResp = msg.projeto, true
	if m.clock != nil {
		d.em = m.clock()
	}
	if msg.err != nil {
		d.err = msg.err
		if d.projeto != msg.projeto {
			d.agg = nil
		}
		return m, nil
	}
	a := msg.agg
	d.agg, d.projeto, d.err = &a, msg.projeto, nil
	return m, nil
}

// runsDashItens: quantas linhas cada seção (ferramentas, agentes, skills) mostra em `rows` linhas
// de conteúdo; sem altura conhecida, 5/4/3.
func runsDashItens(rows int) (ferr, ag, sk int) {
	if rows <= 0 {
		return 5, 4, 3
	}
	// título + linha de falhas + 3 cabeçalhos de seção
	livre := max(rows-5, 3)
	ag, sk = max(livre/3, 1), max(livre/4, 1)
	ferr = max(livre-ag-sk, 1)
	return ferr, ag, sk
}

// renderRunsDash: o conteúdo do dashboard em `width` colunas e no máximo `rows` linhas (0 = livre).
func (m model) renderRunsDash(width, rows int) string {
	esc := m.runsDashEscopo()
	rotulo := "geral"
	if esc != "" {
		rotulo = esc
	}
	lines := []string{styleTitle.Render(truncate(fmt.Sprintf("Dashboard · %s · %dd", rotulo, gastosDias), width))}
	d := m.runsDash
	switch {
	case d.err != nil && (d.agg == nil || d.projeto != esc):
		lines = append(lines, styleFailed.Render(truncate("erro ao carregar: "+d.err.Error(), width)))
		return strings.Join(lines, "\n")
	case d.agg == nil || d.projeto != esc:
		lines = append(lines, styleDim.Render("carregando…"))
		return strings.Join(lines, "\n")
	}
	a := d.agg
	t := a.TaxasErro.Total
	lines = append(lines, truncate(fmt.Sprintf("falhas: runs %s · ferram. %s · LLM %s",
		pctFalha(t.TaxaFalhaRuns), pctFalha(t.TaxaErroFerramenta), pctFalha(t.TaxaErroLlm)), width))

	nf, na, ns := runsDashItens(rows)
	cw := width - 1
	head := func(nome string, cols ...string) string {
		fixed := make([]int, len(cols))
		for i, c := range cols {
			fixed[i] = lipgloss.Width(c)
		}
		return lipgloss.NewStyle().Bold(true).Foreground(colFocus).Render(tableRow(cw, flexWidth(cw, fixed), nome, cols))
	}

	lines = append(lines, head("ferramentas", padLeftW("chamadas", 8), padLeftW("% erro", 7)))
	fwF := flexWidth(cw, []int{8, 7})
	for i, f := range a.Ferramentas {
		if i == nf {
			break
		}
		erro := cell(pct(f.TaxaErro), 7, true)
		if f.TaxaErro > 0 {
			erro = colorS(colBad, erro)
		}
		lines = append(lines, " "+tableRow(cw-1, fwF-1, f.Ferramenta, []string{cell(fmt.Sprint(f.Chamadas), 8, true), erro}))
	}
	if len(a.Ferramentas) == 0 {
		lines = append(lines, dimS(" nenhuma chamada no período"))
	}

	lines = append(lines, head("agentes", padLeftW("runs", 5), padLeftW("% falha", 8)))
	fwR := flexWidth(cw, []int{5, 8})
	for i, ag := range a.Agentes {
		if i == na {
			break
		}
		lines = append(lines, " "+tableRow(cw-1, fwR-1, ag.Agente, []string{cell(fmt.Sprint(ag.Runs), 5, true), taxaFalhaCell(ag.TaxaFalha, 8)}))
	}
	if len(a.Agentes) == 0 {
		lines = append(lines, dimS(" nenhum agente no período"))
	}

	lines = append(lines, head("skills", padLeftW("runs", 5), padLeftW("% falha", 8)))
	for i, s := range a.Skills {
		if i == ns {
			break
		}
		lines = append(lines, " "+tableRow(cw-1, fwR-1, s.Skill, []string{cell(fmt.Sprint(s.Runs), 5, true), taxaFalhaCell(s.TaxaFalha, 8)}))
	}
	if len(a.Skills) == 0 {
		lines = append(lines, dimS(" nenhuma skill no período"))
	}
	if rows > 0 && len(lines) > rows {
		lines = lines[:rows]
	}
	return strings.Join(lines, "\n")
}

// pctFalha: "✗ 2.1%" em vermelho quando > 0, "0.0%" quando zero, "—" sem dado.
func pctFalha(v *float64) string {
	if v == nil {
		return "—"
	}
	if *v > 0 {
		return colorS(colBad, "✗ "+pct(*v))
	}
	return pct(*v)
}

// boxH: como `box`, mas com a altura total (bordas incluídas) dada — a coluna da direita divide a
// altura entre o dashboard e o Resumo. h <= 0 = altura livre.
func (m model) boxH(content string, width, h int, focused bool) string {
	st := lipgloss.NewStyle().Border(lipgloss.RoundedBorder()).Width(width - 2)
	if focused {
		st = st.BorderForeground(lipgloss.Color("6"))
	} else {
		st = st.BorderForeground(lipgloss.Color("8"))
	}
	if h > 2 {
		st = st.Height(h - 2).MaxHeight(h)
	}
	return st.Render(content)
}

// runsDashSplit: a altura total da coluna da direita dividida em dashboard e Resumo (55/45);
// (0, 0) sem altura conhecida.
func (m model) runsDashSplit() (dashH, sumH int) {
	rows := m.panelRows()
	if rows <= 0 {
		return 0, 0
	}
	total := rows + 3 // a altura de `box`: conteúdo rows+1 mais as duas bordas
	dashH = max(total*55/100, 9)
	sumH = max(total-dashH, 5)
	return dashH, sumH
}

// renderRightColumn: dashboard em cima e Resumo embaixo, na largura `w` da coluna.
func (m model) renderRightColumn(w int) string {
	dashH, sumH := m.runsDashSplit()
	dashRows, sumRows := 0, 0
	if dashH > 0 {
		dashRows, sumRows = dashH-2, sumH-2
	}
	content := m.renderRunsDash(w-2, dashRows)
	// Com pouco dado a caixa encolhe até o conteúdo e o Resumo fica com a sobra.
	if dashH > 0 {
		if need := strings.Count(content, "\n") + 1 + 2; need < dashH {
			sumH += dashH - need
			sumRows = sumH - 2
			dashH = need
		}
	}
	dash := m.boxH(content, w, dashH, false)
	sum := m.boxH(m.renderSummaryPanelRows(w-2, sumRows, true), w, sumH, false)
	return lipgloss.JoinVertical(lipgloss.Left, dash, sum)
}
