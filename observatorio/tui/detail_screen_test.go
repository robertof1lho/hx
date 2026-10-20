package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
)

// Testes da tela integrada de detalhe do run (F3d-2): Update/View() com httptest servindo
// tui/testdata (fixtures reais), não só a lógica pura de detail_logic.go.

const (
	runFailedBlocked = "20261005T012820-368612" // halted_no_progress, com BLOCKED:
	runRejected      = "20261005T002546-4adb92" // revisões reprovadas
	runApproved      = "20261005T012044-d53dfa" // completed
)

// press envia uma tecla (nome no formato de tea.KeyMsg.String()) ao model.
func pressKey(m model, k string) (model, tea.Cmd) {
	var msg tea.KeyMsg
	switch k {
	case "enter":
		msg = tea.KeyMsg{Type: tea.KeyEnter}
	case "esc":
		msg = tea.KeyMsg{Type: tea.KeyEsc}
	case "backspace":
		msg = tea.KeyMsg{Type: tea.KeyBackspace}
	case "ctrl+d":
		msg = tea.KeyMsg{Type: tea.KeyCtrlD}
	case "ctrl+u":
		msg = tea.KeyMsg{Type: tea.KeyCtrlU}
	case "up":
		msg = tea.KeyMsg{Type: tea.KeyUp}
	case "down":
		msg = tea.KeyMsg{Type: tea.KeyDown}
	default:
		msg = tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(k)}
	}
	tm, cmd := m.Update(msg)
	return tm.(model), cmd
}

func pressAll(m model, keys ...string) model {
	for _, k := range keys {
		m, _ = pressKey(m, k)
	}
	return m
}

func typeText(m model, s string) model {
	for _, r := range s {
		m = pressAll(m, string(r))
	}
	return m
}

// openDetail seleciona o run `runID` do projeto observatorio, aperta Enter e entrega a
// resposta do detalhe ao model.
func openDetail(t *testing.T, width, height int, runID string) model {
	t.Helper()
	m := loadedModel(t, width, fixedClock(time.Date(2026, 10, 5, 1, 40, 0, 0, time.UTC)))
	m.height = height
	m.focus = focusRuns
	for i, p := range m.visibleProjects() {
		if p.Name == "observatorio" {
			m.projectIdx = i
		}
	}
	idx := -1
	for i, r := range m.visibleRuns() {
		if r.RunID == runID {
			idx = i
		}
	}
	if idx < 0 {
		t.Fatalf("run %s não está na lista", runID)
	}
	m.runIdx = idx
	m, cmd := pressKey(m, "enter")
	if m.screen != screenDetail {
		t.Fatalf("Enter num run deveria abrir o detalhe")
	}
	if cmd == nil {
		t.Fatalf("Enter deveria disparar a busca do detalhe")
	}
	tm, _ := m.Update(cmd())
	return tm.(model)
}

func viewLines(v string) []string { return strings.Split(v, "\n") }

func lineWith(t *testing.T, view string, parts ...string) string {
	t.Helper()
	for _, l := range viewLines(view) {
		ok := true
		for _, p := range parts {
			if !strings.Contains(l, p) {
				ok = false
				break
			}
		}
		if ok {
			return l
		}
	}
	t.Fatalf("nenhuma linha com %q na view:\n%s", parts, view)
	return ""
}

// --- critério 1 -------------------------------------------------------------------------

func TestDetailEnterOpensAndEscReturnsWithSameSelection(t *testing.T) {
	m := openDetail(t, 120, 40, runRejected)
	r, _ := m.currentRun()
	view := m.View()

	if !strings.Contains(view, "observatório › observatorio › "+runName(r)[:10]) {
		t.Fatalf("trilha do cabeçalho ausente:\n%s", view)
	}
	header := viewLines(view)[0]
	for _, want := range []string{formatDuration(r.ElapsedS), formatUSD(r.UsdEquivalent), formatTokens(r.Tokens), outcomeLabel(r.Outcome, false)} {
		if !strings.Contains(header, want) {
			t.Fatalf("cabeçalho deveria conter %q: %q", want, header)
		}
	}
	if strings.Contains(view, "Projetos") {
		t.Fatalf("a tela de detalhe não deveria mostrar o painel de projetos:\n%s", view)
	}

	idx := m.runIdx
	m, _ = pressKey(m, "esc")
	if m.screen != screenMain || m.runIdx != idx {
		t.Fatalf("Esc deveria voltar com a mesma seleção: screen=%v runIdx=%d (esperado %d)", m.screen, m.runIdx, idx)
	}
	if !strings.Contains(m.View(), "Resumo") {
		t.Fatalf("depois do Esc a tela principal deveria aparecer")
	}

	// Backspace também volta.
	m, cmd := pressKey(m, "enter")
	tm, _ := m.Update(cmd())
	m = tm.(model)
	m, _ = pressKey(m, "backspace")
	if m.screen != screenMain || m.runIdx != idx {
		t.Fatalf("Backspace deveria voltar com a mesma seleção")
	}
}

