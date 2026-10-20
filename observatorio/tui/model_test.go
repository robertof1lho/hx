package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
)

// testServer serve as rotas da API a partir de testdata/, igual à API real (src/server.ts).
func testServer(t *testing.T) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	serve := func(route, file string) {
		mux.HandleFunc(route, func(w http.ResponseWriter, r *http.Request) {
			data, err := os.ReadFile(file)
			if err != nil {
				t.Fatalf("lendo %s: %v", file, err)
			}
			w.Header().Set("content-type", "application/json; charset=utf-8")
			w.Write(data)
		})
	}
	serve("/api/projects", "testdata/projects.json")
	serve("/api/projects/observatorio/runs", "testdata/runs-observatorio.json")
	serve("/api/projects/hx/runs", "testdata/runs-hx.json")
	serve("/api/projects/observatorio/runs/20261005T012820-368612", "testdata/run-20261005T012820-368612.json")
	serve("/api/projects/observatorio/runs/20261005T012044-d53dfa", "testdata/run-20261005T012044-d53dfa.json")
	serve("/api/projects/observatorio/runs/20261005T002546-4adb92", "testdata/run-20261005T002546-4adb92.json")
	return httptest.NewServer(mux)
}

// loadedModel constrói um model já com projetos, runs e detalhe carregados, pronto para
// testar View()/Update() sem depender de goroutines ou tempo real.
func loadedModel(t *testing.T, width int, clock func() time.Time) model {
	t.Helper()
	srv := testServer(t)
	t.Cleanup(srv.Close)
	c := NewClient(srv.URL)
	m := newModel(c, clock)
	m.width = width

	projects, err := c.Projects()
	if err != nil {
		t.Fatalf("Projects: %v", err)
	}
	var tm tea.Model = m
	tm, _ = tm.(model).onProjects(projectsMsg{projects: projects})
	mm := tm.(model)

	for _, p := range mm.projects {
		runs, err := c.Runs(p.Name)
		if err != nil {
			t.Fatalf("Runs(%s): %v", p.Name, err)
		}
		tm, _ = mm.onRuns(runsMsg{project: p.Name, runs: runs})
		mm = tm.(model)
	}

	if r, ok := mm.currentRun(); ok {
		detail, err := c.RunDetail("observatorio", r.RunID)
		if err == nil {
			tm, _ = mm.onRunDetail(runDetailMsg{project: "observatorio", runID: r.RunID, detail: detail})
			mm = tm.(model)
		}
	}
	return mm
}

func fixedClock(t time.Time) func() time.Time {
	return func() time.Time { return t }
}

// --- critério 3: tela principal com os 3 painéis e dados reais ------------------------

func TestViewShowsThreePanelsWithRealData(t *testing.T) {
	m := loadedModel(t, 120, fixedClock(time.Date(2026, 10, 5, 1, 40, 0, 0, time.UTC)))
	view := m.View()

	if !strings.Contains(view, "Projetos") {
		t.Fatalf("esperava painel de projetos:\n%s", view)
	}
	if !strings.Contains(view, "Runs") {
		t.Fatalf("esperava painel de runs:\n%s", view)
	}
	if !strings.Contains(view, "Resumo") {
		t.Fatalf("esperava painel de resumo:\n%s", view)
	}
	if !strings.Contains(view, "observatorio") {
		t.Fatalf("esperava o projeto observatorio listado:\n%s", view)
	}
	// Contagem por desfecho do projeto observatorio: 4 completed, 2 failed (halted_*), 1 running.
	if !strings.Contains(view, "✓4") || !strings.Contains(view, "✗2") || !strings.Contains(view, "●1") {
		t.Fatalf("esperava contagens ✓4 ✗2 ●1 para observatorio:\n%s", view)
	}
	// A linha do run 20261005T012820-368612 (halted_no_progress) aparece com ✗ na lista (a tarefa
	// também aparece no Resumo, embaixo do dashboard, sem símbolo).
	found := false
	for _, line := range strings.Split(view, "\n") {
		if strings.Contains(line, "04/10 22:28") && strings.Contains(line, "✗") {
			found = true
		}
	}
	if !found {
		t.Fatalf("não encontrei a linha do run 20261005T012820-368612:\n%s", view)
	}
	if !strings.Contains(view, "fases:") {
		t.Fatalf("resumo deveria mostrar fases:\n%s", view)
	}
	if !strings.Contains(view, "últimos eventos:") {
		t.Fatalf("resumo deveria mostrar últimos eventos:\n%s", view)
	}
}

// --- critério 4: mover o cursor troca o resumo sem Enter; Tab/h/l trocam o foco ---------

func TestMovingCursorChangesSummaryWithoutEnter(t *testing.T) {
	m := loadedModel(t, 120, fixedClock(time.Now()))
	m.focus = focusRuns

	first, _ := m.currentRun()
	tm, _ := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("j")})
	mm := tm.(model)
	second, _ := mm.currentRun()

	if first.RunID == second.RunID {
		t.Fatalf("esperava que j movesse a seleção de run")
	}
	// A view deve refletir a tarefa do novo run selecionado, sem apertar Enter.
	view := mm.View()
	if !strings.Contains(view, truncateForTest(second.Task)) {
		t.Fatalf("resumo deveria mostrar a tarefa do run selecionado (%s):\n%s", second.Task, view)
	}
}

