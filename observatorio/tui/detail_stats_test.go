package main

import (
	"encoding/json"
	"fmt"
	"os"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/lipgloss"
)

// Testes da faixa "agora", do Gantt de fases, da tabela por ferramenta e por modelo
// (detail_stats.go + detail_view.go), com fixtures reais de tui/testdata.

func loadDetailFixture(t *testing.T, name string) RunDetail {
	t.Helper()
	data, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	var d RunDetail
	if err := json.Unmarshal(data, &d); err != nil {
		t.Fatal(err)
	}
	return d
}

func tsOf(t *testing.T, s string) time.Time {
	t.Helper()
	v, err := time.Parse(time.RFC3339, s)
	if err != nil {
		t.Fatal(err)
	}
	return v
}

// runningDetail: run real runFailedBlocked recortado nos primeiros 20 eventos (último = seq 20,
// tool_call BLOCKED às 01:28:58.360Z), marcado como "running"; relógio 30 s depois.
func runningDetail(t *testing.T, width, height int) model {
	t.Helper()
	m := openDetail(t, width, height, runFailedBlocked)
	d := *m.detail
	d.Summary.Outcome = "running"
	d.Timeline = d.Timeline[:20]
	m.detail = &d
	now := tsOf(t, "2026-10-05T01:29:28.360Z")
	m.now = func() time.Time { return now }
	return m
}

func medianOf(vs []float64) float64 {
	sort.Float64s(vs)
	n := len(vs)
	if n%2 == 1 {
		return vs[n/2]
	}
	return (vs[n/2-1] + vs[n/2]) / 2
}

// --- critério 1 -------------------------------------------------------------------------

func TestNowStripShowsPhaseToolUsdPerMinAndProjection(t *testing.T) {
	m := runningDetail(t, 160, 40)
	view := m.View()
	line1 := lineWith(t, view, "agora:")
	for _, want := range []string{"fase main", "agente main", "última ferramenta run_command há 30s"} {
		if !strings.Contains(line1, want) {
			t.Fatalf("faixa agora sem %q: %q", want, line1)
		}
	}
	// llm_call dos seq 6..19 (todos dentro dos 10 min): soma 0,0928 / 10 = 0,009.
	line2 := lineWith(t, view, "US$/min (10 min)")
	if !strings.Contains(line2, "US$/min (10 min) US$0.009") {
		t.Fatalf("US$/min incorreto: %q", line2)
	}
	// projeção = mediana de usd dos runs concluídos (EndedAt != nil, outcome != running).
	var usds []float64
	for _, r := range m.visibleRuns() {
		if r.Outcome != "running" && r.EndedAt != nil {
			usds = append(usds, r.UsdEquivalent)
		}
	}
	if len(usds) == 0 {
		t.Fatal("a fixture deveria ter runs concluídos no projeto")
	}
	want := "projeção " + strings.TrimSuffix(strings.TrimPrefix(formatUSDPlain(medianOf(usds)), ""), "")
	if !strings.Contains(line2, want) || !strings.Contains(line2, "total previsto") || !strings.Contains(line2, "fim em") {
		t.Fatalf("projeção esperada %q em %q", want, line2)
	}
}

func formatUSDPlain(v float64) string { return "US$ " + strings.TrimPrefix(formatUSD(v), "US$") + "" }

func TestNowStripAbsentWhenRunIsCompleted(t *testing.T) {
	m := openDetail(t, 160, 40, runApproved)
	if strings.Contains(m.View(), "agora:") {
		t.Fatalf("run concluído não deve ter a faixa agora")
	}
	// e some quando o mesmo run passa de running para concluído.
	r := runningDetail(t, 160, 40)
	if !strings.Contains(r.View(), "agora:") {
		t.Fatal("run em andamento deveria ter a faixa")
	}
	d := *r.detail
	d.Summary.Outcome = "completed"
	r.detail = &d
	if strings.Contains(r.View(), "agora:") {
		t.Fatalf("a faixa deveria sumir quando o run termina")
	}
}

