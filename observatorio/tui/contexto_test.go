package main

import (
	"strings"
	"testing"

	"github.com/charmbracelet/lipgloss"
	"github.com/muesli/termenv"
)

// llmCallCtx: llm_call com `in` tokens de entrada e os campos de limite dados (nil = ausente).
func llmCallCtx(agent string, in int, window, compactAt *int) TimelineEvent {
	return TimelineEvent{Seq: 1, Ts: "2026-10-20T10:00:00Z", Kind: "llm_call", Agent: agent,
		Detail: "model=m in=x", InTokens: intp(in), ContextWindow: window, CompactAtTokens: compactAt}
}

func TestContextUsageLimitePrecedenciaEEstimativa(t *testing.T) {
	cases := []struct {
		name     string
		e        TimelineEvent
		pct      int
		estimate bool
	}{
		{"janela vence o teto", llmCallCtx("a", 100000, intp(400000), intp(200000)), 25, false},
		{"só o teto da compactação", llmCallCtx("a", 100000, nil, intp(150000)), 67, false},
		{"sem campos: padrão estimado", llmCallCtx("a", 100000, nil, nil), 50, true},
	}
	for _, c := range cases {
		pct, est, ok := contextUsage(c.e)
		if !ok || pct != c.pct || est != c.estimate {
			t.Errorf("%s: got pct=%d est=%v ok=%v, want %d %v", c.name, pct, est, ok, c.pct, c.estimate)
		}
	}
	if _, _, ok := contextUsage(TimelineEvent{Kind: "llm_call"}); ok {
		t.Errorf("llm_call sem inTokens não tem uso de contexto")
	}
	if _, _, ok := contextUsage(TimelineEvent{Kind: "tool_call", InTokens: intp(5)}); ok {
		t.Errorf("só llm_call tem uso de contexto")
	}
}

func TestContextCellPorcentagemBarraECorPorLimiar(t *testing.T) {
	prev := lipgloss.ColorProfile()
	lipgloss.SetColorProfile(termenv.TrueColor)
	t.Cleanup(func() { lipgloss.SetColorProfile(prev) })
	warn := lipgloss.NewStyle().Foreground(colWarn).Render("x")
	bad := lipgloss.NewStyle().Foreground(colBad).Render("x")
	warnSeq, badSeq := warn[:strings.Index(warn, "x")], bad[:strings.Index(bad, "x")]

	window := intp(200000)
	cases := []struct {
		name   string
		e      TimelineEvent
		text   string
		colour string // "" = sem cor
	}{
		{"~50% normal", llmCallCtx("a", 100000, window, nil), " 50% ███░░░", ""},
		{"~70% amarelo", llmCallCtx("a", 140000, window, nil), " 70% ████░░", warnSeq},
		{"~90% vermelho", llmCallCtx("a", 180000, window, nil), " 90% █████░", badSeq},
		{"sem campos: ≈ do padrão", llmCallCtx("a", 100000, nil, nil), " 50%≈███░░░", ""},
	}
	for _, c := range cases {
		plain := contextCell(c.e, false)
		if plain != c.text {
			t.Errorf("%s: célula %q, want %q", c.name, plain, c.text)
		}
		colored := contextCell(c.e, true)
		switch {
		case c.colour == "" && colored != plain:
			t.Errorf("%s: abaixo de 60%% não colore: %q", c.name, colored)
		case c.colour != "" && !strings.HasPrefix(colored, c.colour):
			t.Errorf("%s: cor errada: %q", c.name, colored)
		}
	}
	if got := contextLevel(59); got != 0 {
		t.Errorf("59%% = normal, got %d", got)
	}
	if got := contextLevel(60); got != 1 {
		t.Errorf("60%% = amarelo, got %d", got)
	}
	if got := contextLevel(85); got != 1 {
		t.Errorf("85%% = amarelo, got %d", got)
	}
	if got := contextLevel(86); got != 2 {
		t.Errorf("86%% = vermelho, got %d", got)
	}
}

func TestLLMTabMostraColunaDeContextoPorChamada(t *testing.T) {
	m := openDetail(t, 160, 40, runApproved)
	window := intp(200000)
	m.detail.Timeline = []TimelineEvent{
		llmCallCtx("main", 100000, window, nil),
		llmCallCtx("main", 140000, window, nil),
		llmCallCtx("reviewer", 180000, window, nil),
		llmCallCtx("main", 20000, nil, nil),
	}
	for i := range m.detail.Timeline {
		m.detail.Timeline[i].Seq = i + 1
	}
	m.detailTab = detailTabIndex("llm")
	view := m.renderDetailTimelinePanel(120, 20)
	for _, want := range []string{" 50% ███░░░ llm_call main", " 70% ████░░ llm_call main", " 90% █████░ llm_call reviewer", " 10%≈█░░░░░ llm_call main"} {
		if !strings.Contains(stripANSI(view), want) {
			t.Errorf("aba llm sem %q:\n%s", want, view)
		}
	}
	// Fora da aba llm a linha não ganha a coluna.
	m.detailTab = 0
	if strings.Contains(stripANSI(m.renderDetailTimelinePanel(120, 20)), "50% ███") {
		t.Errorf("a aba tudo não mostra a coluna de contexto")
	}
}

func TestDetailHeaderMostraPicoDoContextoEAgente(t *testing.T) {
	m := openDetail(t, 220, 40, runApproved)
	window := intp(200000)
	m.detail.Timeline = []TimelineEvent{
		llmCallCtx("main", 100000, window, nil),
		llmCallCtx("reviewer", 176000, window, nil),
		llmCallCtx("main", 120000, window, nil),
	}
	header := stripANSI(m.renderDetailHeader())
	if !strings.Contains(header, "contexto pico 88% · reviewer") {
		t.Fatalf("cabeçalho sem o pico do contexto:\n%s", header)
	}
	// Run antigo (sem campos): o pico sai marcado como estimativa.
	m.detail.Timeline = []TimelineEvent{llmCallCtx("main", 50000, nil, nil)}
	if header := stripANSI(m.renderDetailHeader()); !strings.Contains(header, "contexto pico 25%≈ · main") {
		t.Fatalf("pico estimado sem ≈:\n%s", header)
	}
	// Sem llm_call: nada de pico.
	m.detail.Timeline = nil
	if strings.Contains(m.renderDetailHeader(), "contexto pico") {
		t.Fatalf("sem chamadas não há pico")
	}
}
