// Estado, mensagens e teclas das telas de gastos (`g`) e alertas (`a`) da F6. As duas abrem do
// painel e Esc volta a ele. O desenho está em agregados_view.go.
package main

import (
	"strings"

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

func (m model) openAlertas() (tea.Model, tea.Cmd) {
	m.screen = screenAlertas
	m.showHelp = false
	return m, fetchAlertsCmd(m.client)
}

// onAgregadosKey: teclas da tela de alertas — Esc/Backspace voltam ao painel, `r` recarrega, `g`
// abre a tela de gastos (gastos_model.go), `q` sai.
func (m model) onAgregadosKey(key string) (tea.Model, tea.Cmd) {
	switch key {
	case "q", "ctrl+c":
		return m, tea.Quit
	case "?":
		if m.screen == screenAlertas {
			m.showHelp = !m.showHelp
		}
	case "esc", "backspace":
		if m.showHelp {
			m.showHelp = false
			return m, nil
		}
		m.screen = screenPainel
	case "j", "down":
		if m.screen == screenAlertas && len(m.painel.alerts) > 0 {
			m.alertIdx = clampIdx(m.alertIdx+1, len(m.painel.alerts))
		}
	case "k", "up":
		if m.screen == screenAlertas && len(m.painel.alerts) > 0 {
			m.alertIdx = clampIdx(m.alertIdx-1, len(m.painel.alerts))
		}
	case "y":
		if m.screen == screenAlertas && len(m.painel.alerts) > 0 {
			return m, m.clipCopyCmd(alertCopyText(m.painel.alerts[clampIdx(m.alertIdx, len(m.painel.alerts))]))
		}
	case "Y":
		if m.screen == screenAlertas && len(m.painel.alerts) > 0 {
			parts := make([]string, len(m.painel.alerts))
			for i, a := range m.painel.alerts {
				parts[i] = alertCopyText(a)
			}
			return m, m.clipCopyCmd(strings.Join(parts, "\n"))
		}
	case "r":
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

// alertCopyText: o alerta completo (tipo, nível, projeto, run, motivo, desde) em texto.
func alertCopyText(a Alert) string {
	var b strings.Builder
	b.WriteString("tipo: " + a.Tipo + "\n")
	b.WriteString("nível: " + a.Nivel + "\n")
	proj, run, ok := strings.Cut(a.Alvo, "/")
	if ok {
		b.WriteString("projeto: " + proj + "\n")
		b.WriteString("run: " + run + "\n")
	} else {
		b.WriteString("alvo: " + a.Alvo + "\n")
	}
	b.WriteString("mensagem: " + a.Motivo + "\n")
	iso := a.Desde
	b.WriteString("desde: " + formatLocal(&iso) + " (" + a.Desde + ")\n")
	return b.String()
}
