// Tela "ao vivo" (`V` no painel e na tela de runs): um card por run do hx em andamento, de todos
// os projetos (GET /api/runs/live), com o que cada um está fazendo agora. Enter abre o detalhe do
// run; Esc volta à tela de onde veio.
package main

import (
	"fmt"
	"time"

	tea "github.com/charmbracelet/bubbletea"
)

// LiveTool: o último `tool_call` do run (campo `lastTool` de /api/runs/live).
type LiveTool struct {
	Tool  string `json:"tool"`
	At    string `json:"at"`
	Error bool   `json:"error"`
}

// LiveRun: um item de /api/runs/live — o resumo do run mais o projeto, a chamada em voo e a última
// ferramenta.
type LiveRun struct {
	RunSummary
	Project  string    `json:"project"`
	InFlight *InFlight `json:"inFlight"`
	LastTool *LiveTool `json:"lastTool"`
}

// LiveRuns busca os runs em andamento de todos os projetos.
func (c *Client) LiveRuns() ([]LiveRun, error) {
	var out []LiveRun
	err := c.get("/api/runs/live", &out)
	return out, err
}

type liveMsg struct {
	list []LiveRun
	err  error
}

type liveState struct {
	list   []LiveRun
	err    error
	loaded bool
	idx    int
	// from: a tela que abriu o "ao vivo" (Esc volta a ela).
	from screenTarget
}

// liveStallAfter: sem evento há mais que isto, o card mostra ⏸ (o run pode estar travado).
const liveStallAfter = 3 * time.Minute

// liveTileBody: linhas internas de um card (sem as bordas).
const liveTileBody = 5

func fetchLiveCmd(c *Client) tea.Cmd {
	return func() tea.Msg {
		l, err := c.LiveRuns()
		return liveMsg{list: l, err: err}
	}
}

func (m model) openAoVivo() (tea.Model, tea.Cmd) {
	m.live.from = m.screen
	m.screen = screenAoVivo
	m.showHelp = false
	// Sem tick novo: a corrente de ticks da tela anterior segue e passa a cair em onLiveTick.
	return m, fetchLiveCmd(m.client)
}

func (m model) onLive(msg liveMsg) (tea.Model, tea.Cmd) {
	m.live.err = msg.err
	if msg.err != nil {
		return m, nil
	}
	// A seleção segue o run (não a posição) quando a lista muda.
	prev := ""
	if r, ok := m.liveSelected(); ok {
		prev = r.Project + "/" + r.RunID
	}
	m.live.list = msg.list
	m.live.loaded = true
	m.live.idx = clampIdx(m.live.idx, len(msg.list))
	for i, r := range msg.list {
		if r.Project+"/"+r.RunID == prev {
			m.live.idx = i
		}
	}
	return m, nil
}

// onLiveTick: a cada ~2 s (refreshInterval) busca a lista de novo; congelado (espaço), só reagenda.
// É a mesma corrente de ticks das outras telas: ao sair, o próximo tick cai no handler da tela nova.
func (m model) onLiveTick() (tea.Model, tea.Cmd) {
	if m.paused {
		return m, tickCmd()
	}
	return m, tea.Batch(tickCmd(), fetchLiveCmd(m.client))
}

func (m model) liveSelected() (LiveRun, bool) {
	if len(m.live.list) == 0 {
		return LiveRun{}, false
	}
	return m.live.list[clampIdx(m.live.idx, len(m.live.list))], true
}

func (m model) onLiveKey(key string) (tea.Model, tea.Cmd) {
	cols := liveCols(m.liveWidth())
	n := len(m.live.list)
	switch key {
	case "q", "ctrl+c":
		return m, tea.Quit
	case "esc", "backspace", "V":
		if m.live.from == screenMain {
			return m.openRuns()
		}
		m.screen = screenPainel
		return m, nil
	case " ":
		m.paused = !m.paused
	case "r":
		return m, fetchLiveCmd(m.client)
	case "left", "h":
		m.live.idx = clampIdx(m.live.idx-1, n)
	case "right", "l":
		m.live.idx = clampIdx(m.live.idx+1, n)
	case "up", "k":
		m.live.idx = clampIdx(m.live.idx-cols, n)
	case "down", "j":
		m.live.idx = clampIdx(m.live.idx+cols, n)
	case "g":
		m.live.idx = 0
	case "G":
		m.live.idx = clampIdx(n-1, n)
	case "enter":
		r, ok := m.liveSelected()
		if !ok {
			return m, nil
		}
		return m.openLiveRun(r)
	}
	return m, nil
}