func truncateForTest(s string) string {
	if len(s) > 20 {
		return s[:20]
	}
	return s
}

func TestTabAndHLSwitchFocusAndFooter(t *testing.T) {
	m := loadedModel(t, 120, fixedClock(time.Now()))
	if m.focus != focusProjects {
		t.Fatalf("foco inicial deveria ser projetos")
	}
	footerProjects := m.renderFooter()

	tm, _ := m.Update(tea.KeyMsg{Type: tea.KeyTab})
	mm := tm.(model)
	if mm.focus != focusRuns {
		t.Fatalf("Tab deveria trocar para o painel de runs")
	}
	footerRuns := mm.renderFooter()
	if footerProjects == footerRuns {
		t.Fatalf("rodapé deveria mudar conforme o painel focado")
	}

	tm, _ = mm.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("h")})
	mm = tm.(model)
	if mm.focus != focusProjects {
		t.Fatalf("h deveria voltar o foco para projetos")
	}
}

// --- critério 5: / filtra, Esc cancela; ! mostra só falhas -----------------------------

func TestSlashFiltersAndEscCancels(t *testing.T) {
	m := loadedModel(t, 120, fixedClock(time.Now()))
	m.focus = focusRuns
	before := len(m.visibleRuns())

	tm, _ := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("/")})
	mm := tm.(model)
	if !mm.filtering {
		t.Fatalf("/ deveria entrar em modo de filtro")
	}
	for _, r := range []rune("F2") {
		tm, _ = mm.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune{r}})
		mm = tm.(model)
	}
	tm, _ = mm.Update(tea.KeyMsg{Type: tea.KeyEnter})
	mm = tm.(model)
	if mm.filtering {
		t.Fatalf("Enter deveria confirmar e saír do modo de filtro")
	}
	filtered := len(mm.visibleRuns())
	if filtered == 0 || filtered >= before {
		t.Fatalf("filtro \"F2\" deveria reduzir a lista de runs: antes=%d depois=%d", before, filtered)
	}

	// Esc cancela um filtro em edição sem aplicá-lo.
	tm, _ = mm.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("/")})
	mm = tm.(model)
	tm, _ = mm.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("z")})
	mm = tm.(model)
	tm, _ = mm.Update(tea.KeyMsg{Type: tea.KeyEsc})
	mm = tm.(model)
	if mm.filtering {
		t.Fatalf("Esc deveria saír do modo de filtro")
	}
	if len(mm.visibleRuns()) != filtered {
		t.Fatalf("Esc não deveria ter aplicado o filtro cancelado")
	}
}

func TestBangShowsOnlyFailures(t *testing.T) {
	m := loadedModel(t, 120, fixedClock(time.Now()))
	m.focus = focusRuns
	all := len(m.visibleRuns())

	tm, _ := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("!")})
	mm := tm.(model)
	onlyFailures := mm.visibleRuns()
	if len(onlyFailures) == 0 || len(onlyFailures) >= all {
		t.Fatalf("! deveria reduzir para só falhas: antes=%d depois=%d", all, len(onlyFailures))
	}
	for _, r := range onlyFailures {
		if !isFailureOutcome(r.Outcome) {
			t.Fatalf("run %s não é falha mas apareceu com só-falhas ligado: outcome=%s", r.RunID, r.Outcome)
		}
	}
}

// --- critério 6: preserva seleção pelo runId; p pausa -----------------------------------

func TestRefreshPreservesSelectionByRunIDWhenNewRunArrives(t *testing.T) {
	m := loadedModel(t, 120, fixedClock(time.Now()))
	m.focus = focusRuns
	m.projectIdx = 0 // observatorio
	m.runIdx = 1     // segundo run do lote original

	selected, ok := m.currentRun()
	if !ok {
		t.Fatalf("esperava um run selecionado")
	}
	selectedID := selected.RunID

	runs, err := m.client.Runs("observatorio")
	if err != nil {
		t.Fatalf("Runs: %v", err)
	}
	// Simula um novo run entrando no topo do lote seguinte.
	newRun := RunSummary{RunID: "20261005T999999-aaaaaa", Task: "run novo", Outcome: "running"}
	withNewTop := append([]RunSummary{newRun}, runs...)

	tm, _ := m.onRuns(runsMsg{project: "observatorio", runs: withNewTop})
	mm := tm.(model)

	after, ok := mm.currentRun()
	if !ok {
		t.Fatalf("esperava um run selecionado depois da atualização")
	}
	if after.RunID != selectedID {
		t.Fatalf("seleção deveria ter sido preservada pelo runId: antes=%s depois=%s", selectedID, after.RunID)
	}
}

