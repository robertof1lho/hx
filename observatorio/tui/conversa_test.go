package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/lipgloss"
	"github.com/muesli/termenv"
)

// Testes da aba "conversa" (tui/conversa_view.go) e do markdown do texto dos modelos
// (tui/markdown.go): Update/View() com httptest servindo a conversa, como a API manda.

const conversaRunID = "20261020T000000-conversa"

func conversaFixture() Conversation {
	orq, imp := "m-orq", "m-imp"
	return Conversation{
		Payload: true, LlmCalls: 4, Agents: []string{"orquestrador", "implementer"},
		Turns: []ConversationTurn{
			{Agent: "orquestrador", Model: &orq, FirstSeq: 2, LastSeq: 2, Entries: []ConversationEntry{
				{Kind: "task", Seq: 2, Text: "Implemente X"},
				{Kind: "assistant", Seq: 2, Text: "Vou delegar.\n\n## Plano\n\n- ler o código\n- rodar os testes"},
				{Kind: "tool", Seq: 2, ID: "t1", Name: "delegate", Arg: "implementer", Ok: boolPtr(true)},
			}},
			{Agent: "implementer", Model: &imp, FirstSeq: 3, LastSeq: 6, Entries: []ConversationEntry{
				{Kind: "task", Seq: 3, Text: "faça X"},
				{Kind: "tool", Seq: 3, ID: "i1", Name: "read_file", Arg: "src/a.ts", Ok: boolPtr(true)},
				{Kind: "tool", Seq: 3, ID: "i2", Name: "run_command", Arg: "bun test", Ok: boolPtr(false)},
				{Kind: "user", Seq: 6, Text: "<budget>2/30 iterations</budget>"},
				{Kind: "assistant", Seq: 6, Text: "Pronto: **feito**."},
				{Kind: "tool", Seq: 6, ID: "i3", Name: "complete_task", Arg: "feito"},
			}},
		},
	}
}

// openConversaDetail: o detalhe do run aberto (aba "tudo") com a API servindo `conv`.
func openConversaDetail(t *testing.T, width, height int, conv Conversation) (model, *int) {
	t.Helper()
	hits := 0
	run := RunSummary{RunID: conversaRunID, Task: "Implemente X", Outcome: "completed"}
	mux := http.NewServeMux()
	writeJSON := func(w http.ResponseWriter, v interface{}) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(v)
	}
	mux.HandleFunc("/api/projects/pj/runs", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, []RunSummary{run})
	})
	mux.HandleFunc("/api/projects/pj/runs/"+conversaRunID, func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, RunDetail{Summary: run})
	})
	mux.HandleFunc("/api/projects/pj/runs/"+conversaRunID+"/conversation", func(w http.ResponseWriter, r *http.Request) {
		hits++
		writeJSON(w, conv)
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)

	m := newModel(NewClient(srv.URL), fixedClock(time.Date(2026, 10, 20, 12, 0, 0, 0, time.UTC)))
	m.width, m.height = width, height
	m.projectsLoaded = true
	m.projects = []Project{{Name: "pj", Runs: 1}}
	m.focus = focusRuns
	runs, err := m.client.Runs("pj")
	if err != nil {
		t.Fatal(err)
	}
	m.runsByProject["pj"] = runs
	d, err := m.client.RunDetail("pj", conversaRunID)
	if err != nil {
		t.Fatal(err)
	}
	m.detail, m.detailFor = &d, conversaRunID
	m.screen = screenDetail
	return m, &hits
}

// pressConversa: aperta `c` e entrega a resposta da conversa ao model.
func pressConversa(t *testing.T, m model) model {
	t.Helper()
	m, cmd := pressKey(m, "c")
	if m.detailTab != conversaTab {
		t.Fatalf("c deveria abrir a aba conversa (tab=%d)", m.detailTab)
	}
	if cmd == nil {
		t.Fatalf("abrir a aba conversa deveria buscar a conversa")
	}
	if !strings.Contains(m.View(), "carregando a conversa") {
		t.Fatalf("antes da resposta, a aba diz que carrega:\n%s", m.View())
	}
	tm, _ := m.Update(cmd())
	return tm.(model)
}

func TestConversaTabComesAfterAgentesWithKeyC(t *testing.T) {
	if conversaTab != lanesTab+1 || detailTabs[conversaTab] != "conversa" {
		t.Fatalf("conversa deveria vir logo depois de agentes: %v", detailTabs)
	}
	if detailTabKey(conversaTab) != "c" || detailTabKey(criteriaTab) != "0" {
		t.Fatalf("teclas: conversa=%q critérios=%q", detailTabKey(conversaTab), detailTabKey(criteriaTab))
	}
}

