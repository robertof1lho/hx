// Aba "etapas" do detalhe do run: um card por etapa num trilho vertical (fase do workflow, ou
// delegação num run agêntico), com o que a etapa fez — agentes, modelos, chamadas, ferramentas,
// tokens, custo, erros — e o que decidiu: os portões, o veredito e os juízes da revisão, o laço de
// correção e a próxima fase (→, ou ↻ quando o laço volta a uma fase anterior). Na tela larga, à
// direita, os eventos da etapa selecionada. Num run agêntico o trilho é a árvore das delegações
// (gerente → implementer → reviewer, filhos recuados com ├─ └─ │ e irmãos paralelos com ∥). Dados de `steps` (src/sources/steps.ts); cor sempre
// acompanhada de símbolo (NO_COLOR continua legível).
package main

import (
	"fmt"
	"strings"
	"time"

	"github.com/charmbracelet/lipgloss"
)

// stepsTab é o índice da aba "etapas" em detailTabs.
const stepsTab = 7

// stepsRailMax: largura máxima do trilho de cards na tela larga.
const stepsRailMax = 72

var circled = []string{"①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩", "⑪", "⑫", "⑬", "⑭", "⑮", "⑯", "⑰", "⑱", "⑲", "⑳"}

func stepNumber(i int) string {
	if i >= 1 && i <= len(circled) {
		return circled[i-1]
	}
	return fmt.Sprintf("(%d)", i)
}

var (
	colOk      = lipgloss.Color("2")
	colRunning = lipgloss.Color("6")
)

func gateMark(status string) string {
	switch status {
	case "ok":
		return colorS(colOk, "✓")
	case "failed":
		return colorS(colBad, "✗")
	default:
		return dimS("–")
	}
}

func stepDurationText(s RunStep, now time.Time) string {
	if s.DurationMs != nil {
		return formatDuration(*s.DurationMs / 1000)
	}
	if start, err := time.Parse(time.RFC3339Nano, s.Start); err == nil && !now.Before(start) {
		return "há " + formatDuration(now.Sub(start).Seconds())
	}
	return ""
}

// stepStatusLabel: o símbolo e a duração no canto direito do card (✓ 6m12s · ✗ 48s · ▶ há 2m).
func stepStatusLabel(s RunStep, now time.Time) string {
	d := stepDurationText(s, now)
	switch s.Status {
	case "ok":
		return " " + colorS(colOk, "✓") + " " + d + " "
	case "failed":
		return " " + colorS(colBad, "✗") + " " + d + " "
	default:
		return " " + colorS(colRunning, "▶") + " " + d + " "
	}
}

func stepTitle(s RunStep) string {
	t := stepNumber(s.Index) + " " + s.Name
	if s.Parallel != nil {
		t = "∥ " + t
	}
	if s.Kind == "delegate" {
		t += dimS(" · delegação")
	}
	if s.Correction != nil && *s.Correction > 0 {
		t += dimS(fmt.Sprintf(" · laço %d", *s.Correction))
	}
	return " " + lipgloss.NewStyle().Bold(true).Render(t) + " "
}

// stepNextLabel: a próxima fase no canto inferior direito (→ VALIDATE, ↻ VALIDATE, → fim).
func stepNextLabel(s RunStep) string {
	if s.Next == nil {
		return ""
	}
	switch *s.Next {
	case "DONE":
		return " " + dimS("→ fim") + " "
	case "FAIL":
		return " " + colorS(colBad, "→ falhou") + " "
	}
	if s.LoopBack {
		return " " + colorS(colWarn, "↻ "+*s.Next) + " "
	}
	return " " + dimS("→ "+*s.Next) + " "
}

// stepTimeRange: quando a etapa rodou, no relógio local (canto inferior esquerdo):
// `20:09:00 → 20:11:04`, ou `20:09:30 → agora` na etapa em andamento.
func stepTimeRange(s RunStep) string {
	from := eventLocalTime(s.Start)
	to := "agora"
	if s.End != nil {
		to = eventLocalTime(*s.End)
	}
	return " " + dimS(from+" → "+to) + " "
}

