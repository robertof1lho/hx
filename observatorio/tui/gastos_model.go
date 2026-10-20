// Estado, mensagens, teclas e mouse da tela "Gastos" (`g` no painel; ADR-0040 do hx): relatório
// por período (←/→), resumo do LLM (`r` ou clique no botão; `R` força), mais caros (j/k, Enter
// abre o run) e histórico dos resumos (`h`). Os agregados ficam no dashboard (`A`, aqui ou no
// painel); aberto daqui, Esc volta a Gastos. O desenho está em gastos_view.go.
package main

import (
	tea "github.com/charmbracelet/bubbletea"
)

var gastosPeriodos = []string{"today", "24h", "7d", "all"}
var gastosPeriodoNome = map[string]string{"today": "hoje", "24h": "24h", "7d": "7 dias", "all": "tudo"}

// Referências do delta (`b` alterna; GET /api/gastos?since=).
var gastosSinces = []string{"change", "period", "yesterday", "visit"}
var gastosSinceNome = map[string]string{
	"change":    "desde a última mudança",
	"period":    "desde o início do período",
	"yesterday": "desde ontem 00:00",
	"visit":     "desde a última vez que abri",
}

type gastosMsg struct {
	periodo string
	rep     GastosReport
	err     error
}

type resumoMsg struct {
	periodo string
	resp    ResumoResp
	err     error
	gerado  bool // veio de um pedido (r/R/clique), não do GET automático
}

type resumosMsg struct {
	periodo string
	hist    ResumosHist
	err     error
}

// relState: a tela Gastos.
type relState struct {
	periodoIdx int
	// sinceIdx: a referência do delta do total (índice em gastosSinces).
	sinceIdx int
	// totais: o último total visto por período, gravado na saída (ultima-visita.json).
	totais map[string]float64
	rep    *GastosReport
	err    error

	resumo  *ResumoEntry
	memoria *MemoriaEntry
	modelo  string
	motivo  string
	cache   bool
	// gerando: um pedido de resumo está no ar; o botão fica desabilitado (sem clique duplo).
	gerando bool

	topIdx int
	// agregados: o dashboard (`A`) está aberto sobre Gastos; com gastos.direto (aberto do painel),
	// Esc volta ao painel, senão volta ao relatório.
	agregados bool

	// histórico (`h`): lista, seleção e o resumo aberto com Enter.
	historico bool
	hist      *ResumosHist
	histErr   error
	histIdx   int
	histOpen  *ResumoEntry

	// pendingRun: Enter num run caro cujos runs ainda não chegaram; abre quando chegarem.
	pendingRun *RunCaro
	nota       string
}

func (r relState) periodo() string {
	return gastosPeriodos[clampIdx(r.periodoIdx, len(gastosPeriodos))]
}

func (r relState) since() string {
	return gastosSinces[clampIdx(r.sinceIdx, len(gastosSinces))]
}

func fetchGastosCmd(c *Client, periodo, since string) tea.Cmd {
	return func() tea.Msg {
		rep, err := c.Gastos(periodo, since)
		return gastosMsg{periodo: periodo, rep: rep, err: err}
	}
}

func fetchResumoCmd(c *Client, periodo, since string, gerar, force bool) tea.Cmd {
	return func() tea.Msg {
		resp, err := c.Resumo(periodo, since, gerar, force)
		return resumoMsg{periodo: periodo, resp: resp, err: err, gerado: gerar}
	}
}

func fetchResumosCmd(c *Client, periodo string) tea.Cmd {
	return func() tea.Msg {
		h, err := c.Resumos(periodo)
		return resumosMsg{periodo: periodo, hist: h, err: err}
	}
}

func (m model) onGastos(msg gastosMsg) (tea.Model, tea.Cmd) {
	if msg.periodo != m.rel.periodo() {
		return m, nil
	}
	m.rel.err = msg.err
	if msg.err == nil {
		r := msg.rep
		m.rel.rep = &r
		m.rel.guardaTotal(msg.periodo, r.Total.Usd)
		m.rel.topIdx = clampIdx(m.rel.topIdx, len(r.MaisCaros))
	}
	return m, nil
}

func (r *relState) guardaTotal(periodo string, usd float64) {
	if r.totais == nil {
		r.totais = map[string]float64{}
	}
	r.totais[periodo] = usd
}

