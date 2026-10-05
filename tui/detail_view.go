// Renderização da tela de detalhe de um run (F3d-2): cabeçalho com trilha e métricas,
// corpo com a linha do tempo, o evento selecionado e os erros agrupados, rodapé com as
// teclas do detalhe. Reaproveita de tui/view.go os estilos (styleTitle, styleDim,
// styleSelected, styleFailed, styleHeader), `box`, `clamp`, `maxContentWidth`,
// `narrowWidth`; e de tui/detail_logic.go a lógica pura (símbolos, abas, filtro,
// agrupamento de erros, wrapText). tui/detail_model.go já resolve seleção/teclas.
package main

import (
	"fmt"
	"strings"

	"github.com/charmbracelet/lipgloss"
)

func (m model) currentRunID() string {
	if r, ok := m.currentRun(); ok {
		return r.RunID
	}
	return ""
}

func (m model) renderDetailScreen() string {
	if m.payload.open {
		return m.renderPayloadScreen()
	}
	header := m.renderDetailHeader()
	footer := m.renderDetailFooter()
	var body string
	switch {
	case m.detailErr != nil:
		body = styleFailed.Render(truncate("erro ao carregar detalhe: "+m.detailErr.Error(), m.width))
	case m.detail == nil || m.detailFor != m.currentRunID():
		body = "carregando…"
	case m.width < narrowWidth:
		body = m.renderDetailNarrowBody()
	default:
		body = m.renderDetailWideBody()
	}
	out := header + "\n" + body + "\n" + footer
	if m.showHelp {
		out += "\n\n" + m.renderHelp()
	}
	return out
}

// renderDetailHeader: trilha "observatório › <projeto> › <tarefa truncada>" seguida do
// desfecho, duração, US$ e tokens do run (contrato F3d-2, item 1); à direita o status de
// atualização automática, igual à tela principal.
func (m model) renderDetailHeader() string {
	r, hasRun := m.currentRun()
	p, _ := m.currentProject()
	status := "⟳ 2s"
	if m.paused {
		status = "‖ pausado"
	}
	metrics := ""
	if hasRun {
		stalled := m.runRowStalled(r)
		metrics = fmt.Sprintf("  %s %s · %s · %s · %s",
			outcomeSymbol(r.Outcome, stalled), outcomeLabel(r.Outcome, stalled),
			formatDuration(r.ElapsedS), formatUSD(r.UsdEquivalent), formatTokens(r.Tokens))
	}
	prefix := "observatório › " + p.Name + " › "
	avail := m.width - lipgloss.Width(prefix) - lipgloss.Width(metrics) - lipgloss.Width(status) - 1
	if avail < 4 {
		avail = 4
	}
	task := ""
	if hasRun {
		task = truncate(r.Task, avail)
	}
	left := styleHeader.Render(prefix+task) + metrics
	gap := m.width - lipgloss.Width(left) - lipgloss.Width(status)
	if gap < 1 {
		gap = 1
	}
	return left + strings.Repeat(" ", gap) + status
}

func (m model) renderDetailFooter() string {
	keys := "Esc voltar · Enter/i E/S · j/k · g/G · ctrl+d/u · [/] 1-6 abas · n/N erros · / filtrar · p pausar · ? ajuda · q sair"
	return styleDim.Render(truncate(keys, m.width))
}

// --- corpo: largura >= narrowWidth, linha do tempo e evento/erros lado a lado ----------

