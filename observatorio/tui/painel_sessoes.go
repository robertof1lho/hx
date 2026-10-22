// Caixa ⁴ do painel (F5b etapa C): sessões ativas (hx e Claude Code) com saída/min como número
// principal, cache/min à parte, custo, CPU e memória; `!` alterna para os runs recentes concluídos;
// Enter numa sessão hx abre o detalhe do run (F3d). Cada sessão hx traz o mini-trilho do fluxo
// (I✓V✗C✓V▶) e a etapa atual (`▶ etapa (agente)`, ou `‖ pausado`); o modo `!` mostra o trilho final.
// Em caixa estreita o trilho é a primeira coluna a sair.
//
// Escolha dos números por sessão: o `tokensPorMin` da API soma a leitura de cache (~1,9 M/min com
// 3 sessões) e por isso NÃO é o número principal. A série (/api/sessions/series) só traz esse
// `tokensPorMin` total por sessão, sem os tokens acumulados por ponto, então não dá para derivar
// saída/min pela diferença entre pontos. Por isso:
//   - saída/min = tokens.saida / (duracaoS/60)  (média desde o início da sessão);
//   - cache/min = (cacheLeitura + cacheCriacao) / (duracaoS/60);
//   - sparkline de saída/min = série `porSessao[id].tokensPorMin` multiplicada pela fração de saída
//     da sessão (saida / soma dos 4 tipos de token), isto é, a forma da série com a escala da saída;
//   - saída/min do conjunto (borda e sparkline) = soma das sessões ativas (idem).
package main

import (
	"fmt"
	"math"
	"sort"
	"strings"

	"github.com/charmbracelet/lipgloss"

	tea "github.com/charmbracelet/bubbletea"
)

type sessRow struct {
	s        Sessao
	saidaMin float64
	cacheMin float64
	spark    []float64
}

func saidaPorMin(s Sessao) float64 {
	if s.DuracaoS <= 0 {
		return 0
	}
	return s.Tokens.Saida / (s.DuracaoS / 60)
}

func cachePorMin(s Sessao) float64 {
	if s.DuracaoS <= 0 {
		return 0
	}
	return (s.Tokens.CacheLeitura + s.Tokens.CacheCriacao) / (s.DuracaoS / 60)
}

func saidaShare(s Sessao) float64 {
	t := s.Tokens
	tot := t.Entrada + t.Saida + t.CacheLeitura + t.CacheCriacao
	if tot <= 0 {
		return 0
	}
	return t.Saida / tot
}

// sessRun: a sessão hx vista como run vivo, para reaproveitar o phaseTrail da lista de runs (a API
// manda `stage` nil quando o run está pausado; o trilho então fica sem ▶).
func sessRun(s Sessao) RunSummary {
	return RunSummary{Outcome: "running", Phases: s.Phases, PhaseOk: s.PhaseOk, Paused: s.Paused, Stage: s.Stage}
}

// sessStage: `▶ etapa (agente)`, `‖ pausado` ou "" (sem etapa ou sessão do Claude Code).
func sessStage(s Sessao) string {
	if s.Tipo != "hx" {
		return ""
	}
	if s.Paused {
		return "‖ pausado"
	}
	return stageText(s.Stage)
}

// sessStageW: largura da coluna `etapa` da caixa ⁴ (`▶ validate (valid…`; o resto vai com …).
const sessStageW = 18

func (m model) sessRows() []sessRow {
	p := m.painel
	if p.sessions == nil {
		return nil
	}
	out := make([]sessRow, 0, len(p.sessions.Sessoes))
	for _, s := range p.sessions.Sessoes {
		r := sessRow{s: s, saidaMin: saidaPorMin(s), cacheMin: cachePorMin(s)}
		share := saidaShare(s)
		for _, pt := range p.sessSeries.Pontos {
			if v, ok := pt.PorSessao[s.ID]; ok {
				r.spark = append(r.spark, v.TokensPorMin*share)
			} else {
				r.spark = append(r.spark, math.NaN())
			}
		}
		out = append(out, r)
	}
	return out
}

// compactN: contagem compacta (`950`, `3.0k`, `223k`, `25.9M`).
func compactN(v float64) string {
	switch {
	case v >= 1e6:
		return fmt.Sprintf("%.1fM", v/1e6)
	case v >= 1e4:
		return fmt.Sprintf("%.0fk", v/1e3)
	case v >= 1e3:
		return fmt.Sprintf("%.1fk", v/1e3)
	}
	return fmt.Sprintf("%.0f", v)
}