// openLiveRun abre o detalhe do run. O projeto descoberto agora ou o run recém-começado podem
// ainda não estar no cache da tela de runs: entram com o resumo que veio da API (a próxima busca
// de runs substitui pelo da lista).
func (m model) openLiveRun(r LiveRun) (tea.Model, tea.Cmd) {
	known := false
	for _, p := range m.projects {
		if p.Name == r.Project {
			known = true
		}
	}
	if !known {
		m.projects = append(m.projects, Project{Name: r.Project})
		m.projectsLoaded = true
	}
	inCache := false
	for _, s := range m.runsByProject[r.Project] {
		if s.RunID == r.RunID {
			inCache = true
		}
	}
	if !inCache {
		runs := append([]RunSummary{r.RunSummary}, m.runsByProject[r.Project]...)
		m.runsByProject[r.Project] = runs
	}
	tm, cmd := m.openRunDetailFor(r.Project, r.RunID)
	mm := tm.(model)
	if mm.screen == screenDetail {
		mm.detailFromPainel = false
		mm.detailFromGastos = false
		mm.detailFromLive = true
	}
	return mm, cmd
}

// --- desenho -------------------------------------------------------------------------------

func (m model) liveWidth() int {
	w, _ := m.painelSize()
	return w
}

// liveCols: 1 coluna abaixo de 100, 2 até 159 e 3 a partir de 160 colunas.
func liveCols(w int) int {
	switch {
	case w < narrowWidth:
		return 1
	case w < 160:
		return 2
	default:
		return 3
	}
}

func (m model) renderAoVivo() string {
	w, h := m.painelSize()
	var lines []string
	paused := 0
	for _, r := range m.live.list {
		if r.Paused {
			paused++
		}
	}
	title := "ao vivo"
	right := ""
	if m.live.loaded {
		right = fmt.Sprintf("%d em andamento", len(m.live.list))
		if paused > 0 {
			right += fmt.Sprintf(" · %d pausado(s)", paused)
		}
	}
	if m.paused {
		right += " · congelado"
	}
	head := " " + colorS(colFocus, title)
	if right != "" {
		head += dimS(" ─ " + right)
	}
	lines = append(lines, fit(head, w))
	switch {
	case m.live.err != nil && !m.live.loaded:
		lines = append(lines, " "+colorS(colBad, "erro: "+truncate(m.live.err.Error(), w-8)))
	case !m.live.loaded:
		lines = append(lines, " carregando…")
	case len(m.live.list) == 0:
		lines = append(lines, "", " "+dimS("nenhum run em andamento"))
	default:
		if m.live.err != nil {
			lines = append(lines, " "+colorS(colWarn, "⚠ "+truncate(m.live.err.Error(), w-6)))
		}
		lines = append(lines, m.liveGrid(w, h-len(lines)-1)...)
	}
	for len(lines) < h-1 {
		lines = append(lines, "")
	}
	lines = append(lines, dimS(" Esc volta ─ ←/→ ↑/↓ escolhe ─ ↵ abre o run ─ r atualiza ─ espaço congela ─ q sai"))
	for i := range lines {
		lines[i] = fit(lines[i], w)
	}
	return m.centered(lines)
}

