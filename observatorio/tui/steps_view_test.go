package main

import (
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/lipgloss"
)

func strp(s string) *string   { return &s }
func f64p(v float64) *float64 { return &v }
func intp(v int) *int         { return &v }
func boolp(v bool) *bool      { return &v }
func stepsNow() time.Time     { return time.Date(2026, 10, 19, 12, 10, 0, 0, time.UTC) }
func withSteps(m model, d RunDetail) model {
	m.detail = &d
	return m
}

// Uma correção completa: VALIDATE ✗ → CORRECT (laço 1, ↻ VALIDATE) → VALIDATE ✓ → REVIEW com painel.
func correctionSteps() []RunStep {
	return []RunStep{
		{Index: 1, Name: "IMPLEMENT", Kind: "phase", Status: "ok", Start: "2026-10-19T12:00:00Z", End: strp("2026-10-19T12:06:00Z"), DurationMs: f64p(360000), Next: strp("VALIDATE"),
			Agents: []string{"main"}, Models: []string{"claude-opus-5-5"}, LlmCalls: 23, ToolCalls: 41, InTokens: 150000, OutTokens: 32000, Usd: 1.4,
			Errors: 1, FirstError: strp("run_command: BLOCKED: fora da allowlist")},
		{Index: 2, Name: "VALIDATE", Kind: "phase", Status: "failed", Start: "2026-10-19T12:06:00Z", End: strp("2026-10-19T12:06:48Z"), DurationMs: f64p(48000), Next: strp("CORRECT"),
			Gates: []StepGate{{"tipos", "ok"}, {"lint", "ok"}, {"testes", "failed"}, {"wiki", "skip"}}, ValidationPassed: boolp(false)},
		{Index: 3, Name: "CORRECT", Kind: "phase", Status: "ok", Start: "2026-10-19T12:06:48Z", End: strp("2026-10-19T12:08:51Z"), DurationMs: f64p(123000), Next: strp("VALIDATE"), LoopBack: true,
			Agents: []string{"main"}, Correction: intp(1), LlmCalls: 4},
		{Index: 4, Name: "VALIDATE", Kind: "phase", Status: "ok", Start: "2026-10-19T12:08:51Z", End: strp("2026-10-19T12:09:30Z"), DurationMs: f64p(39000), Next: strp("REVIEW"),
			Gates: []StepGate{{"tipos", "ok"}, {"testes", "ok"}}, ValidationPassed: boolp(true)},
		{Index: 5, Name: "REVIEW", Kind: "phase", Status: "running", Start: "2026-10-19T12:09:30Z",
			Agents: []string{"reviewer"}, Models: []string{"gpt-5.5"}, LlmCalls: 2,
			Review: &StepReview{Approved: false, Judges: []StepJudge{{"gpt-5.5", true}, {"gemini-3-pro", false}}, Criteria: &StepCriteria{Total: 7, Failing: 1}}},
	}
}

func TestStepCardShowsWhatEachStepDecided(t *testing.T) {
	steps := correctionSteps()
	now := stepsNow()
	impl := strings.Join(stepCard(steps[0], 70, false, false, now), "\n")
	for _, want := range []string{"① IMPLEMENT", "✓ 6m", "main · claude-opus-5-5", "23 chamadas LLM", "41 ferramentas", "→ VALIDATE", "✗ 1 erro · run_command: BLOCKED"} {
		if !strings.Contains(impl, want) {
			t.Fatalf("card IMPLEMENT sem %q:\n%s", want, impl)
		}
	}
	val := strings.Join(stepCard(steps[1], 70, false, false, now), "\n")
	for _, want := range []string{"② VALIDATE", "✗ 48s", "tipos ✓", "testes ✗", "wiki –", "→ CORRECT"} {
		if !strings.Contains(val, want) {
			t.Fatalf("card VALIDATE sem %q:\n%s", want, val)
		}
	}
	cor := strings.Join(stepCard(steps[2], 70, false, false, now), "\n")
	if !strings.Contains(cor, "laço 1") || !strings.Contains(cor, "↻ VALIDATE") {
		t.Fatalf("card CORRECT sem o laço e a volta:\n%s", cor)
	}
	rev := strings.Join(stepCard(steps[4], 70, false, false, now), "\n")
	for _, want := range []string{"⑤ REVIEW", "▶ há 30s", "✗ reprovado", "painel: gpt-5.5 ✓ · gemini-3-pro ✗", "critérios 6/7"} {
		if !strings.Contains(rev, want) {
			t.Fatalf("card REVIEW sem %q:\n%s", want, rev)
		}
	}
}

