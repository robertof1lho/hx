// Estado do card de ferramenta no painel lateral do detalhe (aba "tools"): ao selecionar um
// tool_call, busca o payload dele (argumentos completos da llm_call que o pediu e resultado
// inteiro) pelo mesmo endpoint da tela de payload; a renderização está em tui/tool_card.go.
package main

import (
	"strconv"
	"strings"

	tea "github.com/charmbracelet/bubbletea"
)

// toolCardState: o payload do tool_call do card; o valor zero = nada buscado.
type toolCardState struct {
	runID   string
	seq     int
	loading bool
	data    *EventPayload
	err     error
}

// toolCardMsg: resposta de GET .../events/:seq para o card.
type toolCardMsg struct {
	runID   string
	seq     int
	payload EventPayload
	err     error
}

func toolCardCmd(c *Client, project, runID string, seq int) tea.Cmd {
	return func() tea.Msg {
		p, err := c.EventPayload(project, runID, seq, false)
		return toolCardMsg{runID: runID, seq: seq, payload: p, err: err}
	}
}

// cardToolEvent: o tool_call selecionado na aba "tools" do detalhe visível (sem a tela de
// payload aberta por cima).
func (m model) cardToolEvent() (TimelineEvent, bool) {
	if m.screen != screenDetail || m.payload.open || m.detail == nil || m.detailFor != m.currentRunID() {
		return TimelineEvent{}, false
	}
	if detailTabs[m.detailTab] != "tools" {
		return TimelineEvent{}, false
	}
	e, ok := m.currentDetailEvent()
	if !ok || e.Kind != "tool_call" {
		return TimelineEvent{}, false
	}
	return e, true
}

// ensureToolCard dispara a busca do payload do tool_call selecionado quando ele ainda não foi
// buscado; no tick, refaz a de um resultado `pending` (o texto completo chega com a próxima
// llm_call do agente) ou a que falhou.
func (m model) ensureToolCard(tick bool) (model, tea.Cmd) {
	e, ok := m.cardToolEvent()
	if !ok || m.client == nil {
		return m, nil
	}
	run := m.currentRunID()
	c := m.toolCard
	if c.runID == run && c.seq == e.Seq {
		if c.loading {
			return m, nil
		}
		retry := c.err != nil || (c.data != nil && c.data.Pending)
		if !tick || !retry {
			return m, nil
		}
	} else {
		m.toolCard = toolCardState{runID: run, seq: e.Seq}
	}
	p, okP := m.currentProject()
	if !okP {
		return m, nil
	}
	m.toolCard.loading = true
	return m, toolCardCmd(m.client, p.Name, run, e.Seq)
}

func (m model) onToolCard(msg toolCardMsg) (tea.Model, tea.Cmd) {
	if msg.runID != m.toolCard.runID || msg.seq != m.toolCard.seq {
		return m, nil // a seleção mudou antes da resposta: descarta
	}
	m.toolCard.loading = false
	m.toolCard.err = msg.err
	if msg.err == nil {
		d := msg.payload
		m.toolCard.data = &d
	}
	return m, nil
}

// toolCardFor monta o card de `e` com o payload `d` (nil = ainda sem payload: o resultado é o
// começo que a linha do tempo traz).
func (m model) toolCardFor(e TimelineEvent, d *EventPayload, loading bool, err error) toolCard {
	c := toolCard{Tool: evTool(e), Agent: e.Agent, Loading: loading && d == nil}
	if m.detail != nil {
		c.DurationMs = toolCallDurationMs(m.detail.Timeline, e)
	}
	if d == nil {
		if err != nil {
			c.Err = err
		}
		c.Result = timelineResultStart(e)
		return c
	}
	if d.Tool != "" {
		c.Tool = d.Tool
	}
	c.Args, c.ArgsTruncated = d.Args, d.ArgsTruncated
	c.Result, c.Pending, c.ResultTruncated = d.Result, d.Pending, d.Truncated
	return c
}

// timelineResultStart: o começo do resultado no `detail` do tool_call ("<ferramenta>: <início>").
func timelineResultStart(e TimelineEvent) string {
	t := evTool(e)
	switch {
	case t != "" && strings.HasPrefix(e.Detail, t+": "):
		return strings.TrimPrefix(e.Detail, t+": ")
	case e.Detail == t:
		return ""
	}
	return e.Detail
}

// renderToolCardPanel: o card do tool_call selecionado no lugar do painel "Evento", cortado
// em `rows` linhas; o card inteiro rola na tela de payload (Enter/i).
func (m model) renderToolCardPanel(e TimelineEvent, width, rows int) string {
	var d *EventPayload
	loading, err := true, error(nil)
	if c := m.toolCard; c.runID == m.currentRunID() && c.seq == e.Seq {
		d, loading, err = c.data, c.loading, c.err
	}
	if d != nil && d.Payload != nil && !*d.Payload {
		d = nil
		loading = false
	}
	lines := toolCardLines(m.toolCardFor(e, d, loading, err), width, false)
	title := styleTitle.Render(truncate("Ferramenta", width))
	room := rows - 1
	if rows > 0 && len(lines) > room {
		keep := max(1, room-1)
		hidden := len(lines) - keep
		lines = append(lines[:keep], styleDim.Render(truncate(
			"… +"+strconv.Itoa(hidden)+" linhas · Enter abre o card inteiro", width)))
	}
	return title + "\n" + strings.Join(lines, "\n")
}