// liveGrid: os cards em linhas de `liveCols` colunas; com mais cards do que cabem em `room` linhas,
// rola para manter visível a linha do card selecionado.
func (m model) liveGrid(w, room int) []string {
	cols := liveCols(w)
	tileW := (w - (cols - 1)) / cols
	tileH := liveTileBody + 2
	n := len(m.live.list)
	rows := (n + cols - 1) / cols
	vis := room / tileH
	if vis < 1 {
		vis = 1
	}
	selRow := clampIdx(m.live.idx, n) / cols
	first := 0
	if selRow >= vis {
		first = selRow - vis + 1
	}
	now := m.painelNow()
	var out []string
	for row := first; row < rows && row < first+vis; row++ {
		var tiles [][]string
		for c := 0; c < cols; c++ {
			i := row*cols + c
			if i >= n {
				break
			}
			tiles = append(tiles, liveTile(m.live.list[i], tileW, i == clampIdx(m.live.idx, n), now))
		}
		for l := 0; l < tileH; l++ {
			line := ""
			for c, t := range tiles {
				if c > 0 {
					line += " "
				}
				line += t[l]
			}
			out = append(out, line)
		}
	}
	if first+vis < rows {
		out = append(out, dimS(fmt.Sprintf(" … mais %d run(s) abaixo", n-(first+vis)*cols)))
	}
	return out
}

// liveTile: o card de um run, `w` colunas de largura e liveTileBody+2 de altura.
func liveTile(r LiveRun, w int, selected bool, now time.Time) []string {
	cw := w - 2
	sym := colorS(colRunning, "⟳")
	if r.Paused {
		sym = colorS(colWarn, "‖")
	}
	mark := ""
	if selected {
		mark = colorS(colFocus, "› ")
	}
	top := borderLabels{
		left:  mark + sym + " " + colorS(colLabel, r.Project) + " · " + runName(r.RunSummary),
		right: formatUSD(r.UsdEquivalent),
	}
	branch := r.Worktree
	if r.Branch != nil && *r.Branch != "" {
		branch = *r.Branch
	}
	if branch == "" {
		branch = "—"
	}
	l1 := fmt.Sprintf("⎇ %s · ⏱ %s", branch, formatDuration(liveElapsed(r, now)))
	var l2 string
	switch {
	case r.Paused:
		l2 = colorS(colWarn, "‖ pausado (hx pause)")
	case r.Stage != nil && r.Stage.Stage != "":
		l2 = colorS(colRunning, stageText(r.Stage))
	default:
		l2 = dimS("▶ —")
	}
	l3 := phaseTrail(r.RunSummary, max(1, cw-1))
	if len(r.Phases) == 0 && !(r.Stage != nil && r.Stage.Stage != "" && !r.Paused) {
		l3 = dimS("(sem fases)")
	}
	l4 := liveActivity(r, now)
	l5 := liveLastEvent(r, now)
	body := []string{l1, l2, l3, l4, l5}
	for i := range body {
		body[i] = " " + body[i]
	}
	return frameBox(w, liveTileBody+2, top, borderLabels{}, body, selected)
}

// liveElapsed: tempo desde o início do run pelo relógio da TUI; sem início legível, o da API.
func liveElapsed(r LiveRun, now time.Time) float64 {
	if r.StartedAt != nil {
		if t, ok := parseTs(*r.StartedAt); ok && !now.Before(t) {
			return now.Sub(t).Seconds()
		}
	}
	return r.ElapsedS
}

// liveActivity: a chamada ao modelo em voo ou, sem ela, a última ferramenta.
func liveActivity(r LiveRun, now time.Time) string {
	if line := inFlightLine(r.InFlight, now); line != "" {
		return line
	}
	if t := r.LastTool; t != nil {
		mark := colorS(colOk, "✓")
		if t.Error {
			mark = colorS(colBad, "✗")
		}
		ago := ""
		if at, ok := parseTs(t.At); ok {
			ago = " há " + formatDuration(max(0, now.Sub(at).Seconds()))
		}
		return "⚒ " + t.Tool + " " + mark + dimS(ago)
	}
	return dimS("sem ferramenta ainda")
}

// liveLastEvent: "último evento há X"; ⏸ quando o run vivo está mudo há mais de liveStallAfter.
func liveLastEvent(r LiveRun, now time.Time) string {
	if r.LastEventAt == nil {
		return dimS("sem eventos")
	}
	t, ok := parseTs(*r.LastEventAt)
	if !ok {
		return dimS("sem eventos")
	}
	ago := now.Sub(t)
	if ago < 0 {
		ago = 0
	}
	if !r.Paused && ago > liveStallAfter {
		return colorS(colWarn, "⏸ sem eventos há "+formatDuration(ago.Seconds()))
	}
	return dimS("último evento há " + formatDuration(ago.Seconds()))
}