func TestDetailEnterOnProjectsPanelDoesNotOpen(t *testing.T) {
	m := loadedModel(t, 120, fixedClock(time.Now()))
	m, _ = pressKey(m, "enter")
	if m.screen != screenMain {
		t.Fatalf("Enter no painel de projetos não deveria abrir o detalhe")
	}
}

// --- critério 2 -------------------------------------------------------------------------

func TestDetailTimelineSymbolsOnRealFixtures(t *testing.T) {
	timeRe := regexp.MustCompile(`\d\d:\d\d:\d\d`)

	// Altura grande: a linha do tempo inteira (82 eventos) cabe na tela.
	m := openDetail(t, 200, 100, runFailedBlocked)
	view := m.View()
	blocked := lineWith(t, view, "⊘ tool_call main run_command: BLOCKED:")
	if !timeRe.MatchString(blocked) {
		t.Fatalf("linha sem hora HH:MM:SS: %q", blocked)
	}
	lineWith(t, view, "◆ llm_call main claude-sonnet-5-5")
	lineWith(t, view, "⚙ tool_call main list_dir")
	lineWith(t, view, "✗ phase_done", "IMPLEMENT ok=false")
	lineWith(t, view, "■ run_end", "outcome=halted_no_progress")
	lineWith(t, view, "• agent_max_iterations")
	if n := strings.Count(view, "⊘ tool_call"); n != 3 {
		t.Fatalf("esperava 3 bloqueios (⊘) na linha do tempo, vi %d", n)
	}

	// run com revisões reprovadas: ▣ phase_done ok no começo; ✗ review/phase_done na aba erros.
	m = openDetail(t, 200, 100, runRejected)
	view = pressAll(m, "g").View()
	lineWith(t, view, "▣ phase_done", "IMPLEMENT ok=true")
	view = pressAll(m, "6").View()
	lineWith(t, view, "✗ review", "approved=false")
	lineWith(t, view, "✗ phase_done", "REVIEW ok=false")

	// run aprovado: ✓ review (fim da linha do tempo).
	m = openDetail(t, 200, 100, runApproved)
	lineWith(t, m.View(), "✓ review", "approved=true")
}

// --- critério 3 -------------------------------------------------------------------------

func TestDetailEventPanelShowsAllFieldsWithWrappedDetail(t *testing.T) {
	m := openDetail(t, 120, 40, runFailedBlocked)
	m = pressAll(m, "n") // 1º bloqueio: seq 18
	e, ok := m.currentDetailEvent()
	if !ok || e.Seq != 18 {
		t.Fatalf("n deveria selecionar o 1º bloqueio (seq 18), veio %+v", e)
	}
	view := m.View()
	for _, want := range []string{"Evento", "seq 18 · " + eventLocalTime(e.Ts), "tipo: tool_call", "agente: main", "detalhe:"} {
		if !strings.Contains(view, want) {
			t.Fatalf("painel do evento deveria conter %q:\n%s", want, view)
		}
	}
	// largura útil do painel direito: 120 cols → esquerda 72, direita 48, miolo 46.
	lines := wrapText(e.Detail, 46)
	if len(lines) < 3 {
		t.Fatalf("o detalhe deveria quebrar em várias linhas, quebrou em %d", len(lines))
	}
	for _, l := range lines[:3] {
		if !strings.Contains(view, l) {
			t.Fatalf("linha quebrada %q ausente do painel:\n%s", l, view)
		}
	}
}

// --- critério 4 -------------------------------------------------------------------------