func (m model) onResumo(msg resumoMsg) (tea.Model, tea.Cmd) {
	if msg.gerado {
		m.rel.gerando = false
	}
	if msg.periodo != m.rel.periodo() {
		return m, nil
	}
	if msg.err != nil {
		m.rel.motivo = "resumo indisponível: " + msg.err.Error()
		return m, nil
	}
	r := msg.resp
	d := r.Dados
	m.rel.rep = &d
	m.rel.guardaTotal(msg.periodo, d.Total.Usd)
	m.rel.err = nil
	m.rel.resumo, m.rel.memoria, m.rel.cache = r.Resumo, r.Memoria, r.Cache
	m.rel.motivo = ""
	if r.Motivo != nil {
		m.rel.motivo = *r.Motivo
	}
	if r.Modelo != nil {
		m.rel.modelo = *r.Modelo
	}
	return m, nil
}

func (m model) onResumos(msg resumosMsg) (tea.Model, tea.Cmd) {
	if msg.periodo != m.rel.periodo() {
		return m, nil
	}
	m.rel.histErr = msg.err
	if msg.err == nil {
		h := msg.hist
		m.rel.hist = &h
		m.rel.histIdx = clampIdx(m.rel.histIdx, len(h.Resumos))
	}
	return m, nil
}

func (m model) openGastos() (tea.Model, tea.Cmd) {
	m.screen = screenGastos
	m.showHelp = false
	m.rel.historico, m.rel.histOpen, m.rel.nota = false, nil, ""
	m.gastos.direto = false
	p := m.rel.periodo()
	return m, tea.Batch(fetchGastosCmd(m.client, p, m.rel.since()), fetchResumoCmd(m.client, p, m.rel.since(), false, false))
}

// gerarResumo: `r`, `R` ou clique no botão. Com um pedido no ar, nada (sem clique duplo).
func (m model) gerarResumo(force bool) (tea.Model, tea.Cmd) {
	if m.rel.gerando {
		return m, nil
	}
	m.rel.gerando = true
	m.rel.motivo = ""
	return m, fetchResumoCmd(m.client, m.rel.periodo(), m.rel.since(), true, force)
}

func (m model) mudaPeriodo(dir int) (tea.Model, tea.Cmd) {
	i := clampIdx(m.rel.periodoIdx+dir, len(gastosPeriodos))
	if i == m.rel.periodoIdx {
		return m, nil
	}
	m.rel.periodoIdx = i
	m.rel.rep, m.rel.err, m.rel.resumo, m.rel.memoria, m.rel.motivo = nil, nil, nil, nil, ""
	m.rel.hist, m.rel.histIdx, m.rel.histOpen, m.rel.topIdx = nil, 0, nil, 0
	p := m.rel.periodo()
	cmds := []tea.Cmd{fetchGastosCmd(m.client, p, m.rel.since()), fetchResumoCmd(m.client, p, m.rel.since(), false, false)}
	if m.rel.historico {
		cmds = append(cmds, fetchResumosCmd(m.client, p))
	}
	return m, tea.Batch(cmds...)
}

// mudaSince: `b` passa para a próxima referência do delta e refaz o relatório com ela.
func (m model) mudaSince() (tea.Model, tea.Cmd) {
	m.rel.sinceIdx = (clampIdx(m.rel.sinceIdx, len(gastosSinces)) + 1) % len(gastosSinces)
	p := m.rel.periodo()
	return m, tea.Batch(fetchGastosCmd(m.client, p, m.rel.since()), fetchResumoCmd(m.client, p, m.rel.since(), false, false))
}

// salvaVisita: na saída da TUI, grava o total de cada período visto (a referência `visit`).
func (m model) salvaVisita() error {
	if len(m.rel.totais) == 0 || m.client == nil {
		return nil
	}
	return m.client.SaveVisita(m.rel.totais)
}

// abrirRunCaro: Enter num dos mais caros abre o detalhe do run (Esc volta a Gastos).
func (m model) abrirRunCaro() (tea.Model, tea.Cmd) {
	if m.rel.rep == nil || len(m.rel.rep.MaisCaros) == 0 {
		return m, nil
	}
	r := m.rel.rep.MaisCaros[clampIdx(m.rel.topIdx, len(m.rel.rep.MaisCaros))]
	if m.runLoaded(r.Projeto, r.RunID) {
		return m.openFromGastos(r)
	}
	m.rel.pendingRun = &r
	m.rel.nota = "carregando o run " + r.RunID + "…"
	return m, tea.Batch(fetchProjectsCmd(m.client), fetchRunsCmd(m.client, r.Projeto))
}

func (m model) runLoaded(project, runID string) bool {
	found := false
	for _, p := range m.projects {
		if p.Name == project {
			found = true
		}
	}
	if !found {
		return false
	}
	for _, r := range m.runsByProject[project] {
		if r.RunID == runID {
			return true
		}
	}
	return false
}

