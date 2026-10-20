// Estado, mensagens e teclas do painel estilo btop (tela inicial da TUI, F5b): quatro caixas
// numeradas (¹vms, ²proxy, ³serviços e contêineres, ⁴sessões). O desenho está em painel_view.go.
//
// Pontos de extensão da etapa C: o conteúdo das caixas ³ e ⁴ vem de servicosLines/sessoesLines
// (painel_view.go); filtro, ordenação, Enter e `c` dessas caixas entram em onPainelKey (aqui),
// usando painelState.scroll/focus como cursor. Os dados já vêm completos em painelState
// (vmDetail[...].Snapshot, sessions, sessSeries).
package main

import (
	"time"

	tea "github.com/charmbracelet/bubbletea"
)

// Índices das caixas (a tecla é índice+1).
const (
	boxVms = iota
	boxProxy
	boxServicos
	boxSessoes
	nBoxes
)

// painelMinFetch: o servidor guarda VMs e proxies em cache por 10 s; buscar mais vezes que isso
// só repete a resposta.
const painelMinFetch = 10 * time.Second

var painelIntervals = []time.Duration{1 * time.Second, 2 * time.Second, 5 * time.Second, 10 * time.Second}

type painelState struct {
	visible  [nBoxes]bool
	focus    int
	interval time.Duration
	scroll   [nBoxes]int // deslocamento vertical (linhas) de cada caixa
	proxyIdx int         // proxy mostrado na caixa ²

	vms       []VmSummary
	vmsLoaded bool
	vmsErr    error
	vmDetail  map[string]VmDetail
	vmSeries  map[string]VmSeries
	vmErr     map[string]error

	// serviços desta máquina (GET /api/local); nil = ainda não chegou ou falhou.
	local *LocalSnapshot

	proxies       []ProxySummary
	proxiesLoaded bool
	proxiesErr    error
	proxyDetail   map[string]ProxyDetail
	proxySeries   map[string]ProxySeries
	proxyErr      map[string]error

	sessions   *SessionsResponse
	sessSeries SessionsSeries
	sessErr    error

	// ³ serviços e contêineres: cursor, filtro (f), ordenação (s: 0 cpu, 1 mem, 2 nome), detalhe.
	svcIdx       int
	svcFilter    string
	svcFiltering bool
	svcSort      int
	svcDetail    *svcRef
	svcDetailUp  int // linhas de log rolagem para cima no detalhe

	// ⁴ sessões: cursor e modo `!` (runs concluídos em vez de sessões ativas).
	sessIdx  int
	sessRuns bool

	// alertas (F6): último /api/alerts; a contagem vira o selo `⚠ N` na borda superior.
	alerts       []Alert
	alertsLoaded bool
	alertsErr    error

	// taxas: `taxasErro.total` de /api/aggregates (geral, painelTaxasDias dias), resumido na borda
	// de baixo da primeira caixa visível; nil enquanto não carregou ou no erro (o resumo some).
	// taxasPedido: último pedido feito pelo tick (o primeiro sai no Init); no máximo um a cada
	// painelTaxasGap.
	taxas       *TaxasErro
	taxasPedido time.Time

	// footer: mensagem (comando copiado, aviso) mostrada na borda de baixo da caixa focada.
	footer    string
	footerAt  time.Time // quando a mensagem foi definida (expira em footerTTL)
	footerSeq int       // identifica a mensagem; o tick de expiração só vale para a mesma

	// lastSlowFetch: última busca de VMs/proxies (as sessões vêm a cada tick).
	lastSlowFetch time.Time
}

func newPainelState() painelState {
	return painelState{
		visible: [nBoxes]bool{true, true, true, true},
		// Abre com o foco em ⁴sessões: ali ↑↓ selecionam e Enter abre o run. Com o foco em ¹vms,
		// ↑↓ só rolam uma caixa que cabe inteira e as teclas pareciam mortas (visto no terminal real).
		focus:       boxSessoes,
		interval:    2 * time.Second,
		vmDetail:    map[string]VmDetail{},
		vmSeries:    map[string]VmSeries{},
		vmErr:       map[string]error{},
		proxyDetail: map[string]ProxyDetail{},
		proxySeries: map[string]ProxySeries{},
		proxyErr:    map[string]error{},
	}
}

// --- mensagens e comandos ---------------------------------------------------------------

type vmsMsg struct {
	vms []VmSummary
	err error
}

type vmDetailMsg struct {
	name   string
	detail VmDetail
	series VmSeries
	err    error
}

type localMsg struct {
	snap LocalSnapshot
	err  error
}

type proxiesMsg struct {
	proxies []ProxySummary
	err     error
}

