// Estado e teclas da tela de detalhe do run (F3d-2/F3d-2b): seleção na linha do tempo por
// `seq` (sobrevive à troca de aba, ao filtro e à recarga automática), navegação e salto entre
// erros. A lógica pura (símbolos, abas, filtro, agrupamento) está em tui/detail_logic.go; aqui
// só o que depende do estado do model e das teclas (Bubble Tea).
package main

import (
	tea "github.com/charmbracelet/bubbletea"
)

// effectiveDetailFilter: o rascunho em edição (modo `/`) ou o filtro já confirmado.
func (m model) effectiveDetailFilter() string {
	if m.detailFiltering {
		return m.detailFilterDraft
	}
	return m.detailFilter
}

// currentDetailEvents: eventos da linha do tempo do detalhe, já filtrados pela aba e pelo
// texto ativos.
func (m model) currentDetailEvents() []TimelineEvent {
	if m.detail == nil {
		return nil
	}
	return filterEvents(m.detail.Timeline, m.detailTab, m.effectiveDetailFilter())
}

// isTimelineTab: a aba mostra a lista da linha do tempo (as de corpo próprio — etapas, agentes,
// conversa, acessos, critérios — não).
func isTimelineTab(tab int) bool {
	switch tab {
	case stepsTab, lanesTab, conversaTab, acessosTab, criteriaTab:
		return false
	}
	return true
}

// detailGrouping: os grupos (fases, ou turnos/delegações) da linha do tempo inteira do run.
func (m model) detailGrouping() timelineGrouping {
	if m.detail == nil {
		return timelineGrouping{}
	}
	running := m.detail.Summary.Outcome == "running"
	return groupTimeline(m.detail.Timeline, m.detail.Steps, running, m.clock())
}

// collapsedGroups: os grupos recolhidos do run aberto (vazio se o estado é de outro run).
func (m model) collapsedGroups() map[int]bool {
	if m.detailCollapsedFor != m.currentRunID() {
		return nil
	}
	return m.detailCollapsed
}

// currentDetailRows: a lista da linha do tempo (separadores de fase + eventos) da aba e do
// filtro ativos, com os grupos recolhidos reduzidos ao separador.
func (m model) currentDetailRows() []timelineRow {
	if m.detail == nil {
		return nil
	}
	return buildTimelineRows(m.detail.Timeline, m.currentDetailEvents(), m.detailGrouping(), m.collapsedGroups())
}

// detailSelectedIndex: índice da linha selecionada em `rows` — o separador recolhido escolhido,
// o evento de `seq` (ou o separador do grupo recolhido que o esconde); cai na última linha
// selecionável quando nada disso está visível.
func (m model) detailSelectedIndex(rows []timelineRow) int {
	collapsed := m.collapsedGroups()
	if m.detailSelSep > 0 {
		for i, r := range rows {
			if r.Sep && r.Group == m.detailSelSep-1 && collapsed[r.Group] {
				return i
			}
		}
	}
	hidden := -1
	if m.detail != nil && len(collapsed) > 0 {
		hidden = m.detailGrouping().groupOfSeq(m.detail.Timeline, m.detailSelectedSeq)
	}
	for i, r := range rows {
		if !r.Sep && r.Event.Seq == m.detailSelectedSeq {
			return i
		}
		if r.Sep && hidden >= 0 && r.Group == hidden && collapsed[r.Group] {
			return i
		}
	}
	for i := len(rows) - 1; i >= 0; i-- {
		if rows[i].selectable(collapsed) {
			return i
		}
	}
	return -1
}

// currentDetailRow: a linha selecionada (separador ou evento).
func (m model) currentDetailRow() (timelineRow, bool) {
	rows := m.currentDetailRows()
	idx := m.detailSelectedIndex(rows)
	if idx < 0 {
		return timelineRow{}, false
	}
	return rows[idx], true
}