func TestStepCardsNeverExceedWidth(t *testing.T) {
	steps := correctionSteps()
	for _, w := range []int{40, 56, 72} {
		for _, compact := range []bool{true, false} {
			for _, s := range steps {
				for _, line := range stepCard(s, w, true, compact, stepsNow()) {
					if lipgloss.Width(line) != w {
						t.Fatalf("card %s (w=%d compact=%v) com linha de %d colunas: %q", s.Name, w, compact, lipgloss.Width(line), line)
					}
				}
			}
		}
	}
}

func TestStepsRailScrollsToSelectedCard(t *testing.T) {
	steps := correctionSteps()
	rail := stepsRail(steps, 60, 12, 4, false, stepsNow())
	if len(rail) != 12 {
		t.Fatalf("o trilho deveria ter exatamente 12 linhas, veio %d", len(rail))
	}
	joined := strings.Join(rail, "\n")
	if !strings.Contains(joined, "⑤ REVIEW") || strings.Contains(joined, "① IMPLEMENT") {
		t.Fatalf("o trilho deveria rolar até o card selecionado:\n%s", joined)
	}
}

func TestStepsTabOnRealWorkflowFixture(t *testing.T) {
	m := openDetail(t, 160, 50, runApproved)
	d := loadDetailFixture(t, "run-workflow-fases.json")
	if len(d.Steps) != 3 {
		t.Fatalf("a fixture real deveria ter 3 etapas, veio %d", len(d.Steps))
	}
	m = withSteps(m, d)
	m = pressAll(m, "8")
	view := m.View()
	for _, want := range []string{"① IMPLEMENT", "② VALIDATE", "③ REVIEW", "testes ✓", "tipos ✓", "✓ aprovado", "eventos da etapa"} {
		if !strings.Contains(view, want) {
			t.Fatalf("aba etapas sem %q:\n%s", want, view)
		}
	}
	for i, line := range strings.Split(view, "\n") {
		if lipgloss.Width(line) > 160 {
			t.Fatalf("linha %d passa da largura (%d): %q", i, lipgloss.Width(line), line)
		}
	}
}

func TestStepsTabKeysMoveAndOpenInTimeline(t *testing.T) {
	m := openDetail(t, 160, 50, runApproved)
	m = withSteps(m, loadDetailFixture(t, "run-workflow-fases.json"))
	m = pressAll(m, "8", "g")
	if m.stepSel != 0 || !strings.Contains(m.View(), "eventos da etapa ① IMPLEMENT") {
		t.Fatalf("g deveria selecionar a 1ª etapa (sel=%d)", m.stepSel)
	}
	m = pressAll(m, "j", "j", "j")
	if m.stepSel != 2 {
		t.Fatalf("j deveria parar na última etapa (sel=%d)", m.stepSel)
	}
	m = pressAll(m, "k")
	if m.stepSel != 1 {
		t.Fatalf("k deveria voltar uma etapa (sel=%d)", m.stepSel)
	}
	m = pressAll(m, "enter")
	if m.detailTab != 0 || m.detailSelectedSeq == 0 {
		t.Fatalf("Enter deveria abrir a etapa na aba tudo com um evento dela selecionado (tab=%d seq=%d)", m.detailTab, m.detailSelectedSeq)
	}
}