func (m model) openFromGastos(r RunCaro) (tea.Model, tea.Cmd) {
	m.rel.pendingRun, m.rel.nota = nil, ""
	tm, cmd := m.openRunDetailFor(r.Projeto, r.RunID)
	mm := tm.(model)
	if mm.screen == screenDetail {
		mm.detailFromPainel = false
		mm.detailFromGastos = true
	}
	return mm, cmd
}

// afterRunsForGastos: os runs pedidos por abrirRunCaro chegaram.
func (m model) afterRunsForGastos(cmd tea.Cmd) (tea.Model, tea.Cmd) {
	p := m.rel.pendingRun
	if p == nil || m.screen != screenGastos || !m.runLoaded(p.Projeto, p.RunID) {
		return m, cmd
	}
	tm, c2 := m.openFromGastos(*p)
	return tm, tea.Batch(cmd, c2)
}

func (m model) onGastosKey(key string) (tea.Model, tea.Cmd) {
	r := &m.rel
	switch key {
	case "q", "ctrl+c":
		return m, tea.Quit
	}
	if r.historico {
		switch key {
		case "esc", "backspace", "h":
			if r.histOpen != nil && key != "h" {
				r.histOpen = nil
				return m, nil
			}
			r.historico, r.histOpen = false, nil
		case "up", "k":
			if r.histOpen == nil && r.hist != nil {
				r.histIdx = clampIdx(r.histIdx-1, len(r.hist.Resumos))
			}
		case "down", "j":
			if r.histOpen == nil && r.hist != nil {
				r.histIdx = clampIdx(r.histIdx+1, len(r.hist.Resumos))
			}
		case "enter":
			if r.hist != nil && len(r.hist.Resumos) > 0 {
				e := r.hist.Resumos[clampIdx(r.histIdx, len(r.hist.Resumos))]
				r.histOpen = &e
			}
		case "left":
			return m.mudaPeriodo(-1)
		case "right":
			return m.mudaPeriodo(1)
		}
		return m, nil
	}
	switch key {
	case "esc", "backspace":
		if r.agregados {
			r.agregados = false
			if m.gastos.direto {
				// aberto com `A` do painel: Esc volta ao painel
				m.gastos.direto = false
				m.screen = screenPainel
			}
			return m, nil
		}
		m.screen = screenPainel
	case "p":
		if r.agregados {
			return m.cicloProjeto()
		}
	case "r":
		if r.agregados {
			return m, m.fetchAggregates()
		}
		return m.gerarResumo(false)
	case "R":
		return m.gerarResumo(true)
	case "left":
		return m.mudaPeriodo(-1)
	case "right":
		return m.mudaPeriodo(1)
	case "up", "k":
		if r.agregados {
			m.gastos.scroll = max(m.gastos.scroll-1, 0)
		} else if r.rep != nil {
			r.topIdx = clampIdx(r.topIdx-1, len(r.rep.MaisCaros))
		}
	case "down", "j":
		if r.agregados {
			// o teto é aplicado no desenho (agregadosLines), que sabe a altura
			m.gastos.scroll++
		} else if r.rep != nil {
			r.topIdx = clampIdx(r.topIdx+1, len(r.rep.MaisCaros))
		}
	case "pgup":
		if r.agregados {
			m.gastos.scroll = max(m.gastos.scroll-10, 0)
		}
	case "pgdown", " ":
		if r.agregados {
			m.gastos.scroll += 10
		}
	case "enter":
		return m.abrirRunCaro()
	case "h":
		r.historico, r.histOpen = true, nil
		return m, fetchResumosCmd(m.client, r.periodo())
	case "A":
		if !r.agregados {
			r.agregados = true
			m.gastos.scroll = 0
			m.gastos.direto = false
			return m, m.fetchAggregates()
		}
	case "a":
		return m.openAlertas()
	case "b":
		return m.mudaSince()
	}
	return m, nil
}

// onMouse: clique esquerdo no botão "[ ✦ Gerar resumo ]" da caixa do resumo gera o resumo.
func (m model) onMouse(msg tea.MouseMsg) (tea.Model, tea.Cmd) {
	if m.screen == screenDetail {
		return m.onDetailMouse(msg)
	}
	if m.screen != screenGastos || m.rel.historico || m.rel.agregados {
		return m, nil
	}
	if msg.Action != tea.MouseActionPress || msg.Button != tea.MouseButtonLeft {
		return m, nil
	}
	if m.hitBotaoResumo(msg.X, msg.Y) {
		return m.gerarResumo(false)
	}
	return m, nil
}
