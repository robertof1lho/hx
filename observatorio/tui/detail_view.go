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
	"time"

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
	header := m.detailHeaderBlock()
	footer := m.renderDetailFooter()
	var body string
	switch {
	case m.detailErr != nil:
		body = styleFailed.Render(truncate("erro ao carregar detalhe: "+m.detailErr.Error(), m.width))
	case m.detail == nil || m.detailFor != m.currentRunID():
		body = "carregando…"
	case m.detailTab == stepsTab:
		body = m.renderStepsBody()
	case m.detailTab == lanesTab:
		body = m.renderLanesBody()
	case m.detailTab == criteriaTab:
		body = m.renderCriteriaBody()
	case m.detailTab == acessosTab:
		body = m.renderAcessosBody()
	case m.detailTab == conversaTab:
		body = m.renderConversaBody()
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

// detailHeaderBlock: cabeçalho mais as faixas "agora" e do Claude Code, tudo acima do corpo.
func (m model) detailHeaderBlock() string {
	header := m.renderDetailHeader()
	if line := m.stageStrip(); len(line) > 0 {
		header += "\n" + strings.Join(line, "\n")
	}
	if line := m.inFlightStrip(); len(line) > 0 {
		header += "\n" + strings.Join(line, "\n")
	}
	if strip := m.nowStrip(); len(strip) > 0 {
		header += "\n" + strings.Join(strip, "\n")
	}
	if cc := m.ccStrip(); len(cc) > 0 {
		header += "\n" + strings.Join(cc, "\n")
	}
	return header
}

// renderDetailHeader: trilha "observatório › <projeto> › <nome do run truncado>" seguida do
// desfecho, duração, US$ e tokens do run (contrato F3d-2, item 1); à direita o status de
// atualização automática, igual à tela principal.
func (m model) renderDetailHeader() string {
	r, hasRun := m.currentRun()
	p, _ := m.currentProject()
	status := "⟳ 2s"
	if m.paused {
		status = "‖ atualização pausada"
	}
	metrics := ""
	if hasRun {
		stalled := m.runRowStalled(r)
		metrics = fmt.Sprintf("  %s %s · %s · %s · %s",
			runSymbol(r, stalled), runLabel(r, stalled),
			formatDuration(r.ElapsedS), formatUSD(r.UsdEquivalent), formatTokens(r.Tokens))
		// A branch do checkout do run (o principal ou um worktree), quando a API a manda.
		if m.detail != nil && m.detailFor == r.RunID {
			if b := m.detail.Summary.Branch; b != nil && *b != "" {
				metrics += styleDim.Render(" · ⎇ " + *b)
			}

		}
	}
	prefix := "observatório › " + p.Name + " › "
	// Pico de uso do contexto entre as chamadas do run, na cor do limiar; só quando cabe sem
	// espremer o nome do run abaixo de contextPeakMinTask colunas.
	if hasRun && m.detail != nil && m.detailFor == r.RunID {
		if pk, ok := contextPeak(m.detail.Timeline); ok {
			peak := " · " + contextStyle(pk.Pct).Render(contextPeakLabel(pk))
			room := m.width - lipgloss.Width(prefix) - lipgloss.Width(metrics) - lipgloss.Width(status) - 1
			if room-lipgloss.Width(peak) >= contextPeakMinTask {
				metrics += peak
			}
		}
	}
	avail := m.width - lipgloss.Width(prefix) - lipgloss.Width(metrics) - lipgloss.Width(status) - 1
	if avail < 4 {
		avail = 4
	}
	task, id := "", ""
	if hasRun {
		task = truncate(runName(r), avail)
		// O id do run, secundário, só quando cabe inteiro depois do nome.
		if rest := avail - lipgloss.Width(task) - 3; rest >= lipgloss.Width(r.RunID) {
			id = styleDim.Render(" · " + r.RunID)
		}
	}
	left := styleHeader.Render(prefix+task) + id + metrics
	gap := m.width - lipgloss.Width(left) - lipgloss.Width(status)
	if gap < 1 {
		gap = 1
	}
	return left + strings.Repeat(" ", gap) + status
}

func (m model) renderDetailFooter() string {
	keys := "j/k · Enter/i · [/] 1-9 c a 0 abas (8 etapas · 9 agentes · c conversa · a acessos · 0 critérios) · Tab foco · Enter grupo · n/N · / filtrar · p pausa · d apaga · y copiar · Y copiar tudo · ? · q sair"
	if lipgloss.Width(keys) > m.width { // versão compacta: mantém `q sair` visível
		keys = "Esc · j/k · ctrl+d/u · [/] abas · Tab foco · n/N · / filtrar · p pausa · d apaga · y copiar · Y copiar tudo · ? · q sair"
	}
	if line := m.actionLine(); line != "" {
		return line + "\n" + styleDim.Render(truncate(keys, m.width))
	}
	return styleDim.Render(truncate(keys, m.width))
}

// nowStrip: faixa "agora" (2 linhas, já truncadas à largura) logo abaixo do cabeçalho; vazia
// quando o run não está em andamento ou o detalhe ainda não carregou.
func (m model) nowStrip() []string {
	r, ok := m.currentRun()
	if !ok || m.detail == nil || m.detailFor != r.RunID || m.detailErr != nil {
		return nil
	}
	if m.detail.Summary.Outcome != "running" {
		return nil
	}
	lines := nowStripLines(m.detail.Timeline, m.detail.Summary, m.visibleRuns(), m.now())
	for i := range lines {
		lines[i] = styleStrip.Render(truncate(lines[i], m.width))
	}
	return lines
}

// inFlightLine: "⏳ LLM em voo há <dur> · <agente> · <modelo>", com a duração recalculada do
// `since` pelo relógio do modelo (a API só manda o início); "" sem chamada ou com `since` inválido.
func inFlightLine(f *InFlight, now time.Time) string {
	if f == nil {
		return ""
	}
	since, ok := parseTs(f.Since)
	if !ok {
		return ""
	}
	secs := now.Sub(since).Seconds()
	if secs < 0 {
		secs = 0
	}
	model := f.Model
	if model == "" {
		model = "?"
	}
	return fmt.Sprintf("⏳ LLM em voo há %s · %s · %s", formatDuration(secs), f.Agent, model)
}

// inFlightStrip: a linha da chamada em voo logo abaixo do cabeçalho; vazia fora de run em
// andamento, sem chamada aberta ou com o detalhe ainda não carregado.
func (m model) inFlightStrip() []string {
	r, ok := m.currentRun()
	if !ok || m.detail == nil || m.detailFor != r.RunID || m.detailErr != nil {
		return nil
	}
	if m.detail.Summary.Outcome != "running" {
		return nil
	}
	line := inFlightLine(m.detail.InFlight, m.now())
	if line == "" {
		return nil
	}
	return []string{styleStrip.Render(truncate(line, m.width))}
}

// detailRows: linhas úteis dos painéis do detalhe (panelRows menos a faixa "agora").
func (m model) detailRows() int {
	rows := m.panelRows()
	if rows == 0 {
		return 0
	}
	rows -= len(m.stageStrip()) + len(m.inFlightStrip()) + len(m.nowStrip()) + len(m.ccStrip())
	if rows < 3 {
		rows = 3
	}
	return rows
}

// tabExtraLines: conteúdo específico da aba no topo do painel principal (Gantt na aba fases,
// tabela por modelo na aba modelos); `max` limita as linhas quando a altura é conhecida.
func (m model) tabExtraLines(width, max int) []string {
	if m.detail == nil {
		return nil
	}
	var lines []string
	switch detailTabs[m.detailTab] {
	case "fases":
		lines = ganttLines(ganttSpans(m.detail.Timeline), width)
		if len(lines) == 0 {
			lines = []string{styleDim.Render("(sem fases ou delegações)")}
		} else if r := ganttRatioLine(m.detail.Timeline, width); r != "" {
			lines = append(lines, r)
		}
	case "modelos":
		lines = modelTableLines(m.detail.Timeline, width)
		if len(lines) == 0 {
			lines = []string{styleDim.Render("(nenhuma chamada de modelo)")}
		}
	}
	if max > 0 && len(lines) > max {
		lines = lines[:max]
	}
	return lines
}

// sideLowerPanel: caixa de baixo à direita: "Ferramentas" na aba tools, senão erros agrupados.
func (m model) sideLowerPanel(width, rows int) string {
	if detailTabs[m.detailTab] != "tools" || m.detail == nil || m.detailFocusErrors {
		return m.renderDetailErrorsPanel(width, rows)
	}
	var b strings.Builder
	b.WriteString(styleTitle.Render(truncate("Ferramentas", width)) + "\n")
	lines := toolTableLines(m.detail.Timeline, width)
	if len(lines) == 0 {
		b.WriteString(styleDim.Render("(nenhuma chamada de ferramenta)"))
		return b.String()
	}
	if rows > 0 && len(lines) > rows-1 {
		lines = lines[:max(1, rows-1)]
	}
	b.WriteString(strings.Join(lines, "\n"))
	return b.String()
}

// --- corpo: largura >= narrowWidth, linha do tempo e evento/erros lado a lado ----------

func (m model) renderDetailWideBody() string {
	contentW := m.width
	if contentW > maxContentWidth {
		contentW = maxContentWidth
	}
	leftW := clamp(contentW*60/100, 30, contentW-30)
	rightW := contentW - leftW

	rows := m.detailRows()
	// 2 caixas empilhadas à direita: cada `boxHeight` soma +3 linhas (bordas + ajuste de
	// `Height`) às suas `rows`; para a soma das duas igualar a caixa única da esquerda
	// (m.box, que soma rows+3), a soma das `rows` das duas precisa ser rows-3.
	parts := splitRows(rows-3, 2)
	eventRows, errRows := parts[0], parts[1]

	left := m.boxHeight(m.renderDetailTimelinePanel(leftW-2, rows), leftW, !m.detailFocusErrors, rows)
	eventBox := m.boxHeight(m.renderDetailEventPanel(rightW-2, eventRows), rightW, false, eventRows)
	errBox := m.boxHeight(m.sideLowerPanel(rightW-2, errRows), rightW, m.detailFocusErrors, errRows)
	right := lipgloss.JoinVertical(lipgloss.Left, eventBox, errBox)

	body := lipgloss.JoinHorizontal(lipgloss.Top, left, right)
	if m.width > contentW {
		body = lipgloss.PlaceHorizontal(m.width, lipgloss.Center, body)
	}
	return body
}

// --- corpo: largura < narrowWidth, linha do tempo, evento e erros empilhados -----------

func (m model) renderDetailNarrowBody() string {
	rows := m.detailRows()
	// 3 caixas empilhadas: soma das `rows` precisa ser rows-6 (mesma conta de
	// renderDetailWideBody, com 3 caixas em vez de 2: rows - 3*(3-1)).
	parts := splitRows(rows-6, 3)
	timelineRows, eventRows, errRows := parts[0], parts[1], parts[2]

	timeline := m.boxHeight(m.renderDetailTimelinePanel(m.width-2, timelineRows), m.width, !m.detailFocusErrors, timelineRows)
	event := m.boxHeight(m.renderDetailEventPanel(m.width-2, eventRows), m.width, false, eventRows)
	errs := m.boxHeight(m.sideLowerPanel(m.width-2, errRows), m.width, m.detailFocusErrors, errRows)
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
	if rows > 0 {
		used := strings.Count(b.String(), "\n")
		extraMax := (rows - used) * 2 / 3
		for _, l := range m.tabExtraLines(width, max(1, extraMax)) {
			b.WriteString(l + "\n")
		}
	} else {
		for _, l := range m.tabExtraLines(width, 0) {
			b.WriteString(l + "\n")
		}
	}
	list := m.currentDetailRows()
	if len(list) == 0 {
		b.WriteString(styleDim.Render("(nenhum evento nesta aba/filtro)"))
		return strings.TrimRight(b.String(), "\n")
	}
	idx := m.detailSelectedIndex(list)
	used := strings.Count(b.String(), "\n")
	visible := rows - used
	if visible < 1 {
		visible = 1
	}
	start, end := 0, len(list)
	if len(list) > visible {
		start = idx - visible/2
		if start < 0 {
			start = 0
		}
		if start+visible > len(list) {
			start = len(list) - visible
		}
		end = start + visible
	}
	var grouping timelineGrouping
	collapsed := m.collapsedGroups()
	for i := start; i < end; i++ {
		r := list[i]
		if r.Sep {
			if grouping.Groups == nil {
				grouping = m.detailGrouping()
			}
			g := grouping.Groups[r.Group]
			line := separatorText(g, grouping.Total, r.Count, collapsed[r.Group], width)
			switch {
			case i == idx:
				line = styleSelected.Render(padRight(line, width))
			case g.Status == "failed":
				line = styleFailed.Render(line)
			default:
				line = styleDim.Render(line)
			}
			b.WriteString(line + "\n")
			continue
		}
		e := r.Event
		line := formatDetailEventLine(e, width)
		if m.detailTab == detailTabIndex("llm") {
			// Aba "llm": coluna de uso do contexto; colorida só fora da seleção e de erro.
			line = formatLLMEventLine(e, width, i != idx && !isErrorEvent(e))
		}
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
	if e.Slow {
		prefix += " ⏱" // llm_call acima do p95 do run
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
	if ok && e.Kind == "tool_call" && detailTabs[m.detailTab] == "tools" {
		return m.renderToolCardPanel(e, width, rows)
	}
	if r, isRow := m.currentDetailRow(); !ok && isRow && r.Sep {
		g := m.detailGrouping()
		b.WriteString(truncate(groupLabel(g.Groups[r.Group], g.Total), width) + "\n")
		b.WriteString(styleDim.Render(truncate(plural(r.Count, "evento recolhido", "eventos recolhidos")+" · z ou Enter expande", width)))
		return strings.TrimRight(b.String(), "\n")
	}
	if !ok {
		b.WriteString(styleDim.Render("(nenhum evento selecionado)"))
		return strings.TrimRight(b.String(), "\n")
	}
	b.WriteString(truncate(fmt.Sprintf("seq %d · %s", e.Seq, eventLocalTime(e.Ts)), width) + "\n")
	agent := e.Agent
	if agent == "" {
		agent = "—"
	}
	used := 5
	if rows > 0 && rows < 6 { // painel baixo: tipo e agente na mesma linha
		b.WriteString(truncate("tipo: "+e.Kind+" · agente: "+agent, width) + "\n")
		used = 4
	} else {
		b.WriteString(truncate("tipo: "+e.Kind, width) + "\n")
		b.WriteString(truncate("agente: "+agent, width) + "\n")
	}
	b.WriteString("detalhe:\n")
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
	title := "Erros agrupados"
	if m.detailFocusErrors {
		title = "▶ " + title
	}
	b.WriteString(styleTitle.Render(truncate(title, width)) + "\n")
	if m.detail == nil {
		return strings.TrimRight(b.String(), "\n")
	}
	groups := m.detailErrorGroups()
	if len(groups) == 0 {
		b.WriteString(styleDim.Render("(nenhum erro ou bloqueio)"))
		return strings.TrimRight(b.String(), "\n")
	}
	// Dois linhas por grupo (rótulo; depois 1ª e última ocorrência), para caber em painéis
	// estreitos sem cortar os horários.
	sel := m.errSelIndex(len(groups))
	if m.detailErrExpanded && sel >= 0 {
		return m.renderOccurrences(groups[sel], width, rows, title)
	}
	start, end := errWindow(len(groups), sel, rows)
	for i := start; i < end; i++ {
		g := groups[i]
		label := truncate(g.String(), width)
		if m.detailFocusErrors && i == sel {
			label = styleSelected.Render(padRight(label, width))
		} else {
			label = styleFailed.Render(label)
		}
		b.WriteString(label + "\n")
		b.WriteString(truncate(fmt.Sprintf("  1ª %s · última %s", eventLocalTime(g.First), eventLocalTime(g.Last)), width) + "\n")
	}
	return strings.TrimRight(b.String(), "\n")
}

// renderOccurrences: o grupo aberto, uma linha por ocorrência (seq, hora e mensagem), com a
// selecionada em destaque e a nota "+N" quando o grupo passou do limite guardado.
func (m model) renderOccurrences(g errorGroup, width, rows int, title string) string {
	var b strings.Builder
	b.WriteString(styleTitle.Render(truncate(title+" · "+g.String(), width)) + "\n")
	sel := m.occSelIndex(g)
	room := rows - 1
	if g.Extra > 0 {
		room--
	}
	room = max(room, 1)
	start := 0
	if sel >= room {
		start = sel - room + 1
	}
	end := min(len(g.Occurrences), start+room)
	for i := start; i < end; i++ {
		o := g.Occurrences[i]
		line := truncate(fmt.Sprintf("#%d %s %s", o.Seq, eventLocalTime(o.Ts), strings.Join(strings.Fields(o.Message), " ")), width)
		if i == sel {
			line = styleSelected.Render(padRight(line, width))
		} else {
			line = styleFailed.Render(line)
		}
		b.WriteString(line + "\n")
	}
	if g.Extra > 0 {
		b.WriteString(styleDim.Render(truncate(fmt.Sprintf("+%d ocorrências omitidas (limite de %d)", g.Extra, maxGroupOccurrences), width)))
	}
	return strings.TrimRight(b.String(), "\n")
}