func TestStepsTabNarrowUsesCompactCards(t *testing.T) {
	m := openDetail(t, 80, 40, runApproved)
	m = withSteps(m, loadDetailFixture(t, "run-workflow-fases.json"))
	view := pressAll(m, "8").View()
	if strings.Contains(view, "eventos da etapa") {
		t.Fatalf("tela estreita não tem a caixa de eventos:\n%s", view)
	}
	for i, line := range strings.Split(view, "\n") {
		if lipgloss.Width(line) > 80 {
			t.Fatalf("linha %d passa de 80 colunas (%d): %q", i, lipgloss.Width(line), line)
		}
	}
}

func TestAutoTabOpensStepsOnlyForWorkflowRuns(t *testing.T) {
	m := openDetail(t, 160, 50, runApproved)
	m = withSteps(m, loadDetailFixture(t, "run-workflow-fases.json"))
	m.detailTab, m.detailAutoTab = 0, true
	m = m.applyAutoTab()
	if m.detailTab != stepsTab || m.stepSel != 2 {
		t.Fatalf("run de workflow deveria abrir em etapas na mais recente (tab=%d sel=%d)", m.detailTab, m.stepSel)
	}
	m = withSteps(m, loadDetailFixture(t, "run-agentico.json"))
	m.detailTab, m.detailAutoTab = 0, true
	m = m.applyAutoTab()
	if m.detailTab != 0 {
		t.Fatalf("run agêntico continua abrindo em tudo (tab=%d)", m.detailTab)
	}
}

func TestStepsTabWithoutStepsExplains(t *testing.T) {
	m := openDetail(t, 120, 40, runApproved)
	d := *m.detail
	d.Steps = nil
	m = withSteps(m, d)
	if v := pressAll(m, "8").View(); !strings.Contains(v, "este run não tem etapas") {
		t.Fatalf("sem etapas, a aba deveria explicar:\n%s", v)
	}
}

func TestSelectedStepCardHasMarkerWithoutColor(t *testing.T) {
	s := correctionSteps()[0]
	on := strings.Join(stepCard(s, 60, true, false, stepsNow()), "\n")
	off := strings.Join(stepCard(s, 60, false, false, stepsNow()), "\n")
	if !strings.Contains(on, "▸") || strings.Contains(off, "▸") {
		t.Fatalf("só o card selecionado leva ▸:\n%s\n%s", on, off)
	}
}

func TestStepCardShowsWhenItRan(t *testing.T) {
	steps := correctionSteps()
	done := strings.Join(stepCard(steps[0], 70, false, false, stepsNow()), "\n")
	if !strings.Contains(done, eventLocalTime(steps[0].Start)+" → "+eventLocalTime(*steps[0].End)) {
		t.Fatalf("card concluído sem início → fim:\n%s", done)
	}
	if strings.Contains(done, "█") || strings.Contains(done, "%") {
		t.Fatalf("a barra de fatia do tempo saiu do card:\n%s", done)
	}
	running := strings.Join(stepCard(steps[4], 70, false, true, stepsNow()), "\n")
	if !strings.Contains(running, eventLocalTime(steps[4].Start)+" → agora") {
		t.Fatalf("etapa em andamento sem início → agora:\n%s", running)
	}
}

