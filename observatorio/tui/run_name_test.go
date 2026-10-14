package main

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/lipgloss"
)

// namedRuns: runs com nome (testdata/runs-nomeados.json) — o derivado de um arquivo de tarefa, o
// do modelo e o derivado pelo observatório para um run antigo.
func namedRuns(t *testing.T) []RunSummary {
	t.Helper()
	raw, err := os.ReadFile("testdata/runs-nomeados.json")
	if err != nil {
		t.Fatal(err)
	}
	var runs []RunSummary
	if err := json.Unmarshal(raw, &runs); err != nil {
		t.Fatal(err)
	}
	return runs
}

func TestRunNamePrefersNameAndFallsBackToTask(t *testing.T) {
	r := RunSummary{Name: "t73 testes visuais", Task: "Implement the task in .ai/tasks/t73-testes-visuais.md"}
	if got := runName(r); got != "t73 testes visuais" {
		t.Fatalf("o nome deveria vencer a tarefa: %q", got)
	}
	// API antiga, sem nome: a tarefa, sem o prefixo "Tarefa ".
	if got := runName(RunSummary{Task: "Tarefa F3b: TUI dos runs"}); got != "F3b: TUI dos runs" {
		t.Fatalf("sem nome, a tarefa: %q", got)
	}
}

func TestRunListShowsNameAsPrimaryLabel(t *testing.T) {
	m := loadedModel(t, 160, fixedClock(time.Date(2026, 10, 14, 13, 47, 0, 0, time.UTC)))
	m.runsByProject["observatorio"] = namedRuns(t)
	m.runIdx = 0
	view := m.View()
	for _, name := range []string{"t74 visual celular", "Patrimônio bottom", "F3c: TUI"} {
		if !strings.Contains(view, name) {
			t.Fatalf("lista sem o nome %q:\n%s", name, view)
		}
	}
	// Linhas da lista com largura estável: o nome é a coluna que encolhe.
	var rows []string
	for _, l := range viewLines(view) {
		if strings.Contains(l, "US$") && (strings.Contains(l, "t74 visual") || strings.Contains(l, "Patrimônio bottom")) {
			rows = append(rows, l)
		}
	}
	if len(rows) != 2 || lipgloss.Width(rows[0]) != lipgloss.Width(rows[1]) {
		t.Fatalf("linhas da lista com larguras diferentes: %q", rows)
	}
	if strings.Contains(rows[0], "Implement the task") {
		t.Fatalf("a lista deveria mostrar o nome, não a tarefa: %q", rows[0])
	}
}

func TestRunListNameTruncatesWithEllipsis(t *testing.T) {
	m := loadedModel(t, 160, fixedClock(time.Date(2026, 10, 14, 13, 47, 0, 0, time.UTC)))
	m.runsByProject["observatorio"] = namedRuns(t)
	m.runIdx = 0
	for _, l := range viewLines(m.View()) {
		if strings.Contains(l, "US$") && strings.Contains(l, "Patrimônio") {
			if !strings.Contains(l, "…") || strings.Contains(l, "overlapping labels") {
				t.Fatalf("nome longo deveria ser cortado com …: %q", l)
			}
			return
		}
	}
	t.Fatalf("linha do run ausente:\n%s", m.View())
}

func TestDetailHeaderShowsRunName(t *testing.T) {
	m := openDetail(t, 160, 40, runRejected)
	runs := m.runsByProject["observatorio"]
	for i := range runs {
		if runs[i].RunID == runRejected {
			runs[i].Name = "F3c detalhe do run"
		}
	}
	header := viewLines(m.View())[0]
	if !strings.Contains(header, "observatório › observatorio › F3c detalhe do run") {
		t.Fatalf("o cabeçalho deveria trazer o nome do run: %q", header)
	}
	if !strings.Contains(header, runRejected) {
		t.Fatalf("com espaço, o id do run segue no cabeçalho como secundário: %q", header)
	}
}