// fmtMb: `120M`, `1.2G`, `15G`.
func fmtMb(mb float64) string {
	if mb < 1024 {
		return fmt.Sprintf("%.0fM", mb)
	}
	g := mb / 1024
	if g >= 10 {
		return fmt.Sprintf("%.0fG", g)
	}
	return strings.TrimSuffix(fmt.Sprintf("%.1f", g), ".0") + "G"
}

// durCompact: `45s`, `45m`, `3h12m`, `4d10h` (no máximo 5 colunas, nunca truncado).
func durCompact(sec float64) string {
	s := int(sec)
	switch {
	case s >= 86400:
		return fmt.Sprintf("%dd%dh", s/86400, s/3600%24)
	case s >= 3600:
		return fmt.Sprintf("%dh%02dm", s/3600, s/60%60)
	case s >= 60:
		return fmt.Sprintf("%dm", s/60)
	}
	return fmt.Sprintf("%ds", s)
}

func floatPtrVals(pts []SessPonto, f func(SessPonto) *float64) []float64 {
	out := make([]float64, len(pts))
	for i, pt := range pts {
		if v, ok := fv(f(pt)); ok {
			out[i] = v
		} else {
			out[i] = math.NaN()
		}
	}
	return out
}

// sessSummary: texto da borda superior.
func (m model) sessSummary() string {
	p := m.painel
	if p.sessions == nil {
		return ""
	}
	t := p.sessions.Total
	var saida float64
	for _, s := range p.sessions.Sessoes {
		saida += saidaPorMin(s)
	}
	cpu, mem := "—", "—"
	if v, ok := fv(t.CPUPct); ok {
		cpu = fmt.Sprintf("%.0f%%", v)
	}
	if v, ok := fv(t.MemMb); ok {
		mem = fmtMb(v)
		if tot, ok := fv(p.sessions.Maquina.MemTotalMb); ok {
			mem += "/" + fmtMb(tot)
		}
	}
	return fmt.Sprintf("%d ativas · %s tok/min · %s · CPU %s · mem %s", t.Ativas, compactN(saida), custoTotal(p.sessions.Sessoes, t.Usd), cpu, mem)
}

// custoTotal separa o gasto real (runs do hx, pagos por chamada) do equivalente em API das sessões
// do Claude Code, que rodam na assinatura: somar os dois como "US$" fazia US$ 1451 aparecer como
// gasto (visto em 2026-10-05). Sem tipo por sessão, cai no total da API.
func custoTotal(sessoes []Sessao, total float64) string {
	var real, eq float64
	var temHx, temCc bool
	for _, s := range sessoes {
		switch s.Tipo {
		case "hx":
			real += s.Usd
			temHx = true
		case "claude":
			temCc = true
			if s.UsdEquivalente != nil {
				eq += *s.UsdEquivalente
			}
		}
	}
	switch {
	case temHx && temCc:
		return fmt.Sprintf("US$ %.2f + assinatura ≈%s", real, usdCurto(eq))
	case temCc:
		return fmt.Sprintf("assinatura ≈%s", usdCurto(eq))
	case temHx:
		return fmt.Sprintf("US$ %.2f", real)
	default:
		return fmt.Sprintf("US$ %.2f", total)
	}
}

func usdCurto(v float64) string {
	if v >= 100 {
		return fmt.Sprintf("US$ %.0f", v)
	}
	return fmt.Sprintf("US$ %.2f", v)
}