func TestNowStripProjectionDashWithoutHistory(t *testing.T) {
	m := runningDetail(t, 160, 40)
	only := *m.detail
	m.runsByProject["observatorio"] = []RunSummary{func() RunSummary {
		s := only.Summary
		s.RunID = runFailedBlocked
		return s
	}()}
	line2 := lineWith(t, m.View(), "US$/min (10 min)")
	if !strings.Contains(line2, "projeção —") {
		t.Fatalf("sem concluídos a projeção deveria ser —: %q", line2)
	}
}

// --- critério 2 -------------------------------------------------------------------------

// ganttLine: linha da view com `name` e algum glyph de barra — as bordas são em oitavos (hSpan),
// então uma fase curta pode ser só ▏, sem nenhum █.
func ganttLine(t *testing.T, view, name string) string {
	t.Helper()
	for _, l := range viewLines(view) {
		if strings.Contains(l, name) && strings.ContainsAny(l, "▏▎▍▌▋▊▉█▐▕") {
			return l
		}
	}
	t.Fatalf("nenhuma linha do Gantt com %q:\n%s", name, view)
	return ""
}

func TestPhasesTabGanttWorkflow(t *testing.T) {
	m := openDetail(t, 160, 50, runApproved)
	d := loadDetailFixture(t, "run-workflow-fases.json")
	m.detail = &d
	m = pressAll(m, "4")
	view := m.View()
	for _, name := range []string{"IMPLEMENT", "VALIDATE", "REVIEW"} {
		l := ganttLine(t, view, name)
		if !strings.Contains(l, "s") {
			t.Fatalf("linha do Gantt sem duração: %q", l)
		}
	}
	if !strings.Contains(ganttLine(t, view, "IMPLEMENT"), "main") && !strings.Contains(ganttLine(t, view, "IMPLEMENT"), "—") {
		t.Fatalf("linha do Gantt sem agente")
	}
	spans := ganttSpans(d.Timeline)
	if len(spans) != 3 || spans[0].Name != "IMPLEMENT" || spans[2].Name != "REVIEW" {
		t.Fatalf("esperava 3 fases do workflow, veio %+v", spans)
	}
}

func TestPhasesTabGanttAgenticDelegations(t *testing.T) {
	m := openDetail(t, 160, 50, runApproved)
	d := loadDetailFixture(t, "run-agentico.json")
	m.detail = &d
	m = pressAll(m, "4")
	view := m.View()
	spans := ganttSpans(d.Timeline)
	if len(spans) != 8 {
		t.Fatalf("o run agêntico real tem 8 delegações, veio %d", len(spans))
	}
	// 1ª delegação: implementer, de 19:58:32.300 a 20:04:34.920... (delegate_done ts 1791230674.92
	// − agent_start ts 1791230332.3 = 342,6 s = 5m42s).
	if spans[0].Agent != "implementer" || spans[1].Agent != "reviewer" {
		t.Fatalf("agentes das delegações: %+v", spans[:2])
	}
	l := lineWith(t, view, "implementer", "5m42s")
	if !strings.ContainsAny(l, "▏▎▍▌▋▊▉█▐▕") {
		t.Fatalf("barra ausente: %q", l)
	}
	ganttLine(t, view, "reviewer")
}

// --- critério 3 -------------------------------------------------------------------------