type proxyDetailMsg struct {
	name   string
	detail ProxyDetail
	series ProxySeries
	err    error
}

type sessionsMsg struct {
	resp   SessionsResponse
	series SessionsSeries
	err    error
}

// footerTTL: quanto tempo a mensagem de status fica no rodapé antes de as teclas voltarem.
const footerTTL = 4 * time.Second

// footerExpireMsg chega após footerTTL: o Update a ignora (cai no default de model.Update), mas o
// Bubble Tea redesenha e View reavalia footerText com o relógio — a mensagem some e as teclas voltam.
type footerExpireMsg struct{ seq int }

func footerExpireCmd(seq int) tea.Cmd {
	return tea.Tick(footerTTL, func(time.Time) tea.Msg { return footerExpireMsg{seq: seq} })
}

// setFooter define a mensagem de status (carimbada com o relógio do model).
func (m *model) setFooter(text string) {
	m.painel.footer = text
	m.painel.footerAt = m.painelNow()
	m.painel.footerSeq++
}

// warn define o rodapé e agenda a expiração.
func (m model) warn(text string) (tea.Model, tea.Cmd) {
	m.setFooter(text)
	return m, footerExpireCmd(m.painel.footerSeq)
}

// footerText devolve a mensagem de status vigente ("" se não há ou se já passou de footerTTL).
func (m model) footerText() string {
	p := m.painel
	if p.footer == "" || m.painelNow().Sub(p.footerAt) >= footerTTL {
		return ""
	}
	return p.footer
}

func tickEvery(d time.Duration) tea.Cmd {
	return tea.Tick(d, func(time.Time) tea.Msg { return tickMsg{} })
}

func fetchVmsCmd(c *Client) tea.Cmd {
	return func() tea.Msg {
		vs, err := c.Vms()
		return vmsMsg{vms: vs, err: err}
	}
}

func fetchVmCmd(c *Client, name string) tea.Cmd {
	return func() tea.Msg {
		d, err := c.Vm(name)
		if err != nil {
			return vmDetailMsg{name: name, err: err}
		}
		s, _ := c.VmSeries(name) // sem série o painel só não desenha o sparkline
		return vmDetailMsg{name: name, detail: d, series: s}
	}
}

func fetchLocalCmd(c *Client) tea.Cmd {
	return func() tea.Msg {
		s, err := c.Local()
		return localMsg{snap: s, err: err}
	}
}

func fetchProxiesCmd(c *Client) tea.Cmd {
	return func() tea.Msg {
		ps, err := c.Proxies()
		return proxiesMsg{proxies: ps, err: err}
	}
}

func fetchProxyCmd(c *Client, name string) tea.Cmd {
	return func() tea.Msg {
		d, err := c.Proxy(name)
		if err != nil {
			return proxyDetailMsg{name: name, err: err}
		}
		s, _ := c.ProxySeries(name)
		return proxyDetailMsg{name: name, detail: d, series: s}
	}
}

func fetchSessionsCmd(c *Client) tea.Cmd {
	return func() tea.Msg {
		r, err := c.Sessions()
		if err != nil {
			return sessionsMsg{err: err}
		}
		s, _ := c.SessionsSeries()
		return sessionsMsg{resp: r, series: s}
	}
}

func (m model) painelNow() time.Time {
	if m.now != nil {
		return m.now()
	}
	if m.clock != nil {
		return m.clock()
	}
	return time.Now()
}

func (m model) painelInitCmds() []tea.Cmd {
	return []tea.Cmd{
		fetchVmsCmd(m.client), fetchLocalCmd(m.client), fetchProxiesCmd(m.client), fetchSessionsCmd(m.client),
		fetchProjectsCmd(m.client), fetchAlertsCmd(m.client), fetchPainelTaxasCmd(m.client),
		tickEvery(m.painel.interval),
	}
}

// painelTaxasDias / painelTaxasGap: a janela do resumo de falhas do painel e o intervalo mínimo
// entre dois pedidos (o agregado lê os eventos de todos os runs; não vale pedir a cada tick).
const (
	painelTaxasDias = 7
	painelTaxasGap  = 60 * time.Second
)

// painelTaxasMsg: resposta de /api/aggregates?dias=7 para o resumo do painel. Mensagem própria para
// não pisar no estado do dashboard (`A`, 10 dias e escopo por projeto).
type painelTaxasMsg struct {
	taxas TaxasErro
	err   error
}

func fetchPainelTaxasCmd(c *Client) tea.Cmd {
	return func() tea.Msg {
		a, err := c.Aggregates(painelTaxasDias)
		return painelTaxasMsg{taxas: a.TaxasErro.Total, err: err}
	}
}