func joinNonEmpty(parts []string, sep string) string {
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if p != "" {
			out = append(out, p)
		}
	}
	return strings.Join(out, sep)
}

// stepCardBody: as linhas de dentro do card; `compact` (tela estreita) fica com o essencial.
func stepCardBody(s RunStep, compact bool) []string {
	var lines []string
	who := joinNonEmpty([]string{strings.Join(s.Agents, ", "), strings.Join(s.Models, ", ")}, " · ")
	if who != "" {
		lines = append(lines, who)
	}
	var nums []string
	if s.LlmCalls > 0 {
		nums = append(nums, plural(s.LlmCalls, "chamada LLM", "chamadas LLM"))
	}
	if s.ToolCalls > 0 {
		nums = append(nums, plural(s.ToolCalls, "ferramenta", "ferramentas"))
	}
	if tok := s.InTokens + s.OutTokens; tok > 0 {
		nums = append(nums, formatTokens(tok)+" tok")
	}
	if s.Usd > 0 {
		nums = append(nums, formatUSD(s.Usd))
	}
	if len(nums) > 0 && !compact {
		lines = append(lines, dimS(strings.Join(nums, " · ")))
	}
	if b := stepBaselineLine(s, compact); b != "" {
		lines = append(lines, b)
	}
	if len(s.Gates) > 0 {
		parts := make([]string, 0, len(s.Gates))
		for _, g := range s.Gates {
			parts = append(parts, g.Name+" "+gateMark(g.Status))
		}
		lines = append(lines, strings.Join(parts, "   "))
	}
	if f := s.Failure; f != nil {
		excerpt := strings.Split(f.Excerpt, "\n")
		if compact && len(excerpt) > 1 {
			excerpt = excerpt[:1]
		}
		for i, l := range excerpt {
			if i == 0 {
				lines = append(lines, colorS(colBad, "✗ "+f.Gate+": "+l))
			} else {
				lines = append(lines, colorS(colBad, "  "+l))
			}
		}
	}
	if len(s.FixedGates) > 0 {
		lines = append(lines, colorS(colOk, "✓ o laço consertou: "+strings.Join(s.FixedGates, ", ")))
	}
	if r := s.Review; r != nil {
		verdict := colorS(colOk, "✓ aprovado")
		if !r.Approved {
			verdict = colorS(colBad, "✗ reprovado")
		}
		parts := []string{verdict}
		if len(r.Judges) > 0 {
			js := make([]string, 0, len(r.Judges))
			for _, j := range r.Judges {
				mark := colorS(colOk, "✓")
				if !j.Ok {
					mark = colorS(colBad, "✗")
				}
				js = append(js, j.Name+" "+mark)
			}
			parts = append(parts, "painel: "+strings.Join(js, " · "))
		}
		if c := r.Criteria; c != nil && c.Total > 0 {
			parts = append(parts, fmt.Sprintf("critérios %d/%d", c.Total-c.Failing, c.Total))
		}
		lines = append(lines, strings.Join(parts, " · "))
	}
	if s.Errors > 0 {
		e := "✗ " + plural(s.Errors, "erro", "erros")
		if s.FirstError != nil && !compact {
			e += " · " + *s.FirstError
		}
		lines = append(lines, colorS(colBad, e))
	}
	if len(lines) == 0 {
		lines = append(lines, dimS("sem chamadas nesta etapa"))
	}
	return lines
}

// stepCard desenha o card de uma etapa com largura `w` (bordas incluídas).
func stepCard(s RunStep, w int, selected, compact bool, now time.Time) []string {
	body := stepCardBody(s, compact)
	title := stepTitle(s)
	if selected { // cor sempre com símbolo: a seleção continua visível com NO_COLOR
		title = colorS(colFocus, "▸") + title
	}
	top := borderLabels{left: title, right: stepStatusLabel(s, now)}
	bottom := borderLabels{left: stepTimeRange(s), right: stepNextLabel(s)}
	return frameBox(w, len(body)+2, top, bottom, body, selected || s.Status == "running")
}

