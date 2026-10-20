package main

import (
	"strings"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/muesli/termenv"
)

func boolPtr(b bool) *bool { return &b }

// groupedModel: três checkouts — a principal, uma branch integrada e uma em aberto — com runs
// intercalados no tempo (a API manda do mais novo para o mais antigo).
func groupedModel(width int) model {
	at := func(s string) *string { return &s }
	main := func(id, outcome, start string, usd float64) RunSummary {
		return RunSummary{RunID: id, Name: "run " + id, Outcome: outcome, StartedAt: at(start), UsdEquivalent: usd,
			Worktree: "hx", Branch: strPtr("main"), MainCheckout: true}
	}
	feat := func(id, outcome, start string, usd float64, wt, br string, merged bool) RunSummary {
		return RunSummary{RunID: id, Name: "run " + id, Outcome: outcome, StartedAt: at(start), UsdEquivalent: usd,
			Worktree: wt, Branch: strPtr(br), BranchMerged: boolPtr(merged)}
	}
	runs := []RunSummary{
		feat("r6", "failed", "2026-10-19T12:00:00Z", 0.50, "p-branch", "worktree-p-branch", false),
		main("r5", "completed", "2026-10-19T11:00:00Z", 1.00),
		feat("r4", "completed", "2026-10-19T10:00:00Z", 0.25, "p-branch", "worktree-p-branch", false),
		feat("r3", "failed", "2026-10-19T09:00:00Z", 2.00, "feita", "worktree-feita", true),
		feat("r2", "completed", "2026-10-19T08:00:00Z", 1.50, "feita", "worktree-feita", true),
		main("r1", "completed", "2026-10-19T07:00:00Z", 0.10),
	}
	m := newModel(nil, fixedClock(time.Date(2026, 10, 19, 13, 0, 0, 0, time.UTC)))
	m.width, m.height = width, 0
	m.projects = []Project{{Name: "hx", Runs: len(runs)}}
	m.projectsLoaded = true
	m.runsByProject["hx"] = runs
	m.focus = focusRuns
	return m
}

func groupKey(t *testing.T, m model, key string) model {
	t.Helper()
	var msg tea.KeyMsg
	switch key {
	case "enter":
		msg = tea.KeyMsg{Type: tea.KeyEnter}
	default:
		msg = tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(key)}
	}
	tm, _ := m.Update(msg)
	return tm.(model)
}

func runIDs(rs []RunSummary) string {
	ids := make([]string, len(rs))
	for i, r := range rs {
		ids[i] = r.RunID
	}
	return strings.Join(ids, " ")
}

func TestBAgrupaPorBranchComCabecalhos(t *testing.T) {
	m := groupedModel(120)
	plain := m.renderRunsPanel(118)
	if strings.Contains(plain, "⎇") || runIDs(m.visibleRuns()) != "r6 r5 r4 r3 r2 r1" {
		t.Fatalf("sem B a lista fica como a da API:\n%s", plain)
	}
	m = groupKey(t, m, "B")
	if !m.groupByBranch {
		t.Fatal("B deveria ligar o agrupamento")
	}
	if got := runIDs(m.visibleRuns()); got != "r6 r4 r5 r1 r3 r2" {
		t.Fatalf("ordem agrupada = %q", got)
	}
	out := m.renderRunsPanel(118)
	for _, want := range []string{
		"(por branch)",
		"⎇ worktree-p-branch · p-branch · 2 runs · US$0.75 · ○ em aberto",
		"⎇ main · hx · 2 runs · US$1.10 · ● principal",
		"⎇ worktree-feita · feita · 2 runs · US$3.50 · ✓ integrada",
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("falta %q em:\n%s", want, out)
		}
	}
	// Cabeçalho antes dos runs do grupo.
	lines := strings.Split(out, "\n")
	if !strings.Contains(lines[1], "⎇ worktree-p-branch") || !strings.Contains(lines[2], "run r6") || !strings.Contains(lines[3], "run r4") {
		t.Fatalf("grupo em aberto deveria abrir a lista com r6 e r4:\n%s", out)
	}
	if !strings.Contains(m.renderMainHelp(), "B ") || !strings.Contains(m.renderFooter(), "B agrupar por branch") {
		t.Fatal("ajuda e rodapé deveriam citar B")
	}
	m = groupKey(t, m, "B")
	if m.groupByBranch || m.renderRunsPanel(118) != plain {
		t.Fatal("B de novo deveria voltar à lista idêntica à sem agrupamento")
	}
}