// onPainelTaxas: erro apaga o resumo (some da borda); sucesso o substitui.
func (m model) onPainelTaxas(msg painelTaxasMsg) (tea.Model, tea.Cmd) {
	if msg.err != nil {
		m.painel.taxas = nil
		return m, nil
	}
	t := msg.taxas
	m.painel.taxas = &t
	return m, nil
}

// taxasDevidas: o tick pede de novo o resumo de falhas? O primeiro tick só marca a hora (o pedido
// inicial saiu no Init); depois, no máximo um a cada painelTaxasGap.
func (p *painelState) taxasDevidas(now time.Time) bool {
	if p.taxasPedido.IsZero() {
		p.taxasPedido = now
		return false
	}
	if now.Sub(p.taxasPedido) < painelTaxasGap {
		return false
	}
	p.taxasPedido = now
	return true
}

// --- Update ------------------------------------------------------------------------------

func (m model) onVms(msg vmsMsg) (tea.Model, tea.Cmd) {
	if msg.err != nil {
		m.painel.vmsErr = msg.err
		return m, nil
	}
	m.painel.vmsErr = nil
	m.painel.vmsLoaded = true
	m.painel.vms = msg.vms
	if m.painel.lastSlowFetch.IsZero() {
		m.painel.lastSlowFetch = m.painelNow()
	}
	var cmds []tea.Cmd
	for _, v := range msg.vms {
		cmds = append(cmds, fetchVmCmd(m.client, v.Name))
	}
	return m, tea.Batch(cmds...)
}

// onLocal: falha mantém o último snapshot (a caixa ³ não pisca a cada erro passageiro).
func (m model) onLocal(msg localMsg) (tea.Model, tea.Cmd) {
	if msg.err == nil {
		s := msg.snap
		m.painel.local = &s
	}
	return m, nil
}

func (m model) onVmDetail(msg vmDetailMsg) (tea.Model, tea.Cmd) {
	if msg.err != nil {
		m.painel.vmErr[msg.name] = msg.err
		return m, nil
	}
	delete(m.painel.vmErr, msg.name)
	m.painel.vmDetail[msg.name] = msg.detail
	m.painel.vmSeries[msg.name] = msg.series
	return m, nil
}

func (m model) onProxies(msg proxiesMsg) (tea.Model, tea.Cmd) {
	if msg.err != nil {
		m.painel.proxiesErr = msg.err
		return m, nil
	}
	m.painel.proxiesErr = nil
	m.painel.proxiesLoaded = true
	m.painel.proxies = msg.proxies
	m.painel.proxyIdx = clampIdx(m.painel.proxyIdx, len(msg.proxies))
	var cmds []tea.Cmd
	for _, p := range msg.proxies {
		cmds = append(cmds, fetchProxyCmd(m.client, p.Name))
	}
	return m, tea.Batch(cmds...)
}

func (m model) onProxyDetail(msg proxyDetailMsg) (tea.Model, tea.Cmd) {
	if msg.err != nil {
		m.painel.proxyErr[msg.name] = msg.err
		return m, nil
	}
	delete(m.painel.proxyErr, msg.name)
	m.painel.proxyDetail[msg.name] = msg.detail
	m.painel.proxySeries[msg.name] = msg.series
	return m, nil
}

func (m model) onSessions(msg sessionsMsg) (tea.Model, tea.Cmd) {
	if msg.err != nil {
		m.painel.sessErr = msg.err
		return m, nil
	}
	m.painel.sessErr = nil
	r := msg.resp
	m.painel.sessions = &r
	m.painel.sessSeries = msg.series
	return m, nil
}

// onPainelTick reagenda o tick no intervalo escolhido. Pausado, só reagenda. Sessões são
// buscadas a cada tick; VMs e proxies no máximo a cada max(intervalo, 10 s).
func (m model) onPainelTick() (tea.Model, tea.Cmd) {
	next := tickEvery(m.painel.interval)
	if m.paused {
		return m, next
	}
	cmds := []tea.Cmd{next, fetchSessionsCmd(m.client), fetchAlertsCmd(m.client)}
	now := m.painelNow()
	gap := m.painel.interval
	if gap < painelMinFetch {
		gap = painelMinFetch
	}
	if m.painel.lastSlowFetch.IsZero() || now.Sub(m.painel.lastSlowFetch) >= gap {
		m.painel.lastSlowFetch = now
		cmds = append(cmds, fetchVmsCmd(m.client), fetchLocalCmd(m.client), fetchProxiesCmd(m.client))
	}
	if m.painel.taxasDevidas(now) {
		cmds = append(cmds, fetchPainelTaxasCmd(m.client))
	}
	return m, tea.Batch(cmds...)
}

// --- teclas ------------------------------------------------------------------------------