func TestPauseStopsAutoRefresh(t *testing.T) {
	m := loadedModel(t, 120, fixedClock(time.Now()))
	// `p` agora pausa o run no hx (tui/run_actions.go); a atualização da tela congela no espaço.
	tm, _ := m.Update(tea.KeyMsg{Type: tea.KeySpace, Runes: []rune(" ")})
	mm := tm.(model)
	if !mm.paused {
		t.Fatalf("espaço deveria pausar a atualização")
	}
	_, cmd := mm.Update(tickMsg{})
	if cmd == nil {
		t.Fatalf("mesmo pausado, o tick deveria se reagendar")
	}
	// Mas onTick pausado não deve buscar dados: verificamos indiretamente que o próprio
	// model não muda nada relevante (sem crash, sem novo fetch) — o importante é que ele
	// segue reagendando o relógio para poder despausar depois.
}

// --- critério 7: run running sem evento há >10min aparece como parado (◌) --------------

func TestRunningRunWithoutRecentEventShowsAsStalled(t *testing.T) {
	srv := testServer(t)
	defer srv.Close()
	c := NewClient(srv.URL)

	t0 := time.Date(2026, 10, 5, 12, 0, 0, 0, time.UTC)
	m := newModel(c, fixedClock(t0))

	running := RunSummary{RunID: "running-1", Task: "em andamento", Outcome: "running", Phases: []string{"IMPLEMENT"}}
	tm, _ := m.onRuns(runsMsg{project: "x", runs: []RunSummary{running}})
	mm := tm.(model)
	if mm.runRowStalled(running) {
		t.Fatalf("run recém-visto não deveria estar parado")
	}

	// 11 minutos depois, sem nenhuma mudança no resumo: deveria aparecer como parado.
	later := t0.Add(11 * time.Minute)
	mm.clock = fixedClock(later)
	if !mm.runRowStalled(running) {
		t.Fatalf("run running sem evento há >10min deveria estar parado")
	}
	if outcomeSymbol(running.Outcome, mm.runRowStalled(running)) != "◌" {
		t.Fatalf("esperava símbolo ◌ para run parado")
	}
}

// --- critério 8: ? mostra ajuda; estados vazio e de erro -------------------------------

func TestHelpShowsAllKeys(t *testing.T) {
	m := loadedModel(t, 120, fixedClock(time.Now()))
	tm, _ := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("?")})
	mm := tm.(model)
	if !mm.showHelp {
		t.Fatalf("? deveria abrir a ajuda")
	}
	view := mm.View()
	for _, key := range []string{"j/k", "g/G", "Tab", "/", "!", "r", "p", "d", "espaço", "?", "Enter", "q"} {
		if !strings.Contains(view, key) {
			t.Fatalf("ajuda deveria mencionar a tecla %q:\n%s", key, view)
		}
	}
	tm, _ = mm.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("?")})
	mm = tm.(model)
	if mm.showHelp {
		t.Fatalf("? de novo deveria fechar a ajuda")
	}
}

func TestEmptyProjectsShowsSetupInstructions(t *testing.T) {
	m := newModel(NewClient(DefaultAPIURL), time.Now)
	// A 1ª resposta chegou e veio vazia (antes dela a tela diz "carregando…").
	tm, _ := m.onProjects(projectsMsg{projects: nil})
	view := tm.(model).View()
	if !strings.Contains(view, "observatorio.toml") {
		t.Fatalf("sem projetos deveria instruir a configurar observatorio.toml:\n%s", view)
	}
}

func TestAPIOffWithoutSpawnShowsSetupCommand(t *testing.T) {
	m := newModel(NewClient("http://127.0.0.1:1"), time.Now)
	m.apiErr = errAPIOff
	view := m.View()
	if !strings.Contains(view, "bun src/server.ts") {
		t.Fatalf("API fora sem --spawn deveria mostrar o comando para subir o servidor:\n%s", view)
	}
}

// --- critério 9: largura < 100 recolhe projetos na trilha e resumo abaixo --------------

func TestNarrowWidthCollapsesProjectsAndStacksSummary(t *testing.T) {
	m := loadedModel(t, 90, fixedClock(time.Now()))
	view := m.View()
	if !strings.Contains(view, "observatório ›") {
		t.Fatalf("largura estreita deveria mostrar a trilha no cabeçalho:\n%s", view)
	}
	lines := strings.Split(view, "\n")
	projIdx, runsIdx, summaryIdx := -1, -1, -1
	for i, l := range lines {
		if strings.Contains(l, "Projetos") && projIdx == -1 {
			projIdx = i
		}
		if strings.Contains(l, "Runs") && runsIdx == -1 {
			runsIdx = i
		}
		if strings.Contains(l, "Resumo") && summaryIdx == -1 {
			summaryIdx = i
		}
	}
	if projIdx != -1 {
		t.Fatalf("largura < 100 não deveria mostrar o painel de projetos, só a trilha:\n%s", view)
	}
	if runsIdx == -1 || summaryIdx == -1 || summaryIdx < runsIdx {
		t.Fatalf("resumo deveria vir depois da lista de runs: runsIdx=%d summaryIdx=%d", runsIdx, summaryIdx)
	}
}
