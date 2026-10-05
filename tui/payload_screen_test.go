package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
)

// Testes da tela de entrada/saída de um evento (F3d-3, etapa 1): Update/View() com httptest
// servindo respostas derivadas de test/fixtures/runs-reais/payload/events.jsonl (run real:
// llm_call #103 e #107 do implementer, tool_calls #104–#106 com resultados de 187/3822/83
// chars).

const payloadRunID = "20261005T195827-4daede"

type rawFixtureEvent struct {
	Ts              float64           `json:"ts"`
	Seq             int               `json:"seq"`
	Kind            string            `json:"kind"`
	Agent           string            `json:"agent"`
	Model           string            `json:"model"`
	Iteration       int               `json:"iteration"`
	InTokens        int               `json:"inTokens"`
	OutTokens       int               `json:"outTokens"`
	Usd             float64           `json:"usd"`
	Tool            string            `json:"tool"`
	Args            string            `json:"args"`
	Result          string            `json:"result"`
	Input           []PayloadMessage  `json:"input"`
	Output          string            `json:"output"`
	ToolCallDetails []PayloadToolCall `json:"toolCallDetails"`
}

func isoOf(ts float64) string {
	return time.Unix(int64(ts), 0).UTC().Format(time.RFC3339)
}

func loadPayloadFixture(t *testing.T) []rawFixtureEvent {
	t.Helper()
	f, err := os.Open("../test/fixtures/runs-reais/payload/events.jsonl")
	if err != nil {
		t.Fatalf("fixture: %v", err)
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 1<<20), 64<<20)
	var out []rawFixtureEvent
	for sc.Scan() {
		var e rawFixtureEvent
		if err := json.Unmarshal(sc.Bytes(), &e); err != nil {
			t.Fatalf("linha inválida: %v", err)
		}
		out = append(out, e)
	}
	return out
}

func pretty(s string) string {
	var v interface{}
	if json.Unmarshal([]byte(s), &v) != nil {
		return s
	}
	b, _ := json.MarshalIndent(v, "", "  ")
	return string(b)
}

// payloadResponse reproduz o contrato da API para o evento `seq` da fixture.
func payloadResponse(events []rawFixtureEvent, seq int, full bool, noPayloads bool) map[string]interface{} {
	pos := -1
	for i, e := range events {
		if e.Seq == seq {
			pos = i
		}
	}
	if pos < 0 {
		return nil
	}
	e := events[pos]
	info := map[string]interface{}{"seq": e.Seq, "ts": isoOf(e.Ts), "agent": e.Agent, "model": e.Model,
		"iteration": e.Iteration, "inTokens": e.InTokens, "outTokens": e.OutTokens, "usd": e.Usd}
	if e.Kind == "llm_call" {
		if noPayloads {
			return map[string]interface{}{"payload": false, "event": info}
		}
		var prev *rawFixtureEvent
		for i := pos - 1; i >= 0; i-- {
			if events[i].Kind == "llm_call" && events[i].Agent == e.Agent {
				prev = &events[i]
				break
			}
		}
		sys := PayloadSystem{}
		var nonSystem []PayloadMessage
		for _, m := range e.Input {
			if m.Role == "system" {
				if sys.Text == "" {
					sys = PayloadSystem{Chars: len([]rune(m.Content)), Text: m.Content}
				}
				continue
			}
			nonSystem = append(nonSystem, m)
		}
		newMsgs := nonSystem
		var prevSeq interface{}
		if prev != nil {
			newMsgs = e.Input[len(prev.Input):]
			prevSeq = prev.Seq
		}
		for i := range e.ToolCallDetails {
			e.ToolCallDetails[i].Arguments = pretty(e.ToolCallDetails[i].Arguments)
		}
		r := map[string]interface{}{"payload": true, "event": info, "system": sys, "newMessages": newMsgs,
			"previousSeq": prevSeq, "conversationLength": len(e.Input), "output": e.Output,
			"toolCalls": e.ToolCallDetails}
		if full {
			r["messages"] = e.Input
		}
		return r
	}
	if e.Kind == "tool_call" {
		return map[string]interface{}{"payload": true, "event": info, "tool": e.Tool, "toolCallId": "",
			"args": e.Args, "result": e.Result, "truncated": false}
	}
	return map[string]interface{}{"event": info}
}

type payloadServer struct {
	srv      *httptest.Server
	fullHits int32
}

