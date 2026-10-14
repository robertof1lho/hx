package main

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/lipgloss"
)

// Etapa atual de run vivo (`summary.stage`), no formato da statusline do Claude Code. Os casos de
// testdata/stage-cases.json saem do código real da API (test/stage.test.ts, que também confere o
// texto com o jq da statusline): aqui a TUI tem de escrever o mesmo texto.

type stageCase struct {
	Name    string     `json:"name"`
	Summary RunSummary `json:"summary"`
	Line    *string    `json:"line"`
}

func loadStageCases(t *testing.T) []stageCase {
	t.Helper()
	data, err := os.ReadFile("testdata/stage-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cs []stageCase
	if err := json.Unmarshal(data, &cs); err != nil {
		t.Fatal(err)
	}
	if len(cs) < 5 {
		t.Fatalf("poucos casos: %d", len(cs))
	}
	return cs
}

func TestStageTextMatchesStatuslineCases(t *testing.T) {
	for _, c := range loadStageCases(t) {
		want := ""
		if c.Line != nil {
			want = *c.Line
		}
		if got := stageText(c.Summary.Stage); got != want {
			t.Errorf("%s: %q, esperado %q", c.Name, got, want)
		}
		if (c.Line == nil) != (c.Summary.Stage == nil) {
			t.Errorf("%s: stage só existe em run em andamento", c.Name)
		}
	}
}

func strPtr(s string) *string { return &s }

// listWithRuns: modelo carregado com a lista do projeto observatorio trocada por `runs`.
func listWithRuns(t *testing.T, width int, runs []RunSummary) model {
	t.Helper()
	m := loadedModel(t, width, fixedClock(time.Date(2026, 10, 14, 0, 0, 0, 0, time.UTC)))
	for i, p := range m.visibleProjects() {
		if p.Name == "observatorio" {
			m.projectIdx = i
		}
	}
	m.runsByProject["observatorio"] = runs
	m.runIdx = -1
	return m
}

func runRow(t *testing.T, panel, task string) string {
	t.Helper()
	for _, l := range strings.Split(panel, "\n") {
		if strings.Contains(l, task) {
			return l
		}
	}
	t.Fatalf("nenhuma linha com %q:\n%s", task, panel)
	return ""
}

func TestRunListShowsStageOnlyForLiveRuns(t *testing.T) {
	var runs []RunSummary
	for i, c := range loadStageCases(t) {
		r := c.Summary
		r.RunID = fmt.Sprintf("20261014T0000%02d-abc123", i)
		r.Task = fmt.Sprintf("tarefa-%02d", i)
		// A lista mostra o nome do run (a tarefa só quando não há nome): o nome identifica a linha.
		r.Name = r.Task
		runs = append(runs, r)
	}
	m := listWithRuns(t, 160, runs)
	panel := m.renderRunsPanel(120)
	for i, c := range loadStageCases(t) {
		row := runRow(t, panel, fmt.Sprintf("tarefa-%02d", i))
		if c.Line == nil {
			if strings.Contains(row, "▶") {
				t.Errorf("%s: run fora de andamento não mostra etapa: %q", c.Name, row)
			}
			continue
		}
		if !strings.Contains(row, *c.Line) {
			t.Errorf("%s: linha sem %q: %q", c.Name, *c.Line, row)
		}
	}
}

func TestRunListStageColumnHasFixedWidthAndTruncates(t *testing.T) {
	running := func(id, task string, s *RunStage) RunSummary {
		return RunSummary{RunID: id, Task: task, Outcome: "running", Stage: s}
	}
	runs := []RunSummary{
		running("20261014T000001-aaaaaa", "curta", &RunStage{Stage: "plan"}),
		running("20261014T000002-bbbbbb", "longa", &RunStage{Stage: "completion-judge-with-a-very-long-name", Agent: strPtr("completion-judge")}),
		{RunID: "20261014T000003-cccccc", Task: "pausada", Outcome: "running", Paused: true, Stage: &RunStage{Stage: "plan"}},
	}
	m := listWithRuns(t, 160, runs)
	panel := m.renderRunsPanel(120)
	curta, longa := runRow(t, panel, "curta"), runRow(t, panel, "longa")
	col := func(row, task string) int { return lipgloss.Width(row[:strings.Index(row, task)]) }
	if col(curta, "curta") != col(longa, "longa") {
		t.Fatalf("a tarefa deve começar na mesma coluna:\n%q\n%q", curta, longa)
	}
	if !strings.Contains(longa, "▶ completion-judge-with-a-very-long-na… longa") {
		t.Fatalf("etapa longa deve ser truncada com …: %q", longa)
	}
	if strings.Contains(runRow(t, panel, "pausada"), "▶") {
		t.Fatal("run pausado não mostra etapa")
	}
}

func TestDetailShowsStageStripAndDropsItWhenFinished(t *testing.T) {
	m := runningDetail(t, 160, 40)
	if strings.Contains(m.View(), "▶ completion-judge") {
		t.Fatal("sem stage não deve haver a linha")
	}
	sem := m.detailRows()
	d := *m.detail
	d.Summary.Stage = &RunStage{Stage: "completion-judge", Agent: strPtr("completion-judge")}
	m.detail = &d
	line := lineWith(t, m.View(), "▶ completion-judge (completion-judge)")
	if strings.HasPrefix(strings.TrimSpace(line), "observatório") {
		t.Fatalf("a etapa vai numa faixa própria abaixo do cabeçalho: %q", line)
	}
	if got := m.detailRows(); got != sem-1 {
		t.Fatalf("detailRows com a etapa = %d, esperado %d", got, sem-1)
	}
	// Faixa estreita: truncada com …, sem quebrar linha.
	m.width = 20
	if s := m.stageStrip(); len(s) != 1 || !strings.Contains(s[0], "…") || lipgloss.Width(s[0]) > 20 {
		t.Fatalf("faixa estreita: %q", s)
	}
	m.width = 160
	d.Summary.Outcome = "completed"
	m.detail = &d
	if strings.Contains(m.View(), "▶ completion-judge") {
		t.Fatal("run concluído não mostra etapa")
	}
}
