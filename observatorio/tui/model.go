// Modelo da tela principal: projetos, runs e resumo lado a lado. Bubble Tea puro (sem
// bubbles/table): as listas e o layout são desenhados à mão para controlar truncamento,
// filtro e o recolhimento em telas estreitas (critério 9).
package main

import (
	"strings"
	"time"

	tea "github.com/charmbracelet/bubbletea"
)

type focusTarget int

const (
	focusProjects focusTarget = iota
	focusRuns
)

// screenTarget: a TUI tem duas telas — a principal (projetos/runs/resumo) e o detalhe de um
// run (F3d-2/F3d-2b), aberta com Enter e fechada com Esc/Backspace.
type screenTarget int

const (
	screenMain screenTarget = iota
	screenDetail
	// screenPainel: o painel btop (tui/painel_*.go), tela inicial de newPainelModel.
	screenPainel
	// screenEvals: baselines de evals (tui/evals_*.go), aberta com `e` no painel.
	screenEvals
	// screenGastos / screenAlertas: telas da F6 (tui/agregados_*.go), abertas do painel com
	// `g` e `a`; Esc volta ao painel.
	screenGastos
	screenAlertas
	// screenCC: sessões do Claude Code ligadas aos runs do hx (`C` no painel; ADR-0040 do hx).
	screenCC
	// screenAoVivo: um card por run em andamento de todos os projetos (`V`; tui/aovivo.go).
	screenAoVivo
)

const refreshInterval = 2 * time.Second
const spawnWait = 5 * time.Second

