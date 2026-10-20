package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
)

var liveNow = time.Date(2026, 10, 19, 12, 0, 0, 0, time.UTC)

func isoAgo(d time.Duration) *string {
	s := liveNow.Add(-d).Format(time.RFC3339)
	return &s
}

// liveFixture: três runs vivos de dois projetos — um em fase com ferramenta, um mudo há 5 min com
// chamada em voo e um pausado.
func liveFixture() []LiveRun {
	return []LiveRun{
		{
			RunSummary: RunSummary{RunID: "r1", Name: "porta-oauth", Outcome: "running", Phases: []string{"implement", "validate"},
				PhaseOk: []bool{true, false}, UsdEquivalent: 1.234, StartedAt: isoAgo(10 * time.Minute), LastEventAt: isoAgo(20 * time.Second),
				Branch: strp("feat/oauth"), Worktree: "oauth", Stage: &RunStage{Stage: "review", Agent: strp("juiz")}},
			Project:  "alfa",
			LastTool: &LiveTool{Tool: "bash", At: *isoAgo(30 * time.Second), Error: true},
		},
		{
			RunSummary: RunSummary{RunID: "r2", Name: "limpa-logs", Outcome: "running", UsdEquivalent: 0.5,
				StartedAt: isoAgo(time.Hour), LastEventAt: isoAgo(5 * time.Minute), Worktree: "beta"},
			Project:  "beta",
			InFlight: &InFlight{Agent: "main", Model: "m-grande", Since: *isoAgo(5 * time.Minute)},
		},
		{
			RunSummary: RunSummary{RunID: "r3", Name: "congelado", Outcome: "running", Paused: true,
				StartedAt: isoAgo(2 * time.Hour), LastEventAt: isoAgo(time.Hour), Worktree: "beta"},
			Project: "beta",
		},
	}
}

func liveModel(width int, list []LiveRun) model {
	m := newPainelModel(NewClient("http://127.0.0.1:1"), func() time.Time { return liveNow })
	m.width, m.height = width, 40
	m.screen = screenAoVivo
	m.live = liveState{list: list, loaded: true, from: screenPainel}
	return m
}

func TestAoVivoTileShowsWhatTheRunIsDoing(t *testing.T) {
	out := liveModel(120, liveFixture()).View()
	for _, want := range []string{
		"alfa · porta-oauth", "US$1.23", "⎇ feat/oauth", "⏱ 10m0s", "▶ review (juiz)", "I✓V✗R▶",
		"⚒ bash ✗ há 30s", "último evento há 20s",
		"beta · limpa-logs", "⎇ beta", "⏳ LLM em voo há 5m0s · main · m-grande", "⏸ sem eventos há 5m0s",
		"‖ beta · congelado", "‖ pausado (hx pause)", "último evento há 1h0m",
		"3 em andamento · 1 pausado(s)",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("falta %q em:\n%s", want, out)
		}
	}
	// Pausado não vira ⏸ (o silêncio é o esperado).
	if strings.Count(out, "⏸") != 1 {
		t.Errorf("só o run mudo deveria ter ⏸:\n%s", out)
	}
}

func TestAoVivoGridAdaptsAndFitsWidth(t *testing.T) {
	cases := []struct{ width, cols int }{{80, 1}, {99, 1}, {120, 2}, {159, 2}, {160, 3}, {200, 3}}
	for _, c := range cases {
		out := liveModel(c.width, liveFixture()).View()
		maxTop := 0
		for _, l := range strings.Split(out, "\n") {
			if w := lipgloss.Width(l); w > c.width {
				t.Errorf("largura %d: linha com %d colunas: %q", c.width, w, l)
			}
			if n := strings.Count(l, "╭"); n > maxTop {
				maxTop = n
			}
		}
		if maxTop != c.cols {
			t.Errorf("largura %d: %d colunas de cards, queria %d", c.width, maxTop, c.cols)
		}
	}
}

func TestAoVivoEmptyState(t *testing.T) {
	out := liveModel(120, nil).View()
	if !strings.Contains(out, "nenhum run em andamento") {
		t.Fatalf("sem estado vazio:\n%s", out)
	}
}

func liveKey(t *testing.T, m model, key string) model {
	t.Helper()
	var msg tea.KeyMsg
	switch key {
	case "enter":
		msg = tea.KeyMsg{Type: tea.KeyEnter}
	case "esc":
		msg = tea.KeyMsg{Type: tea.KeyEsc}
	case "right":
		msg = tea.KeyMsg{Type: tea.KeyRight}
	default:
		msg = tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(key)}
	}
	tm, _ := m.Update(msg)
	return tm.(model)
}

func TestAoVivoKeysOpenDetailAndReturn(t *testing.T) {
	m := liveModel(120, nil)
	m.screen = screenPainel
	m = liveKey(t, m, "V")
	if m.screen != screenAoVivo {
		t.Fatalf("V no painel não abriu o ao vivo (tela %d)", m.screen)
	}
	tm, _ := m.Update(liveMsg{list: liveFixture()})
	m = tm.(model)
	m = liveKey(t, m, "right") // seleciona o 2º card (beta/r2), projeto que a tela de runs ainda não conhece
	m = liveKey(t, m, "enter")
	if m.screen != screenDetail || !m.detailFromLive {
		t.Fatalf("Enter não abriu o detalhe a partir do ao vivo (tela %d)", m.screen)
	}
	if p, ok := m.currentProject(); !ok || p.Name != "beta" {
		t.Fatalf("projeto atual %+v", p)
	}
	if r, ok := m.currentRun(); !ok || r.RunID != "r2" {
		t.Fatalf("run atual %+v", r)
	}
	m = liveKey(t, m, "esc")
	if m.screen != screenAoVivo {
		t.Fatalf("Esc no detalhe não voltou ao ao vivo (tela %d)", m.screen)
	}
	m = liveKey(t, m, "esc")
	if m.screen != screenPainel {
		t.Fatalf("Esc no ao vivo não voltou ao painel (tela %d)", m.screen)
	}
	// Da tela de runs: V abre e Esc volta para ela.
	m.screen = screenMain
	m = liveKey(t, m, "V")
	if m.screen != screenAoVivo {
		t.Fatalf("V na tela de runs não abriu o ao vivo")
	}
	m = liveKey(t, m, "esc")
	if m.screen != screenMain {
		t.Fatalf("Esc não voltou à tela de runs (tela %d)", m.screen)
	}
}

func TestAoVivoTickRefetches(t *testing.T) {
	m := liveModel(120, nil)
	_, cmd := m.Update(tickMsg{})
	if cmd == nil {
		t.Fatal("o tick na tela ao vivo deveria buscar a lista e reagendar")
	}
}

func TestClientLiveRunsDecodesProjectAndSummary(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/runs/live" {
			w.WriteHeader(404)
			return
		}
		w.Write([]byte(`[{"runId":"r9","name":"x","outcome":"running","paused":true,"phases":[],"phaseOk":[],
			"usdEquivalent":0.1,"project":"gama","inFlight":null,"lastTool":{"tool":"grep","at":"2026-10-19T11:59:00Z","error":false}}]`))
	}))
	defer srv.Close()
	got, err := NewClient(srv.URL).LiveRuns()
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].Project != "gama" || got[0].RunID != "r9" || !got[0].Paused || got[0].LastTool == nil || got[0].LastTool.Tool != "grep" {
		t.Fatalf("decodificado errado: %+v", got)
	}
}