// currentDetailEvent: o evento selecionado; false num separador (não se copia nem abre payload).
func (m model) currentDetailEvent() (TimelineEvent, bool) {
	r, ok := m.currentDetailRow()
	if !ok || r.Sep {
		return TimelineEvent{}, false
	}
	return r.Event, true
}

// selectRow guarda a seleção da linha `r`: o grupo, num separador; o seq, num evento.
func (m model) selectRow(r timelineRow) model {
	if r.Sep {
		m.detailSelSep = r.Group + 1
		return m
	}
	m.detailSelSep = 0
	m.detailSelectedSeq = r.Event.Seq
	return m
}

// selectSeq seleciona o evento `seq`, expandindo o grupo recolhido que o esconde (saltos de
// erro, Enter na aba etapas, payload).
func (m model) selectSeq(seq int) model {
	m.detailSelSep = 0
	m.detailSelectedSeq = seq
	if m.detail == nil {
		return m
	}
	if g := m.detailGrouping().groupOfSeq(m.detail.Timeline, seq); g >= 0 && m.collapsedGroups()[g] {
		m = m.setCollapsed(g, false)
	}
	return m
}

// setCollapsed recolhe/expande o grupo `g` (cópia do mapa: o model é um valor).
func (m model) setCollapsed(g int, on bool) model {
	next := map[int]bool{}
	for k, v := range m.collapsedGroups() {
		if v {
			next[k] = true
		}
	}
	if on {
		next[g] = true
	} else {
		delete(next, g)
	}
	m.detailCollapsed = next
	m.detailCollapsedFor = m.currentRunID()
	return m
}

// selectableRows: índices das linhas que a seleção pode ocupar.
func (m model) selectableRows(rows []timelineRow) []int {
	collapsed := m.collapsedGroups()
	out := make([]int, 0, len(rows))
	for i, r := range rows {
		if r.selectable(collapsed) {
			out = append(out, i)
		}
	}
	return out
}

func (m model) moveDetailSelection(delta int) model {
	rows := m.currentDetailRows()
	sel := m.selectableRows(rows)
	if len(sel) == 0 {
		return m
	}
	cur := m.detailSelectedIndex(rows)
	pos := len(sel) - 1
	for k, i := range sel {
		if i == cur {
			pos = k
			break
		}
	}
	return m.selectRow(rows[sel[clampIdx(pos+delta, len(sel))]])
}

func (m model) moveDetailSelectionTo(idx int) model {
	rows := m.currentDetailRows()
	sel := m.selectableRows(rows)
	if len(sel) == 0 {
		return m
	}
	if idx < 0 {
		idx = len(sel) - 1
	}
	return m.selectRow(rows[sel[clampIdx(idx, len(sel))]])
}

// jumpPhase: `}` (dir>0) / `{` (dir<0) vão ao grupo seguinte/anterior ao da seleção; a seleção
// cai no 1º evento dele (ou no separador, se recolhido).
func (m model) jumpPhase(dir int) model {
	rows := m.currentDetailRows()
	cur := m.detailSelectedIndex(rows)
	if cur < 0 {
		return m
	}
	// o separador do grupo atual
	head := cur
	for head >= 0 && !rows[head].Sep {
		head--
	}
	target := -1
	if dir > 0 {
		for i := cur + 1; i < len(rows); i++ {
			if rows[i].Sep {
				target = i
				break
			}
		}
	} else {
		from := head - 1
		if head < 0 {
			from = cur - 1
		}
		for i := from; i >= 0; i-- {
			if rows[i].Sep {
				target = i
				break
			}
		}
	}
	if target < 0 {
		return m
	}
	if m.collapsedGroups()[rows[target].Group] || target+1 >= len(rows) || rows[target+1].Sep {
		return m.selectRow(rows[target])
	}
	return m.selectRow(rows[target+1])
}

