package main

import (
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/lipgloss"
)

// groupSummary: "rótulo [primeiro seq-último seq]" de cada grupo, para comparar inteiro.
func groupSummary(events []TimelineEvent, g timelineGrouping) []string {
	out := make([]string, 0, len(g.Groups))
	for _, gr := range g.Groups {
		out = append(out, groupLabel(gr, g.Total)+" ["+itoa(events[gr.First].Seq)+"-"+itoa(events[gr.Last].Seq)+"]")
	}
	return out
}

func sameLines(t *testing.T, what string, got, want []string) {
	t.Helper()
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("%s:\nveio:\n%s\nesperado:\n%s", what, strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

// F1: o run de workflow real (IMPLEMENT → VALIDATE → REVIEW) vira início, 3 fases e fim, com as
// durações das etapas da API (as mesmas da aba "etapas").
func TestGroupTimelineWorkflowFixture(t *testing.T) {
	d := loadDetailFixture(t, "run-workflow-fases.json")
	g := groupTimeline(d.Timeline, d.Steps, false, time.Time{})
	sameLines(t, "grupos do workflow", groupSummary(d.Timeline, g), []string{
		"início [1-4]",
		"IMPLEMENT · 1 de 3 · 2m3s · ✓ [5-40]",
		"VALIDATE · 2 de 3 · 1s · ✓ [41-42]",
		"REVIEW · 3 de 3 · 52s · ✓ [43-60]",
		"fim [61-63]",
	})
	for i, of := range g.Of {
		if of < 0 {
			t.Fatalf("evento seq %d sem grupo", d.Timeline[i].Seq)
		}
	}
}

// F1: fase repetida numerada, fase reprovada com ✗, fase aberta em andamento (●) com o nome da
// etapa da API; sem as etapas, a duração vem dos eventos.
func TestGroupTimelineRepeatedFailedAndRunning(t *testing.T) {
	ev := func(seq int, ts, kind, phase string, ok *bool) TimelineEvent {
		return TimelineEvent{Seq: seq, Ts: "2026-10-19T12:" + ts + "Z", Kind: kind, Phase: phase, Ok: ok, Agent: "main"}
	}
	events := []TimelineEvent{
		ev(1, "00:00", "workflow_start", "", nil),
		ev(2, "01:00", "llm_call", "", nil),
		ev(3, "06:00", "phase_done", "IMPLEMENT", boolp(true)),
		ev(4, "06:48", "phase_done", "VALIDATE", boolp(false)),
		ev(5, "07:00", "llm_call", "", nil),
		ev(6, "08:51", "phase_done", "CORRECT", boolp(true)),
		ev(7, "09:30", "phase_done", "VALIDATE", boolp(false)),
		ev(8, "10:00", "llm_call", "", nil),
		ev(9, "11:00", "phase_done", "CORRECT", boolp(true)),
		ev(10, "11:10", "llm_call", "", nil),
	}
	steps := []RunStep{{Index: 6, Name: "VALIDATE", Kind: "phase", Status: "running", Start: "2026-10-19T12:11:00Z"}}
	now := time.Date(2026, 10, 19, 12, 11, 30, 0, time.UTC)
	g := groupTimeline(events, steps, true, now)
	sameLines(t, "grupos com repetição", groupSummary(events, g), []string{
		"início [1-1]",
		"IMPLEMENT · 1 de 6 · 6m0s · ✓ [2-3]",
		"VALIDATE · 2 de 6 · 48s · ✗ [4-4]",
		"CORRECT · 3 de 6 · 2m3s · ✓ [5-6]",
		"VALIDATE #2 · 4 de 6 · 39s · ✗ [7-7]",
		"CORRECT #2 · 5 de 6 · 1m30s · ✓ [8-9]",
		"VALIDATE #3 · 6 de 6 · 30s · ● [10-10]",
	})
}

// F1: o run agêntico real agrupa por turno do gerente e por delegação de 1º nível.
func TestGroupTimelineAgenticFixture(t *testing.T) {
	d := loadDetailFixture(t, "run-agentico.json")
	g := groupTimeline(d.Timeline, d.Steps, false, time.Time{})
	var names []string
	for _, gr := range g.Groups {
		names = append(names, gr.Name)
	}
	// A fixture guarda só as fronteiras das delegações: entre elas não sobra evento do gerente,
	// então os turnos dele aparecem só antes da 1ª e depois da última (commit_done).
	want := []string{"início", "manager", "implementer (delegado)", "reviewer (delegado)", "implementer #2 (delegado)",
		"reviewer #2 (delegado)", "implementer #3 (delegado)", "implementer #4 (delegado)", "implementer #5 (delegado)",
		"reviewer #3 (delegado)", "manager", "fim"}
	sameLines(t, "grupos agênticos", names, want)
	if g.Total != 8 {
		t.Fatalf("8 delegações, veio %d", g.Total)
	}
	impl := g.Groups[2]
	if got := groupLabel(impl, g.Total); got != "implementer (delegado) · 1 de 8 · 5m42s · ✓" {
		t.Fatalf("rótulo da 1ª delegação: %q", got)
	}
	if d.Timeline[impl.First].Seq != 14 || d.Timeline[impl.Last].Seq != 109 {
		t.Fatalf("1ª delegação vai do agent_start (14) ao delegate_done (109): %d-%d", d.Timeline[impl.First].Seq, d.Timeline[impl.Last].Seq)
	}
}

// F3: o filtro da aba derruba os grupos sem eventos e mantém os demais, cada um com a contagem.
func TestBuildTimelineRowsDropsEmptyGroups(t *testing.T) {
	d := loadDetailFixture(t, "run-workflow-fases.json")
	g := groupTimeline(d.Timeline, d.Steps, false, time.Time{})
	seps := func(rows []timelineRow) []string {
		var out []string
		for _, r := range rows {
			if r.Sep {
				out = append(out, g.Groups[r.Group].Name+":"+itoa(r.Count))
			}
		}
		return out
	}
	all := buildTimelineRows(d.Timeline, filterEvents(d.Timeline, 0, ""), g, nil)
	sameLines(t, "aba tudo", seps(all), []string{"início:4", "IMPLEMENT:36", "VALIDATE:2", "REVIEW:18", "fim:3"})
	if len(all) != len(d.Timeline)+5 {
		t.Fatalf("tudo: %d linhas, esperado %d eventos + 5 separadores", len(all), len(d.Timeline))
	}
	llm := buildTimelineRows(d.Timeline, filterEvents(d.Timeline, detailTabIndex("llm"), ""), g, nil)
	sameLines(t, "aba llm", seps(llm), []string{"IMPLEMENT:8", "REVIEW:4"})
	errs := buildTimelineRows(d.Timeline, filterEvents(d.Timeline, detailTabIndex("tudo"), "reviewer"), g, nil)
	sameLines(t, "filtro reviewer", seps(errs), []string{"REVIEW:16"})
	collapsed := buildTimelineRows(d.Timeline, filterEvents(d.Timeline, 0, ""), g, map[int]bool{1: true})
	if len(collapsed) != len(all)-36 {
		t.Fatalf("IMPLEMENT recolhida deveria sumir com seus 36 eventos: %d linhas", len(collapsed))
	}
	if r := collapsed[5]; !r.Sep || r.Group != 1 || r.Count != 36 {
		t.Fatalf("depois do início deveria vir o separador recolhido de IMPLEMENT: %+v", r)
	}
}

func TestSeparatorText(t *testing.T) {
	g := timelineGroup{Kind: groupFase, Name: "IMPLEMENT", Ordinal: 2, Status: "ok", Dur: 192, HasDur: true}
	if got := separatorText(g, 5, 0, false, 40); !strings.HasPrefix(got, "── IMPLEMENT · 2 de 5 · 3m12s · ✓ ──") || lipgloss.Width(got) != 40 {
		t.Fatalf("separador: %q", got)
	}
	if got := separatorText(g, 5, 38, true, 60); !strings.HasPrefix(got, "── ▸ IMPLEMENT · 2 de 5 · 3m12s · ✓ · 38 eventos ──") || lipgloss.Width(got) != 60 {
		t.Fatalf("separador recolhido: %q", got)
	}
	ini := timelineGroup{Kind: groupInicio, Name: "início", Dur: 3, HasDur: true}
	if got := separatorText(ini, 5, 0, false, 12); got != "── início ──" {
		t.Fatalf("início: %q", got)
	}
}

// workflowDetail: o detalhe aberto (aba tudo) com a linha do tempo e as etapas do run de workflow real.
func workflowDetail(t *testing.T) model {
	t.Helper()
	m := withSteps(openDetail(t, 160, 60, runApproved), loadDetailFixture(t, "run-workflow-fases.json"))
	m.detailTab = 0
	m.detailSelectedSeq = 0
	return m
}

func timelineText(m model) string {
	return stripANSI(m.renderDetailTimelinePanel(100, 200))
}

// F1 na tela: a lista da aba tudo mostra os separadores no lugar certo.
func TestDetailTimelineShowsPhaseSeparators(t *testing.T) {
	m := workflowDetail(t)
	lines := strings.Split(timelineText(m), "\n")
	var seps []string
	for _, l := range lines {
		if strings.HasPrefix(l, "──") {
			seps = append(seps, strings.TrimRight(l, "─ "))
		}
	}
	sameLines(t, "separadores na tela", seps, []string{
		"── início",
		"── IMPLEMENT · 1 de 3 · 2m3s · ✓",
		"── VALIDATE · 2 de 3 · 1s · ✓",
		"── REVIEW · 3 de 3 · 52s · ✓",
		"── fim",
	})
	// agêntico: turnos do gerente e delegações
	ag := withSteps(openDetail(t, 160, 60, runApproved), loadDetailFixture(t, "run-agentico.json"))
	ag.detailTab = 0
	txt := timelineText(ag)
	for _, want := range []string{"── manager · ", "── implementer (delegado) · 1 de 8 · 5m42s · ✓ ──", "── reviewer #3 (delegado) · 8 de 8 · "} {
		if !strings.Contains(txt, want) {
			t.Fatalf("agêntico sem %q:\n%s", want, txt)
		}
	}
}

// F2: { e } saltam entre as fases, caindo no 1º evento de cada uma.
func TestDetailPhaseJumpKeys(t *testing.T) {
	m := workflowDetail(t)
	m = pressAll(m, "g") // seq 1 (início)
	if m.detailSelectedSeq != 1 {
		t.Fatalf("g deveria ir ao seq 1, veio %d", m.detailSelectedSeq)
	}
	steps := []int{5, 41, 43, 61, 61}
	for _, want := range steps {
		m = pressAll(m, "}")
		if m.detailSelectedSeq != want {
			t.Fatalf("} deveria cair no seq %d, veio %d", want, m.detailSelectedSeq)
		}
	}
	m = pressAll(m, "j", "j") // seq 63, ainda no fim
	for _, want := range []int{43, 41, 5, 1, 1} {
		m = pressAll(m, "{")
		if m.detailSelectedSeq != want {
			t.Fatalf("{ deveria cair no seq %d, veio %d", want, m.detailSelectedSeq)
		}
	}
}

// F2: z recolhe a fase da seleção (a seleção vai ao separador), j/k passam por ele, y e o payload
// não agem num separador, Enter nele expande e volta ao 1º evento da fase.
func TestDetailCollapsePhase(t *testing.T) {
	m := workflowDetail(t)
	m = pressAll(m, "g", "}", "j", "j") // seq 7, dentro de IMPLEMENT
	if m.detailSelectedSeq != 7 {
		t.Fatalf("seleção em seq 7, veio %d", m.detailSelectedSeq)
	}
	m = pressAll(m, "z")
	r, ok := m.currentDetailRow()
	if !ok || !r.Sep || r.Group != 1 {
		t.Fatalf("z deveria selecionar o separador de IMPLEMENT: %+v", r)
	}
	txt := timelineText(m)
	if !strings.Contains(txt, "── ▸ IMPLEMENT · 1 de 3 · 2m3s · ✓ · 36 eventos ──") || strings.Contains(txt, "list_dir: d .ai") {
		t.Fatalf("IMPLEMENT recolhida deveria mostrar só o separador:\n%s", txt)
	}
	if _, ok := m.currentDetailEvent(); ok {
		t.Fatal("separador não é evento")
	}
	if _, cmd := pressKey(m, "y"); cmd != nil {
		t.Fatal("y num separador não deveria copiar")
	}
	if mm := pressAll(m, "i"); mm.payload.open {
		t.Fatal("i num separador não deveria abrir payload")
	}
	// j sai do separador para o 1º evento de VALIDATE (o separador expandido não é selecionável)
	if mm := pressAll(m, "j"); mm.detailSelectedSeq != 41 || mm.detailSelSep != 0 {
		t.Fatalf("j depois do separador recolhido deveria ir ao seq 41: seq=%d sep=%d", mm.detailSelectedSeq, mm.detailSelSep)
	}
	if mm := pressAll(m, "k"); mm.detailSelectedSeq != 4 {
		t.Fatalf("k antes do separador recolhido deveria ir ao seq 4: %d", mm.detailSelectedSeq)
	}
	// } a partir do início cai no separador recolhido
	if mm := pressAll(m, "g", "}"); mm.detailSelSep != 2 {
		t.Fatalf("} deveria cair no separador recolhido de IMPLEMENT: sep=%d", mm.detailSelSep)
	}
	// continua recolhida ao trocar de aba e voltar
	mm := pressAll(m, "2", "1")
	if !mm.collapsedGroups()[1] {
		t.Fatal("a fase recolhida deveria continuar recolhida ao trocar de aba")
	}
	// Enter no separador expande e vai ao 1º evento da fase
	m = pressAll(m, "enter")
	if m.payload.open || m.collapsedGroups()[1] || m.detailSelectedSeq != 5 || m.detailSelSep != 0 {
		t.Fatalf("Enter no separador deveria expandir: open=%v recolhida=%v seq=%d", m.payload.open, m.collapsedGroups()[1], m.detailSelectedSeq)
	}
	// z de novo recolhe; z no separador expande
	m = pressAll(m, "z", "z")
	if m.collapsedGroups()[1] || m.detailSelectedSeq != 5 {
		t.Fatalf("z z deveria recolher e expandir: seq=%d", m.detailSelectedSeq)
	}
	// selecionar um evento de fase recolhida (n/N, Enter na aba etapas, payload) a expande
	m = pressAll(m, "z")
	if !m.collapsedGroups()[1] {
		t.Fatal("IMPLEMENT deveria estar recolhida de novo")
	}
	m = m.selectSeq(20)
	if m.collapsedGroups()[1] || m.detailSelectedSeq != 20 {
		t.Fatalf("selecionar um evento de fase recolhida deveria expandi-la: seq=%d", m.detailSelectedSeq)
	}
}

// F2: o estado de recolhido é do run aberto; outro run começa expandido.
func TestDetailCollapseIsPerRun(t *testing.T) {
	m := workflowDetail(t)
	m = pressAll(m, "g", "}", "z")
	if !m.collapsedGroups()[1] {
		t.Fatal("IMPLEMENT deveria estar recolhida")
	}
	m.detailCollapsedFor = "outro-run"
	if len(m.collapsedGroups()) != 0 {
		t.Fatal("o recolhido de outro run não vale aqui")
	}
}

// F4: a ajuda lista as teclas novas e o rodapé cabe em 200 colunas.
func TestDetailHelpAndFooterPhaseKeys(t *testing.T) {
	m := workflowDetail(t)
	help := m.renderDetailHelp()
	for _, want := range []string{"{ } fase", "z recolher"} {
		if !strings.Contains(help, want) {
			t.Fatalf("ajuda sem %q", want)
		}
	}
	m.width = 200
	for _, l := range strings.Split(m.renderDetailFooter(), "\n") {
		if w := lipgloss.Width(l); w > 200 {
			t.Fatalf("rodapé com %d colunas: %q", w, l)
		}
	}
}

// F1: turnos do gerente entre delegações, delegação aninhada dentro da de 1º nível e delegação
// aberta num run vivo (●).
func TestGroupTimelineAgenticTurnsAndNesting(t *testing.T) {
	ev := func(seq int, ts, kind, agent, target string, ok *bool) TimelineEvent {
		return TimelineEvent{Seq: seq, Ts: "2026-10-19T12:" + ts + "Z", Kind: kind, Agent: agent, Target: target, Ok: ok}
	}
	events := []TimelineEvent{
		ev(1, "00:00", "agentic_run_start", "", "", nil),
		ev(2, "00:01", "agent_start", "manager", "", nil),
		ev(3, "00:05", "llm_call", "manager", "", nil),
		ev(4, "00:06", "delegate", "manager", "implementer", nil),
		ev(5, "00:07", "agent_start", "implementer", "", nil),
		ev(6, "01:00", "delegate", "implementer", "reviewer", nil),
		ev(7, "01:01", "agent_start", "reviewer", "", nil),
		ev(8, "02:00", "delegate_done", "reviewer", "reviewer", boolp(true)),
		ev(9, "03:00", "delegate_done", "implementer", "implementer", boolp(false)),
		ev(10, "03:10", "llm_call", "manager", "", nil),
		ev(11, "03:20", "delegate", "manager", "implementer", nil),
		ev(12, "03:30", "llm_call", "implementer", "", nil),
	}
	g := groupTimeline(events, nil, true, time.Date(2026, 10, 19, 12, 4, 20, 0, time.UTC))
	sameLines(t, "turnos e aninhamento", groupSummary(events, g), []string{
		"início [1-1]",
		"manager · 5s [2-3]",
		"implementer (delegado) · 1 de 2 · 2m54s · ✗ [4-9]",
		"manager · 10s [10-10]",
		"implementer #2 (delegado) · 2 de 2 · 1m0s · ● [11-12]",
	})
}