// setSparkLines: sparklines do conjunto (ativas, tokens/min de saída, CPU, memória), empacotadas
// em quantas linhas couberem na largura.
func (m model) setSparkLines(cw int) []string {
	p := m.painel
	pts := p.sessSeries.Pontos
	if len(pts) == 0 || p.sessions == nil {
		return nil
	}
	rows := m.sessRows()
	tok := make([]float64, len(pts))
	for i := range pts {
		for _, r := range rows {
			if i < len(r.spark) && !math.IsNaN(r.spark[i]) {
				tok[i] += r.spark[i]
			}
		}
	}
	t := p.sessions.Total
	cpu, mem := "—", "—"
	if v, ok := fv(t.CPUPct); ok {
		cpu = fmt.Sprintf("%.0f%%", v)
	}
	if v, ok := fv(t.MemMb); ok {
		mem = fmtMb(v)
	}
	ativas := make([]float64, len(pts))
	for i, pt := range pts {
		ativas[i] = float64(pt.Ativas)
	}
	var saida float64
	for _, r := range rows {
		saida += r.saidaMin
	}
	type item struct {
		label, val string
		ser        []float64
	}
	items := []item{
		{"ativas", fmt.Sprint(t.Ativas), ativas},
		{"tok/min", compactN(saida), tok},
		{"CPU", cpu, floatPtrVals(pts, func(x SessPonto) *float64 { return x.CPUPct })},
		{"mem", mem, floatPtrVals(pts, func(x SessPonto) *float64 { return x.MemMb })},
	}
	// Sempre UMA linha (operador, 2026-10-05: com a largura estimada em 8 colunas por rótulo e
	// valor, "50k"/"1.5G" empurravam o `mem` para baixo). A largura dos gráficos sai do texto real;
	// em tela estreita eles encolhem (até sumir), nunca quebram a linha.
	const gap = 2
	texto := 0
	for _, it := range items {
		texto += lipgloss.Width(it.label) + lipgloss.Width(it.val) + 2 // espaços em volta do gráfico
	}
	texto += gap * (len(items) - 1)
	sw := (cw - texto) / len(items)
	if sw > 20 {
		sw = 20
	}
	parts := make([]string, 0, len(items))
	sep := strings.Repeat(" ", gap)
	for _, it := range items {
		if sw >= 1 {
			parts = append(parts, dimS(it.label)+" "+Sparkline(it.ser, sw)+" "+it.val)
		} else {
			// sem espaço para gráfico: só rótulo e valor, separados por um espaço
			parts = append(parts, dimS(it.label)+" "+it.val)
			sep = " "
		}
	}
	// último recurso em tela muito estreita: corta o fim, mas continua uma linha só
	return []string{truncate(strings.Join(parts, sep), cw)}
}

// recentRun: run concluído mostrado no modo `!`.
type recentRun struct {
	project string
	run     RunSummary
}

func (m model) recentRuns() []recentRun {
	var out []recentRun
	for _, pr := range m.projects {
		for _, r := range m.runsByProject[pr.Name] {
			if r.Outcome == "completed" {
				out = append(out, recentRun{project: pr.Name, run: r})
			}
		}
	}
	key := func(r RunSummary) string {
		if r.StartedAt != nil {
			return *r.StartedAt
		}
		return ""
	}
	sort.SliceStable(out, func(i, j int) bool { return key(out[i].run) > key(out[j].run) })
	if len(out) > 50 {
		out = out[:50]
	}
	return out
}

func (m model) sessListLen() int {
	if m.painel.sessRuns {
		return len(m.recentRuns())
	}
	if m.painel.sessions == nil {
		return 0
	}
	return len(m.painel.sessions.Sessoes)
}