func TestToolsTabTableSortedWithErrorPctAndP50(t *testing.T) {
	m := openDetail(t, 160, 50, runFailedBlocked)
	m = pressAll(m, "3")
	view := m.View()
	if !strings.Contains(view, "Ferramentas") || strings.Contains(view, "Erros agrupados") {
		t.Fatalf("na aba tools a caixa de baixo deveria ser Ferramentas")
	}
	// contagem independente direto do JSON da fixture.
	calls, errs := map[string]int{}, map[string]int{}
	for _, e := range m.detail.Timeline {
		if e.Kind != "tool_call" {
			continue
		}
		name := e.Detail[:strings.Index(e.Detail, ":")]
		calls[name]++
		if strings.Contains(e.Detail, ": BLOCKED:") || strings.Contains(e.Detail, ": ERROR:") {
			errs[name]++
		}
	}
	if errs["run_command"] != 3 {
		t.Fatalf("a fixture deveria ter 3 BLOCKED em run_command, veio %d", errs["run_command"])
	}
	stats := toolStats(m.detail.Timeline)
	for i, s := range stats {
		if s.Calls != calls[s.Tool] || s.Errors != errs[s.Tool] {
			t.Fatalf("%s: calls=%d errs=%d, esperado %d/%d", s.Tool, s.Calls, s.Errors, calls[s.Tool], errs[s.Tool])
		}
		if i > 0 && (stats[i-1].Calls < s.Calls || (stats[i-1].Calls == s.Calls && stats[i-1].Tool > s.Tool)) {
			t.Fatalf("ordem incorreta: %+v", stats)
		}
	}
	var row string
	for _, l := range toolTableLines(m.detail.Timeline, 80) {
		if strings.HasPrefix(l, "run_command") {
			row = l
		}
	}
	pct := fmt.Sprintf("%.0f%%", float64(errs["run_command"])*100/float64(calls["run_command"]))
	if !strings.Contains(row, pct) || !strings.Contains(view, "run_command") {
		t.Fatalf("linha de run_command sem %s: %q", pct, row)
	}
	lineWith(t, view, "ferramenta", "chamadas", "%erro", "p50")
}

func TestToolStatsP50IsGapToNextEvent(t *testing.T) {
	ev := []TimelineEvent{
		{Seq: 1, Ts: "2026-10-05T10:00:00Z", Kind: "tool_call", Tool: "grep"},
		{Seq: 2, Ts: "2026-10-05T10:00:02Z", Kind: "tool_call", Tool: "grep"},
		{Seq: 3, Ts: "2026-10-05T10:00:08Z", Kind: "tool_call", Tool: "grep"},
		{Seq: 4, Ts: "2026-10-05T10:00:09Z", Kind: "run_end"},
	}
	s := toolStats(ev)
	if len(s) != 1 || s[0].Calls != 3 || s[0].P50 != 2 {
		t.Fatalf("p50 esperado 2 s (intervalos 2, 6, 1), veio %+v", s)
	}
}

// --- critério 4 -------------------------------------------------------------------------

func TestModelsTabAgenticFixtureDashForMissingCached(t *testing.T) {
	m := openDetail(t, 160, 50, runApproved)
	d := loadDetailFixture(t, "run-agentico.json")
	m.detail = &d
	m = pressAll(m, "7")
	view := m.View()
	lineWith(t, view, "modelo", "chamadas", "in", "out", "cache", "US$", "fallbacks")
	l := lineWith(t, view, "claude-opus-5-5")
	for _, want := range []string{"9.5k", "204", "US$0.0060", "—"} {
		if !strings.Contains(l, want) {
			t.Fatalf("linha do modelo sem %q: %q", want, l)
		}
	}
	if !strings.Contains(view, "Linha do tempo — modelos") {
		t.Fatalf("aba modelos deveria estar ativa")
	}
}