func (m model) renderDetailWideBody() string {
	contentW := m.width
	if contentW > maxContentWidth {
		contentW = maxContentWidth
	}
	leftW := clamp(contentW*60/100, 30, contentW-30)
	rightW := contentW - leftW

	rows := m.panelRows()
	// 2 caixas empilhadas à direita: cada `boxHeight` soma +3 linhas (bordas + ajuste de
	// `Height`) às suas `rows`; para a soma das duas igualar a caixa única da esquerda
	// (m.box, que soma rows+3), a soma das `rows` das duas precisa ser rows-3.
	parts := splitRows(rows-3, 2)
	eventRows, errRows := parts[0], parts[1]

	left := m.box(m.renderDetailTimelinePanel(leftW-2, rows), leftW, true)
	eventBox := m.boxHeight(m.renderDetailEventPanel(rightW-2, eventRows), rightW, false, eventRows)
	errBox := m.boxHeight(m.renderDetailErrorsPanel(rightW-2, errRows), rightW, false, errRows)
	right := lipgloss.JoinVertical(lipgloss.Left, eventBox, errBox)

	body := lipgloss.JoinHorizontal(lipgloss.Top, left, right)
	if m.width > contentW {
		body = lipgloss.PlaceHorizontal(m.width, lipgloss.Center, body)
	}
	return body
}

// --- corpo: largura < narrowWidth, linha do tempo, evento e erros empilhados -----------

func (m model) renderDetailNarrowBody() string {
	rows := m.panelRows()
	// 3 caixas empilhadas: soma das `rows` precisa ser rows-6 (mesma conta de
	// renderDetailWideBody, com 3 caixas em vez de 2: rows - 3*(3-1)).
	parts := splitRows(rows-6, 3)
	timelineRows, eventRows, errRows := parts[0], parts[1], parts[2]

	timeline := m.boxHeight(m.renderDetailTimelinePanel(m.width-2, timelineRows), m.width, true, timelineRows)
	event := m.boxHeight(m.renderDetailEventPanel(m.width-2, eventRows), m.width, false, eventRows)
	errs := m.boxHeight(m.renderDetailErrorsPanel(m.width-2, errRows), m.width, false, errRows)
	return lipgloss.JoinVertical(lipgloss.Left, timeline, event, errs)
}

// boxHeight é como m.box, mas com a altura do conteúdo explícita em vez de m.panelRows():
// usada pelas caixas da tela de detalhe, que dividem a altura total entre si.
func (m model) boxHeight(content string, width int, focused bool, rows int) string {
	st := lipgloss.NewStyle().Border(lipgloss.RoundedBorder()).Width(width - 2)
	if focused {
		st = st.BorderForeground(lipgloss.Color("6"))
	} else {
		st = st.BorderForeground(lipgloss.Color("8"))
	}
	if rows > 0 {
		st = st.Height(rows + 1)
	}
	return st.Render(content)
}

// splitRows divide `total` em `parts` partes não negativas que somam exatamente `total`
// quando total > 0 (todas 0 em caso contrário); as primeiras partes recebem o resto da
// divisão inteira.
func splitRows(total, parts int) []int {
	out := make([]int, parts)
	if total <= 0 {
		return out
	}
	base := total / parts
	rem := total % parts
	for i := range out {
		out[i] = base
		if i < rem {
			out[i]++
		}
	}
	return out
}

// --- painéis -----------------------------------------------------------------------------

func renderDetailTabsLine(active int) string {
	parts := make([]string, len(detailTabs))
	for i, t := range detailTabs {
		if i == active {
			parts[i] = "[" + t + "]"
		} else {
			parts[i] = t
		}
	}
	return strings.Join(parts, " · ")
}