func TestDetailTabsSwitchAndKeepSelectionBySeq(t *testing.T) {
	m := openDetail(t, 120, 40, runFailedBlocked)
	if !strings.Contains(m.View(), "Linha do tempo — tudo") {
		t.Fatalf("aba inicial deveria ser tudo:\n%s", m.View())
	}
	if !strings.Contains(m.View(), "[tudo] · llm · tools · fases · review · erros") {
		t.Fatalf("linha de abas ausente:\n%s", m.View())
	}

	m = pressAll(m, "]")
	if m.detailTab != 1 || !strings.Contains(m.View(), "Linha do tempo — llm") {
		t.Fatalf("] deveria ir para llm (tab=%d)", m.detailTab)
	}
	for _, e := range m.currentDetailEvents() {
		if e.Kind != "llm_call" {
			t.Fatalf("aba llm só deveria ter llm_call, veio %s", e.Kind)
		}
	}
	m = pressAll(m, "[", "[", "[", "[", "[", "[", "[", "[") // llm → tudo → critérios → acessos → conversa → agentes → etapas → modelos → erros
	if m.detailTab != 5 || !strings.Contains(m.View(), "Linha do tempo — erros") {
		t.Fatalf("[ de tudo deveria circular até erros (tab=%d)", m.detailTab)
	}
	for _, e := range m.currentDetailEvents() {
		if !isErrorEvent(e) {
			t.Fatalf("aba erros só deveria ter erros/bloqueios: %+v", e)
		}
	}
	for i, name := range detailTabs {
		m = pressAll(m, detailTabKey(i))
		want := "Linha do tempo — " + name
		switch i {
		case stepsTab: // a aba "etapas" mostra os cards, não a linha do tempo
			want = "etapa"
		case criteriaTab: // a aba "critérios" mostra os critérios da revisão
			want = " critérios "
		case acessosTab: // a aba "acessos" mostra as fontes web e as permissões
			want = "fontes web e permissões"
		case conversaTab: // a aba "conversa" mostra o diálogo por agente (busca à parte)
			want = " conversa "
		}
		if i == lanesTab { // a aba "agentes" mostra as faixas por agente
			want = "quem trabalhou quando"
		}
		if m.detailTab != i || !strings.Contains(m.View(), want) {
			t.Fatalf("tecla %s deveria abrir a aba %s (tab=%d)", detailTabKey(i), name, m.detailTab)
		}
	}

	// Seleção mantida pelo seq: seq 18 (tool_call) fica na aba tools e volta em tudo.
	m = pressAll(m, "1", "n")
	m = pressAll(m, "3")
	if e, _ := m.currentDetailEvent(); e.Seq != 18 {
		t.Fatalf("seleção deveria continuar no seq 18 na aba tools, veio %d", e.Seq)
	}
	m = pressAll(m, "2") // seq 18 não é llm_call: não aparece
	m = pressAll(m, "1")
	if e, _ := m.currentDetailEvent(); e.Seq != 18 {
		t.Fatalf("ao voltar para tudo a seleção deveria ser o seq 18, veio %d", e.Seq)
	}
}

// --- critério 5 -------------------------------------------------------------------------

