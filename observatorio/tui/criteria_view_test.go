package main

import (
	"os"
	"strings"
	"testing"

	"github.com/charmbracelet/lipgloss"
)

// withCriteria: o detalhe aberto com os critérios da fixture real de revisão com painel.
func withCriteria(t *testing.T, m model) model {
	t.Helper()
	d := *m.detail
	d.Criteria = loadDetailFixture(t, "run-criterios.json").Criteria
	return withSteps(m, d)
}

func TestCriteriaFixtureDecodes(t *testing.T) {
	cr := loadDetailFixture(t, "run-criterios.json").Criteria
	if cr == nil || len(cr.Rounds) != 2 || len(cr.Items) != 10 {
		t.Fatalf("a fixture deveria ter 2 rodadas e 10 critérios: %+v", cr)
	}
	a := cr.Items[5]
	if a.ID != "A2.3" || a.PassedRound == nil || *a.PassedRound != 2 || a.FailingRounds != 1 || !a.JudgesDisagreed {
		t.Fatalf("A2.3 decodificado errado: %+v", a)
	}
	if s := a.Rounds[0].Judges[1].Status; s == nil || *s != "met" {
		t.Fatalf("voto do 2º juiz na 1ª rodada: %v", s)
	}
	if loadDetailFixture(t, "run-agentico.json").Criteria != nil {
		t.Fatalf("run sem ledger deveria vir com criteria null")
	}
}

func TestCriteriaTabShowsStatusRoundsAndDisagreement(t *testing.T) {
	m := withCriteria(t, openDetail(t, 160, 50, runApproved))
	view := pressAll(m, "0").View()
	if m2 := pressAll(m, "0"); m2.detailTab != criteriaTab {
		t.Fatalf("a tecla 0 deveria abrir a aba critérios (tab=%d)", m2.detailTab)
	}
	lineWith(t, view, "critérios", "10/10 atendidos")
	lineWith(t, view, "2 rodadas", "1ª ✗ 5/10 falhando (claude-opus-5 ✗ · gemini-3-flash ✓)", "2ª ✓ 10/10")
	lineWith(t, view, "✓ H1", "Destaque sem moldura", "passou na 1ª rodada")
	lineWith(t, view, "✓ A2.3", "Fatia pequena legível", "passou na 2ª rodada")
	lineWith(t, view, "rodadas 1ª ✗ · 2ª ✓")
	lineWith(t, view, "≠ juízes na 1ª: claude-opus-5 ✗ · gemini-3-flash ✓")
	lineWith(t, view, "✓ S2", "passou na 2ª rodada") // sem título (cortado das notas)
}

func TestCriterionLinesFailingAndUnknownJudge(t *testing.T) {
	c := RunCriterion{ID: "C2", Title: strp("Segundo critério"), FinalStatus: "partial", FailingRounds: 2,
		Rounds: []CriterionRound{
			{Round: 1, Status: "met", Judges: []CriterionJudge{{"gpt-5.5", strp("met")}, {"gemini-3-flash", strp("met")}}},
			{Round: 2, Status: "unmet", Judges: []CriterionJudge{{"gpt-5.5", strp("unmet")}, {"gemini-3-flash", strp("met")}}},
			{Round: 3, Status: "partial", Judges: []CriterionJudge{{"gpt-5.5", strp("partial")}, {"gemini-3-flash", nil}}},
		}}
	out := strings.Join(criterionLines(c, 100, true), "\n")
	for _, want := range []string{"▸ ✗ C2", "Segundo critério", "falha há 2 rodadas (parcial)", "rodadas 1ª ✓ · 2ª ✗ · 3ª ✗", "≠ juízes na 2ª: gpt-5.5 ✗ · gemini-3-flash ✓"} {
		if !strings.Contains(out, want) {
			t.Fatalf("linhas do critério sem %q:\n%s", want, out)
		}
	}
	if strings.Contains(out, "juízes na 3ª") { // voto desconhecido não conta como discordância
		t.Fatalf("a 3ª rodada não tem discordância conhecida:\n%s", out)
	}
	if !strings.Contains(strings.Join(criterionLines(RunCriterion{ID: "X", FinalStatus: "absent", Rounds: []CriterionRound{{Round: 1, Status: "absent"}}}, 60, false), "\n"), "– X") {
		t.Fatalf("critério fora da revisão leva –")
	}
}

func TestCriteriaTabWithoutLedgerExplains(t *testing.T) {
	m := openDetail(t, 120, 40, runApproved)
	view := pressAll(m, "0").View()
	if !strings.Contains(view, "este run não tem ledger de critérios da revisão") || !strings.Contains(view, "aba 5 review") {
		t.Fatalf("sem ledger, a aba deveria explicar:\n%s", view)
	}
}

func TestCriteriaTabFitsWidthAndScrolls(t *testing.T) {
	for _, w := range []int{80, 120, 200} {
		m := withCriteria(t, openDetail(t, w, 40, runApproved))
		m = pressAll(m, "0")
		for _, mm := range []model{m, pressAll(m, "G"), pressAll(m, "j", "j", "k")} {
			for i, line := range strings.Split(mm.View(), "\n") {
				if lipgloss.Width(line) > w {
					t.Fatalf("largura %d: linha %d com %d colunas: %q", w, i, lipgloss.Width(line), line)
				}
			}
		}
	}
	m := pressAll(withCriteria(t, openDetail(t, 120, 24, runApproved)), "0", "G")
	if m.critSel != 9 || !strings.Contains(m.View(), "▸ ✓ S2") {
		t.Fatalf("G deveria selecionar e mostrar o último critério (sel=%d):\n%s", m.critSel, m.View())
	}
	if m = pressAll(m, "g", "j"); m.critSel != 1 {
		t.Fatalf("g e j deveriam ir para o 2º critério (sel=%d)", m.critSel)
	}
	if os.Getenv("CRITERIOS_DUMP") == "1" {
		t.Log("\n" + pressAll(withCriteria(t, openDetail(t, 120, 40, runApproved)), "0").View())
	}
}
