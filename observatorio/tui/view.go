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
	// styleStrip: linhas de informação do detalhe (em voo, agora, US$/min) — negrito sem sublinhado,
	// que fica só nos títulos de seção.
	styleStrip  = lipgloss.NewStyle().Bold(true)
	styleFailed = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("9"))
)

func (m model) View() string {
	if m.apiNotice != "" && m.painelScreen() {
		w, _ := m.painelSize()
		return m.centered([]string{colorS(colWarn, truncate("⚠ "+m.apiNotice, w))}) + "\n" + m.view()
	}
	return m.view()
}

// painelScreen: as telas desenhadas na altura de painelSize (que desconta a linha do apiNotice).
func (m model) painelScreen() bool {
	switch m.screen {
	case screenPainel, screenEvals, screenGastos, screenAlertas, screenCC, screenAoVivo:
		return true
	}
	return false
}

func (m model) view() string {
	if m.screen == screenPainel && m.apiErr == nil {
		return m.renderPainel()
	}
	if m.screen == screenEvals {
		return m.renderEvals()
	}
	if m.screen == screenGastos {
		return m.renderGastos()
	}
	if m.screen == screenAlertas {
		return m.renderAlertas()
	}
	if m.screen == screenCC {
		return m.renderCC()
	}
	if m.screen == screenAoVivo {
		return m.renderAoVivo()
	}
	if m.hidden != nil && m.screen == screenMain && m.apiErr == nil {
		return m.renderHidden()
	}
	if !m.projectsLoaded && m.projectsErr == nil && m.apiErr == nil {
		return "observatório — carregando…"
	}
	if len(m.projects) == 0 && m.projectsErr == nil && m.apiErr == nil {
		return m.renderSetupHelp()
	}
	if m.apiErr != nil {
		return m.renderAPIError()
	}
	if m.screen == screenDetail {
		return m.renderDetailScreen()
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
		"Depois rode `bun run tui` de novo. (H lista os projetos ocultos.)",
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
		status = "‖ atualização pausada"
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
		keys = "j/k ↑/↓ mover · g/G início/fim · Tab/l trocar painel · / filtrar · d remover projeto · D remover e apagar runs · H ocultos · V ao vivo · r recarregar · espaço congelar tela · ? ajuda · q sair"
	default:
		keys = "j/k ↑/↓ mover · Tab/h trocar painel · / filtrar · ! só falhas · B agrupar por branch · Enter detalhe · p pausar/continuar run · d apagar run · V ao vivo · espaço congelar tela · ? ajuda · q sair"
	}
	if line := m.actionLine(); line != "" {
		return line + "\n" + styleDim.Render(truncate(keys, m.width))
	}
	return styleDim.Render(truncate(keys, m.width))
}

// renderHelp mostra só as teclas da tela em que o usuário está.
func (m model) renderHelp() string {
	if m.screen == screenDetail {
		return m.renderDetailHelp()
	}
	return m.renderMainHelp()
}

func (m model) renderMainHelp() string {
	lines := []string{
		styleTitle.Render("Ajuda — todas as teclas"),
		"j/k, ↑/↓      move o cursor no painel focado",
		"g/G           vai para o início/fim da lista",
		"Tab, h/l, ←/→ troca o painel focado",
		"/             filtra a lista focada (Esc cancela, Enter confirma)",
		"!             alterna \"só falhas\" na lista de runs",
		"B             agrupa a lista de runs por branch/worktree (✓ integrada na principal, ○ em aberto)",
		"r             recarrega os dados agora",
		"p             (num run) pausa/continua o run no hx (congela o processo)",
		"d             (num run) apaga o run: pasta, trace e snapshot (pede y/N)",
		"d             (num projeto) remove o projeto do observatório; os runs ficam no disco (y/N)",
		"D             (num projeto) remove e APAGA os runs (só .ai/runs; o código não é tocado; y/N)",
		"H             lista os projetos ocultos; Enter mostra de novo",
		"V             ao vivo: um card por run em andamento de todos os projetos (Esc volta)",
		"espaço        congela/retoma a atualização automática da tela (2s)",
		"?             abre/fecha esta ajuda",
		"Enter         (num run) abre o detalhe do run",
		"q             sai",
	}
	return strings.Join(lines, "\n")
}