// toggleSelectedPhase: `z` (e Enter num separador) — recolhe o grupo da seleção (a seleção vai
// para o separador) ou expande o recolhido (a seleção vai para o 1º evento dele).
func (m model) toggleSelectedPhase() model {
	r, ok := m.currentDetailRow()
	if !ok || r.Group < 0 {
		return m
	}
	if m.collapsedGroups()[r.Group] {
		m = m.setCollapsed(r.Group, false)
		m.detailSelSep = 0
		for _, row := range m.currentDetailRows() {
			if !row.Sep && row.Group == r.Group {
				m.detailSelectedSeq = row.Event.Seq
				break
			}
		}
		return m
	}
	m = m.setCollapsed(r.Group, true)
	m.detailSelSep = r.Group + 1
	return m
}

// detailHalfPage: tamanho do salto de ctrl+d/ctrl+u — meia página do painel da linha do tempo.
func (m model) detailHalfPage() int {
	rows := m.panelRows()
	if rows <= 0 {
		rows = 10
	}
	half := rows / 2
	if half < 1 {
		half = 1
	}
	return half
}

// jumpToError: seq 5 do contrato — n/N pulam para o próximo/anterior erro ou bloqueio em
// qualquer aba. Busca sempre na linha do tempo inteira (não só na aba/filtro atuais) e, ao
// achar, troca para a aba "tudo" e limpa o filtro, para que o evento encontrado fique visível.
func (m model) jumpToError(dir int) model {
	if m.detail == nil {
		return m
	}
	events := m.detail.Timeline
	from := -1
	if dir < 0 {
		from = len(events)
	}
	if idx := indexOfSeq(events, m.detailSelectedSeq); idx >= 0 {
		from = idx
	}
	next := nextErrorIndex(events, from, dir)
	if next < 0 {
		return m
	}
	m.detailTab = 0
	m.detailFilter = ""
	m.detailFiltering = false
	m.detailFilterDraft = ""
	return m.selectSeq(events[next].Seq)
}

// leaveDetail fecha o detalhe: volta ao painel se foi aberto dele, senão à tela de runs.
func (m model) leaveDetail() model {
	if m.detailFromLive {
		m.detailFromLive = false
		m.screen = screenAoVivo
		return m
	}
	if m.detailFromGastos {
		m.detailFromGastos = false
		m.screen = screenGastos
		return m
	}
	if m.detailFromPainel {
		m.detailFromPainel = false
		m.screen = screenPainel
		return m
	}
	m.screen = screenMain
	return m
}