// renderDetailTimelinePanel: título com a aba ativa, linha das abas, filtro (se houver) e
// uma linha por evento (hora local, símbolo, tipo, agente, detalhe truncado); janela
// rolante que mantém o evento selecionado visível (contrato F3d-2, itens 3-5).
func (m model) renderDetailTimelinePanel(width, rows int) string {
	var b strings.Builder
	title := "Linha do tempo — " + detailTabs[m.detailTab]
	b.WriteString(styleTitle.Render(truncate(title, width)) + "\n")
	b.WriteString(truncate(renderDetailTabsLine(m.detailTab), width) + "\n")
	if m.detailFiltering || m.detailFilter != "" {
		b.WriteString(truncate("/"+m.effectiveDetailFilter(), width) + "\n")
	}
	events := m.currentDetailEvents()
	if len(events) == 0 {
		b.WriteString(styleDim.Render("(nenhum evento nesta aba/filtro)"))
		return strings.TrimRight(b.String(), "\n")
	}
	idx := m.detailSelectedIndex(events)
	used := strings.Count(b.String(), "\n")
	visible := rows - used
	if visible < 1 {
		visible = 1
	}
	start, end := 0, len(events)
	if len(events) > visible {
		start = idx - visible/2
		if start < 0 {
			start = 0
		}
		if start+visible > len(events) {
			start = len(events) - visible
		}
		end = start + visible
	}
	for i := start; i < end; i++ {
		e := events[i]
		line := formatDetailEventLine(e, width)
		switch {
		case i == idx:
			line = styleSelected.Render(padRight(line, width))
		case isErrorEvent(e):
			line = styleFailed.Render(line)
		}
		b.WriteString(line + "\n")
	}
	return strings.TrimRight(b.String(), "\n")
}

func formatDetailEventLine(e TimelineEvent, width int) string {
	prefix := fmt.Sprintf("%s %s %s", eventLocalTime(e.Ts), detailEventSymbol(e), e.Kind)
	if e.Agent != "" {
		prefix += " " + e.Agent
	}
	if width-lipgloss.Width(prefix)-1 < 4 {
		return truncate(prefix, width)
	}
	detail := strings.ReplaceAll(e.Detail, "\n", " ")
	return truncate(prefix+" "+detail, width)
}

// renderDetailEventPanel: todos os campos do evento selecionado, com o detalhe quebrado em
// linhas por wrapText (contrato F3d-2, item 3).
func (m model) renderDetailEventPanel(width, rows int) string {
	var b strings.Builder
	b.WriteString(styleTitle.Render(truncate("Evento", width)) + "\n")
	e, ok := m.currentDetailEvent()
	if !ok {
		b.WriteString(styleDim.Render("(nenhum evento selecionado)"))
		return strings.TrimRight(b.String(), "\n")
	}
	b.WriteString(truncate(fmt.Sprintf("seq %d · %s", e.Seq, eventLocalTime(e.Ts)), width) + "\n")
	b.WriteString(truncate("tipo: "+e.Kind, width) + "\n")
	agent := e.Agent
	if agent == "" {
		agent = "—"
	}
	b.WriteString(truncate("agente: "+agent, width) + "\n")
	b.WriteString("detalhe:\n")
	used := 5
	max := rows - used
	if max < 1 {
		max = 1
	}
	for i, l := range wrapText(e.Detail, width) {
		if i >= max {
			break
		}
		b.WriteString(truncate(l, width) + "\n")
	}
	return strings.TrimRight(b.String(), "\n")
}

// renderDetailErrorsPanel: erros/bloqueios agrupados, com contagem e horário da 1ª e da
// última ocorrência (contrato F3d-2, item 6).
func (m model) renderDetailErrorsPanel(width, rows int) string {
	var b strings.Builder
	b.WriteString(styleTitle.Render(truncate("Erros agrupados", width)) + "\n")
	if m.detail == nil {
		return strings.TrimRight(b.String(), "\n")
	}
	groups := groupErrors(m.detail.Timeline)
	if len(groups) == 0 {
		b.WriteString(styleDim.Render("(nenhum erro ou bloqueio)"))
		return strings.TrimRight(b.String(), "\n")
	}
	// Dois linhas por grupo (rótulo; depois 1ª e última ocorrência), para caber em painéis
	// estreitos sem cortar os horários.
	max := (rows - 1) / 2
	if max < 1 {
		max = 1
	}
	for i, g := range groups {
		if i >= max {
			break
		}
		b.WriteString(styleFailed.Render(truncate(g.String(), width)) + "\n")
		b.WriteString(truncate(fmt.Sprintf("  1ª %s · última %s", eventLocalTime(g.First), eventLocalTime(g.Last)), width) + "\n")
	}
	return strings.TrimRight(b.String(), "\n")
}