func (m model) renderDetailHelp() string {
	lines := []string{
		styleTitle.Render("Ajuda — tela de detalhe do run"),
		"Esc, Backspace volta à tela principal",
		"j/k, ↑/↓      move a seleção na linha do tempo",
		"g/G           vai para o 1º/último evento visível",
		"ctrl+d/ctrl+u meia página para baixo/cima",
		"{ } fase      salta para a fase anterior/seguinte (no run agêntico: turno do gerente ou delegação)",
		"z recolher    recolhe/expande a fase da seleção (só o separador com a contagem); Enter no separador expande",
		"[/], 1-9, c, a, 0 troca a aba (tudo·llm·tools·fases·review·erros·modelos·etapas·agentes·conversa·acessos·critérios)",
		"8 etapas      um card por etapa (portões, revisão, laço, próxima); j/k escolhe, Enter abre na aba tudo",
		"9 agentes     uma faixa por agente no tempo do run: modelo █, ferramenta ▪, delegação ▒, ocioso ·",
		"c conversa    o run como diálogo por agente: tarefa, respostas em markdown, ferramentas → ✓/✗; j/k rola",
		"a acessos     fontes web (por domínio) e autorizações e bloqueios do run; j/k rola",
		"0 critérios   um item por critério da revisão: status, rodada em que passou, onde os juízes discordaram",
		"4 fases       Gantt das fases/delegações: agente, barra e duração",
		"3 tools       tabela por ferramenta: chamadas, % erro, p50 (caixa de baixo à direita)",
		"7 modelos     tabela por modelo: chamadas, tokens in/out/cache, US$, fallbacks",
		"(run em andamento) faixa \"agora\": fase, agente, última ferramenta, US$/min e projeção",
		"n/N           próximo/anterior erro ou bloqueio (volta à aba \"tudo\" e limpa o filtro)",
		"Tab           alterna o foco: linha do tempo ↔ erros agrupados (j/k move no painel focado)",
		"clique        numa linha de erro agrupado: foca o painel e seleciona o grupo",
		"Enter         (foco nos erros) abre o grupo na lista de ocorrências; Esc fecha; j/k move; y copia a ocorrência",
		"y             copia o item selecionado completo (evento; grupo de erro com todas as ocorrências)",
		"Y             copia todos os erros agrupados do run (relatório em texto)",
		"/             filtra por texto (Esc cancela)",
		"p             pausa/continua o run no hx (congela o processo)",
		"d             apaga o run: pasta, trace e snapshot (pede y/N)",
		"espaço        congela/retoma a recarga automática (2s, só run em andamento)",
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
	if r.Outcome != "running" || r.Paused {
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
	if m.groupByBranch {
		title += " (por branch)"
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
	// Linhas da lista: um run cada; agrupada, com o cabeçalho de cada grupo antes dos runs dele.
	type runLine struct {
		header string
		run    int // índice em rs; -1 = cabeçalho
	}
	var lines []runLine
	sel := m.runIdx
	if m.groupByBranch {
		i := 0
		for _, g := range groupRuns(rs) {
			lines = append(lines, runLine{header: groupHeader(g, width), run: -1})
			for range g.runs {
				if i == m.runIdx {
					sel = len(lines)
				}
				lines = append(lines, runLine{run: i})
				i++
			}
		}
	} else {
		for i := range rs {
			lines = append(lines, runLine{run: i})
		}
	}
	start, end := 0, len(lines)
	if rows := m.panelRows() - 1; rows > 0 && len(lines) > rows {
		// Janela visível que mantém o run selecionado na tela.
		start = sel - rows/2
		if start < 0 {
			start = 0
		}
		if start+rows > len(lines) {
			start = len(lines) - rows
		}
		end = start + rows
	}
	for li := start; li < end; li++ {
		if lines[li].run < 0 {
			b.WriteString(lines[li].header + "\n")
			continue
		}
		i := lines[li].run
		r := rs[i]
		stalled := m.runRowStalled(r)
		sym := runSymbol(r, stalled)
		// Métricas em colunas fixas; o nome do run vai por último e é a coluna que encolhe.
		fixed := fmt.Sprintf("%s %-11s %s %7s %8s %6s %4s ",
			sym,
			formatLocal(r.StartedAt),
			phaseTrail(r, trailWidth),
			formatDuration(r.ElapsedS),
			formatUSD(r.UsdEquivalent),
			formatTokens(r.Tokens),
			formatCachePct(r.CacheHitRate),
		)
		room := width - lipgloss.Width(fixed)
		if room < 4 {
			room = 4
		}
		task := runName(r)
		if r.Paused {
			task = "[pausado] " + task
		}
		// Run vivo: a etapa atual (como na statusline) em coluna fixa antes da tarefa.
		stage := ""
		if r.Outcome == "running" && !r.Paused {
			stage = stageColumn(r.Stage, room)
		}
		line := truncate(fixed+stage+truncate(task, room-lipgloss.Width(stage)), width)
		if i == m.runIdx && m.focus == focusRuns {
			line = styleSelected.Render(padRight(line, width))
		}
		b.WriteString(line + "\n")
	}
	return strings.TrimRight(b.String(), "\n")
}

// --- painel de resumo --------------------------------------------------------------------

func (m model) renderSummaryPanel(width int) string {
	return m.renderSummaryPanelRows(width, m.panelRows(), false)
}

// renderSummaryPanelRows: o Resumo com `rows` linhas de conteúdo (0 = livre). exact: os eventos
// cabem nas linhas que sobram (embaixo do dashboard), sem o mínimo de 5.
func (m model) renderSummaryPanelRows(width, rows int, exact bool) string {
	var b strings.Builder
	b.WriteString(styleTitle.Render(truncate("Resumo", width)) + "\n")
	r, ok := m.currentRun()
	if !ok {
		b.WriteString(styleDim.Render("(nenhum run selecionado)"))
		return b.String()
	}
	stalled := m.runRowStalled(r)
	b.WriteString(truncate(fmt.Sprintf("%s %s", runSymbol(r, stalled), runLabel(r, stalled)), width) + "\n")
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
	n := 5
	if rows > 0 {
		used := strings.Count(b.String(), "\n")
		free := rows - used
		if exact {
			n = max(free, 0)
		} else if free > n {
			n = free
		}
	}
	for _, e := range lastEvents(m.detail.Timeline, n) {
		b.WriteString(truncate(fmt.Sprintf("  %s %s %s", eventSymbol(e), e.Kind, e.Detail), width) + "\n")
	}
	return strings.TrimRight(b.String(), "\n")
}

// --- layouts -----------------------------------------------------------------------------

// maxContentWidth: em telas muito largas o conteúdo para de esticar e fica centralizado.
const maxContentWidth = 200

// panelRows: linhas úteis dentro de cada painel (altura do terminal menos cabeçalho, rodapé
// e bordas). 0 = altura desconhecida (ex.: testes sem WindowSizeMsg): sem limite.
func (m model) panelRows() int {
	if m.height <= 0 {
		return 0
	}
	rows := m.height - 2 /* cabeçalho e rodapé */ - 2 /* bordas */ - 1 /* título */
	if m.actionLine() != "" {
		rows-- // linha da ação sobre o run (pergunta y/N ou resultado), acima do rodapé
	}
	if rows < 3 {
		rows = 3
	}
	return rows
}

func clamp(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// box desenha um painel com borda; a borda do painel focado é destacada. Com altura
// conhecida, o painel ocupa toda a altura útil (lista e resumo crescem com o terminal).
func (m model) box(content string, width int, focused bool) string {
	st := lipgloss.NewStyle().Border(lipgloss.RoundedBorder()).Width(width - 2)
	if focused {
		st = st.BorderForeground(lipgloss.Color("6"))
	} else {
		st = st.BorderForeground(lipgloss.Color("8"))
	}
	if rows := m.panelRows(); rows > 0 {
		st = st.Height(rows + 1)
	}
	return st.Render(content)
}

func (m model) renderWideBody() string {
	contentW := m.width
	if contentW > maxContentWidth {
		contentW = maxContentWidth
	}
	projW := clamp(contentW*18/100, 18, 32)
	sumW := clamp(contentW*34/100, 30, 70)
	runW := contentW - projW - sumW
	if runW < 30 {
		runW = 30
	}
	left := m.box(m.renderProjectsPanel(projW-2), projW, m.focus == focusProjects)
	mid := m.box(m.renderRunsPanel(runW-2), runW, m.focus == focusRuns)
	right := m.renderRightColumn(sumW)
	body := lipgloss.JoinHorizontal(lipgloss.Top, left, mid, right)
	if m.width > contentW {
		body = lipgloss.PlaceHorizontal(m.width, lipgloss.Center, body)
	}
	return body
}

// renderNarrowBody: abaixo de narrowWidth colunas, o painel de projetos recolhe (já foi
// mostrado na trilha do cabeçalho) e o resumo passa para baixo da lista de runs.
func (m model) renderNarrowBody() string {
	runs := m.renderRunsPanel(m.width)
	summary := m.renderSummaryPanel(m.width)
	return runs + "\n\n" + m.renderRunsDash(m.width, 0) + "\n\n" + summary
}
