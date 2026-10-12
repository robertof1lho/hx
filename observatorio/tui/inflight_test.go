package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// Testes da chamada ao modelo em voo no cabeçalho do detalhe e da marca ⏱ das chamadas lentas.

func TestRunDetailDecodesInFlightAndSlow(t *testing.T) {
	raw := `{"summary":{"runId":"r"},"timeline":[{"seq":1,"ts":"2026-10-12T10:00:00.000Z","kind":"llm_call","detail":"m","slow":true}],` +
		`"inFlight":{"agent":"main","model":"gpt-x","since":"2026-10-12T10:00:01.000Z"}}`
	var d RunDetail
	if err := json.Unmarshal([]byte(raw), &d); err != nil {
		t.Fatal(err)
	}
	if d.InFlight == nil || d.InFlight.Agent != "main" || d.InFlight.Model != "gpt-x" || d.InFlight.Since != "2026-10-12T10:00:01.000Z" {
		t.Fatalf("inFlight mal decodificado: %+v", d.InFlight)
	}
	if !d.Timeline[0].Slow {
		t.Fatal("slow deveria vir true")
	}
	var semVoo RunDetail
	if err := json.Unmarshal([]byte(`{"summary":{"runId":"r"},"timeline":[],"inFlight":null}`), &semVoo); err != nil {
		t.Fatal(err)
	}
	if semVoo.InFlight != nil {
		t.Fatal("inFlight null deveria virar nil")
	}
}

func TestInFlightLineFormatsElapsedFromSinceAndClock(t *testing.T) {
	f := &InFlight{Agent: "implementer", Model: "gpt-x", Since: "2026-10-12T10:00:00.000Z"}
	now := tsOf(t, "2026-10-12T10:06:12Z")
	if got, want := inFlightLine(f, now), "⏳ LLM em voo há 6m12s · implementer · gpt-x"; got != want {
		t.Fatalf("linha: %q, esperado %q", got, want)
	}
	if got := inFlightLine(&InFlight{Agent: "main", Since: "2026-10-12T10:00:00Z"}, tsOf(t, "2026-10-12T10:00:05Z")); got != "⏳ LLM em voo há 5s · main · ?" {
		t.Fatalf("sem modelo: %q", got)
	}
	// Relógio atrás do `since` (relógio torto) não mostra duração negativa.
	if got := inFlightLine(f, tsOf(t, "2026-10-12T09:59:00Z")); !strings.Contains(got, "há 0s") {
		t.Fatalf("duração negativa: %q", got)
	}
	if inFlightLine(nil, now) != "" || inFlightLine(&InFlight{Agent: "a", Since: "lixo"}, now) != "" {
		t.Fatal("sem chamada ou since inválido: linha vazia")
	}
}

func TestDetailHeaderShowsInFlightAndRecomputesWithClock(t *testing.T) {
	m := runningDetail(t, 160, 40)
	if strings.Contains(m.View(), "LLM em voo") {
		t.Fatal("sem inFlight não deve haver a linha")
	}
	d := *m.detail
	d.InFlight = &InFlight{Agent: "main", Model: "gpt-x", Since: "2026-10-05T01:29:00.360Z"}
	m.detail = &d
	line := lineWith(t, m.View(), "⏳ LLM em voo")
	if !strings.Contains(line, "há 28s · main · gpt-x") {
		t.Fatalf("linha em voo: %q", line)
	}
	later := tsOf(t, "2026-10-05T01:31:00.360Z")
	m.now = func() time.Time { return later }
	if line := lineWith(t, m.View(), "⏳ LLM em voo"); !strings.Contains(line, "há 2m0s") {
		t.Fatalf("a duração deve seguir o relógio: %q", line)
	}
	// Run que terminou: a linha some mesmo com inFlight velho no detalhe.
	d.Summary.Outcome = "completed"
	m.detail = &d
	if strings.Contains(m.View(), "LLM em voo") {
		t.Fatal("run concluído não mostra chamada em voo")
	}
}

func TestDetailRowsDiscountInFlightLine(t *testing.T) {
	m := runningDetail(t, 160, 40)
	sem := m.detailRows()
	d := *m.detail
	d.InFlight = &InFlight{Agent: "main", Model: "m", Since: "2026-10-05T01:29:00.360Z"}
	m.detail = &d
	if got := m.detailRows(); got != sem-1 {
		t.Fatalf("detailRows com linha em voo = %d, esperado %d", got, sem-1)
	}
	if n := len(viewLines(m.View())); n > 40 {
		t.Fatalf("a tela passou da altura: %d linhas", n)
	}
}

func TestSlowLLMCallRowGetsStopwatchMark(t *testing.T) {
	e := TimelineEvent{Seq: 1, Ts: "2026-10-12T10:00:00Z", Kind: "llm_call", Agent: "main", Detail: "gpt-x in=1 out=1 usd=0.0010"}
	if strings.Contains(formatDetailEventLine(e, 120), "⏱") {
		t.Fatal("chamada normal não leva ⏱")
	}
	e.Slow = true
	line := formatDetailEventLine(e, 120)
	if !strings.Contains(line, "llm_call main ⏱ gpt-x") {
		t.Fatalf("chamada lenta sem ⏱: %q", line)
	}
}
