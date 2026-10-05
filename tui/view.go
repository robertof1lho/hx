// Renderização da tela principal: cabeçalho com trilha, 3 painéis lado a lado (ou
// recolhidos em telas estreitas), rodapé com as teclas do painel focado e a ajuda em `?`.
// Cor sempre acompanhada de símbolo; lipgloss.NoColor já respeita NO_COLOR via seu Renderer
// padrão (detecção automática no init do pacote).
package main

import (
	"fmt"
	"strings"
	"time"

	"github.com/charmbracelet/lipgloss"
)

const narrowWidth = 100

var (
	styleHeader   = lipgloss.NewStyle().Bold(true)
	styleDim      = lipgloss.NewStyle().Faint(true)
	styleSelected = lipgloss.NewStyle().Reverse(true)
	styleTitle    = lipgloss.NewStyle().Bold(true).Underline(true)
	styleFailed   = lipgloss.NewStyle().Bold(true)
)

func (m model) View() string {
	if !m.projectsLoaded && m.projectsErr == nil && m.apiErr == nil {
		return "observatório — carregando…"
	}
	if len(m.projects) == 0 && m.projectsErr == nil && m.apiErr == nil {
		return m.renderSetupHelp()
	}
	if m.apiErr != nil {
		return m.renderAPIError()
	}

	header := m.renderHeader()
	var body string
	if m.width < narrowWidth {
		body = m.renderNarrowBody()
	} else {
		body = m.renderWideBody()
	}
	footer := m.renderFooter()

	out := header + "\n" + body + "\n" + footer
	if m.enterMsg != "" {
		out += "\n" + styleDim.Render(m.enterMsg)
	}
	if m.showHelp {
		out += "\n\n" + m.renderHelp()
	}
	return out
}

func (m model) renderSetupHelp() string {
	return strings.Join([]string{
		"observatório — nenhum projeto configurado",
		"",
		"Crie um observatorio.toml na raiz do repositório com os projetos a observar, por exemplo:",
		"",
		"  [[projects]]",
		"  name = \"meu-projeto\"",
		"  root = \"/caminho/para/meu-projeto\"",
		"",
		"Depois rode `bun run tui` de novo.",
	}, "\n")
}

func (m model) renderAPIError() string {
	return strings.Join([]string{
		"observatório — API fora do ar",
		"",
		m.apiErr.Error(),
	}, "\n")
}

func (m model) renderHeader() string {
	trail := "observatório"
	if p, ok := m.currentProject(); ok {
		trail += " › " + p.Name + " › runs"
	} else {
		trail += " › runs"
	}
	status := "⟳ 2s"
	if m.paused {
		status = "‖ pausado"
	}
	left := styleHeader.Render(trail)
	right := status + "   ? ajuda"
	gap := m.width - lipgloss.Width(left) - lipgloss.Width(right)
	if gap < 1 {
		gap = 1
	}
	return left + strings.Repeat(" ", gap) + right
}

func (m model) renderFooter() string {
	var keys string
	switch {
	case m.filtering:
		keys = "digite para filtrar · Enter confirma · Esc cancela"
	case m.focus == focusProjects:
		keys = "j/k ↑/↓ mover · g/G início/fim · Tab/l trocar painel · / filtrar · r recarregar · p pausar · ? ajuda · q sair"
	default:
		keys = "j/k ↑/↓ mover · g/G início/fim · Tab/h trocar painel · / filtrar · ! só falhas · Enter linha do tempo (F3d-2) · r recarregar · p pausar · ? ajuda · q sair"
	}
	return styleDim.Render(truncate(keys, m.width))
}

