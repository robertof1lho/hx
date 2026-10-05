package main

// Defeitos achados pelo operador num terminal real (F3d-1b): q não saía depois da ajuda,
// métricas da lista recolhidas em …, estado vazio antes de carregar e "parado" medido desde a
// abertura da TUI em vez do último evento do run.

import (
	"strings"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
)

func press(m tea.Model, keys ...string) (tea.Model, tea.Cmd) {
	var cmd tea.Cmd
	for _, k := range keys {
		m, cmd = m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(k)})
	}
	return m, cmd
}

func isQuit(cmd tea.Cmd) bool {
	if cmd == nil {
		return false
	}
	_, ok := cmd().(tea.QuitMsg)
	return ok
}

func TestQuitWithHelpOpenOrClosed(t *testing.T) {
	now := time.Date(2026, 10, 5, 12, 0, 0, 0, time.UTC)
	m := loadedModel(t, 120, fixedClock(now))
	if _, cmd := press(m, "?", "?", "q"); !isQuit(cmd) {
		t.Fatal("? ? q deveria encerrar")
	}
	if _, cmd := press(m, "?", "q"); !isQuit(cmd) {
		t.Fatal("? q (ajuda aberta) deveria encerrar")
	}
}

func TestLoadingBeforeFirstResponse(t *testing.T) {
	m := newModel(NewClient("http://127.0.0.1:1"), fixedClock(time.Now()))
	m.width = 120
	v := m.View()
	if !strings.Contains(v, "carregando") || strings.Contains(v, "nenhum projeto configurado") {
		t.Fatalf("antes da 1ª resposta: esperado carregando, veio:\n%s", v)
	}
}

func TestRunRowShowsMetricsAt120Cols(t *testing.T) {
	now := time.Date(2026, 10, 5, 12, 0, 0, 0, time.UTC)
	m := loadedModel(t, 120, fixedClock(now))
	var line string
	for _, l := range strings.Split(m.View(), "\n") {
		if strings.Contains(l, "F3b") {
			line = l
			break
		}
	}
	for _, want := range []string{"US$0.54", "673.1k", "90%"} {
		if !strings.Contains(line, want) {
			t.Fatalf("linha do run F3b sem %q: %q", want, line)
		}
	}
}

func TestStalledByLastEventAt(t *testing.T) {
	now := time.Date(2026, 10, 5, 12, 0, 0, 0, time.UTC)
	m := newModel(NewClient("http://127.0.0.1:1"), fixedClock(now))
	old := now.Add(-2 * time.Hour).Format(time.RFC3339Nano)
	recent := now.Add(-1 * time.Minute).Format(time.RFC3339Nano)
	if !m.runRowStalled(RunSummary{RunID: "a", Outcome: "running", LastEventAt: &old}) {
		t.Fatal("running com último evento há 2h deveria estar parado")
	}
	if m.runRowStalled(RunSummary{RunID: "b", Outcome: "running", LastEventAt: &recent}) {
		t.Fatal("running com evento há 1 min não está parado")
	}
	if m.runRowStalled(RunSummary{RunID: "c", Outcome: "completed", LastEventAt: &old}) {
		t.Fatal("run concluído nunca está parado")
	}
}