// sessView: linhas da caixa ⁴; `pinned` = linhas fixas no topo; `sel` = linha do cursor (-1 = nenhuma).
func (m model) sessView(cw int) (lines []string, pinned, sel int) {
	p := m.painel
	if p.sessRuns {
		return m.recentRunsView(cw)
	}
	if p.sessions == nil {
		if p.sessErr != nil {
			return []string{colorS(colBad, "erro ao carregar sessões: "+p.sessErr.Error())}, 0, -1
		}
		return []string{dimS("carregando…")}, 0, -1
	}
	lines = m.setSparkLines(cw)
	if len(p.sessions.Sessoes) == 0 {
		return append(lines, dimS("(nenhuma sessão ativa)")), len(lines), -1
	}
	// Trilho e etapa só entram com alguma sessão hx (só cc: as colunas de sempre). Ordem de
	// descarte em caixa estreita: trilho, tokens, sparkline, cache, etapa, dur, custo (a etapa diz
	// onde o run está; o trilho é o detalhe que sai primeiro). O nome (coluna flexível) só encolhe
	// depois de tudo isso.
	spec := []tcol{{id: 0, w: 2}, {id: 1, flex: true}}
	temHx := false
	for _, s := range p.sessions.Sessoes {
		temHx = temHx || s.Tipo == "hx"
	}
	if temHx {
		spec = append(spec, tcol{id: 10, w: trailWidth, drop: 10}, tcol{id: 11, w: sessStageW, drop: 6})
	}
	spec = append(spec,
		tcol{id: 2, w: 5, right: true, drop: 3},
		tcol{id: 3, w: 7, right: true},
		tcol{id: 4, w: 8, drop: 8},
		tcol{id: 5, w: 8, right: true, drop: 7},
		tcol{id: 6, w: 18, drop: 9},
		tcol{id: 7, w: 10, right: true, drop: 2},
		tcol{id: 8, w: 5, right: true},
		tcol{id: 9, w: 10, right: true},
	)
	cols := layoutCols(spec, cw-2)
	hdr := []string{"", "sessão", "dur", "saída/m", "", "cache/m", "tok e/s/c", "custo", "CPU", "mem", "trilho", "etapa"}
	hc := make([]tcell, len(hdr))
	for i, h := range hdr {
		hc[i] = tcell{text: h, style: dimS}
	}
	lines = append(lines, "  "+renderRow(cols, hc, false))
	pinned = len(lines)
	rows := m.sessRows()
	idx := clampIdx(p.sessIdx, len(rows))
	sel = -1
	for i, r := range rows {
		s := r.s
		tipo := "hx"
		if s.Tipo == "claude" {
			tipo = "cc"
		}
		name := orDash("")
		base := ""
		if s.Projeto != nil {
			base = *s.Projeto
		}
		if base == "" && s.Worktree != nil {
			base = *s.Worktree
		}
		// hx: o nome curto do run (`run_named` ou derivado, como na lista de runs); sem nome, a tarefa.
		title := s.Tarefa
		if s.Tipo == "hx" && s.Name != "" {
			title = s.Name
		}
		if s.Tipo != "hx" {
			title = s.Titulo
		}
		switch {
		case base != "" && title != "" && title != base:
			name = base + " · " + title
		case base != "":
			name = base
		case title != "":
			name = title
		}
		usd := "assinatura"
		if s.Tipo == "hx" {
			usd = fmt.Sprintf("$%.2f", s.Usd)
		}
		cpu, mem := "—", "—"
		if rc := s.Recursos; rc != nil {
			if v, ok := fv(rc.CPUPct); ok {
				cpu = fmt.Sprintf("%.0f%%", v)
			}
			if v, ok := fv(rc.MemMb); ok {
				mem = fmtMb(v)
				if mx, ok := fv(rc.MemMaxMb); ok {
					mem += "/" + fmtMb(mx)
				}
			}
		}
		t := s.Tokens
		cells := []tcell{
			{text: tipo, style: dimS}, {text: name}, {text: durCompact(s.DuracaoS)},
			{text: compactN(r.saidaMin), style: func(x string) string { return lipgloss.NewStyle().Bold(true).Render(x) }},
			{text: Sparkline(r.spark, 8)},
			{text: compactN(r.cacheMin), style: dimS},
			{text: compactN(t.Entrada) + "/" + compactN(t.Saida) + "/" + compactN(t.CacheLeitura+t.CacheCriacao), style: dimS},
			{text: usd, style: dimS}, {text: cpu}, {text: mem},
			{}, {text: sessStage(s)},
		}
		if s.Tipo == "hx" {
			cells[10] = tcell{text: phaseTrail(sessRun(s), trailWidth)}
			if s.Paused {
				cells[11].style = styleFn(colWarn)
			} else {
				cells[11].style = styleFn(colRunning)
			}
		}
		if i == idx {
			mark := " "
			if p.focus == boxSessoes {
				mark = "›"
			}
			lines = append(lines, styleSelected.Render(mark+" "+renderRow(cols, cells, true)))
			sel = len(lines) - 1
		} else {
			lines = append(lines, "  "+renderRow(cols, cells, false))
		}
	}
	return lines, pinned, sel
}

func (m model) recentRunsView(cw int) (lines []string, pinned, sel int) {
	p := m.painel
	runs := m.recentRuns()
	if len(runs) == 0 {
		if !m.projectsLoaded {
			return []string{dimS("carregando runs…")}, 0, -1
		}
		return []string{dimS("(nenhum run concluído)")}, 0, -1
	}
	// O trilho final (✓/✗ por fase) é o primeiro a sair em caixa estreita.
	cols := layoutCols([]tcol{
		{id: 0, w: 2},
		{id: 1, w: 12, drop: 4},
		{id: 2, w: 11, drop: 3},
		{id: 7, w: trailWidth, drop: 5},
		{id: 3, w: 7, right: true, drop: 2},
		{id: 4, w: 9, right: true},
		{id: 5, w: 7, right: true, drop: 1},
		{id: 6, flex: true},
	}, cw-2)
	hdr := []string{"", "projeto", "início", "dur", "custo", "tokens", "nome", "trilho"}
	hc := make([]tcell, len(hdr))
	for i, h := range hdr {
		hc[i] = tcell{text: h, style: dimS}
	}
	lines = append(lines, "  "+renderRow(cols, hc, false))
	idx := clampIdx(p.sessIdx, len(runs))
	sel = -1
	for i, r := range runs {
		cells := []tcell{
			{text: "✓", style: styleFn(colLabel)}, {text: r.project, style: dimS}, {text: formatLocal(r.run.StartedAt)},
			{text: durCompact(r.run.ElapsedS)}, {text: formatUSD(r.run.UsdEquivalent)}, {text: formatTokens(r.run.Tokens), style: dimS},
			{text: runName(r.run)},
			{text: phaseTrail(r.run, trailWidth)},
		}
		if i == idx {
			mark := " "
			if p.focus == boxSessoes {
				mark = "›"
			}
			lines = append(lines, styleSelected.Render(mark+" "+renderRow(cols, cells, true)))
			sel = len(lines) - 1
		} else {
			lines = append(lines, "  "+renderRow(cols, cells, false))
		}
	}
	return lines, 1, sel
}