func newPayloadServer(t *testing.T, noPayloads bool) (*payloadServer, []rawFixtureEvent) {
	t.Helper()
	events := loadPayloadFixture(t)
	ps := &payloadServer{}
	var timeline []TimelineEvent
	for _, e := range events {
		timeline = append(timeline, TimelineEvent{Seq: e.Seq, Ts: isoOf(e.Ts), Kind: e.Kind, Agent: e.Agent, Detail: e.Tool})
	}
	mux := http.NewServeMux()
	writeJSON := func(w http.ResponseWriter, v interface{}) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(v)
	}
	mux.HandleFunc("/api/projects", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, []Project{{Name: "pj", Runs: 1}})
	})
	run := RunSummary{RunID: payloadRunID, Task: "Tarefa F3d-2b", Outcome: "completed"}
	mux.HandleFunc("/api/projects/pj/runs", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, []RunSummary{run})
	})
	mux.HandleFunc("/api/projects/pj/runs/"+payloadRunID, func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, RunDetail{Summary: run, Timeline: timeline})
	})
	mux.HandleFunc("/api/projects/pj/runs/"+payloadRunID+"/events/", func(w http.ResponseWriter, r *http.Request) {
		seq, _ := strconv.Atoi(r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:])
		full := r.URL.Query().Get("full") == "1"
		if full {
			atomic.AddInt32(&ps.fullHits, 1)
		}
		resp := payloadResponse(events, seq, full, noPayloads)
		if resp == nil {
			http.NotFound(w, r)
			return
		}
		writeJSON(w, resp)
	})
	ps.srv = httptest.NewServer(mux)
	t.Cleanup(ps.srv.Close)
	return ps, events
}

// openPayloadScreen abre o detalhe do run da fixture com `seq` selecionado e aperta `key`
// (enter ou i); entrega a resposta do payload ao model.
func openPayloadScreen(t *testing.T, ps *payloadServer, width, height, seq int, key string) model {
	t.Helper()
	m := newModel(NewClient(ps.srv.URL), fixedClock(time.Date(2026, 10, 5, 20, 0, 0, 0, time.UTC)))
	m.width, m.height = width, height
	m.projectsLoaded = true
	m.projects = []Project{{Name: "pj", Runs: 1}}
	m.focus = focusRuns
	c := m.client
	runs, err := c.Runs("pj")
	if err != nil {
		t.Fatal(err)
	}
	m.runsByProject["pj"] = runs
	d, err := c.RunDetail("pj", payloadRunID)
	if err != nil {
		t.Fatal(err)
	}
	m.detail, m.detailFor = &d, payloadRunID
	m.screen = screenDetail
	m.detailSelectedSeq = seq
	m, cmd := pressKey(m, key)
	if !m.payload.open || cmd == nil {
		t.Fatalf("%s no seq %d deveria abrir a tela de payload e buscar", key, seq)
	}
	tm, _ := m.Update(cmd())
	return tm.(model)
}

func assertWidths(t *testing.T, view string, width int, label string) {
	t.Helper()
	for i, l := range viewLines(view) {
		if w := lipglossWidth(l); w > width {
			t.Fatalf("%s: linha %d com largura %d > %d: %q", label, i, w, width, l)
		}
	}
}

func TestPayloadFixtureShape(t *testing.T) {
	ps, events := newPayloadServer(t, false)
	_ = ps
	r := payloadResponse(events, 107, false, false)
	if n := len(r["newMessages"].([]PayloadMessage)); n != 5 {
		t.Fatalf("a fixture deveria ter 5 mensagens novas no #107, tem %d", n)
	}
	if r["previousSeq"] != 103 {
		t.Fatalf("previousSeq = %v", r["previousSeq"])
	}
}

func TestPayloadEnterOpensInputTabAndEscReturnsWithSameSelection(t *testing.T) {
	ps, _ := newPayloadServer(t, false)
	m := openPayloadScreen(t, ps, 120, 40, 107, "enter")
	view := m.View()
	for _, want := range []string{
		"llm_call #107", "implementer", "claude-sonnet-5-5", "entrada", "saída", "tok", "US$",
		"[entrada]", "ferramentas",
		"▸ system", "s expande",
		"1 chamadas anteriores deste agente",
		"novas desde a chamada #103",
		"⚙ tool · run_command · 187 chars",
		"⚙ tool · run_command · 3822 chars",
		"⚙ tool · run_command · 83 chars",
		"▷ user",
		"esc voltar",
	} {
		if !strings.Contains(view, want) {
			t.Fatalf("view da entrada sem %q:\n%s", want, view)
		}
	}
	if n := len(viewLines(view)); n != 40 {
		t.Fatalf("a tela deveria ter altura cheia (40 linhas), tem %d", n)
	}
	m, _ = pressKey(m, "esc")
	if m.payload.open || m.screen != screenDetail {
		t.Fatalf("Esc deveria voltar ao detalhe")
	}
	if m.detailSelectedSeq != 107 {
		t.Fatalf("seleção deveria continuar no #107, está em %d", m.detailSelectedSeq)
	}
	if !strings.Contains(m.View(), "Linha do tempo") {
		t.Fatalf("depois do Esc deveria aparecer o detalhe:\n%s", m.View())
	}
}

