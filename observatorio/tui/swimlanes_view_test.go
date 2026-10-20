package main

import (
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/lipgloss"
)

// lanesTimeline: run de 100 s com dois agentes. main: modelo [0,10] (durationMs), ferramenta
// [10,12], ferramenta com erro [12,13], modelo [13,20] → 20 s ocupado (20%). reviewer: modelo
// [15,25], ferramenta [25,26], pausa de 69 s, modelo [95,100] (durationMs) → 16 s (16%).
// Os dois se sobrepõem em [15,20]: pico de 2 em paralelo por 5 s.
func lanesTimeline() []TimelineEvent {
	at := func(s float64) string {
		return time.Date(2026, 10, 19, 12, 0, 0, 0, time.UTC).Add(time.Duration(s * float64(time.Second))).Format(time.RFC3339Nano)
	}
	return []TimelineEvent{
		{Seq: 1, Ts: at(0), Kind: "run_start"},
		{Seq: 2, Ts: at(0), Kind: "agent_start", Agent: "main"},
		{Seq: 3, Ts: at(10), Kind: "llm_call", Agent: "main", DurationMs: f64p(10000)},
		{Seq: 4, Ts: at(12), Kind: "tool_call", Agent: "main", Tool: "read_file", IsError: boolp(false), Detail: "read_file: ok"},
		{Seq: 5, Ts: at(13), Kind: "tool_call", Agent: "main", Tool: "run_command", IsError: boolp(true), Detail: "run_command: ERROR: falhou"},
		{Seq: 6, Ts: at(15), Kind: "agent_start", Agent: "reviewer"},
		{Seq: 7, Ts: at(20), Kind: "llm_call", Agent: "main"},
		{Seq: 8, Ts: at(20), Kind: "agent_done", Agent: "main"},
		{Seq: 9, Ts: at(25), Kind: "llm_call", Agent: "reviewer"},
		{Seq: 10, Ts: at(26), Kind: "tool_call", Agent: "reviewer", Tool: "read_file", Detail: "read_file: ok"},
		{Seq: 11, Ts: at(100), Kind: "llm_call", Agent: "reviewer", DurationMs: f64p(5000)},
		{Seq: 12, Ts: at(100), Kind: "run_end"},
	}
}

func laneLine(t *testing.T, lines []string, agent string) string {
	t.Helper()
	for _, l := range lines {
		if strings.HasPrefix(l, agent+" ") {
			return l
		}
	}
	t.Fatalf("faixa de %q ausente:\n%s", agent, strings.Join(lines, "\n"))
	return ""
}

func TestAgentLanesBusyShareAndOrder(t *testing.T) {
	lanes, t0, t1 := buildAgentLanes(lanesTimeline())
	if t1.Sub(t0) != 100*time.Second {
		t.Fatalf("run de 100 s, veio %s", t1.Sub(t0))
	}
	if len(lanes) != 2 || lanes[0].name != "main" || lanes[1].name != "reviewer" {
		t.Fatalf("faixas fora da ordem da 1ª atividade: %+v", lanes)
	}
	if lanes[0].busy != 20*time.Second || lanes[1].busy != 16*time.Second {
		t.Fatalf("ocupado: main=%s reviewer=%s", lanes[0].busy, lanes[1].busy)
	}
	if lanes[0].errs != 1 || lanes[0].llm != 2 || lanes[0].tools != 2 {
		t.Fatalf("contagens de main: %+v", lanes[0])
	}
	peak, overlap := lanesParallelism(lanes)
	if peak != 2 || overlap != 5*time.Second {
		t.Fatalf("paralelismo: pico=%d sobreposição=%s", peak, overlap)
	}

	lines := agentLanesLines(lanesTimeline(), 118, 30)
	main, rev := laneLine(t, lines, "main"), laneLine(t, lines, "reviewer")
	if !strings.Contains(main, "20s  20%") || !strings.Contains(rev, "16s  16%") {
		t.Fatalf("ocupado e fatia ausentes:\n%s\n%s", main, rev)
	}
	iMain, iRev := -1, -1
	for i, l := range lines {
		if l == main {
			iMain = i
		}
		if l == rev {
			iRev = i
		}
	}
	if iMain > iRev {
		t.Fatal("main começou antes e deveria vir primeiro")
	}
	all := strings.Join(lines, "\n")
	for _, want := range []string{"█ modelo", "▪ ferramenta", "▒ delegação", "✗ erro", "· ocioso > 10s", "pico de 2 em paralelo", "5s com ≥ 2 ocupados", "ocupado"} {
		if !strings.Contains(all, want) {
			t.Fatalf("aba sem %q:\n%s", want, all)
		}
	}
}

func TestAgentLanesSymbolsDistinguishModelToolAndError(t *testing.T) {
	lines := agentLanesLines(lanesTimeline(), 118, 30)
	main := laneLine(t, lines, "main")
	for _, sym := range []string{laneSymModel, laneSymTool, laneSymErr} {
		if !strings.Contains(main, sym) {
			t.Fatalf("faixa de main sem %q: %q", sym, main)
		}
	}
	// main termina aos 20 s: o resto da faixa fica em branco, sem ocioso.
	if strings.Contains(main, laneSymIdle) {
		t.Fatalf("main não teve pausa longa: %q", main)
	}
}