func TestValidateCardShowsWhatFailedAndWhatTheLoopFixed(t *testing.T) {
	steps := correctionSteps()
	steps[1].Failure = &StepFailure{Gate: "testes", Excerpt: "(fail) setup > menu\nExpected: 3\nReceived: 2"}
	steps[3].FixedGates = []string{"testes"}
	val := strings.Join(stepCard(steps[1], 70, false, false, stepsNow()), "\n")
	for _, want := range []string{"✗ testes: (fail) setup > menu", "Expected: 3", "Received: 2"} {
		if !strings.Contains(val, want) {
			t.Fatalf("card VALIDATE sem %q:\n%s", want, val)
		}
	}
	compact := strings.Join(stepCard(steps[1], 50, false, true, stepsNow()), "\n")
	if strings.Contains(compact, "Expected: 3") {
		t.Fatalf("card compacto mostra só a 1ª linha da falha:\n%s", compact)
	}
	fixed := strings.Join(stepCard(steps[3], 70, false, false, stepsNow()), "\n")
	if !strings.Contains(fixed, "✓ o laço consertou: testes") {
		t.Fatalf("card do VALIDATE seguinte sem o que o laço consertou:\n%s", fixed)
	}
}

func TestPhaseTrailInRunList(t *testing.T) {
	stage := &RunStage{Stage: "REVIEW"}
	r := RunSummary{Phases: []string{"IMPLEMENT", "VALIDATE", "CORRECT", "VALIDATE"}, PhaseOk: []bool{true, false, true, true}, Outcome: "running", Stage: stage}
	got := phaseTrail(r, 20)
	if !strings.Contains(got, "I✓V✗C✓V✓R▶") || lipgloss.Width(got) != 20 {
		t.Fatalf("trilho completo: %q (largura %d)", got, lipgloss.Width(got))
	}
	short := phaseTrail(r, 9)
	if lipgloss.Width(short) != 9 || !strings.HasPrefix(short, "…") || !strings.HasSuffix(strings.TrimRight(short, " "), "R▶") {
		t.Fatalf("trilho cortado mantém as fases mais recentes com …: %q", short)
	}
	r.Paused = true
	if strings.Contains(phaseTrail(r, 20), "▶") {
		t.Fatal("run pausado não mostra a etapa viva")
	}
	if got := phaseTrail(RunSummary{}, 9); got != strings.Repeat(" ", 9) {
		t.Fatalf("run sem fases: coluna em branco, veio %q", got)
	}
}

// Uma árvore de delegações: implementer delega ao researcher (profundidade 2); depois um time com
// dois filhos em paralelo; por fim o reviewer.
func treeSteps() []RunStep {
	d := func(i int, name string, depth int, parent, parallel *int, start, end string) RunStep {
		return RunStep{Index: i, Name: name, Kind: "delegate", Status: "ok", Start: "2026-10-19T12:" + start + "Z", End: strp("2026-10-19T12:" + end + "Z"),
			DurationMs: f64p(60000), Agents: []string{name}, Models: []string{"claude-sonnet-5-5"}, LlmCalls: 3, Depth: depth, Parent: parent, Parallel: parallel}
	}
	return []RunStep{
		d(1, "implementer", 1, nil, nil, "00:00", "03:00"),
		d(2, "researcher", 2, intp(1), nil, "01:00", "02:00"),
		d(3, "implementer", 1, nil, intp(3), "03:10", "05:00"),
		d(4, "tester", 1, nil, intp(3), "03:10", "05:00"),
		d(5, "reviewer", 1, nil, nil, "05:10", "06:00"),
	}
}