func TestDetailNavigationKeysSequence(t *testing.T) {
	m := openDetail(t, 120, 40, runFailedBlocked)
	seqNow := func() int { e, _ := m.currentDetailEvent(); return e.Seq }
	timeline := m.detail.Timeline
	var errSeqs []int
	for _, e := range timeline {
		if isErrorEvent(e) {
			errSeqs = append(errSeqs, e.Seq)
		}
	}
	if len(errSeqs) < 3 {
		t.Fatalf("a fixture deveria ter ao menos 3 erros/bloqueios, tem %d", len(errSeqs))
	}

	if seqNow() != timeline[len(timeline)-1].Seq {
		t.Fatalf("seleção inicial deveria ser o último evento")
	}
	m = pressAll(m, "g")
	if seqNow() != timeline[0].Seq {
		t.Fatalf("g deveria ir ao 1º evento, veio %d", seqNow())
	}
	m = pressAll(m, "j", "j", "down")
	if seqNow() != timeline[3].Seq {
		t.Fatalf("j j ↓ deveria ir ao 4º evento, veio %d", seqNow())
	}
	m = pressAll(m, "k", "up")
	if seqNow() != timeline[1].Seq {
		t.Fatalf("k ↑ deveria voltar ao 2º evento, veio %d", seqNow())
	}
	m = pressAll(m, "g", "ctrl+d")
	if want := m.detailHalfPage(); seqNow() != timeline[want].Seq || want < 5 {
		t.Fatalf("ctrl+d deveria descer meia página (%d), veio seq %d", want, seqNow())
	}
	m = pressAll(m, "ctrl+u")
	if seqNow() != timeline[0].Seq {
		t.Fatalf("ctrl+u deveria subir meia página, veio %d", seqNow())
	}
	m = pressAll(m, "G")
	if seqNow() != timeline[len(timeline)-1].Seq {
		t.Fatalf("G deveria ir ao último evento")
	}

	// n/N: de qualquer ponto, e a partir de qualquer aba.
	m = pressAll(m, "g", "2") // aba llm: o erro não está visível ali
	m = pressAll(m, "n")
	if seqNow() != errSeqs[0] || m.detailTab != 0 {
		t.Fatalf("n deveria ir ao 1º erro (seq %d) mostrando-o na aba tudo; veio seq %d aba %d", errSeqs[0], seqNow(), m.detailTab)
	}
	m = pressAll(m, "n")
	if seqNow() != errSeqs[1] {
		t.Fatalf("n deveria ir ao 2º erro (%d), veio %d", errSeqs[1], seqNow())
	}
	m = pressAll(m, "N")
	if seqNow() != errSeqs[0] {
		t.Fatalf("N deveria voltar ao 1º erro, veio %d", seqNow())
	}
	m = pressAll(m, "N") // não há anterior: permanece
	if seqNow() != errSeqs[0] {
		t.Fatalf("N sem erro anterior deveria manter a seleção, veio %d", seqNow())
	}
	m = pressAll(m, "G", "N")
	if seqNow() != errSeqs[len(errSeqs)-1] {
		t.Fatalf("N a partir do fim deveria ir ao último erro, veio %d", seqNow())
	}
}

func TestDetailSlashFilterTypingEscAndKeepSelection(t *testing.T) {
	m := openDetail(t, 120, 40, runFailedBlocked)
	m = pressAll(m, "n") // seq 18
	total := len(m.currentDetailEvents())

	m = pressAll(m, "/")
	if !m.detailFiltering {
		t.Fatalf("/ deveria abrir o filtro")
	}
	// Enquanto digita, as teclas vão para o texto (q não sai, j não move, 1 não troca a aba).
	var cmd tea.Cmd
	m, cmd = pressKey(m, "q")
	if cmd != nil || m.detailFilterDraft != "q" {
		t.Fatalf("q durante o filtro deveria virar texto, draft=%q cmd=%v", m.detailFilterDraft, cmd != nil)
	}
	m, _ = pressKey(m, "backspace")
	m = typeText(m, "BLOCKED")
	if m.detailFilterDraft != "BLOCKED" || m.detailTab != 0 || m.screen != screenDetail {
		t.Fatalf("texto do filtro inesperado: %q", m.detailFilterDraft)
	}
	if !strings.Contains(m.View(), "/BLOCKED") {
		t.Fatalf("a view deveria mostrar o filtro em edição:\n%s", m.View())
	}
	m = pressAll(m, "enter")
	if m.detailFiltering || m.detailFilter != "BLOCKED" {
		t.Fatalf("Enter deveria confirmar o filtro")
	}
	evs := m.currentDetailEvents()
	if len(evs) != 3 || len(evs) >= total {
		t.Fatalf("filtro BLOCKED deveria deixar 3 eventos (de %d), deixou %d", total, len(evs))
	}
	if e, _ := m.currentDetailEvent(); e.Seq != 18 {
		t.Fatalf("seleção deveria ser mantida pelo seq (18), veio %d", e.Seq)
	}

	// Esc com filtro ativo cancela o filtro e permanece no detalhe; sem filtro, volta.
	m = pressAll(m, "esc")
	if m.detailFilter != "" || m.screen != screenDetail || len(m.currentDetailEvents()) != total {
		t.Fatalf("Esc deveria só limpar o filtro (filtro=%q screen=%v)", m.detailFilter, m.screen)
	}
	m = pressAll(m, "esc")
	if m.screen != screenMain {
		t.Fatalf("Esc sem filtro deveria voltar à tela principal")
	}

	// Esc durante a digitação cancela o rascunho.
	m = openDetail(t, 120, 40, runFailedBlocked)
	m = typeText(pressAll(m, "/"), "xyz")
	m = pressAll(m, "esc")
	if m.detailFiltering || m.detailFilter != "" || m.screen != screenDetail {
		t.Fatalf("Esc durante a digitação deveria cancelar o filtro e ficar no detalhe")
	}
}