func (m model) renderHelp() string {
	lines := []string{
		styleTitle.Render("Ajuda — todas as teclas"),
		"j/k, ↑/↓      move o cursor no painel focado",
		"g/G           vai para o início/fim da lista",
		"Tab, h/l, ←/→ troca o painel focado",
		"/             filtra a lista focada (Esc cancela, Enter confirma)",
		"!             alterna \"só falhas\" na lista de runs",
		"r             recarrega os dados agora",
		"p             pausa/retoma a atualização automática (2s)",
		"?             abre/fecha esta ajuda",
		"Enter         (num run) linha do tempo — chega na F3d-2",
		"q             sai",
	}
	return strings.Join(lines, "\n")
}

// --- painel de projetos ----------------------------------------------------------------

func (m model) renderProjectsPanel(width int) string {
	var b strings.Builder
	title := "Projetos"
	if m.focus == focusProjects {
		title = "▶ " + title
	}
	b.WriteString(styleTitle.Render(truncate(title, width)) + "\n")
	if m.filtering && m.focus == focusProjects {
		b.WriteString(truncate("/"+m.filterDraft, width) + "\n")
	}
	ps := m.visibleProjects()
	if len(ps) == 0 {
		b.WriteString(styleDim.Render("(nenhum projeto corresponde ao filtro)"))
		return b.String()
	}
	for i, p := range ps {
		counts := countOutcomes(m.runsByProject[p.Name])
		// Contagens sempre visíveis; o nome do projeto é que encolhe.
		cnt := fmt.Sprintf("✓%d ✗%d ●%d ○%d", counts.completed, counts.failed, counts.running, counts.empty)
		nameW := width - lipgloss.Width(cnt) - 1
		if nameW < 4 {
			nameW = 4
		}
		line := truncate(padRight(truncate(p.Name, nameW), nameW)+" "+cnt, width)
		if i == m.projectIdx && m.focus == focusProjects {
			line = styleSelected.Render(padRight(line, width))
		}
		b.WriteString(line + "\n")
	}
	return strings.TrimRight(b.String(), "\n")
}

// --- painel de runs --------------------------------------------------------------------

func (m model) runRowStalled(r RunSummary) bool {
	if r.Outcome != "running" {
		return false
	}
	// Inatividade medida desde o último evento do run (API `lastEventAt`); sem o campo
	// (API antiga), cai no rastreador de mudanças observadas desde a abertura da TUI.
	if r.LastEventAt != nil {
		if t, err := time.Parse(time.RFC3339Nano, *r.LastEventAt); err == nil {
			return m.clock().Sub(t) > stalledAfter
		}
	}
	return m.activity.stalled(r.RunID, m.clock())
}

func (m model) renderRunsPanel(width int) string {
	var b strings.Builder
	p, hasProject := m.currentProject()
	title := "Runs"
	if hasProject {
		title += " — " + p.Name
	}
	if m.onlyFailures {
		title += " (só falhas)"
	}
	if m.focus == focusRuns {
		title = "▶ " + title
	}
	b.WriteString(styleTitle.Render(truncate(title, width)) + "\n")
	if m.filtering && m.focus == focusRuns {
		b.WriteString(truncate("/"+m.filterDraft, width) + "\n")
	}
	if !hasProject {
		b.WriteString(styleDim.Render("(nenhum projeto selecionado)"))
		return b.String()
	}
	if err, ok := m.runsErr[p.Name]; ok {
		b.WriteString(styleFailed.Render(truncate("erro ao carregar runs: "+err.Error(), width)))
		return b.String()
	}
	rs := m.visibleRuns()
	if len(rs) == 0 {
		b.WriteString(styleDim.Render("(nenhum run corresponde ao filtro)"))
		return b.String()
	}
	for i, r := range rs {
		stalled := m.runRowStalled(r)
		sym := outcomeSymbol(r.Outcome, stalled)
		lastPhase := ""
		if len(r.Phases) > 0 {
			lastPhase = r.Phases[len(r.Phases)-1]
		}
		// Métricas em colunas fixas; a tarefa vai por último e é a coluna que encolhe.
		fixed := fmt.Sprintf("%s %-11s %-9s %7s %8s %6s %4s ",
			sym,
			formatLocal(r.StartedAt),
			truncate(lastPhase, 9),
			formatDuration(r.ElapsedS),
			formatUSD(r.UsdEquivalent),
			formatTokens(r.Tokens),
			formatCachePct(r.CacheHitRate),
		)
		room := width - lipgloss.Width(fixed)
		if room < 4 {
			room = 4
		}
		// O prefixo "Tarefa " das tarefas no formato TAREFA.md não informa nada numa lista.
		task := strings.TrimPrefix(r.Task, "Tarefa ")
		line := truncate(fixed+truncate(task, room), width)
		if i == m.runIdx && m.focus == focusRuns {
			line = styleSelected.Render(padRight(line, width))
		}
		b.WriteString(line + "\n")
	}
	return strings.TrimRight(b.String(), "\n")
}

