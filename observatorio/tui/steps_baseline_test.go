package main

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/charmbracelet/lipgloss"
)

// IMPLEMENT de 6 min e US$ 1,40 contra a mediana de `medMin` min e US$ `medUsd`, com `n` ocorrências.
func stepWithBaseline(medMin, medUsd float64, n int) RunStep {
	s := correctionSteps()[0]
	s.Baseline = &StepBaseline{DurationMs: f64p(medMin * 60000), Usd: f64p(medUsd), N: n}
	return s
}

func TestBaselineBadgeNeedsSampleAndRatio(t *testing.T) {
	cases := []struct {
		name         string
		s            RunStep
		want, absent []string
	}{
		{"duração e custo acima", stepWithBaseline(2.5, 0.45, 12), []string{"⏱ 2,4× a mediana do IMPLEMENT", "US$ 3,1× a mediana", "12 ocorrências"}, nil},
		{"só a duração", stepWithBaseline(3, 1.4, 5), []string{"⏱ 2× a mediana do IMPLEMENT"}, []string{"US$ 1"}},
		{"amostra pequena", stepWithBaseline(1, 0.1, 4), nil, []string{"⏱", "a mediana"}},
		{"razão abaixo de 2", stepWithBaseline(3.5, 0.8, 20), nil, []string{"⏱", "a mediana"}},
		{"sem baseline", correctionSteps()[0], nil, []string{"⏱", "a mediana"}},
	}
	for _, c := range cases {
		card := strings.Join(stepCard(c.s, 100, false, false, stepsNow()), "\n")
		for _, w := range c.want {
			if !strings.Contains(card, w) {
				t.Fatalf("%s: card sem %q:\n%s", c.name, w, card)
			}
		}
		for _, a := range c.absent {
			if strings.Contains(card, a) {
				t.Fatalf("%s: card não deveria ter %q:\n%s", c.name, a, card)
			}
		}
	}
}

func TestBaselineBadgeSkipsRunningAndTinySteps(t *testing.T) {
	running := correctionSteps()[4]
	running.Usd = 5
	running.Baseline = &StepBaseline{DurationMs: f64p(1000), Usd: f64p(0.1), N: 10}
	if l := stepBaselineLine(running, false); l != "" {
		t.Fatalf("etapa em andamento não é marcada: %q", l)
	}
	tiny := correctionSteps()[1] // VALIDATE de 48 s, sem custo
	tiny.Baseline = &StepBaseline{DurationMs: f64p(4000), Usd: f64p(0), N: 10}
	if l := stepBaselineLine(tiny, false); !strings.Contains(l, "⏱ 12× a mediana do VALIDATE") {
		t.Fatalf("VALIDATE 12× deveria ser marcada: %q", l)
	}
	short := tiny
	short.DurationMs = f64p(6000)
	short.Baseline = &StepBaseline{DurationMs: f64p(1000), N: 10}
	if l := stepBaselineLine(short, false); l != "" {
		t.Fatalf("etapa de 6 s não é marcada (abaixo do piso): %q", l)
	}
}

func TestBaselineCompactBadge(t *testing.T) {
	l := stepBaselineLine(stepWithBaseline(2.5, 0.45, 12), true)
	if !strings.Contains(l, "⏱ 2,4× · US$ 3,1× a mediana") || strings.Contains(l, "IMPLEMENT") {
		t.Fatalf("selo compacto: %q", l)
	}
}

func TestBaselineCardsNeverExceedWidth(t *testing.T) {
	s := stepWithBaseline(2.5, 0.45, 12)
	s.Name = "IMPLEMENT_COM_UM_NOME_BEM_COMPRIDO_DE_FASE"
	for _, w := range []int{40, 80, 120, 200} {
		for _, compact := range []bool{false, true} {
			for _, line := range stepCard(s, w, true, compact, stepsNow()) {
				if lipgloss.Width(line) != w {
					t.Fatalf("w=%d compact=%v: linha de %d colunas: %q", w, compact, lipgloss.Width(line), line)
				}
			}
		}
	}
	for _, w := range []int{80, 120, 200} {
		m := openDetail(t, w, 40, runApproved)
		d := RunDetail{Steps: correctionSteps()}
		d.Steps[0].Baseline = s.Baseline
		m = withSteps(m, d)
		view := pressAll(m, "8").View()
		if !strings.Contains(view, "⏱") {
			t.Fatalf("w=%d: aba etapas sem o selo:\n%s", w, view)
		}
		for i, line := range strings.Split(view, "\n") {
			if lipgloss.Width(line) > w {
				t.Fatalf("w=%d: linha %d com %d colunas: %q", w, i, lipgloss.Width(line), line)
			}
		}
	}
}

func TestBaselineDecodes(t *testing.T) {
	var s RunStep
	raw := `{"index":1,"name":"IMPLEMENT","kind":"phase","status":"ok","start":"x","baseline":{"durationMs":120000,"usd":0.5,"n":7}}`
	if err := json.Unmarshal([]byte(raw), &s); err != nil {
		t.Fatal(err)
	}
	if s.Baseline == nil || s.Baseline.N != 7 || *s.Baseline.DurationMs != 120000 || *s.Baseline.Usd != 0.5 {
		t.Fatalf("baseline decodificado errado: %+v", s.Baseline)
	}
	var none RunStep
	if err := json.Unmarshal([]byte(`{"index":1,"baseline":null}`), &none); err != nil || none.Baseline != nil {
		t.Fatalf("baseline null deveria virar nil: %+v %v", none.Baseline, err)
	}
}