func TestModelStatsCachedFallbacksAndMissing(t *testing.T) {
	i := func(v int) *int { return &v }
	f := func(v float64) *float64 { return &v }
	ev := []TimelineEvent{
		{Seq: 1, Ts: "2026-10-05T10:00:00Z", Kind: "llm_call", Model: "m-a", InTokens: i(1000), OutTokens: i(10), CachedTokens: i(800), Usd: f(0.5)},
		{Seq: 2, Ts: "2026-10-05T10:00:01Z", Kind: "model_fallback", FromModel: "m-a", ToModel: "m-b"},
		{Seq: 3, Ts: "2026-10-05T10:00:02Z", Kind: "llm_call", Model: "m-b", InTokens: i(2000), OutTokens: i(20), Usd: f(0.25)},
		{Seq: 4, Ts: "2026-10-05T10:00:03Z", Kind: "llm_call", Model: "m-a", InTokens: i(500), OutTokens: i(5), CachedTokens: i(100), Usd: f(0.5)},
	}
	lines := modelTableLines(ev, 120)
	joined := strings.Join(lines, "\n")
	a := lines[1]
	if !strings.HasPrefix(a, "m-a") || !strings.Contains(a, "1.5k") || !strings.Contains(a, "900") || !strings.Contains(a, "US$1.0000") || !strings.HasSuffix(strings.TrimSpace(a), "1") {
		t.Fatalf("linha m-a incorreta: %q\n%s", a, joined)
	}
	b := lines[2]
	if !strings.HasPrefix(b, "m-b") || !strings.Contains(b, "—") || !strings.HasSuffix(strings.TrimSpace(b), "0") {
		t.Fatalf("m-b sem cachedTokens deveria mostrar — e 0 fallbacks: %q", b)
	}
}

func TestOldFixturesFallBackToDetailParsing(t *testing.T) {
	d := loadDetailFixture(t, "run-"+runFailedBlocked+".json")
	ms := modelStats(d.Timeline)
	if len(ms) != 1 || ms[0].Model != "claude-sonnet-5-5" || ms[0].Calls == 0 || !ms[0].HasIn || ms[0].HasCach {
		t.Fatalf("parse do detail antigo falhou: %+v", ms)
	}
	if ts := toolStats(d.Timeline); len(ts) == 0 || ts[0].Tool == "" {
		t.Fatalf("ferramentas do detail antigo: %+v", ts)
	}
	if sp := ganttSpans(d.Timeline); len(sp) != 1 || sp[0].Name != "IMPLEMENT" || !sp[0].Failed {
		t.Fatalf("fases do detail antigo: %+v", sp)
	}
}

// --- critério 5 -------------------------------------------------------------------------

func TestHelpAndFooterMentionNewKeys(t *testing.T) {
	m := openDetail(t, 200, 40, runFailedBlocked)
	if f := m.renderDetailFooter(); !strings.Contains(f, "1-7") || !strings.Contains(f, "4 fases · 7 modelos") {
		t.Fatalf("rodapé sem as teclas novas: %q", f)
	}
	h := pressAll(m, "?").View()
	for _, want := range []string{"1-7", "4 fases", "3 tools", "7 modelos", "faixa \"agora\""} {
		if !strings.Contains(h, want) {
			t.Fatalf("ajuda sem %q", want)
		}
	}
}

func TestDetailTabsNeverExceedWidth(t *testing.T) {
	for _, size := range [][2]int{{80, 24}, {200, 50}} {
		for _, running := range []bool{false, true} {
			var m model
			if running {
				m = runningDetail(t, size[0], size[1])
			} else {
				m = openDetail(t, size[0], size[1], runFailedBlocked)
			}
			for _, key := range []string{"1", "4", "3", "7"} {
				mm := pressAll(m, key)
				view := mm.View()
				if running && !strings.Contains(view, "agora:") {
					t.Fatalf("%dx%d aba %s: faixa agora ausente", size[0], size[1], key)
				}
				for _, l := range viewLines(view) {
					if w := lipgloss.Width(l); w > size[0] {
						t.Fatalf("%dx%d aba %s (running=%v): linha com %d colunas: %q", size[0], size[1], key, running, w, l)
					}
				}
				if n := len(viewLines(view)); n > size[1] {
					t.Fatalf("%dx%d aba %s (running=%v): %d linhas > altura", size[0], size[1], key, running, n)
				}
			}
		}
	}
}