func TestPayloadIKeyOpensToolCallOnToolsTab(t *testing.T) {
	ps, _ := newPayloadServer(t, false)
	m := openPayloadScreen(t, ps, 120, 40, 105, "i")
	view := m.View()
	if !strings.Contains(view, "tool_call #105") || !strings.Contains(view, "[ferramentas]") {
		t.Fatalf("tool_call deveria abrir na aba ferramentas:\n%s", view)
	}
	if !strings.Contains(view, "argumentos") || !strings.Contains(view, "resultado · ") {
		t.Fatalf("aba ferramentas deveria mostrar args e resultado:\n%s", view)
	}
}

func TestPayloadEnterIgnoredOnOtherEvents(t *testing.T) {
	ps, _ := newPayloadServer(t, false)
	m := openPayloadScreen(t, ps, 120, 40, 107, "enter")
	m, _ = pressKey(m, "esc")
	m.detailSelectedSeq = 1 // agentic_run_start
	m, cmd := pressKey(m, "enter")
	if m.payload.open || cmd != nil {
		t.Fatalf("Enter fora de llm_call/tool_call não deveria abrir a tela")
	}
}

func TestPayloadTabsCycleAndNumbers(t *testing.T) {
	ps, _ := newPayloadServer(t, false)
	m := openPayloadScreen(t, ps, 120, 40, 107, "enter")
	m, _ = pressKey(m, "tab")
	if m.payload.tab != payloadTabOutput || !strings.Contains(m.View(), "[saída]") {
		t.Fatalf("Tab deveria ir para saída:\n%s", m.View())
	}
	view := m.View()
	if !strings.Contains(view, "◁ assistant") || !strings.Contains(view, "Enter agora abre o detalhe") {
		t.Fatalf("saída deveria mostrar o texto do modelo:\n%s", view)
	}
	m, _ = pressKey(m, "tab")
	m, _ = pressKey(m, "tab")
	if m.payload.tab != payloadTabInput {
		t.Fatalf("Tab deveria ciclar de volta para entrada, está em %d", m.payload.tab)
	}
	m, _ = pressKey(m, "3")
	if m.payload.tab != payloadTabTools || !strings.Contains(m.View(), "[ferramentas]") {
		t.Fatalf("3 deveria escolher ferramentas")
	}
	m, _ = pressKey(m, "2")
	m, _ = pressKey(m, "1")
	if m.payload.tab != payloadTabInput {
		t.Fatalf("1 deveria escolher entrada")
	}
}

func TestPayloadOutputListsToolCallsWithArguments(t *testing.T) {
	ps, events := newPayloadServer(t, false)
	m := openPayloadScreen(t, ps, 200, 60, 103, "enter")
	m, _ = pressKey(m, "2")
	view := m.View()
	var first rawFixtureEvent
	for _, e := range events {
		if e.Seq == 103 {
			first = e
		}
	}
	if len(first.ToolCallDetails) == 0 {
		t.Fatalf("a fixture deveria ter tool calls no #103")
	}
	if !strings.Contains(view, "ferramentas pedidas") || !strings.Contains(view, "⚙ "+first.ToolCallDetails[0].Name) {
		t.Fatalf("saída deveria listar as tool calls:\n%s", view)
	}
	if !strings.Contains(view, "command") {
		t.Fatalf("saída deveria mostrar os argumentos:\n%s", view)
	}
}