// model é o estado completo da tela principal. Os campos são todos não exportados: os
// testes deste pacote constroem o modelo diretamente com literais de struct.
type model struct {
	client *Client
	clock  func() time.Time

	width, height int

	projects []Project
	// projectsLoaded: a 1ª resposta de /api/projects já chegou (antes disso, "carregando…").
	projectsLoaded bool
	projectsErr    error
	projectIdx     int
	projectFilter  string

	// runsByProject é o cache de runs por projeto; alimenta tanto o painel de runs do
	// projeto selecionado quanto as contagens por desfecho do painel de projetos.
	runsByProject map[string][]RunSummary
	runsErr       map[string]error
	runIdx        int
	runFilter     string
	onlyFailures  bool
	// groupByBranch: lista de runs agrupada por branch/worktree (tecla `B`, tui/run_groups.go).
	groupByBranch bool

	detail    *RunDetail
	detailFor string // runId do detalhe carregado (para não aplicar um detalhe desatualizado)
	detailErr error

	focus       focusTarget
	filtering   bool
	filterDraft string

	showHelp bool
	// paused: a atualização automática da TUI está congelada (espaço). Não confundir com o run
	// pausado pelo hx (RunSummary.Paused, tecla `p`).
	paused bool

	// confirmDelete: `d` apertado, esperando y/N (tui/run_actions.go).
	confirmDelete *pendingDelete
	// actionNote: resultado da última ação sobre um run (pausar, continuar, apagar) ou projeto.
	actionNote string
	// confirmProject: `d`/`D` na lista de projetos, esperando y/N (tui/project_actions.go).
	confirmProject *pendingProject
	// hidden: a lista de projetos ocultos aberta com `H` (nil = fechada).
	hidden *hiddenState

	apiErr error // erro inicial de conexão com a API (critério 6)
	// apiNotice: aviso de uma linha no topo das telas do painel (porta da API ocupada por algo que
	// a TUI não pôde trocar; stale.go). Vazio = nada.
	apiNotice string

	// --- tela de detalhe do run (F3d-2/F3d-2b) ------------------------------------------
	screen    screenTarget
	detailTab int // índice em detailTabs (tui/detail_logic.go)
	// stepSel: card selecionado na aba "etapas"; detailAutoTab: na próxima carga do detalhe,
	// abrir em "etapas" se o run for de workflow (tui/steps_view.go).
	stepSel           int
	critSel           int // critério selecionado na aba "critérios" (tui/criteria_view.go)
	acessosOff        int // primeira linha visível da aba "acessos" (tui/acessos_view.go)
	detailAutoTab     bool
	detailFilter      string // filtro de texto confirmado (/) na tela de detalhe
	detailFiltering   bool
	detailFilterDraft string
	// detailSelectedSeq: seq do evento selecionado na linha do tempo do detalhe; sobrevive à
	// troca de aba, ao filtro e à recarga automática (critérios 4 e 7). 0 = nenhum ainda
	// escolhido (resolveDetailSelection cai no último evento visível).
	detailSelectedSeq int
	// detailSelSep: grupo (índice+1) cujo separador recolhido está selecionado; 0 = a seleção é
	// o evento de detailSelectedSeq (tui/detail_phases.go).
	detailSelSep int
	// detailCollapsed: grupos (fases/delegações) recolhidos na linha do tempo do run
	// detailCollapsedFor; ficam recolhidos enquanto o detalhe desse run estiver aberto.
	detailCollapsed    map[int]bool
	detailCollapsedFor string
	// detailRequestedAt: horário (m.clock) da última busca do detalhe feita pela tela de
	// detalhe; o tick só recarrega quando passaram ≥ refreshInterval desde então.
	detailRequestedAt time.Time

	// payload: tela de entrada/saída de um llm_call/tool_call aberta do detalhe (F3d-3).
	payload payloadState
	// toolCard: payload do tool_call selecionado na aba "tools" (card do painel lateral).
	toolCard toolCardState
	// conv: aba "conversa" do detalhe (tui/conversa_view.go).
	conv convState

	activity *activityTracker

	// --- painel btop (F5b) ---------------------------------------------------------------
	// now: relógio do painel (borda superior da 1ª caixa); injetável nos testes. nil = m.clock.
	now func() time.Time
	// painelHome: o painel é a tela inicial (Esc na tela de runs volta a ele).
	painelHome bool
	painel     painelState
	// detailFromPainel: o detalhe do run foi aberto da caixa ⁴; Esc volta ao painel (não à tela de runs).
	detailFromPainel bool

	// evals: estado da tela de evals (tui/evals_model.go).
	evals evalsState
	// gastos: os agregados dos últimos 10 dias (F6), mostrados no dashboard (`A`).
	gastos gastosState
	// runsDash: o dashboard da coluna da direita da tela de runs (runs_dash.go).
	runsDash runsDashState
	// rel: o relatório da tela de gastos (gastos_model.go, ADR-0040 do hx).
	rel relState
	// detailFromGastos: o detalhe do run foi aberto de "mais caros"; Esc volta a Gastos.
	detailFromGastos bool
	// cc: tela das sessões do Claude Code (`C` no painel; cc_sessions.go).
	cc ccState
	// live: tela "ao vivo" (tui/aovivo.go); detailFromLive: o detalhe foi aberto dela (Esc volta).
	live           liveState
	detailFromLive bool

	// clip: área de transferência (clipboard.go); nil = a padrão (OSC 52 + wl-copy/xclip).
	clip *clipboard
	// detailFocusErrors: o foco do detalhe está no painel "Erros agrupados" (Tab alterna);
	// detailErrIdx é o grupo selecionado nele.
	detailFocusErrors bool
	detailErrIdx      int
	// detailErrExpanded: o grupo selecionado está aberto na lista de ocorrências (Enter abre,
	// Esc fecha); detailOccIdx é a ocorrência selecionada.
	detailErrExpanded bool
	detailOccIdx      int
	// alertIdx: alerta selecionado na tela de alertas.
	alertIdx int
}

func newModel(client *Client, clock func() time.Time) model {
	return model{
		client:        client,
		clock:         clock,
		now:           clock,
		width:         120,
		height:        40,
		runsByProject: map[string][]RunSummary{},
		runsErr:       map[string]error{},
		activity:      newActivityTracker(),
		painel:        newPainelState(),
		evals:         newEvalsState(),
	}
}

// newPainelModel é o modelo da TUI real: abre no painel; a tela de runs (e o detalhe) ficam
// acessíveis com `r` ou Enter na caixa ⁴ e Esc volta ao painel. newModel abre direto na tela de
// runs (usado pelos testes dessa tela).
func newPainelModel(client *Client, clock func() time.Time) model {
	m := newModel(client, clock)
	m.screen = screenPainel
	m.painelHome = true
	return m
}

func (m model) Init() tea.Cmd {
	if m.painelHome {
		return tea.Batch(m.painelInitCmds()...)
	}
	return tea.Batch(fetchProjectsCmd(m.client), tickCmd())
}

// --- seleção atual -----------------------------------------------------------------

func (m model) currentProject() (Project, bool) {
	ps := m.visibleProjects()
	if m.projectIdx < 0 || m.projectIdx >= len(ps) {
		return Project{}, false
	}
	return ps[m.projectIdx], true
}