// onDetailKey: teclas da tela de detalhe (contrato F3d-2, itens 4, 5 e 8).
func (m model) onDetailKey(key string) (tea.Model, tea.Cmd) {
	if m.payload.open {
		return m.onPayloadKey(key)
	}
	if m.detailFiltering {
		return m.onDetailFilterKey(key)
	}
	if m.detailTab == stepsTab && !m.detailFocusErrors {
		if mm, ok := m.onStepsKey(key); ok {
			return mm, nil
		}
	}
	if m.detailTab == conversaTab {
		if mm, ok := m.onConversaKey(key); ok {
			return mm, nil
		}
	}
	if m.detailTab == criteriaTab && !m.detailFocusErrors {
		if mm, ok := m.onCriteriaKey(key); ok {
			return mm, nil
		}
	}
	if m.detailTab == acessosTab && !m.detailFocusErrors {
		if mm, ok := m.onAcessosKey(key); ok {
			return mm, nil
		}
	}
	switch key {
	case "enter", "i":
		if key == "enter" && m.detailFocusErrors {
			if groups := m.detailErrorGroups(); m.errSelIndex(len(groups)) >= 0 {
				m.detailErrExpanded = true
				m.detailOccIdx = 0
			}
			return m, nil
		}
		if r, ok := m.currentDetailRow(); ok && r.Sep && key == "enter" {
			return m.toggleSelectedPhase(), nil
		}
		return m.openPayload()
	case "q":
		return m, tea.Quit
	case "?":
		m.showHelp = true
		return m, nil
	case " ":
		m.paused = !m.paused
		return m, nil
	case "p", "d":
		mm, cmd, _ := m.onRunActionKey(key)
		return mm, cmd
	case "esc":
		if m.detailErrExpanded {
			m.detailErrExpanded = false
			return m, nil
		}
		if m.detailFilter != "" { // Esc com filtro ativo cancela o filtro; sem filtro, volta
			m.detailFilter = ""
			return m, nil
		}
		return m.leaveDetail(), nil
	case "backspace":
		return m.leaveDetail(), nil
	case "[":
		m.detailTab = (m.detailTab - 1 + len(detailTabs)) % len(detailTabs)
		return m, nil
	case "]":
		m.detailTab = (m.detailTab + 1) % len(detailTabs)
		return m, nil
	case "1", "2", "3", "4", "5", "6", "7", "8", "9":
		n := int(key[0] - '1')
		if n < len(detailTabs) {
			m.detailTab = n
		}
		return m, nil
	case "0":
		m.detailTab = criteriaTab
		return m, nil
	case "a":
		m.detailTab = acessosTab
	case "c":
		m.detailTab = conversaTab
		return m, nil
	case "tab", "shift+tab":
		m.detailFocusErrors = !m.detailFocusErrors
		m.detailErrExpanded = false
		return m, nil
	case "y":
		return m, m.copyDetailSelection()
	case "Y":
		return m, m.copyDetailAllErrors()
	case "j", "down":
		if m.detailFocusErrors && m.detailErrExpanded {
			return m.moveOccSelection(1), nil
		}
		if m.detailFocusErrors {
			return m.moveErrSelection(1), nil
		}
		return m.moveDetailSelection(1), nil
	case "k", "up":
		if m.detailFocusErrors && m.detailErrExpanded {
			return m.moveOccSelection(-1), nil
		}
		if m.detailFocusErrors {
			return m.moveErrSelection(-1), nil
		}
		return m.moveDetailSelection(-1), nil
	case "g":
		if m.detailFocusErrors {
			m.detailErrIdx = 0
			m.detailErrExpanded = false
			return m, nil
		}
		return m.moveDetailSelectionTo(0), nil
	case "G":
		if m.detailFocusErrors {
			m.detailErrIdx = max(0, len(m.detailErrorGroups())-1)
			m.detailErrExpanded = false
			return m, nil
		}
		return m.moveDetailSelectionTo(-1), nil
	case "ctrl+d":
		return m.moveDetailSelection(m.detailHalfPage()), nil
	case "ctrl+u":
		return m.moveDetailSelection(-m.detailHalfPage()), nil
	case "{", "}", "z":
		if !isTimelineTab(m.detailTab) || m.detailFocusErrors {
			return m, nil
		}
		switch key {
		case "{":
			return m.jumpPhase(-1), nil
		case "}":
			return m.jumpPhase(1), nil
		}
		return m.toggleSelectedPhase(), nil
	case "n":
		return m.jumpToError(1), nil
	case "N":
		return m.jumpToError(-1), nil
	case "/":
		m.detailFiltering = true
		m.detailFilterDraft = m.detailFilter
		return m, nil
	}
	return m, nil
}

func (m model) onDetailFilterKey(key string) (tea.Model, tea.Cmd) {
	switch key {
	case "esc":
		m.detailFiltering = false
		m.detailFilterDraft = ""
		return m, nil
	case "enter":
		m.detailFilter = m.detailFilterDraft
		m.detailFiltering = false
		m.detailFilterDraft = ""
		return m, nil
	case "backspace":
		if len(m.detailFilterDraft) > 0 {
			r := []rune(m.detailFilterDraft)
			m.detailFilterDraft = string(r[:len(r)-1])
		}
		return m, nil
	default:
		if len([]rune(key)) == 1 {
			m.detailFilterDraft += key
		}
		return m, nil
	}
}