func TestAgentLanesIdleGapVisible(t *testing.T) {
	lanes, t0, t1 := buildAgentLanes(lanesTimeline())
	rev := lanes[1]
	if len(rev.idleGaps) != 1 || rev.idle != 69*time.Second {
		t.Fatalf("pausa do reviewer: %+v ocioso=%s", rev.idleGaps, rev.idle)
	}
	bar := laneBar(rev, t0, t1, 100) // 1 célula = 1 s
	if n := strings.Count(bar, laneSymIdle); n < 60 {
		t.Fatalf("pausa de 69 s deveria render ≥ 60 células ociosas, veio %d: %q", n, bar)
	}
	if !strings.Contains(bar, strings.Repeat(laneSymIdle, 60)) {
		t.Fatalf("ociosos deveriam ser contíguos: %q", bar)
	}
	// Espera curta (abaixo do limiar) não vira ocioso: main em [0,20] não tem pausa.
	if len(lanes[0].idleGaps) != 0 {
		t.Fatalf("main não deveria ter pausa: %+v", lanes[0].idleGaps)
	}
	if line := laneLine(t, agentLanesLines(lanesTimeline(), 118, 30), "reviewer"); !strings.Contains(line, "ocioso 1m9s") {
		t.Fatalf("faixa do reviewer sem o tempo ocioso: %q", line)
	}
}

func TestAgentLanesFitWidthAndHeight(t *testing.T) {
	for _, w := range []int{40, 78, 118, 198} {
		for _, rows := range []int{3, 6, 30} {
			lines := agentLanesLines(lanesTimeline(), w, rows)
			for _, l := range lines {
				if lipgloss.Width(l) > w {
					t.Fatalf("w=%d: linha com %d colunas: %q", w, lipgloss.Width(l), l)
				}
			}
			if rows >= 6 && len(lines) > rows {
				t.Fatalf("w=%d rows=%d: %d linhas", w, rows, len(lines))
			}
		}
	}
}

func TestAgentLanesTabKeyAndWidth(t *testing.T) {
	for _, size := range [][2]int{{80, 24}, {120, 40}, {200, 50}} {
		m := openDetail(t, size[0], size[1], runFailedBlocked)
		m = pressAll(m, "9")
		if m.detailTab != lanesTab || detailTabs[lanesTab] != "agentes" {
			t.Fatalf("tecla 9 deveria abrir a aba agentes (tab=%d)", m.detailTab)
		}
		view := m.View()
		if !strings.Contains(view, "quem trabalhou quando") || !strings.Contains(view, "█ modelo") {
			t.Fatalf("%dx%d: aba agentes ausente:\n%s", size[0], size[1], view)
		}
		for _, l := range viewLines(view) {
			if w := lipgloss.Width(l); w > size[0] {
				t.Fatalf("%dx%d: linha com %d colunas: %q", size[0], size[1], w, l)
			}
		}
		if n := len(viewLines(view)); n > size[1] {
			t.Fatalf("%dx%d: %d linhas > altura", size[0], size[1], n)
		}
	}
}

func TestAgentLanesRealFixtures(t *testing.T) {
	wf := loadDetailFixture(t, "run-workflow-fases.json")
	lanes, t0, t1 := buildAgentLanes(wf.Timeline)
	if len(lanes) != 2 || lanes[0].name != "main" || lanes[1].name != "reviewer" {
		t.Fatalf("workflow: faixas %+v", lanes)
	}
	if lanes[0].llm != 8 || lanes[0].tools != 24 || lanes[1].llm != 4 || lanes[1].tools != 10 {
		t.Fatalf("workflow: contagens main=%+v reviewer=%+v", lanes[0], lanes[1])
	}
	// main: de agent_start (23:09:00.990) ao último llm_call (23:11:04.300), tudo ocupado.
	if want := tsOf(t, "2026-10-04T23:11:04.300Z").Sub(tsOf(t, "2026-10-04T23:09:00.990Z")); lanes[0].busy != want {
		t.Fatalf("workflow: main ocupado %s, esperado %s", lanes[0].busy, want)
	}
	if peak, _ := lanesParallelism(lanes); peak != 1 {
		t.Fatalf("workflow sequencial: pico %d", peak)
	}
	if t1.Sub(t0) <= 0 {
		t.Fatal("workflow: run sem duração")
	}
	lines := agentLanesLines(wf.Timeline, 118, 30)
	if !strings.Contains(laneLine(t, lines, "main"), laneSymModel) || !strings.Contains(laneLine(t, lines, "main"), laneSymTool) {
		t.Fatalf("workflow: faixa de main sem modelo e ferramenta:\n%s", strings.Join(lines, "\n"))
	}

	ag := loadDetailFixture(t, "run-agentico.json")
	lanes, _, _ = buildAgentLanes(ag.Timeline)
	if len(lanes) != 3 || lanes[0].name != "manager" || lanes[1].name != "implementer" || lanes[2].name != "reviewer" {
		t.Fatalf("agêntico: faixas %+v", lanes)
	}
	// implementer e reviewer se alternam: pausas longas entre as delegações ficam ociosas.
	if len(lanes[1].idleGaps) == 0 || len(lanes[2].idleGaps) == 0 {
		t.Fatalf("agêntico: pausas entre delegações deveriam ser ociosas: impl=%+v rev=%+v", lanes[1].idleGaps, lanes[2].idleGaps)
	}
	lines = agentLanesLines(ag.Timeline, 118, 30)
	impl := laneLine(t, lines, "implementer")
	if !strings.Contains(impl, laneSymDeleg) || !strings.Contains(impl, laneSymIdle) {
		t.Fatalf("agêntico: implementer sem delegação e ocioso: %q", impl)
	}
	for _, l := range lines {
		if lipgloss.Width(l) > 118 {
			t.Fatalf("agêntico: linha larga demais: %q", l)
		}
	}
}
