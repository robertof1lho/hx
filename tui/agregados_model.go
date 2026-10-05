// Estado, mensagens e teclas das telas de gastos (`g`) e alertas (`a`) da F6. As duas abrem do
// painel e Esc volta a ele. O desenho está em agregados_view.go.
package main

import (
	tea "github.com/charmbracelet/bubbletea"
)

// gastosDias: janela, em dias, pedida a /api/aggregates.
const gastosDias = 7

type aggregatesMsg struct {
	agg Aggregates
	err error
}

type alertsMsg struct {
	alerts []Alert
	err    error
}

// gastosState: o último /api/aggregates recebido.
type gastosState struct {
	agg    *Aggregates
	err    error
	loaded bool
}

func fetchAggregatesCmd(c *Client) tea.Cmd {
	return func() tea.Msg {
		a, err := c.Aggregates(gastosDias)
		return aggregatesMsg{agg: a, err: err}
	}
}

func fetchAlertsCmd(c *Client) tea.Cmd {
	return func() tea.Msg {
		a, err := c.Alerts()
		return alertsMsg{alerts: a, err: err}
	}
}

func (m model) onAggregates(msg aggregatesMsg) (tea.Model, tea.Cmd) {
	m.gastos.err = msg.err
	if msg.err != nil {
		return m, nil
	}
	a := msg.agg
	m.gastos.agg = &a
	m.gastos.loaded = true
	return m, nil
}

func (m model) onAlerts(msg alertsMsg) (tea.Model, tea.Cmd) {
	m.painel.alertsErr = msg.err
	if msg.err != nil {
		return m, nil
	}
	m.painel.alerts = msg.alerts
	m.painel.alertsLoaded = true
	return m, nil
}

// alertCount: número de alertas do último /api/alerts (0 enquanto não carregou).
func (m model) alertCount() int { return len(m.painel.alerts) }

func (m model) openGastos() (tea.Model, tea.Cmd) {
	m.screen = screenGastos
	m.showHelp = false
	return m, fetchAggregatesCmd(m.client)
}

func (m model) openAlertas() (tea.Model, tea.Cmd) {
	m.screen = screenAlertas
	m.showHelp = false
	return m, fetchAlertsCmd(m.client)
}

// onAgregadosKey: Esc/Backspace voltam ao painel, `r` recarrega, `g`/`a` alternam entre as duas
// telas, `q` sai.
func (m model) onAgregadosKey(key string) (tea.Model, tea.Cmd) {
	switch key {
	case "q", "ctrl+c":
		return m, tea.Quit
	case "esc", "backspace":
		m.screen = screenPainel
	case "r":
		if m.screen == screenGastos {
			return m, fetchAggregatesCmd(m.client)
		}
		return m, fetchAlertsCmd(m.client)
	case "g":
		if m.screen != screenGastos {
			return m.openGastos()
		}
	case "a":
		if m.screen != screenAlertas {
			return m.openAlertas()
		}
	}
	return m, nil
}
