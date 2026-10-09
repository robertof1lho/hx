// Tela evals: baselines de avaliação (GET /api/evals), resumo do selecionado, tabela por caso e
// comparação A × B (GET /api/evals/compare). O desenho está em evals_view.go.
//
// Teclas: j/k ou ↑/↓ trocam o baseline selecionado (e buscam o detalhe dele); `c` marca o
// selecionado como A; com A marcado e outro baseline selecionado, `c` abre a comparação A × B
// (B = selecionado) e, enquanto a comparação está aberta, mover a seleção refaz a comparação
// automaticamente para o novo B. `c` sobre o próprio A desmarca. Esc fecha a comparação (volta
// ao resumo); outro Esc volta ao painel. `r` recarrega a lista. `q` sai.
package main

import (
	tea "github.com/charmbracelet/bubbletea"
)

type evalsState struct {
	items  []EvalListItem
	loaded bool
	err    error
	idx    int

	details   map[string]EvalDetail
	detailErr map[string]error

	// markA: id do baseline marcado como A ("" = nenhum).
	markA string
	// showCmp: a caixa "A × B" está aberta (no lugar da tabela por caso).
	showCmp bool
	cmp     *EvalCompare
	cmpFor  string // "a|b" da comparação em cmp
	cmpErr  error
}

func newEvalsState() evalsState {
	return evalsState{details: map[string]EvalDetail{}, detailErr: map[string]error{}}
}

// --- mensagens e comandos ---------------------------------------------------------------

type evalsMsg struct {
	items []EvalListItem
	err   error
}

type evalDetailMsg struct {
	id     string
	detail EvalDetail
	err    error
}

type evalCompareMsg struct {
	a, b string
	cmp  EvalCompare
	err  error
}

func fetchEvalsCmd(c *Client) tea.Cmd {
	return func() tea.Msg {
		items, err := c.Evals()
		return evalsMsg{items: items, err: err}
	}
}

func fetchEvalCmd(c *Client, id string) tea.Cmd {
	return func() tea.Msg {
		d, err := c.Eval(id)
		return evalDetailMsg{id: id, detail: d, err: err}
	}
}

func fetchEvalCompareCmd(c *Client, a, b string) tea.Cmd {
	return func() tea.Msg {
		cmp, err := c.EvalsCompare(a, b)
		return evalCompareMsg{a: a, b: b, cmp: cmp, err: err}
	}
}

// --- seleção ----------------------------------------------------------------------------

func (m model) evalSelected() (EvalListItem, bool) {
	e := m.evals
	if e.idx < 0 || e.idx >= len(e.items) {
		return EvalListItem{}, false
	}
	return e.items[e.idx], true
}

func (m model) openEvals() (tea.Model, tea.Cmd) {
	m.screen = screenEvals
	m.showHelp = false
	m.evals.showCmp = false
	m.evals.err = nil
	return m, fetchEvalsCmd(m.client)
}

// --- Update -----------------------------------------------------------------------------

func (m model) onEvals(msg evalsMsg) (tea.Model, tea.Cmd) {
	if msg.err != nil {
		m.evals.err = msg.err
		return m, nil
	}
	prev := ""
	if it, ok := m.evalSelected(); ok {
		prev = it.ID
	}
	m.evals.err = nil
	m.evals.loaded = true
	m.evals.items = msg.items
	m.evals.idx = 0
	for i, it := range msg.items {
		if it.ID == prev {
			m.evals.idx = i
		}
	}
	if it, ok := m.evalSelected(); ok {
		return m, fetchEvalCmd(m.client, it.ID)
	}
	return m, nil
}

func (m model) onEvalDetail(msg evalDetailMsg) (tea.Model, tea.Cmd) {
	if msg.err != nil {
		m.evals.detailErr[msg.id] = msg.err
		return m, nil
	}
	delete(m.evals.detailErr, msg.id)
	m.evals.details[msg.id] = msg.detail
	return m, nil
}

func (m model) onEvalCompare(msg evalCompareMsg) (tea.Model, tea.Cmd) {
	sel, ok := m.evalSelected()
	// resposta desatualizada (A ou B mudou antes dela chegar): descarta
	if !m.evals.showCmp || !ok || msg.a != m.evals.markA || msg.b != sel.ID {
		return m, nil
	}
	m.evals.cmpFor = msg.a + "|" + msg.b
	if msg.err != nil {
		m.evals.cmpErr = msg.err
		m.evals.cmp = nil
		return m, nil
	}
	m.evals.cmpErr = nil
	c := msg.cmp
	m.evals.cmp = &c
	return m, nil
}

// compareCmd pede a comparação A=markA × B=selecionado; limpa o resultado anterior.
func (m *model) startCompare(selID string) tea.Cmd {
	m.evals.showCmp = true
	m.evals.cmp = nil
	m.evals.cmpErr = nil
	m.evals.cmpFor = ""
	return fetchEvalCompareCmd(m.client, m.evals.markA, selID)
}

func (m model) onEvalsKey(key string) (tea.Model, tea.Cmd) {
	e := &m.evals
	switch key {
	case "q", "ctrl+c":
		return m, tea.Quit
	case "esc":
		if e.showCmp {
			e.showCmp = false
			return m, nil
		}
		m.screen = screenPainel
		return m, nil
	case "r":
		return m, fetchEvalsCmd(m.client)
	case "j", "down", "k", "up", "g", "G":
		n := len(e.items)
		switch key {
		case "j", "down":
			e.idx = clampIdx(e.idx+1, n)
		case "k", "up":
			e.idx = clampIdx(e.idx-1, n)
		case "g":
			e.idx = 0
		case "G":
			e.idx = clampIdx(n-1, n)
		}
		sel, ok := m.evalSelected()
		if !ok {
			return m, nil
		}
		cmds := []tea.Cmd{fetchEvalCmd(m.client, sel.ID)}
		if e.showCmp {
			if sel.ID == e.markA {
				e.showCmp = false
			} else {
				cmds = append(cmds, m.startCompare(sel.ID))
			}
		}
		return m, tea.Batch(cmds...)
	case "c":
		sel, ok := m.evalSelected()
		if !ok {
			return m, nil
		}
		switch {
		case e.markA == "":
			e.markA = sel.ID
		case e.markA == sel.ID:
			e.markA = ""
			e.showCmp = false
			e.cmp = nil
		default:
			return m, m.startCompare(sel.ID)
		}
		return m, nil
	}
	return m, nil
}
