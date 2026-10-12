package main

import (
	"strings"
	"testing"
	"time"
)

// Resultado de tool_call cortado no log: o aviso depende de o texto completo ainda poder chegar
// (pending, run vivo sem a próxima llm_call do agente) ou não (truncated, agente já seguiu/acabou).

func toolBodyText(m model, d EventPayload) string {
	m.payload = payloadState{open: true, kind: "tool_call", tab: payloadTabTools, data: &d}
	return strings.Join(m.payloadToolBody(&d, 100), "\n")
}

func TestPayloadToolBodyAvisos(t *testing.T) {
	m := newModel(NewClient("http://x"), fixedClock(time.Date(2026, 10, 12, 20, 0, 0, 0, time.UTC)))
	base := EventPayload{Tool: "grep", Args: "{}", Result: "a…"}

	inteiro := toolBodyText(m, base)
	if strings.Contains(inteiro, "⚠") || strings.Contains(inteiro, "⏳") {
		t.Fatalf("resultado inteiro não deveria ter aviso:\n%s", inteiro)
	}

	perdido := base
	perdido.Truncated = true
	if v := toolBodyText(m, perdido); !strings.Contains(v, "não pôde ser recuperado") {
		t.Fatalf("truncado sem pending deveria dizer que não pôde ser recuperado:\n%s", v)
	}

	pendente := perdido
	pendente.Pending = true
	v := toolBodyText(m, pendente)
	if strings.Contains(v, "não pôde ser recuperado") {
		t.Fatalf("pending não é perda:\n%s", v)
	}
	if !strings.Contains(v, "próxima chamada") {
		t.Fatalf("pending deveria dizer que o texto chega com a próxima chamada:\n%s", v)
	}
}

func TestPayloadRefreshSoQuandoPendente(t *testing.T) {
	m := newModel(NewClient("http://x"), fixedClock(time.Date(2026, 10, 12, 20, 0, 0, 0, time.UTC)))
	m.projects = []Project{{Name: "pj", Runs: 1}}
	m.runsByProject["pj"] = []RunSummary{{RunID: "r1", Outcome: "running"}}
	m.screen = screenDetail

	d := EventPayload{Tool: "grep", Truncated: true, Pending: true}
	m.payload = payloadState{open: true, seq: 78, kind: "tool_call", data: &d}
	if m.payloadRefreshCmd() == nil {
		t.Fatal("pending com a tela aberta deveria rebuscar o payload")
	}

	m.payload.loading = true
	if m.payloadRefreshCmd() != nil {
		t.Fatal("com uma busca em andamento não rebusca")
	}
	m.payload.loading = false

	d2 := d
	d2.Pending = false
	m.payload.data = &d2
	if m.payloadRefreshCmd() != nil {
		t.Fatal("sem pending não rebusca")
	}

	m.payload = payloadState{}
	if m.payloadRefreshCmd() != nil {
		t.Fatal("tela fechada não rebusca")
	}
}

func TestPayloadHeaderEsforco(t *testing.T) {
	m := newModel(NewClient("http://x"), fixedClock(time.Date(2026, 10, 12, 20, 0, 0, 0, time.UTC)))
	yes := true
	high := "high"
	d := EventPayload{Payload: &yes, Event: PayloadEventInfo{Seq: 5, Agent: "main", Model: "claude-opus-5-5", Effort: &high}}
	m.payload = payloadState{open: true, seq: 5, kind: "llm_call", data: &d}
	if h := m.payloadHeaderLine(); !strings.Contains(h, "esforço high") {
		t.Fatalf("cabeçalho sem o esforço: %q", h)
	}
	d.Event.Effort = nil
	if h := m.payloadHeaderLine(); !strings.Contains(h, "esforço padrão") {
		t.Fatalf("sem esforço gravado deveria dizer padrão: %q", h)
	}
}