func (m model) currentRuns() []RunSummary {
	p, ok := m.currentProject()
	if !ok {
		return nil
	}
	return m.runsByProject[p.Name]
}

func (m model) currentRun() (RunSummary, bool) {
	rs := m.visibleRuns()
	if m.runIdx < 0 || m.runIdx >= len(rs) {
		return RunSummary{}, false
	}
	return rs[m.runIdx], true
}

// --- filtros -------------------------------------------------------------------------

func (m model) effectiveProjectFilter() string {
	if m.filtering && m.focus == focusProjects {
		return m.filterDraft
	}
	return m.projectFilter
}

func (m model) effectiveRunFilter() string {
	if m.filtering && m.focus == focusRuns {
		return m.filterDraft
	}
	return m.runFilter
}

func matchesFilter(text, filter string) bool {
	if filter == "" {
		return true
	}
	return strings.Contains(strings.ToLower(text), strings.ToLower(filter))
}

func (m model) visibleProjects() []Project {
	f := m.effectiveProjectFilter()
	out := make([]Project, 0, len(m.projects))
	for _, p := range m.projects {
		if matchesFilter(p.Name, f) {
			out = append(out, p)
		}
	}
	return out
}

func isFailureOutcome(outcome string) bool {
	return outcome != "completed" && outcome != "running" && outcome != "empty"
}

func (m model) visibleRuns() []RunSummary {
	f := m.effectiveRunFilter()
	runs := m.currentRuns()
	out := make([]RunSummary, 0, len(runs))
	for _, r := range runs {
		if m.onlyFailures && !isFailureOutcome(r.Outcome) {
			continue
		}
		if !matchesFilter(r.Name+" "+r.Task, f) {
			continue
		}
		out = append(out, r)
	}
	if m.groupByBranch {
		return flattenGroups(groupRuns(out))
	}
	return out
}

// --- contagens por desfecho (painel de projetos) --------------------------------------

type outcomeCounts struct {
	completed, failed, running, empty int
}

func countOutcomes(runs []RunSummary) outcomeCounts {
	var c outcomeCounts
	for _, r := range runs {
		switch r.Outcome {
		case "completed":
			c.completed++
		case "empty":
			c.empty++
		case "running":
			c.running++
		default:
			c.failed++
		}
	}
	return c
}

// --- Update ----------------------------------------------------------------------------

// Update: depois de cada mensagem, a tela de runs confere se o dashboard precisa de nova busca
// (escopo mudou ou passou do TTL).
func (m model) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	prevScreen, prevEscopo := m.screen, m.runsDashEscopo()
	tm, cmd := m.update(msg)
	mm, ok := tm.(model)
	if !ok {
		return tm, cmd
	}
	_, isTick := msg.(tickMsg)
	mm, ccmd := mm.ensureToolCard(isTick)
	cmd = batchTwo(cmd, ccmd)
	// Só no tick, ao entrar na tela ou quando o escopo muda (Tab, outro projeto): as demais
	// teclas devolvem o comando delas sozinho.
	if !isTick && mm.screen == prevScreen && mm.runsDashEscopo() == prevEscopo {
		return mm, cmd
	}
	mm, dcmd := mm.ensureRunsDash()
	if dcmd == nil {
		return mm, cmd
	}
	if cmd == nil {
		return mm, dcmd
	}
	return mm, tea.Batch(cmd, dcmd)
}

// batchTwo junta dois comandos sem embrulhar quando um deles é nil.
func batchTwo(a, b tea.Cmd) tea.Cmd {
	switch {
	case a == nil:
		return b
	case b == nil:
		return a
	}
	return tea.Batch(a, b)
}