// --- critério 6 -------------------------------------------------------------------------

func TestDetailGroupedErrorsPanelWithRealErrors(t *testing.T) {
	m := openDetail(t, 200, 40, runFailedBlocked)
	view := m.View()
	if !strings.Contains(view, "Erros agrupados") {
		t.Fatalf("painel de erros agrupados ausente:\n%s", view)
	}
	groups := groupErrors(m.detail.Timeline)
	if len(groups) == 0 {
		t.Fatalf("a fixture deveria ter erros")
	}
	total := 0
	for _, g := range groups {
		total += g.Count
		if !strings.Contains(view, g.String()) {
			t.Fatalf("grupo %q ausente:\n%s", g.String(), view)
		}
		l := lineWith(t, view, "1ª "+eventLocalTime(g.First), "última "+eventLocalTime(g.Last))
		_ = l
	}
	if total != 4 { // 3 bloqueios (seq 18, 20 e mais um) + phase_done IMPLEMENT ok=false
		t.Fatalf("os 4 eventos de erro/bloqueio reais deveriam estar nos grupos, total=%d", total)
	}
	lineWith(t, view, "⊘×2 run_command")
	// Cada grupo vem com 1ª e última ocorrência diferentes quando há repetição.
	for _, g := range groups {
		if g.Count > 1 && g.First == g.Last {
			t.Fatalf("grupo repetido deveria ter 1ª ≠ última: %+v", g)
		}
	}

	// Run aprovado, mas com um bloqueio real (cut -c1-300): 1 grupo ⊘×1.
	m = openDetail(t, 200, 40, runApproved)
	lineWith(t, m.View(), "⊘×1 run_command")
}

// --- critério 7 -------------------------------------------------------------------------

// pump executa `cmd` (e os comandos que as respostas geram) alimentando o model; o tick de
// 2 s (tea.Tick) não é aguardado.
func pump(t *testing.T, m model, cmd tea.Cmd) model {
	t.Helper()
	if cmd == nil {
		return m
	}
	ch := make(chan tea.Msg, 1)
	go func() { ch <- cmd() }()
	var msg tea.Msg
	select {
	case msg = <-ch:
	case <-time.After(400 * time.Millisecond):
		return m // tick (dorme 2 s): ignorado
	}
	switch msg := msg.(type) {
	case tea.BatchMsg:
		for _, c := range msg {
			m = pump(t, m, c)
		}
		return m
	case tickMsg:
		return m
	default:
		tm, next := m.Update(msg)
		return pump(t, tm.(model), next)
	}
}