// stepsRail: o trilho de cards (com `│` entre eles) em exatamente `height` linhas, rolado para o
// card selecionado aparecer inteiro. Com delegações, o trilho é a árvore (stepsTreeLines).
func stepsRail(steps []RunStep, w, height, sel int, compact bool, now time.Time) []string {
	var lines []string
	selStart, selEnd := 0, 0
	if isDelegationTree(steps) {
		lines, selStart, selEnd = stepsTreeLines(steps, w, sel, compact, now)
	} else {
		for i, s := range steps {
			if i > 0 {
				lines = append(lines, padRight(strings.Repeat(" ", w/2)+dimS("│"), w))
			}
			if i == sel {
				selStart = len(lines)
			}
			lines = append(lines, stepCard(s, w, i == sel, compact, now)...)
			if i == sel {
				selEnd = len(lines)
			}
		}
	}
	off := 0
	if selEnd > height {
		off = selEnd - height
	}
	if selStart < off {
		off = selStart
	}
	out := make([]string, 0, height)
	for i := off; i < len(lines) && len(out) < height; i++ {
		out = append(out, lines[i])
	}
	for len(out) < height {
		out = append(out, "")
	}
	return out
}

// isDelegationTree: as etapas são delegações (run agêntico); fases seguem no trilho reto.
func isDelegationTree(steps []RunStep) bool {
	for _, s := range steps {
		if s.Kind != "delegate" {
			return false
		}
	}
	return len(steps) > 0
}

// stepsTreeMinCard: largura mínima de um card na árvore; abaixo dela o recuo por nível encolhe.
const stepsTreeMinCard = 28

// stepsTreeLines desenha a árvore de delegações: a raiz (o gerente) no topo e cada etapa recuada
// pela profundidade, presa à mãe por ├── (tem irmão abaixo) ou └── (último), com │ seguindo pela
// lateral enquanto houver irmãos de algum ancestral por vir. Devolve as linhas e onde começa e
// termina o card selecionado.
func stepsTreeLines(steps []RunStep, w, sel int, compact bool, now time.Time) ([]string, int, int) {
	n := len(steps)
	byIndex := make(map[int]int, n)
	maxDepth, anyParallel := 1, false
	for i, s := range steps {
		byIndex[s.Index] = i
		maxDepth = max(maxDepth, treeDepth(s))
		anyParallel = anyParallel || s.Parallel != nil
	}
	// last[i]: nenhuma etapa depois dela tem a mesma mãe.
	last := make([]bool, n)
	seen := map[int]bool{} // mães (0 = o gerente) que já têm um filho mais abaixo
	for i := n - 1; i >= 0; i-- {
		p := parentKey(steps[i])
		last[i] = !seen[p]
		seen[p] = true
	}
	unit := 3
	for unit > 1 && w-unit*maxDepth < stepsTreeMinCard {
		unit--
	}
	col := func(open bool) string { // a coluna de um ancestral: │ se ainda vem irmão dele
		if open {
			return dimS("│") + strings.Repeat(" ", unit-1)
		}
		return strings.Repeat(" ", unit)
	}
	// ancestors(i): as colunas dos níveis acima da etapa i (do gerente para baixo, sem ela).
	ancestors := func(i int) string {
		var chain []bool
		for p := steps[i].Parent; p != nil; {
			j, ok := byIndex[*p]
			if !ok {
				break
			}
			chain = append(chain, !last[j])
			p = steps[j].Parent
		}
		var b strings.Builder
		for k := len(chain) - 1; k >= 0; k-- {
			b.WriteString(col(chain[k]))
		}
		return b.String()
	}
	root := dimS("● gerente")
	if anyParallel {
		root += dimS("   ∥ = em paralelo")
	}
	lines := []string{padRight(fit(root, w), w)}
	selStart, selEnd := 0, 0
	for i, s := range steps {
		pre := ancestors(i)
		lines = append(lines, padRight(pre+dimS("│"), w))
		branch, rest := "├", dimS("│")+strings.Repeat(" ", unit-1)
		if last[i] {
			branch, rest = "└", strings.Repeat(" ", unit)
		}
		gutter := lipgloss.Width(pre) + unit
		card := stepCard(s, max(4, w-gutter), i == sel, compact, now)
		if i == sel {
			selStart = len(lines)
		}
		for k, c := range card {
			if k == 0 {
				lines = append(lines, pre+dimS(branch+strings.Repeat("─", unit-1))+c)
			} else {
				lines = append(lines, pre+rest+c)
			}
		}
		if i == sel {
			selEnd = len(lines)
		}
	}
	return lines, selStart, selEnd
}