func TestConversaTabShowsTaskMarkdownRepliesAndToolLines(t *testing.T) {
	m, hits := openConversaDetail(t, 120, 60, conversaFixture())
	m = pressConversa(t, m)
	v := stripANSI(m.View())
	for _, want := range []string{
		"◆ orquestrador · m-orq", "#2", "◆ implementer · m-imp", "#3–#6",
		"▷ tarefa", "Implemente X", "faça X",
		"◁ resposta", "Vou delegar.", "• ler o código", "• rodar os testes", "Pronto: feito.",
		"→ delegate implementer ✓", "→ read_file src/a.ts ✓", "→ run_command bun test ✗", "→ complete_task feito …",
		"▷ <budget>2/30 iterations</budget>",
	} {
		if !strings.Contains(v, want) {
			t.Fatalf("aba conversa sem %q:\n%s", want, v)
		}
	}
	for _, raw := range []string{"## Plano", "- ler o código", "**feito**"} {
		if strings.Contains(v, raw) {
			t.Fatalf("markdown cru %q na aba conversa:\n%s", raw, v)
		}
	}
	if !strings.Contains(v, "Plano") {
		t.Fatalf("título do markdown sumiu:\n%s", v)
	}
	// a tarefa aparece uma vez por conversa
	if strings.Count(v, "▷ tarefa") != 2 {
		t.Fatalf("esperava 2 tarefas (uma por agente):\n%s", v)
	}
	assertWidths(t, m.View(), 120, "conversa")
	// outra tecla na aba não busca de novo
	m, _ = pressKey(m, "j")
	if *hits != 1 {
		t.Fatalf("esperava 1 busca da conversa, veio %d", *hits)
	}
}

func TestConversaTabScrolls(t *testing.T) {
	m, _ := openConversaDetail(t, 100, 16, conversaFixture())
	m = pressConversa(t, m)
	if !strings.Contains(m.View(), "◆ orquestrador") || strings.Contains(m.View(), "complete_task") {
		t.Fatalf("no topo: o começo da conversa, sem o fim:\n%s", m.View())
	}
	m = pressAll(m, "G")
	if m.conv.scroll == 0 || !strings.Contains(m.View(), "complete_task") {
		t.Fatalf("G deveria rolar até o fim (scroll=%d):\n%s", m.conv.scroll, m.View())
	}
	if m.detailTab != conversaTab {
		t.Fatalf("G não troca de aba")
	}
	m = pressAll(m, "k")
	end := m.conv.scroll
	m = pressAll(m, "g")
	if m.conv.scroll != 0 || end == 0 {
		t.Fatalf("k sobe uma linha e g volta ao topo (end=%d, scroll=%d)", end, m.conv.scroll)
	}
	m = pressAll(m, "j", "j")
	if m.conv.scroll != 2 {
		t.Fatalf("j desce uma linha por vez (scroll=%d)", m.conv.scroll)
	}
}

func TestConversaTabWithoutPayload(t *testing.T) {
	m, _ := openConversaDetail(t, 120, 30, Conversation{Payload: false, LlmCalls: 3, WithoutPayload: 3})
	m = pressConversa(t, m)
	v := m.View()
	if !strings.Contains(v, "sem payload gravado") || !strings.Contains(v, "log_payloads desligado") {
		t.Fatalf("sem payload: estado explícito:\n%s", v)
	}
}

func TestMarkdownRendersHeadingAndListStyled(t *testing.T) {
	text := "# Relatório\n\nTexto com **negrito**.\n\n- primeiro\n- segundo\n\n```\ncode()\n```"
	lines := renderMarkdownLinesProfile(text, 60, termenv.ANSI)
	joined := strings.Join(lines, "\n")
	plain := stripANSI(joined)
	for _, l := range strings.Split(plain, "\n") {
		if strings.HasPrefix(strings.TrimSpace(l), "#") || strings.HasPrefix(strings.TrimSpace(l), "- ") {
			t.Fatalf("markdown cru na linha %q:\n%s", l, plain)
		}
		if lipgloss.Width(l) > 60 {
			t.Fatalf("linha passa da largura: %q", l)
		}
	}
	for _, want := range []string{"Relatório", "• primeiro", "• segundo", "negrito", "code()"} {
		if !strings.Contains(plain, want) {
			t.Fatalf("sem %q:\n%s", want, plain)
		}
	}
	var heading string
	for _, l := range lines {
		if strings.Contains(stripANSI(l), "Relatório") {
			heading = l
		}
	}
	if !strings.Contains(heading, "\x1b[") || !strings.Contains(heading, "1") {
		t.Fatalf("título sem estilo (negrito/cor): %q", heading)
	}
	if strings.Contains(plain, "**") {
		t.Fatalf("negrito cru:\n%s", plain)
	}
	// sem cor (NO_COLOR, saída sem TTY): nenhuma cor, os marcadores continuam
	ascii := strings.Join(renderMarkdownLinesProfile(text, 60, termenv.Ascii), "\n")
	if strings.Contains(ascii, "[3") || strings.Contains(ascii, "38;") || !strings.Contains(stripANSI(ascii), "• primeiro") {
		t.Fatalf("perfil Ascii: sem cor, com marcadores:\n%q", ascii)
	}
}

func TestMarkdownSanitizesControlSequences(t *testing.T) {
	plain := strings.Join(renderMarkdownLinesProfile("oi \x1b]52;c;ZXZpbA==\x07 tchau", 40, termenv.Ascii), "\n")
	if strings.ContainsAny(plain, "\x1b\x07") || !strings.Contains(plain, "tchau") {
		t.Fatalf("sequência de terminal do log passou: %q", plain)
	}
}

func TestPayloadOutputRendersMarkdown(t *testing.T) {
	d := &EventPayload{Output: "## Resumo\n\n- feito\n- testado"}
	body := stripANSI(strings.Join(payloadOutputBody(d, 80, true), "\n"))
	if strings.Contains(body, "## Resumo") || strings.Contains(body, "- feito") {
		t.Fatalf("saída do modelo em markdown cru:\n%s", body)
	}
	for _, want := range []string{"Resumo", "• feito", "• testado"} {
		if !strings.Contains(body, want) {
			t.Fatalf("saída sem %q:\n%s", want, body)
		}
	}
}