func TestDetailAutoRefreshWhileRunningKeepsSelectionAndHonorsPause(t *testing.T) {
	data, err := os.ReadFile("testdata/run-20261005T012820-368612.json")
	if err != nil {
		t.Fatal(err)
	}
	var full RunDetail
	if err := json.Unmarshal(data, &full); err != nil {
		t.Fatal(err)
	}
	full.Summary.RunID = "live-1"
	full.Summary.Outcome = "running"
	if len(full.Timeline) < 31 {
		t.Fatalf("a fixture deveria ter ≥ 31 eventos, tem %d", len(full.Timeline))
	}
	// Dois lotes derivados em memória da fixture real: o 2º tem eventos a mais, no fim.
	batch1, batch2 := full, full
	batch1.Timeline = full.Timeline[:20]
	batch2.Timeline = full.Timeline[:30]

	var batch, detailCalls atomic.Int32
	batch.Store(1)
	mux := http.NewServeMux()
	writeJSON := func(w http.ResponseWriter, v any) {
		w.Header().Set("content-type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(v)
	}
	mux.HandleFunc("/api/projects", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, []Project{{Name: "x", Runs: 1}})
	})
	mux.HandleFunc("/api/projects/x/runs", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, []RunSummary{full.Summary})
	})
	mux.HandleFunc("/api/projects/x/runs/live-1", func(w http.ResponseWriter, r *http.Request) {
		detailCalls.Add(1)
		if batch.Load() == 1 {
			writeJSON(w, batch1)
			return
		}
		writeJSON(w, batch2)
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()

	// Relógio injetável: só avança quando o teste manda.
	now := time.Date(2026, 10, 5, 12, 0, 0, 0, time.UTC)
	m := newModel(NewClient(srv.URL), func() time.Time { return now })
	m.height = 40

	// Estado montado só por Update + comandos com respostas HTTP.
	m = pump(t, m, fetchProjectsCmd(m.client)) // projetos → runs
	m.focus = focusRuns
	m, cmd := pressKey(m, "enter")
	if m.screen != screenDetail || cmd == nil {
		t.Fatalf("Enter deveria abrir o detalhe e buscá-lo")
	}
	m = pump(t, m, cmd) // lote 1
	if m.detail == nil || len(m.detail.Timeline) != 20 {
		t.Fatalf("o detalhe deveria ter o lote 1 (20 eventos): %+v", m.detail)
	}
	m = pressAll(m, "g", "j", "j", "j", "j") // evento do meio: seq 5
	if e, _ := m.currentDetailEvent(); e.Seq != 5 {
		t.Fatalf("seleção deveria estar no seq 5, veio %d", e.Seq)
	}
	batch.Store(2)

	tick := func(m model) (model, int32) {
		t.Helper()
		before := detailCalls.Load()
		tm, cmd := m.Update(tickMsg{})
		if cmd == nil {
			t.Fatalf("o tick deveria se reagendar")
		}
		m = pump(t, tm.(model), cmd)
		return m, detailCalls.Load() - before
	}

	// Menos de 2 s desde a última busca: nenhuma requisição ao detalhe.
	now = now.Add(time.Second)
	m, n := tick(m)
	if n != 0 || len(m.detail.Timeline) != 20 {
		t.Fatalf("1 s depois da última busca não deveria recarregar (pedidos=%d)", n)
	}

	// 2 s depois da busca: recarrega (lote 2, mais eventos) e mantém o seq 5.
	now = now.Add(time.Second)
	m, n = tick(m)
	if n != 1 {
		t.Fatalf("2 s depois, o run running deveria ser recarregado 1 vez, foram %d", n)
	}
	if len(m.detail.Timeline) != 30 {
		t.Fatalf("o detalhe deveria ter o lote 2 (30 eventos), tem %d", len(m.detail.Timeline))
	}
	if e, _ := m.currentDetailEvent(); e.Seq != 5 {
		t.Fatalf("a seleção deveria ser preservada pelo seq (5), veio %d", e.Seq)
	}
	if m.screen != screenDetail {
		t.Fatalf("a recarga não deveria sair do detalhe")
	}
	if !strings.Contains(m.View(), "seq 5 ·") {
		t.Fatalf("o painel do evento deveria continuar no seq 5:\n%s", m.View())
	}

	// Tick no mesmo instante da última busca: o intervalo de 2 s é respeitado.
	if _, n = tick(m); n != 0 {
		t.Fatalf("sem 2 s desde a última busca não deveria recarregar (pedidos=%d)", n)
	}

	// espaço congela a atualização: mesmo com o relógio bem adiante, o tick não busca nada.
	m = pressAll(m, " ")
	if !m.paused || !strings.Contains(m.View(), "atualização pausada") {
		t.Fatalf("espaço deveria pausar a atualização no detalhe")
	}
	now = now.Add(10 * time.Second)
	if m, n = tick(m); n != 0 {
		t.Fatalf("pausado, o detalhe não deveria ser recarregado (pedidos=%d)", n)
	}

	// Despausado e com o relógio adiante, volta a recarregar.
	m = pressAll(m, " ")
	if _, n = tick(m); n != 1 {
		t.Fatalf("despausado, deveria recarregar 1 vez, foram %d", n)
	}
}

// Run terminal: abrir com Enter busca o detalhe, mas o tick não recarrega automaticamente.
func TestDetailTerminalRunIsNotAutoReloaded(t *testing.T) {
	var detailCalls atomic.Int32
	mux := http.NewServeMux()
	serve := func(route, file string, count bool) {
		mux.HandleFunc(route, func(w http.ResponseWriter, r *http.Request) {
			if count {
				detailCalls.Add(1)
			}
			data, err := os.ReadFile(file)
			if err != nil {
				t.Errorf("lendo %s: %v", file, err)
			}
			w.Header().Set("content-type", "application/json; charset=utf-8")
			_, _ = w.Write(data)
		})
	}
	serve("/api/projects", "testdata/projects.json", false)
	serve("/api/projects/observatorio/runs", "testdata/runs-observatorio.json", false)
	serve("/api/projects/hx/runs", "testdata/runs-hx.json", false)
	serve("/api/projects/observatorio/runs/"+runApproved, "testdata/run-"+runApproved+".json", true)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	now := time.Date(2026, 10, 5, 12, 0, 0, 0, time.UTC)
	m := newModel(NewClient(srv.URL), func() time.Time { return now })
	m.height = 40
	m = pump(t, m, fetchProjectsCmd(m.client))
	m.focus = focusRuns
	for i, p := range m.visibleProjects() {
		if p.Name == "observatorio" {
			m.projectIdx = i
		}
	}
	for i, r := range m.visibleRuns() {
		if r.RunID == runApproved {
			m.runIdx = i
		}
	}
	if r, ok := m.currentRun(); !ok || r.RunID != runApproved || r.Outcome != "completed" {
		t.Fatalf("o run aprovado deveria estar selecionado: %+v", r)
	}
	m, cmd := pressKey(m, "enter")
	m = pump(t, m, cmd) // Enter sempre busca
	if detailCalls.Load() != 1 || m.detail == nil {
		t.Fatalf("Enter deveria buscar o detalhe 1 vez, foram %d", detailCalls.Load())
	}

	for i := 0; i < 3; i++ {
		now = now.Add(10 * time.Second)
		tm, cmd := m.Update(tickMsg{})
		m = pump(t, tm.(model), cmd)
	}
	if got := detailCalls.Load(); got != 1 {
		t.Fatalf("run terminal não deveria ser recarregado no tick: %d pedidos ao detalhe", got)
	}
	if m.screen != screenDetail || m.detail == nil {
		t.Fatalf("o detalhe deveria continuar aberto e carregado")
	}
}

// A lista de runs que passa o run aberto de `running` para terminal não dispara nova busca de
// detalhe: a recarga automática do detalhe só vale com o run `running` (item 7).
func TestDetailRunsListTransitionToTerminalDoesNotFetchDetail(t *testing.T) {
	data, err := os.ReadFile("testdata/run-" + runApproved + ".json")
	if err != nil {
		t.Fatal(err)
	}
	var full RunDetail
	if err := json.Unmarshal(data, &full); err != nil {
		t.Fatal(err)
	}
	full.Summary.RunID = "live-2"
	running := full.Summary
	running.Outcome = "running"
	terminal := full.Summary
	terminal.Outcome = "completed"
	detail := full
	detail.Summary = running

	var listTerminal atomic.Bool
	var detailCalls atomic.Int32
	mux := http.NewServeMux()
	writeJSON := func(w http.ResponseWriter, v any) {
		w.Header().Set("content-type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(v)
	}
	mux.HandleFunc("/api/projects", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, []Project{{Name: "x", Runs: 1}})
	})
	mux.HandleFunc("/api/projects/x/runs", func(w http.ResponseWriter, r *http.Request) {
		if listTerminal.Load() {
			writeJSON(w, []RunSummary{terminal})
			return
		}
		writeJSON(w, []RunSummary{running})
	})
	mux.HandleFunc("/api/projects/x/runs/live-2", func(w http.ResponseWriter, r *http.Request) {
		detailCalls.Add(1)
		writeJSON(w, detail)
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()

	// Relógio parado: o tick nunca atinge o intervalo de 2 s por conta própria.
	now := time.Date(2026, 10, 5, 12, 0, 0, 0, time.UTC)
	m := newModel(NewClient(srv.URL), func() time.Time { return now })
	m.height = 40
	m = pump(t, m, fetchProjectsCmd(m.client))
	m.focus = focusRuns
	if r, ok := m.currentRun(); !ok || r.Outcome != "running" {
		t.Fatalf("o run deveria estar selecionado e running: %+v", r)
	}
	before := detailCalls.Load()
	m, cmd := pressKey(m, "enter")
	m = pump(t, m, cmd)
	if m.screen != screenDetail || m.detail == nil {
		t.Fatalf("Enter deveria abrir o detalhe carregado")
	}
	if got := detailCalls.Load() - before; got != 1 {
		t.Fatalf("abrir o detalhe deveria fazer 1 pedido, fez %d", got)
	}

	// A lista passa a mostrar o run terminal e chega pelo fluxo de tick/Update.
	listTerminal.Store(true)
	after := detailCalls.Load()
	tm, cmd := m.Update(tickMsg{})
	m = pump(t, tm.(model), cmd)
	if r, ok := m.currentRun(); !ok || r.Outcome != "completed" {
		t.Fatalf("a lista terminal deveria ter chegado ao model: %+v", r)
	}
	if got := detailCalls.Load() - after; got != 0 {
		t.Fatalf("a transição para terminal não deveria buscar o detalhe, fez %d pedidos", got)
	}
	if m.screen != screenDetail || m.detail == nil {
		t.Fatalf("o detalhe deveria continuar aberto e carregado")
	}
}

// Erros e bloqueios são destacados em cor E símbolo: styleFailed precisa ter foreground.
func TestStyleFailedHasForegroundColor(t *testing.T) {
	if _, none := styleFailed.GetForeground().(lipgloss.NoColor); none {
		t.Fatalf("styleFailed deveria ter foreground (cor), não só negrito")
	}
	if !styleFailed.GetBold() {
		t.Fatalf("styleFailed deveria manter o negrito")
	}
}

// --- critério 8 -------------------------------------------------------------------------

func TestDetailNarrowLayoutFillsHeightAndStacksEventBelowTimeline(t *testing.T) {
	m := openDetail(t, 90, 30, runFailedBlocked)
	view := m.View()
	lines := viewLines(view)
	if len(lines) != 30 {
		t.Fatalf("a tela deveria ter exatamente 30 linhas, tem %d:\n%s", len(lines), view)
	}
	for i, l := range lines {
		if w := lipglossWidth(l); w > 90 {
			t.Fatalf("linha %d com %d colunas (> 90): %q", i, w, l)
		}
	}
	tl, ev, er := -1, -1, -1
	for i, l := range lines {
		switch {
		case strings.Contains(l, "Linha do tempo") && tl < 0:
			tl = i
		case strings.Contains(l, "Evento") && ev < 0:
			ev = i
		case strings.Contains(l, "Erros agrupados") && er < 0:
			er = i
		}
	}
	if tl < 0 || ev < 0 || er < 0 || !(tl < ev && ev < er) {
		t.Fatalf("em < 100 colunas: linha do tempo (%d), evento (%d), erros (%d) deveriam estar empilhados", tl, ev, er)
	}
	if !strings.Contains(lines[0], "observatório › observatorio ›") {
		t.Fatalf("trilha ausente no cabeçalho estreito: %q", lines[0])
	}
}

func TestDetailWideLayoutFillsHeightAndSidebySide(t *testing.T) {
	for _, width := range []int{120, 200, 260} {
		m := openDetail(t, width, 40, runFailedBlocked)
		lines := viewLines(m.View())
		if len(lines) != 40 {
			t.Fatalf("largura %d: esperava 40 linhas, tem %d", width, len(lines))
		}
		for i, l := range lines {
			if w := lipglossWidth(l); w > width {
				t.Fatalf("largura %d: linha %d com %d colunas", width, i, w)
			}
		}
		// Lado a lado: a linha do título da linha do tempo também tem o painel do evento.
		lineWith(t, m.View(), "Linha do tempo", "Evento")
	}
}

func TestDetailFooterHelpAndQuit(t *testing.T) {
	m := openDetail(t, 120, 40, runFailedBlocked)
	footer := viewLines(m.View())[39]
	for _, want := range []string{"Esc", "j/k", "ctrl+d", "n/N", "filtrar", "q sair"} {
		if !strings.Contains(footer, want) {
			t.Fatalf("rodapé do detalhe deveria conter %q: %q", want, footer)
		}
	}
	m = pressAll(m, "?")
	view := m.View()
	for _, want := range []string{"Ajuda — tela de detalhe do run", "Backspace", "ctrl+d/ctrl+u", "[/], 1-9", "9 agentes", "8 etapas", "7 modelos", "4 fases", "3 tools", "faixa \"agora\"", "n/N", "Esc cancela"} {
		if !strings.Contains(view, want) {
			t.Fatalf("ajuda deveria conter %q:\n%s", want, view)
		}
	}
	m = pressAll(m, "?")
	if m.showHelp {
		t.Fatalf("? deveria fechar a ajuda")
	}
	_, cmd := pressKey(m, "q")
	if cmd == nil {
		t.Fatalf("q deveria encerrar")
	}
	if _, ok := cmd().(tea.QuitMsg); !ok {
		t.Fatalf("q deveria produzir tea.QuitMsg")
	}
}