// --- painel de resumo --------------------------------------------------------------------

func (m model) renderSummaryPanel(width int) string {
	var b strings.Builder
	b.WriteString(styleTitle.Render(truncate("Resumo", width)) + "\n")
	r, ok := m.currentRun()
	if !ok {
		b.WriteString(styleDim.Render("(nenhum run selecionado)"))
		return b.String()
	}
	stalled := m.runRowStalled(r)
	b.WriteString(truncate(fmt.Sprintf("%s %s", outcomeSymbol(r.Outcome, stalled), outcomeLabel(r.Outcome, stalled)), width) + "\n")
	b.WriteString(truncate(r.Task, width) + "\n")

	var phases []string
	if m.detail != nil && m.detailFor == r.RunID {
		phases = phaseOutcomes(m.detail.Timeline)
	}
	if len(phases) == 0 {
		phases = r.Phases
	}
	if len(phases) > 0 {
		b.WriteString(truncate("fases: "+strings.Join(phases, " "), width) + "\n")
	}
	b.WriteString(truncate(fmt.Sprintf("custo: %s · tokens: %s · cache: %s", formatUSD(r.UsdEquivalent), formatTokens(r.Tokens), formatCachePct(r.CacheHitRate)), width) + "\n")
	if len(r.Warnings) > 0 {
		b.WriteString(truncate("avisos: "+strings.Join(r.Warnings, "; "), width) + "\n")
	}

	if m.detailErr != nil && m.detailFor == r.RunID {
		b.WriteString(styleFailed.Render(truncate("erro ao carregar detalhe: "+m.detailErr.Error(), width)))
		return strings.TrimRight(b.String(), "\n")
	}
	if m.detail == nil || m.detailFor != r.RunID {
		b.WriteString(styleDim.Render("carregando…"))
		return strings.TrimRight(b.String(), "\n")
	}
	b.WriteString("últimos eventos:\n")
	for _, e := range lastEvents(m.detail.Timeline, 5) {
		b.WriteString(truncate(fmt.Sprintf("  %s %s %s", eventSymbol(e), e.Kind, e.Detail), width) + "\n")
	}
	return strings.TrimRight(b.String(), "\n")
}

// --- layouts -----------------------------------------------------------------------------

func (m model) renderWideBody() string {
	projW := 22
	sumW := 32
	runW := m.width - projW - sumW - 4
	if runW < 20 {
		runW = 20
	}
	left := m.renderProjectsPanel(projW)
	mid := m.renderRunsPanel(runW)
	right := m.renderSummaryPanel(sumW)
	return lipgloss.JoinHorizontal(lipgloss.Top, left, "  ", mid, "  ", right)
}

// renderNarrowBody: abaixo de narrowWidth colunas, o painel de projetos recolhe (já foi
// mostrado na trilha do cabeçalho) e o resumo passa para baixo da lista de runs.
func (m model) renderNarrowBody() string {
	runs := m.renderRunsPanel(m.width)
	summary := m.renderSummaryPanel(m.width)
	return runs + "\n\n" + summary
}