func (m model) update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case runsDashMsg:
		return m.onRunsDash(msg)
	case tea.WindowSizeMsg:
		m.width, m.height = msg.Width, msg.Height
		return m, nil
	case projectsMsg:
		return m.onProjects(msg)
	case runsMsg:
		tm, cmd := m.onRuns(msg)
		return tm.(model).afterRunsForGastos(cmd)
	case runDetailMsg:
		return m.onRunDetail(msg)
	case payloadMsg:
		return m.onPayload(msg)
	case toolCardMsg:
		return m.onToolCard(msg)
	case conversationMsg:
		return m.onConversation(msg)
	case vmsMsg:
		return m.onVms(msg)
	case localMsg:
		return m.onLocal(msg)
	case vmDetailMsg:
		return m.onVmDetail(msg)
	case proxiesMsg:
		return m.onProxies(msg)
	case proxyDetailMsg:
		return m.onProxyDetail(msg)
	case sessionsMsg:
		return m.onSessions(msg)
	case evalsMsg:
		return m.onEvals(msg)
	case evalDetailMsg:
		return m.onEvalDetail(msg)
	case evalCompareMsg:
		return m.onEvalCompare(msg)
	case aggregatesMsg:
		return m.onAggregates(msg)
	case alertsMsg:
		return m.onAlerts(msg)
	case painelTaxasMsg:
		return m.onPainelTaxas(msg)
	case runActionMsg:
		return m.onRunAction(msg)
	case projectActionMsg:
		return m.onProjectAction(msg)
	case hiddenProjectsMsg:
		return m.onHiddenProjects(msg)
	case gastosMsg:
		return m.onGastos(msg)
	case resumoMsg:
		return m.onResumo(msg)
	case resumosMsg:
		return m.onResumos(msg)
	case ccSessionsMsg:
		return m.onCcSessions(msg)
	case liveMsg:
		return m.onLive(msg)
	case copyDoneMsg:
		return m.onCopyDone(msg)
	case tea.MouseMsg:
		return m.onMouse(msg)
	case tickMsg:
		if m.screen == screenAoVivo {
			return m.onLiveTick()
		}
		if m.screen == screenPainel || m.screen == screenEvals || m.screen == screenGastos || m.screen == screenAlertas || m.screen == screenCC {
			return m.onPainelTick()
		}
		return m.onTick()
	case tea.KeyMsg:
		return m.onKey(msg)
	}
	return m, nil
}

func (m model) onProjects(msg projectsMsg) (tea.Model, tea.Cmd) {
	m.projectsErr = msg.err
	if msg.err != nil {
		return m, nil
	}
	m.projectsLoaded = true
	m.projects = msg.projects
	if len(m.projects) == 0 {
		return m, nil
	}
	if m.projectIdx >= len(m.visibleProjects()) {
		m.projectIdx = 0
	}
	var cmds []tea.Cmd
	for _, p := range m.projects {
		if _, cached := m.runsByProject[p.Name]; !cached {
			cmds = append(cmds, fetchRunsCmd(m.client, p.Name))
		}
	}
	return m, tea.Batch(cmds...)
}

func (m model) onRuns(msg runsMsg) (tea.Model, tea.Cmd) {
	prevID := ""
	if r, ok := m.currentRun(); ok {
		prevID = r.RunID
	}
	p, selected := m.currentProject()
	if msg.err != nil {
		m.runsErr[msg.project] = msg.err
		return m, nil
	}
	delete(m.runsErr, msg.project)
	m.runsByProject[msg.project] = msg.runs
	m.activity.observe(msg.runs, m.clock())
	if !selected || p.Name != msg.project {
		return m, nil
	}
	rs := m.visibleRuns()
	m.runIdx = indexOfRunID(rs, prevID)
	if r, ok := m.currentRun(); ok {
		if m.screen == screenDetail {
			// Na tela de detalhe a recarga é só do onTick, e só para run `running` (item 7 do
			// contrato F3d-2): a lista de runs nunca dispara busca de detalhe, nem na transição
			// de `running` para terminal.
			return m, nil
		}
		// Tela principal: o resumo do run selecionado vem do detalhe; busca quando ainda não
		// foi carregado ou enquanto o run está em andamento (run terminal não muda).
		if m.detailFor != r.RunID || m.detail == nil || r.Outcome == "running" {
			return m, fetchDetailCmd(m.client, msg.project, r.RunID)
		}
		return m, nil
	}
	m.detail = nil
	m.detailFor = ""
	return m, nil
}

func (m model) onRunDetail(msg runDetailMsg) (tea.Model, tea.Cmd) {
	r, ok := m.currentRun()
	if !ok || r.RunID != msg.runID {
		return m, nil // seleção mudou antes da resposta chegar: descarta
	}
	m.detailFor = msg.runID
	m.detailErr = msg.err
	if msg.err == nil {
		d := msg.detail
		m.detail = &d
		if m.screen == screenDetail {
			m = m.applyAutoTab()
		}
	} else {
		m.detail = nil
	}
	return m, nil
}