func (p painelState) nextVisible(from, dir int) (int, bool) {
	for i := 1; i <= nBoxes; i++ {
		j := ((from+dir*i)%nBoxes + nBoxes) % nBoxes
		if p.visible[j] {
			return j, true
		}
	}
	return from, false
}

func (m model) openRuns() (tea.Model, tea.Cmd) {
	m.screen = screenMain
	m.showHelp = false
	cmds := []tea.Cmd{fetchProjectsCmd(m.client)}
	for _, p := range m.projects {
		cmds = append(cmds, fetchRunsCmd(m.client, p.Name))
	}
	return m, tea.Batch(cmds...)
}

// onPainelKey: `←`/`→` trocam o proxy da caixa ² SEMPRE (qualquer caixa focada); `↑`/`↓` rolam a
// caixa focada; `Enter` na caixa ⁴ e `r` abrem a tela de runs (Esc volta ao painel).
func (m model) onPainelKey(key string) (tea.Model, tea.Cmd) {
	p := &m.painel
	p.footer = "" // qualquer tecla descarta a mensagem de status
	if m.showHelp {
		switch key {
		case "q", "ctrl+c":
			return m, tea.Quit
		case "?", "esc":
			m.showHelp = false
		}
		return m, nil
	}
	if p.svcFiltering {
		return m.onSvcFilterKey(key)
	}
	if p.svcDetail != nil {
		return m.onSvcDetailKey(key)
	}
	p.footer = ""
	switch {
	case p.focus == boxServicos:
		switch key {
		case "up", "k":
			p.svcIdx = clampIdx(p.svcIdx-1, len(m.svcVisible()))
			return m, nil
		case "down", "j":
			p.svcIdx = clampIdx(p.svcIdx+1, len(m.svcVisible()))
			return m, nil
		case "f":
			p.svcFiltering = true
			return m, nil
		case "s":
			p.svcSort = (p.svcSort + 1) % len(svcSortNames)
			return m, nil
		case "enter":
			if items := m.svcVisible(); len(items) > 0 {
				r := items[clampIdx(p.svcIdx, len(items))].ref()
				p.svcDetail = &r
				p.svcDetailUp = 0
			}
			return m, nil
		case "c":
			if items := m.svcVisible(); len(items) > 0 {
				return m.copyCmd(items[clampIdx(p.svcIdx, len(items))].cmd)
			}
			return m, nil
		}
	case p.focus == boxSessoes:
		switch key {
		case "up", "k":
			p.sessIdx = clampIdx(p.sessIdx-1, m.sessListLen())
			return m, nil
		case "down", "j":
			p.sessIdx = clampIdx(p.sessIdx+1, m.sessListLen())
			return m, nil
		case "!":
			p.sessRuns = !p.sessRuns
			p.sessIdx = 0
			return m, nil
		case "enter":
			return m.onSessaoEnter()
		}
	}
	switch key {
	case "q", "ctrl+c":
		return m, tea.Quit
	case "?":
		m.showHelp = true
	case "p":
		m.paused = !m.paused
	case "1", "2", "3", "4":
		i := int(key[0] - '1')
		p.visible[i] = !p.visible[i]
		if !p.visible[p.focus] {
			if j, ok := p.nextVisible(p.focus, 1); ok {
				p.focus = j
			}
		}
	case "tab":
		if j, ok := p.nextVisible(p.focus, 1); ok {
			p.focus = j
		}
	case "shift+tab":
		if j, ok := p.nextVisible(p.focus, -1); ok {
			p.focus = j
		}
	case "+", "=":
		p.interval = stepInterval(p.interval, 1)
	case "-", "_":
		p.interval = stepInterval(p.interval, -1)
	case "left", "h":
		p.proxyIdx = clampIdx(p.proxyIdx-1, len(p.proxies))
	case "right", "l":
		p.proxyIdx = clampIdx(p.proxyIdx+1, len(p.proxies))
	case "up", "k":
		p.scroll[p.focus] = m.clampScroll(p.focus, p.scroll[p.focus]-1)
	case "down", "j":
		p.scroll[p.focus] = m.clampScroll(p.focus, p.scroll[p.focus]+1)
	case "r":
		return m.openRuns()
	case "e":
		return m.openEvals()
	case "g":
		return m.openGastos()
	case "A":
		return m.openAgregados()
	case "a":
		return m.openAlertas()
	case "C":
		return m.openCC()
	case "V":
		return m.openAoVivo()
	}
	return m, nil
}

func stepInterval(cur time.Duration, dir int) time.Duration {
	idx := 1
	for i, d := range painelIntervals {
		if d == cur {
			idx = i
		}
	}
	idx = clampIdx(idx+dir, len(painelIntervals))
	return painelIntervals[idx]
}