func TestPayloadSystemEnterAndFullToggles(t *testing.T) {
	ps, events := newPayloadServer(t, false)
	m := openPayloadScreen(t, ps, 120, 40, 107, "enter")

	// s expande o system
	before := m.payloadBody()
	m, _ = pressKey(m, "s")
	after := m.payloadBody()
	if !strings.Contains(after[0], "▾ system") || len(after) <= len(before) {
		t.Fatalf("s deveria expandir o system: %q (%d→%d linhas)", after[0], len(before), len(after))
	}
	m, _ = pressKey(m, "s")
	if len(m.payloadBody()) != len(before) {
		t.Fatalf("s de novo deveria recolher")
	}

	// mensagem longa recolhida em 6 linhas + aviso; enter expande tudo
	collapsed := strings.Join(m.payloadBody(), "\n")
	if !strings.Contains(collapsed, "linhas (enter expande)") {
		t.Fatalf("a mensagem de 3822 chars deveria vir recolhida:\n%s", collapsed)
	}
	nCollapsed := len(m.payloadBody())
	m, _ = pressKey(m, "enter")
	expanded := strings.Join(m.payloadBody(), "\n")
	if strings.Contains(expanded, "linhas (enter expande)") || len(m.payloadBody()) <= nCollapsed {
		t.Fatalf("Enter deveria expandir todas as mensagens")
	}
	m, _ = pressKey(m, "enter")
	if len(m.payloadBody()) != nCollapsed {
		t.Fatalf("Enter de novo deveria recolher")
	}

	// a: conversa inteira refaz o pedido com ?full=1
	if atomic.LoadInt32(&ps.fullHits) != 0 {
		t.Fatalf("nenhum pedido full antes do `a`")
	}
	m, cmd := pressKey(m, "a")
	if cmd == nil || !m.payload.full {
		t.Fatalf("`a` deveria pedir a conversa inteira")
	}
	m = pump(t, m, cmd)
	if atomic.LoadInt32(&ps.fullHits) != 1 {
		t.Fatalf("esperava 1 pedido ?full=1, houve %d", ps.fullHits)
	}
	var total int
	for _, e := range events {
		if e.Seq == 107 {
			total = len(e.Input)
		}
	}
	view := m.View()
	if !strings.Contains(view, fmt.Sprintf("conversa inteira (%d msgs)", total)) {
		t.Fatalf("view deveria indicar a conversa inteira de %d msgs:\n%s", total, view)
	}
	if len(m.payload.data.Messages) != total {
		t.Fatalf("messages = %d, esperava %d", len(m.payload.data.Messages), total)
	}
	if strings.Contains(view, "novas desde a chamada") {
		t.Fatalf("na conversa inteira não há separador de novas:\n%s", view)
	}
	// alternar de volta não refaz o pedido
	m, cmd = pressKey(m, "a")
	if cmd != nil || m.payload.full {
		t.Fatalf("`a` de novo volta às novas sem nova busca")
	}
	if !strings.Contains(m.View(), "novas desde a chamada #103") {
		t.Fatalf("deveria voltar às mensagens novas")
	}
}

func TestPayloadScrollKeys(t *testing.T) {
	ps, _ := newPayloadServer(t, false)
	m := openPayloadScreen(t, ps, 120, 20, 107, "enter")
	m, _ = pressKey(m, "enter") // expande: corpo bem maior que a tela
	if m.payloadMaxScroll() < 20 {
		t.Fatalf("corpo expandido deveria exceder a tela (max=%d)", m.payloadMaxScroll())
	}
	m, _ = pressKey(m, "j")
	m, _ = pressKey(m, "j")
	if m.payload.scroll != 2 {
		t.Fatalf("j j → scroll 2, está em %d", m.payload.scroll)
	}
	m, _ = pressKey(m, "k")
	if m.payload.scroll != 1 {
		t.Fatalf("k → 1, está em %d", m.payload.scroll)
	}
	m, _ = pressKey(m, "ctrl+d")
	if m.payload.scroll != 1+m.payloadHalfPage() {
		t.Fatalf("ctrl+d deveria saltar meia página, scroll=%d", m.payload.scroll)
	}
	m, _ = pressKey(m, "ctrl+u")
	if m.payload.scroll != 1 {
		t.Fatalf("ctrl+u → 1, está em %d", m.payload.scroll)
	}
	m, _ = pressKey(m, "G")
	if m.payload.scroll != m.payloadMaxScroll() {
		t.Fatalf("G deveria ir ao fim")
	}
	last := m.payloadBody()[len(m.payloadBody())-1]
	if !strings.Contains(m.View(), strings.TrimSpace(last)) && strings.TrimSpace(last) != "" {
		t.Fatalf("no fim da rolagem a última linha deveria estar visível:\n%s", m.View())
	}
	m, _ = pressKey(m, "j")
	if m.payload.scroll != m.payloadMaxScroll() {
		t.Fatalf("j no fim não deveria passar do máximo")
	}
	m, _ = pressKey(m, "g")
	if m.payload.scroll != 0 {
		t.Fatalf("g deveria voltar ao topo")
	}
}