func (m model) onTick() (tea.Model, tea.Cmd) {
	if m.paused {
		return m, tickCmd()
	}
	cmds := []tea.Cmd{tickCmd(), fetchProjectsCmd(m.client)}
	for _, p := range m.projects {
		cmds = append(cmds, fetchRunsCmd(m.client, p.Name))
	}
	// Com o detalhe aberto, recarrega o detalhe só se o run está `running` e se já passaram
	// ≥ refreshInterval (relógio injetável m.clock) desde a última busca (item 7 do contrato
	// F3d-2). A seleção segue guardada pelo seq (detailSelectedSeq). Pausado, nada é buscado.
	if m.screen == screenDetail {
		if r, ok := m.currentRun(); ok && r.Outcome == "running" {
			now := m.clock()
			if now.Sub(m.detailRequestedAt) >= refreshInterval {
				if cmd := m.fetchDetailForSelection(); cmd != nil {
					m.detailRequestedAt = now
					cmds = append(cmds, cmd)
				}
				// Aba "conversa" aberta: a conversa cresce com o run, rebusca junto do detalhe.
				if m.detailTab == conversaTab && !m.payload.open && !m.conv.loading {
					var cmd tea.Cmd
					if m, cmd = m.fetchConversation(); cmd != nil {
						cmds = append(cmds, cmd)
					}
				}
			}
		}
		if cmd := m.payloadRefreshCmd(); cmd != nil {
			cmds = append(cmds, cmd)
		}
	}
	return m, tea.Batch(cmds...)
}

func indexOfRunID(runs []RunSummary, runID string) int {
	if runID == "" {
		return 0
	}
	for i, r := range runs {
		if r.RunID == runID {
			return i
		}
	}
	return 0
}

// batchCmds junta os comandos não nulos (nil quando nenhum).
func batchCmds(cmds ...tea.Cmd) tea.Cmd {
	var out []tea.Cmd
	for _, c := range cmds {
		if c != nil {
			out = append(out, c)
		}
	}
	switch len(out) {
	case 0:
		return nil
	case 1:
		return out[0]
	}
	return tea.Batch(out...)
}

func clampIdx(idx, n int) int {
	if n == 0 {
		return 0
	}
	if idx < 0 {
		return 0
	}
	if idx >= n {
		return n - 1
	}
	return idx
}

func (m model) onKey(msg tea.KeyMsg) (tea.Model, tea.Cmd) {
	key := msg.String()
	if m.screen == screenPainel {
		return m.onPainelKey(key)
	}
	if m.screen == screenEvals {
		if m.showHelp {
			switch key {
			case "q", "ctrl+c":
				return m, tea.Quit
			case "?", "esc":
				m.showHelp = false
			}
			return m, nil
		}
		if key == "?" {
			m.showHelp = true
			return m, nil
		}
		return m.onEvalsKey(key)
	}
	if m.screen == screenGastos {
		return m.onGastosKey(key)
	}
	if m.screen == screenCC {
		return m.onCcKey(key)
	}
	if m.screen == screenAoVivo {
		return m.onLiveKey(key)
	}
	if m.screen == screenAlertas {
		return m.onAgregadosKey(key)
	}
	if m.confirmProject != nil {
		return m.onConfirmProjectKey(key)
	}
	if m.hidden != nil {
		return m.onHiddenKey(key)
	}
	if m.confirmDelete != nil {
		return m.onConfirmDeleteKey(key)
	}
	if m.filtering {
		return m.onFilterKey(key)
	}
	if m.showHelp {
		switch key {
		case "q", "ctrl+c":
			return m, tea.Quit
		case "?", "esc":
			m.showHelp = false
		}
		return m, nil
	}
	if m.screen == screenDetail {
		tm, cmd := m.onDetailKey(key)
		mm, ok := tm.(model)
		if !ok {
			return tm, cmd
		}
		mm, ccmd := mm.ensureConversation() // a aba "conversa" busca os dados ao abrir
		return mm, batchCmds(cmd, ccmd)
	}
	switch key {
	case "q":
		return m, tea.Quit
	case "esc":
		if m.painelHome {
			m.screen = screenPainel
		}
		return m, nil
	case "?":
		m.showHelp = true
		return m, nil
	case " ":
		m.paused = !m.paused
		return m, nil
	case "p", "d":
		if m.focus != focusRuns {
			if key == "d" {
				mm, cmd, _ := m.onProjectActionKey(key)
				return mm, cmd
			}
			return m, nil
		}
		mm, cmd, _ := m.onRunActionKey(key)
		return mm, cmd
	case "D":
		if m.focus != focusProjects {
			return m, nil
		}
		mm, cmd, _ := m.onProjectActionKey(key)
		return mm, cmd
	case "H":
		mm, cmd, _ := m.onProjectActionKey(key)
		return mm, cmd
	case "V":
		return m.openAoVivo()
	case "r":
		var cmds []tea.Cmd
		cmds = append(cmds, fetchProjectsCmd(m.client))
		for _, p := range m.projects {
			cmds = append(cmds, fetchRunsCmd(m.client, p.Name))
		}
		return m, tea.Batch(cmds...)
	case "tab", "l", "right":
		m.focus = otherFocus(m.focus)
		return m, nil
	case "h", "left":
		m.focus = otherFocus(m.focus)
		return m, nil
	case "/":
		m.filtering = true
		if m.focus == focusProjects {
			m.filterDraft = m.projectFilter
		} else {
			m.filterDraft = m.runFilter
		}
		return m, nil
	case "!":
		m.onlyFailures = !m.onlyFailures
		m.runIdx = clampIdx(m.runIdx, len(m.visibleRuns()))
		return m, m.fetchDetailForSelection()
	case "B":
		// O run selecionado continua selecionado: só a ordem da lista muda.
		prev, ok := m.currentRun()
		m.groupByBranch = !m.groupByBranch
		if ok {
			m.runIdx = indexOfRunID(m.visibleRuns(), prev.RunID)
		}
		return m, nil
	case "j", "down":
		return m.moveCursor(1)
	case "k", "up":
		return m.moveCursor(-1)
	case "g":
		return m.moveCursorTo(0)
	case "G":
		return m.moveCursorTo(-1)
	case "enter":
		if m.focus == focusRuns {
			if _, ok := m.currentRun(); ok {
				m.screen = screenDetail
				m.detailTab = 0
				m.detailFilter = ""
				m.detailFiltering = false
				m.detailFilterDraft = ""
				m.detailSelectedSeq, m.detailSelSep, m.detailCollapsed = 0, 0, nil
				m.stepSel, m.critSel, m.acessosOff, m.detailAutoTab = 0, 0, 0, true
				m = m.applyAutoTab() // o resumo da tela principal pode já ter o detalhe
				m.detailRequestedAt = m.clock()
				return m, m.fetchDetailForSelection()
			}
		}
		return m, nil
	}
	return m, nil
}