func TestStepsRailDrawsDelegationTree(t *testing.T) {
	rail := stepsRail(treeSteps(), 60, 60, 0, false, stepsNow())
	joined := strings.Join(rail, "\n")
	if !strings.HasPrefix(rail[0], "● gerente") || !strings.Contains(rail[0], "∥ = em paralelo") {
		t.Fatalf("a árvore começa no gerente, com a legenda do ∥:\n%s", joined)
	}
	lineOf := func(want string) string {
		for _, l := range rail {
			if strings.Contains(l, want) {
				return l
			}
		}
		t.Fatalf("trilho sem %q:\n%s", want, joined)
		return ""
	}
	cases := map[string]string{
		"① implementer":   "├──╭",    // filho do gerente com irmãos abaixo
		"② researcher":    "│  └──╭", // neto, recuado sob o implementer
		"∥ ③ implementer": "├──╭",
		"∥ ④ tester":      "├──╭",
		"⑤ reviewer":      "└──╭", // o último filho do gerente
	}
	for title, prefix := range cases {
		if l := lineOf(title); !strings.HasPrefix(l, prefix) {
			t.Fatalf("%s deveria começar com %q: %q", title, prefix, l)
		}
	}
	if l := lineOf("⑤ reviewer"); strings.Contains(l, "∥") {
		t.Fatalf("o reviewer rodou sozinho, sem ∥: %q", l)
	}
	// Abaixo do último filho, nada de │ pendurado na coluna do gerente.
	tail := rail[len(rail)-1]
	for i := len(rail) - 1; i >= 0 && strings.TrimSpace(rail[i]) == ""; i-- {
		tail = rail[i-1]
	}
	if strings.HasPrefix(tail, "│") {
		t.Fatalf("depois do último filho a coluna do gerente fecha: %q", tail)
	}
}

func TestStepsTreeNeverExceedsWidth(t *testing.T) {
	steps := treeSteps()
	deep := steps[1]
	deep.Index, deep.Name, deep.Depth, deep.Parent = 6, "auditor", 3, intp(2)
	steps = append(steps[:2], append([]RunStep{deep}, steps[2:]...)...)
	for _, w := range []int{30, 40, 56, 72} {
		for _, compact := range []bool{true, false} {
			for i, line := range stepsRail(steps, w, 80, 2, compact, stepsNow()) {
				if lipgloss.Width(line) > w {
					t.Fatalf("w=%d compact=%v: linha %d com %d colunas: %q", w, compact, i, lipgloss.Width(line), line)
				}
			}
		}
	}
}

func TestStepsTabAgenticTreeKeysAndWidths(t *testing.T) {
	for _, width := range []int{80, 120, 200} {
		m := openDetail(t, width, 50, runApproved)
		d := loadDetailFixture(t, "run-agentico.json")
		if len(d.Steps) != 8 {
			t.Fatalf("a fixture agêntica deveria ter 8 delegações, veio %d", len(d.Steps))
		}
		m = withSteps(m, d)
		m = pressAll(m, "8", "g")
		view := m.View()
		for _, want := range []string{"● gerente", "├──", "① implementer"} {
			if !strings.Contains(view, want) {
				t.Fatalf("largura %d: árvore sem %q:\n%s", width, want, view)
			}
		}
		for i, line := range strings.Split(view, "\n") {
			if lipgloss.Width(line) > width {
				t.Fatalf("largura %d: linha %d passa (%d): %q", width, i, lipgloss.Width(line), line)
			}
		}
		m = pressAll(m, "j", "j")
		if m.stepSel != 2 || !strings.Contains(m.View(), "▸ ③") {
			t.Fatalf("largura %d: j/j deveria selecionar a 3ª delegação (sel=%d)", width, m.stepSel)
		}
		m = pressAll(m, "G")
		if v := m.View(); !strings.Contains(v, "└──") || !strings.Contains(v, "▸ ⑧") {
			t.Fatalf("largura %d: G mostra a última delegação presa com └──:\n%s", width, v)
		}
		m = pressAll(m, "k", "enter")
		if m.detailTab != 0 || m.detailSelectedSeq == 0 {
			t.Fatalf("largura %d: Enter abre a delegação na aba tudo (tab=%d seq=%d)", width, m.detailTab, m.detailSelectedSeq)
		}
	}
}

func TestWorkflowRailHasNoTree(t *testing.T) {
	joined := strings.Join(stepsRail(correctionSteps(), 60, 80, 0, false, stepsNow()), "\n")
	if strings.Contains(joined, "gerente") || strings.Contains(joined, "├──") || strings.Contains(joined, "∥") {
		t.Fatalf("run de workflow segue no trilho reto:\n%s", joined)
	}
}
