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

// detailSelectedIndex: índice do evento selecionado (por `seq`) em `events`; cai no último
// evento visível quando o `seq` guardado não está (ou ainda não foi escolhido nenhum).
func (m model) detailSelectedIndex(events []TimelineEvent) int {
	if len(events) == 0 {
		return -1
	}
	if idx := indexOfSeq(events, m.detailSelectedSeq); idx >= 0 {
		return idx
	}
	return len(events) - 1
}

func (m model) currentDetailEvent() (TimelineEvent, bool) {
	events := m.currentDetailEvents()
	idx := m.detailSelectedIndex(events)
	if idx < 0 {
		return TimelineEvent{}, false
	}
	return events[idx], true
}

func (m model) setDetailSelectedIndex(events []TimelineEvent, idx int) model {
	if idx < 0 || idx >= len(events) {
		return m
	}
	m.detailSelectedSeq = events[idx].Seq
	return m
}

func (m model) moveDetailSelection(delta int) model {
	events := m.currentDetailEvents()
	if len(events) == 0 {
		return m
	}
	idx := clampIdx(m.detailSelectedIndex(events)+delta, len(events))
	return m.setDetailSelectedIndex(events, idx)
}

func (m model) moveDetailSelectionTo(idx int) model {
	events := m.currentDetailEvents()
	if len(events) == 0 {
		return m
	}
	if idx < 0 {
		idx = len(events) - 1
	}
	idx = clampIdx(idx, len(events))
	return m.setDetailSelectedIndex(events, idx)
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
	m.detailSelectedSeq = events[next].Seq
	return m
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