func (m model) sessoesLines(cw int) []string {
	l, _, _ := m.sessView(cw)
	return l
}

func (m model) sessoesCount() string {
	if m.painel.sessRuns {
		return colorS(colLabel, fmt.Sprintf("%d concluídos", len(m.recentRuns())))
	}
	return colorS(colLabel, m.sessSummary())
}

func (m model) sessCursorLabel() string {
	n := m.sessListLen()
	sel := 0
	if n > 0 {
		sel = clampIdx(m.painel.sessIdx, n) + 1
	}
	return colorS(colLabel, fmt.Sprintf("%d/%d", sel, n))
}

// openRunDetailFor abre o detalhe F3d do run (a tela de runs fica atrás; Esc volta ao painel).
func (m model) openRunDetailFor(project, runID string) (tea.Model, tea.Cmd) {
	pi := -1
	for i, pr := range m.projects {
		if pr.Name == project {
			pi = i
		}
	}
	if pi < 0 {
		return m.warn("projeto " + project + " não encontrado na API de runs")
	}
	m.projectFilter, m.runFilter, m.onlyFailures = "", "", false
	m.projectIdx = pi
	ri := -1
	// Índice na lista visível (com o agrupamento por branch ligado, a ordem não é a da API).
	for i, r := range m.visibleRuns() {
		if r.RunID == runID {
			ri = i
		}
	}
	if ri < 0 {
		return m.warn("run " + runID + " ainda não carregado em " + project + " (r abre a tela de runs)")
	}
	m.runIdx = ri
	m.focus = focusRuns
	m.screen = screenDetail
	m.detailFromPainel = true
	m.detailTab = 0
	m.detailFilter, m.detailFiltering, m.detailFilterDraft = "", false, ""
	m.detailSelectedSeq, m.detailSelSep, m.detailCollapsed = 0, 0, nil
	m.stepSel, m.detailAutoTab = 0, true
	m.detailRequestedAt = m.painelNow()
	m.detail, m.detailFor, m.detailErr = nil, "", nil
	return m, m.fetchDetailForSelection()
}

// onSessaoEnter: Enter na caixa ⁴. Sessão hx → detalhe do run; sessão cc → aviso.
func (m model) onSessaoEnter() (tea.Model, tea.Cmd) {
	p := m.painel
	if p.sessRuns {
		runs := m.recentRuns()
		if len(runs) == 0 {
			return m, nil
		}
		r := runs[clampIdx(p.sessIdx, len(runs))]
		return m.openRunDetailFor(r.project, r.run.RunID)
	}
	rows := m.sessRows()
	if len(rows) == 0 {
		return m, nil
	}
	s := rows[clampIdx(p.sessIdx, len(rows))].s
	if s.Tipo != "hx" {
		return m.warn("Sessão do Claude Code não tem detalhe: Enter só abre runs do hx (r = tela de runs)")
	}
	if s.Projeto == nil {
		return m.warn("sessão hx " + s.ID + " sem projeto: não dá para abrir o run")
	}
	return m.openRunDetailFor(*s.Projeto, s.ID)
}

// sessSelCC: a linha selecionada em ⁴sessões é uma sessão do Claude Code (não abre detalhe).
func (m model) sessSelCC() bool {
	if m.painel.sessRuns {
		return false
	}
	rows := m.sessRows()
	if len(rows) == 0 {
		return false
	}
	return rows[clampIdx(m.painel.sessIdx, len(rows))].s.Tipo != "hx"
}