func TestAgrupadoSelecaoPulaCabecalhosEEnterAbreORun(t *testing.T) {
	prev := lipgloss.ColorProfile()
	lipgloss.SetColorProfile(termenv.TrueColor)
	t.Cleanup(func() { lipgloss.SetColorProfile(prev) })
	m := groupKey(t, groupedModel(120), "B")
	var seen []string
	for i := 0; i < 6; i++ {
		r, ok := m.currentRun()
		if !ok {
			t.Fatalf("passo %d sem run selecionado", i)
		}
		seen = append(seen, r.RunID)
		// A linha destacada (vídeo reverso) é sempre a do run selecionado, nunca um cabeçalho.
		var hl []string
		for _, l := range strings.Split(m.renderRunsPanel(118), "\n") {
			if strings.Contains(l, "\x1b[7m") {
				hl = append(hl, l)
			}
		}
		if len(hl) != 1 || strings.Contains(hl[0], "⎇") || !strings.Contains(hl[0], "run "+r.RunID) {
			t.Fatalf("passo %d: linhas destacadas %q", i, hl)
		}
		m = groupKey(t, m, "j")
	}
	if got := strings.Join(seen, " "); got != "r6 r4 r5 r1 r3 r2" {
		t.Fatalf("j deveria andar só sobre runs: %q", got)
	}
	m = groupKey(t, m, "k")
	m = groupKey(t, m, "k")
	r, _ := m.currentRun()
	if r.RunID != "r1" {
		t.Fatalf("k k a partir de r2 deveria parar em r1, parou em %s", r.RunID)
	}
	m = groupKey(t, m, "enter")
	if m.screen != screenDetail {
		t.Fatal("Enter deveria abrir o detalhe")
	}
	if r, _ := m.currentRun(); r.RunID != "r1" {
		t.Fatalf("Enter abriu %s, esperado r1", r.RunID)
	}
}

func TestBMantemORunSelecionado(t *testing.T) {
	m := groupedModel(120)
	m.runIdx = 1 // r5, da principal
	m = groupKey(t, m, "B")
	if r, _ := m.currentRun(); r.RunID != "r5" {
		t.Fatalf("depois de B a seleção deveria seguir em r5, está em %s", r.RunID)
	}
}

func TestAgrupadoRespeitaFiltros(t *testing.T) {
	m := groupKey(t, groupedModel(120), "B")
	m = groupKey(t, m, "!")
	if got := runIDs(m.visibleRuns()); got != "r6 r3" {
		t.Fatalf("só falhas agrupado = %q", got)
	}
	out := m.renderRunsPanel(118)
	if strings.Contains(out, "⎇ main") {
		t.Fatalf("grupo sem run visível não deveria aparecer:\n%s", out)
	}
	if !strings.Contains(out, "p-branch · 1 run · US$0.50") || !strings.Contains(out, "feita · 1 run · US$2.00") {
		t.Fatalf("contagem e US$ do cabeçalho deveriam contar só os runs visíveis:\n%s", out)
	}
	m = groupKey(t, m, "!")
	m.runFilter = "r2"
	if got := runIDs(m.visibleRuns()); got != "r2" {
		t.Fatalf("filtro / agrupado = %q", got)
	}
	if out := m.renderRunsPanel(118); !strings.Contains(out, "⎇ worktree-feita") || strings.Contains(out, "p-branch") {
		t.Fatalf("filtro / deveria deixar só o grupo do r2:\n%s", out)
	}
}

func TestAgrupadoCabeLargura(t *testing.T) {
	for _, w := range []int{80, 120, 200} {
		m := groupKey(t, groupedModel(w), "B")
		m.height = 12 // janela menor que a lista: rola mantendo a seleção
		m.runIdx = 5
		for _, l := range strings.Split(m.View(), "\n") {
			if lw := lipgloss.Width(l); lw > w {
				t.Fatalf("largura %d: linha com %d colunas: %q", w, lw, l)
			}
		}
		if out := m.renderRunsPanel(w - 2); !strings.Contains(out, "run r2") {
			t.Fatalf("largura %d: run selecionado fora da janela:\n%s", w, out)
		}
	}
	// Cabeçalho estreito: a situação sobrevive, a branch encolhe.
	g := groupRuns(groupedModel(80).runsByProject["hx"])[0]
	if h := groupHeader(g, 40); lipgloss.Width(h) > 40 || !strings.Contains(h, "○ em aberto") {
		t.Fatalf("cabeçalho em 40 colunas: %q", h)
	}
}