// treeDepth: a profundidade da etapa na árvore (fixtures antigas sem `depth` contam como 1).
func treeDepth(s RunStep) int {
	return max(1, s.Depth)
}

func parentKey(s RunStep) int {
	if s.Parent == nil {
		return 0
	}
	return *s.Parent
}

// stepWindow: os eventos da linha do tempo dentro da janela da etapa ([início, fim]; aberta = até agora).
func stepWindow(events []TimelineEvent, s RunStep) []TimelineEvent {
	start, err := time.Parse(time.RFC3339Nano, s.Start)
	if err != nil {
		return nil
	}
	var end time.Time
	open := s.End == nil
	if !open {
		if end, err = time.Parse(time.RFC3339Nano, *s.End); err != nil {
			return nil
		}
	}
	var out []TimelineEvent
	for _, e := range events {
		ts, err := time.Parse(time.RFC3339Nano, e.Ts)
		if err != nil || ts.Before(start) || (!open && ts.After(end)) {
			continue
		}
		if s.Kind == "delegate" && e.Agent != "" && e.Agent != s.Name {
			continue
		}
		out = append(out, e)
	}
	return out
}

func (m model) detailSteps() []RunStep {
	if m.detail == nil || m.detailFor != m.currentRunID() {
		return nil
	}
	return m.detail.Steps
}

func (m model) stepSelIndex(n int) int {
	if n == 0 {
		return -1
	}
	return clampIdx(m.stepSel, n)
}

// renderStepsBody: o corpo da aba "etapas", com a mesma altura dos outros corpos do detalhe.
func (m model) renderStepsBody() string {
	steps := m.detailSteps()
	contentW := m.width
	if contentW > maxContentWidth {
		contentW = maxContentWidth
	}
	height := m.detailRows() + 3
	if len(steps) == 0 {
		msg := "este run não tem etapas (fases de workflow ou delegações): veja a aba 1 tudo"
		return strings.Join(frameBox(contentW, height, borderLabels{left: " etapas "}, borderLabels{}, []string{dimS(msg)}, true), "\n")
	}
	sel := m.stepSelIndex(len(steps))
	now := m.clock()
	if m.width < narrowWidth {
		return strings.Join(stepsRail(steps, contentW, height, sel, true, now), "\n")
	}
	railW := clamp(contentW*55/100, 40, stepsRailMax)
	rightW := contentW - railW - 1
	rail := stepsRail(steps, railW, height, sel, false, now)
	s := steps[sel]
	events := stepWindow(m.detail.Timeline, s)
	inner := rightW - 2
	body := make([]string, 0, len(events))
	for _, e := range events {
		line := formatDetailEventLine(e, inner)
		if isErrorEvent(e) {
			line = styleFailed.Render(line)
		}
		body = append(body, line)
	}
	if len(body) > height-2 {
		body = body[len(body)-(height-2):] // o mais recente fica à vista
	}
	if len(body) == 0 {
		body = []string{dimS("nenhum evento nesta etapa")}
	}
	top := borderLabels{left: " eventos da etapa " + stepNumber(s.Index) + " " + s.Name + " ", right: dimS(fmt.Sprintf(" %d ", len(events)))}
	bottom := borderLabels{left: dimS(" j/k etapa · Enter abre na aba tudo ")}
	right := frameBox(rightW, height, top, bottom, body, false)
	rows := make([]string, height)
	for i := 0; i < height; i++ {
		rows[i] = padRight(rail[i], railW) + " " + right[i]
	}
	out := strings.Join(rows, "\n")
	if m.width > contentW {
		out = lipgloss.PlaceHorizontal(m.width, lipgloss.Center, out)
	}
	return out
}