func otherFocus(f focusTarget) focusTarget {
	if f == focusProjects {
		return focusRuns
	}
	return focusProjects
}

func (m model) onFilterKey(key string) (tea.Model, tea.Cmd) {
	switch key {
	case "esc":
		m.filtering = false
		m.filterDraft = ""
		return m, nil
	case "enter":
		if m.focus == focusProjects {
			m.projectFilter = m.filterDraft
			m.projectIdx = 0
		} else {
			m.runFilter = m.filterDraft
			m.runIdx = 0
		}
		m.filtering = false
		m.filterDraft = ""
		return m, m.fetchDetailForSelection()
	case "backspace":
		if len(m.filterDraft) > 0 {
			r := []rune(m.filterDraft)
			m.filterDraft = string(r[:len(r)-1])
		}
		return m, nil
	default:
		if len([]rune(key)) == 1 {
			m.filterDraft += key
		}
		return m, nil
	}
}

func (m model) moveCursor(delta int) (tea.Model, tea.Cmd) {
	switch m.focus {
	case focusProjects:
		n := len(m.visibleProjects())
		m.projectIdx = clampIdx(m.projectIdx+delta, n)
		m.runIdx = 0
		return m, m.fetchDetailForSelection()
	case focusRuns:
		n := len(m.visibleRuns())
		m.runIdx = clampIdx(m.runIdx+delta, n)
		return m, m.fetchDetailForSelection()
	}
	return m, nil
}

func (m model) moveCursorTo(idx int) (tea.Model, tea.Cmd) {
	switch m.focus {
	case focusProjects:
		n := len(m.visibleProjects())
		if idx < 0 {
			idx = n - 1
		}
		m.projectIdx = clampIdx(idx, n)
		m.runIdx = 0
		return m, m.fetchDetailForSelection()
	case focusRuns:
		n := len(m.visibleRuns())
		if idx < 0 {
			idx = n - 1
		}
		m.runIdx = clampIdx(idx, n)
		return m, m.fetchDetailForSelection()
	}
	return m, nil
}

func (m model) fetchDetailForSelection() tea.Cmd {
	p, ok := m.currentProject()
	if !ok {
		return nil
	}
	r, ok := m.currentRun()
	if !ok {
		return nil
	}
	return fetchDetailCmd(m.client, p.Name, r.RunID)
}