func TestPayloadNoLineExceedsWidth(t *testing.T) {
	for _, width := range []int{90, 200} {
		ps, _ := newPayloadServer(t, false)
		for _, seq := range []int{103, 105, 107} {
			m := openPayloadScreen(t, ps, width, 40, seq, "enter")
			for _, keys := range [][]string{{"1"}, {"s", "enter"}, {"2"}, {"3"}} {
				m = pressAll(m, keys...)
				assertWidths(t, m.View(), width, fmt.Sprintf("largura %d, #%d, teclas %v", width, seq, keys))
			}
		}
	}
}

func TestPayloadWidthWithWideRunesAndControlChars(t *testing.T) {
	ps, _ := newPayloadServer(t, false)
	m := openPayloadScreen(t, ps, 90, 40, 107, "enter")
	d := *m.payload.data
	d.NewMessages = []PayloadMessage{
		{Role: "user", Content: "日本語のテキスト、とても長い行です。" + strings.Repeat("漢字", 80) + "\x1b[31mvermelho\x1b[0m\ttab\r\x07fim"},
	}
	m.payload.data = &d
	view := m.View()
	assertWidths(t, view, 90, "runes largas")
	if strings.ContainsRune(view, '\x1b') || strings.ContainsRune(view, '\x07') || strings.ContainsRune(view, '\r') {
		t.Fatalf("a view não pode carregar caracteres de controle: %q", view)
	}
	if !strings.Contains(strings.Join(m.payloadBody(), "\n"), "[31mvermelho[0m    tab") {
		t.Fatalf("ESC removido e tab virado em espaços:\n%s", strings.Join(m.payloadBody(), "\n"))
	}
}

func TestSanitizePayloadText(t *testing.T) {
	got := sanitizePayloadText("a\x1b[2Jb\tc\r\nd\x00e\u0085f")
	if got != "a[2Jb    c\nd"+"ef" {
		t.Fatalf("sanitize = %q", got)
	}
}

func TestPayloadToolNameMatchedByToolCallID(t *testing.T) {
	calls := []PayloadToolCall{{ID: "c1", Name: "read_file"}}
	if h := payloadMessageHeader(PayloadMessage{Role: "tool", Content: "abc", ToolCallID: "c1"}, calls); h != "⚙ tool · read_file · 3 chars" {
		t.Fatalf("casamento por tool_call_id: %q", h)
	}
	if h := payloadMessageHeader(PayloadMessage{Role: "tool", Content: "abc", Name: "run_command", ToolCallID: "c1"}, calls); h != "⚙ tool · run_command · 3 chars" {
		t.Fatalf("name tem prioridade: %q", h)
	}
	if h := payloadMessageHeader(PayloadMessage{Role: "tool", Content: "abc", ToolCallID: "zz"}, calls); h != "⚙ tool · 3 chars" {
		t.Fatalf("sem nome: %q", h)
	}
	if h := payloadMessageHeader(PayloadMessage{Role: "assistant"}, nil); h != "◁ assistant" {
		t.Fatalf("assistant: %q", h)
	}
}

func TestPayloadRunWithoutPayloadsShowsNotice(t *testing.T) {
	ps, _ := newPayloadServer(t, true)
	m := openPayloadScreen(t, ps, 120, 40, 107, "enter")
	if !strings.Contains(m.View(), "run gravado sem payloads (log_payloads desligado)") {
		t.Fatalf("deveria avisar run sem payloads:\n%s", m.View())
	}
	assertWidths(t, m.View(), 120, "sem payloads")
}

func TestPayloadFetchErrorIsShown(t *testing.T) {
	ps, _ := newPayloadServer(t, false)
	m := openPayloadScreen(t, ps, 120, 40, 107, "enter")
	m, _ = pressKey(m, "esc")
	m.client = NewClient(ps.srv.URL + "/inexistente")
	m, cmd := pressKey(m, "enter")
	tm, _ := m.Update(cmd())
	m = tm.(model)
	if !strings.Contains(m.View(), "erro ao carregar o payload") {
		t.Fatalf("404/erro deveria aparecer:\n%s", m.View())
	}
}

func TestPayloadStaleResponseIsDiscarded(t *testing.T) {
	ps, _ := newPayloadServer(t, false)
	m := openPayloadScreen(t, ps, 120, 40, 107, "enter")
	m, _ = pressKey(m, "esc")
	tm, _ := m.Update(payloadMsg{runID: payloadRunID, seq: 107})
	if tm.(model).payload.open {
		t.Fatalf("resposta com a tela fechada não deve reabrir")
	}
}

var _ tea.Msg = payloadMsg{}