// hasPhaseSteps: run de workflow com fases — a aba "etapas" abre por padrão.
func hasPhaseSteps(steps []RunStep) bool {
	for _, s := range steps {
		if s.Kind == "phase" {
			return true
		}
	}
	return false
}

// applyAutoTab: na primeira carga do detalhe de um run de workflow, abre na aba "etapas".
func (m model) applyAutoTab() model {
	if !m.detailAutoTab || m.detail == nil || m.detailFor != m.currentRunID() {
		return m
	}
	m.detailAutoTab = false
	if m.detailTab == 0 && hasPhaseSteps(m.detail.Steps) {
		m.detailTab = stepsTab
		m.stepSel = len(m.detail.Steps) - 1 // a etapa mais recente
	}
	return m
}

// onStepsKey: teclas da aba "etapas" (as demais caem no tratamento comum do detalhe).
func (m model) onStepsKey(key string) (model, bool) {
	steps := m.detailSteps()
	n := len(steps)
	switch key {
	case "j", "down":
		if n > 0 {
			m.stepSel = clampIdx(m.stepSel+1, n)
		}
		return m, true
	case "k", "up":
		if n > 0 {
			m.stepSel = clampIdx(m.stepSel-1, n)
		}
		return m, true
	case "g":
		m.stepSel = 0
		return m, true
	case "G":
		m.stepSel = max(0, n-1)
		return m, true
	case "enter":
		if n == 0 {
			return m, true
		}
		events := stepWindow(m.detail.Timeline, steps[m.stepSelIndex(n)])
		m.detailTab = 0
		m.detailFilter = ""
		if len(events) > 0 {
			m.detailSelectedSeq = events[0].Seq
		}
		return m, true
	}
	return m, false
}

// trailWidth: colunas do mini-trilho na lista de runs.
const trailWidth = 9 // a largura da antiga coluna "última fase"

// phaseTrail: o fluxo do run numa coluna fixa — inicial de cada fase com ✓/✗ (I✓V✗C✓V✓R✓) e, num
// run vivo, a etapa atual com ▶. Não cabe: ficam as mais recentes, com … na frente. Sem fases
// (run agêntico): a coluna fica em branco.
func phaseTrail(r RunSummary, width int) string {
	type mark struct{ text, plain string }
	var marks []mark
	for i, p := range r.Phases {
		ok := i >= len(r.PhaseOk) || r.PhaseOk[i]
		letter := initialOf(p)
		if ok {
			marks = append(marks, mark{letter + colorS(colOk, "✓"), letter + "✓"})
		} else {
			marks = append(marks, mark{letter + colorS(colBad, "✗"), letter + "✗"})
		}
	}
	if r.Outcome == "running" && !r.Paused && r.Stage != nil && r.Stage.Stage != "" {
		letter := initialOf(r.Stage.Stage)
		marks = append(marks, mark{letter + colorS(colRunning, "▶"), letter + "▶"})
	}
	// Do fim para o começo, enquanto couber (reservando 1 coluna para o … quando faltar espaço).
	used, from := 0, len(marks)
	for from > 0 {
		w := lipgloss.Width(marks[from-1].plain)
		limit := width
		if from-1 > 0 {
			limit = width - 1
		}
		if used+w > limit {
			break
		}
		used += w
		from--
	}
	var b strings.Builder
	if from > 0 {
		b.WriteString(dimS("…"))
		used++
	}
	for _, m := range marks[from:] {
		b.WriteString(m.text)
	}
	return b.String() + strings.Repeat(" ", max(0, width-used))
}

func initialOf(phase string) string {
	for _, r := range phase {
		return strings.ToUpper(string(r))
	}
	return "?"
}
