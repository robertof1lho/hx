// Estado, mensagens e teclas das telas de gastos (`g`) e alertas (`a`) da F6. As duas abrem do
// painel e Esc volta a ele. O desenho está em agregados_view.go.
package main

import (
	"strings"

	tea "github.com/charmbracelet/bubbletea"
)

// gastosDias: janela, em dias, pedida a /api/aggregates (o padrão do servidor também é 10).
const gastosDias = 10

// FerramentaAgg é um item de `ferramentas` (top 10 por chamadas).
type FerramentaAgg struct {
	Ferramenta string  `json:"ferramenta"`
	Chamadas   int     `json:"chamadas"`
	Erros      int     `json:"erros"`
	Bloqueados int     `json:"bloqueados"`
	TaxaErro   float64 `json:"taxaErro"`
	Parcela    float64 `json:"parcela"`
}

// SkillAgg é um item de `skills`: cargas explícitas (skill_open) e eager, e runs que a usaram.
type SkillAgg struct {
	Skill      string `json:"skill"`
	Explicitas int    `json:"explicitas"`
	Eager      int    `json:"eager"`
	Runs       int    `json:"runs"`
}

// TaxasErro: contagens e taxas (nil = denominador 0) de um dia ou da janela.
type TaxasErro struct {
	Dia                  string   `json:"dia,omitempty"`
	ChamadasFerramenta   int      `json:"chamadasFerramenta"`
	ErrosFerramenta      int      `json:"errosFerramenta"`
	BloqueadosFerramenta int      `json:"bloqueadosFerramenta"`
	TaxaErroFerramenta   *float64 `json:"taxaErroFerramenta"`
	TaxaBloqueio         *float64 `json:"taxaBloqueio"`
	ChamadasLlm          int      `json:"chamadasLlm"`
	ErrosLlm             int      `json:"errosLlm"`
	TaxaErroLlm          *float64 `json:"taxaErroLlm"`
	RunsEncerrados       int      `json:"runsEncerrados"`
	RunsFalhos           int      `json:"runsFalhos"`
	TaxaFalhaRuns        *float64 `json:"taxaFalhaRuns"`
}

// TaxasErroAgg é `taxasErro`: por dia e o total da janela.
type TaxasErroAgg struct {
	PorDia []TaxasErro `json:"porDia"`
	Total  TaxasErro   `json:"total"`
}

// Aprovacao: runs revisados e aprovados de primeira (sem CORRECT antes da 1ª REVIEW).
type Aprovacao struct {
	Dia        string   `json:"dia,omitempty"`
	Revisados  int      `json:"revisados"`
	DePrimeira int      `json:"dePrimeira"`
	Taxa       *float64 `json:"taxa"`
}

// AprovacaoAgg é `aprovacaoPrimeira`.
type AprovacaoAgg struct {
	PorDia []Aprovacao `json:"porDia"`
	Total  Aprovacao   `json:"total"`
}

// CustoConcluidoAgg é `custoPorConcluido`; UsdPorConcluido nil sem concluídos.
type CustoConcluidoAgg struct {
	Runs            int      `json:"runs"`
	Concluidos      int      `json:"concluidos"`
	UsdTotal        float64  `json:"usdTotal"`
	UsdPorConcluido *float64 `json:"usdPorConcluido"`
	CustoConhecido  bool     `json:"custoConhecido"`
}

// BloqueioMotivoAgg é um item de `bloqueiosPorMotivo`.
type BloqueioMotivoAgg struct {
	Classe   string `json:"classe"`
	N        int    `json:"n"`
	Exemplo  string `json:"exemplo"`
	ExemploN int    `json:"exemploN"`
}

// PortaoAgg é um item de `portoes` (top 10 por falhas).
type PortaoAgg struct {
	Portao       string  `json:"portao"`
	Execucoes    int     `json:"execucoes"`
	Falhas       int     `json:"falhas"`
	TaxaFalha    float64 `json:"taxaFalha"`
	Runs         int     `json:"runs"`
	RunsComFalha int     `json:"runsComFalha"`
}

type aggregatesMsg struct {
	agg Aggregates
	err error
}

type alertsMsg struct {
	alerts []Alert
	err    error
}

// gastosState: o último /api/aggregates recebido e a rolagem da tela de agregados (j/k).
type gastosState struct {
	agg    *Aggregates
	err    error
	loaded bool
	scroll int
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
