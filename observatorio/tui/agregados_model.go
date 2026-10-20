// Estado, mensagens e teclas das telas de gastos (`g`) e alertas (`a`) da F6. As duas abrem do
// painel e Esc volta a ele. O desenho está em agregados_view.go.
package main

import (
	"strings"

	tea "github.com/charmbracelet/bubbletea"
)

// gastosDias: janela, em dias, pedida a /api/aggregates (o padrão do servidor também é 10).
const gastosDias = 10

// FerramentaAgg é um item de `ferramentas` (até 40, por chamadas).
type FerramentaAgg struct {
	Ferramenta string  `json:"ferramenta"`
	Chamadas   int     `json:"chamadas"`
	Erros      int     `json:"erros"`
	Bloqueados int     `json:"bloqueados"`
	TaxaErro   float64 `json:"taxaErro"`
	Parcela    float64 `json:"parcela"`
}

// SkillAgg é um item de `skills`: cargas explícitas (skill_open) e eager, runs que a usaram e,
// deles, encerrados e falhos (TaxaFalha nil sem run encerrado).
type SkillAgg struct {
	Skill          string   `json:"skill"`
	Explicitas     int      `json:"explicitas"`
	Eager          int      `json:"eager"`
	Runs           int      `json:"runs"`
	RunsEncerrados int      `json:"runsEncerrados"`
	RunsFalhos     int      `json:"runsFalhos"`
	TaxaFalha      *float64 `json:"taxaFalha"`
}

// AgenteAgg é um item de `agentes`: inícios, delegações (e as que falharam), chamadas ao modelo,
// US$, chamadas de ferramenta (e as com ERROR:/BLOCKED:) e a taxa de falha dos runs em que
// apareceu (nil sem run encerrado).
type AgenteAgg struct {
	Agente            string   `json:"agente"`
	Inicios           int      `json:"inicios"`
	Delegacoes        int      `json:"delegacoes"`
	DelegacoesFalhas  int      `json:"delegacoesFalhas"`
	Chamadas          int      `json:"chamadas"`
	Usd               float64  `json:"usd"`
	Ferramentas       int      `json:"ferramentas"`
	FerramentasFalhas int      `json:"ferramentasFalhas"`
	Runs              int      `json:"runs"`
	RunsEncerrados    int      `json:"runsEncerrados"`
	RunsFalhos        int      `json:"runsFalhos"`
	TaxaFalha         *float64 `json:"taxaFalha"`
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

// aggregatesMsg: a resposta de /api/aggregates para o escopo `projeto` ("" = o geral).
type aggregatesMsg struct {
	agg     Aggregates
	err     error
	projeto string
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
	// projeto: o escopo do painel de agregados ("" = geral, todos os projetos); `p` alterna.
	projeto string
	// projetos: os nomes vistos no `porProjeto` do último geral, a ordem do ciclo de `p`.
	projetos []string
	// direto: aberto com `A` do painel; Esc volta direto ao painel.
	direto bool
}

func fetchAggregatesCmd(c *Client) tea.Cmd {
	return fetchAggregatesProjetoCmd(c, "")
}

func fetchAggregatesProjetoCmd(c *Client, projeto string) tea.Cmd {
	return func() tea.Msg {
		a, err := c.AggregatesProjeto(gastosDias, projeto)
		return aggregatesMsg{agg: a, err: err, projeto: projeto}
	}
}

// fetchAggregates: busca os agregados do escopo atual.
func (m model) fetchAggregates() tea.Cmd {
	return fetchAggregatesProjetoCmd(m.client, m.gastos.projeto)
}

// escopoAgregados: o rótulo do escopo para o título e o rodapé.
func (g gastosState) escopoAgregados() string {
	if g.projeto == "" {
		return "geral"
	}
	return "projeto " + g.projeto
}

// cicloProjeto: `p` — geral → cada projeto → geral. Troca o escopo, zera a rolagem e busca de novo.
func (m model) cicloProjeto() (tea.Model, tea.Cmd) {
	g := &m.gastos
	if len(g.projetos) == 0 {
		g.projeto = ""
		return m, nil
	}
	next := ""
	if g.projeto == "" {
		next = g.projetos[0]
	} else {
		for i, p := range g.projetos {
			if p == g.projeto && i+1 < len(g.projetos) {
				next = g.projetos[i+1]
			}
		}
	}
	g.projeto, g.scroll = next, 0
	// Os dados na tela são do escopo anterior: some com eles até chegar a resposta.
	g.agg, g.loaded, g.err = nil, false, nil
	return m, m.fetchAggregates()
}

// openAgregados: `A` no painel abre direto o dashboard de agregados (desenhado sobre Gastos, que
// busca o relatório junto); Esc volta ao painel.
func (m model) openAgregados() (tea.Model, tea.Cmd) {
	tm, cmd := m.openGastos()
	mm := tm.(model)
	mm.rel.agregados = true
	mm.gastos.scroll = 0
	mm.gastos.direto = true
	return mm, tea.Batch(cmd, mm.fetchAggregates())
}

func fetchAlertsCmd(c *Client) tea.Cmd {
	return func() tea.Msg {
		a, err := c.Alerts()
		return alertsMsg{alerts: a, err: err}
	}
}

func (m model) onAggregates(msg aggregatesMsg) (tea.Model, tea.Cmd) {
	// Resposta de um escopo que já não é o da tela (p apertado com um pedido no ar): descarta.
	if msg.projeto != m.gastos.projeto {
		return m, nil
	}
	m.gastos.err = msg.err
	if msg.err != nil {
		return m, nil
	}
	a := msg.agg
	m.gastos.agg = &a
	m.gastos.loaded = true
	if msg.projeto == "" {
		m.gastos.projetos = m.gastos.projetos[:0:0]
		for _, p := range a.PorProjeto {
			m.gastos.projetos = append(m.gastos.projetos, p.Projeto)
		}
	}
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
