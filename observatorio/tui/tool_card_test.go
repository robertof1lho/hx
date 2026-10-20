package main

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/charmbracelet/lipgloss"
	"github.com/muesli/termenv"
)

// Card de ferramenta da aba "tools" (T1–T3): o painel lateral do detalhe com o tool_call
// selecionado e o payload dele já carregado.

func colorTest(t *testing.T) {
	t.Helper()
	prev := lipgloss.ColorProfile()
	lipgloss.SetColorProfile(termenv.TrueColor)
	t.Cleanup(func() { lipgloss.SetColorProfile(prev) })
}

// toolCardModel: detalhe do run r1 na aba tools, com uma llm_call às 20:00:00 e o tool_call
// #2 do mesmo agente 1,5 s depois, selecionado, com o payload `d`.
func toolCardModel(t *testing.T, tool string, d EventPayload) model {
	t.Helper()
	m := newModel(NewClient("http://x"), fixedClock(time.Date(2026, 10, 12, 20, 0, 0, 0, time.UTC)))
	m.projects = []Project{{Name: "pj", Runs: 1}}
	m.runsByProject["pj"] = []RunSummary{{RunID: "r1", Outcome: "running"}}
	m.screen = screenDetail
	m.detail = &RunDetail{Timeline: []TimelineEvent{
		{Seq: 1, Ts: "2026-10-12T20:00:00.000Z", Kind: "llm_call", Agent: "implementer"},
		{Seq: 2, Ts: "2026-10-12T20:00:01.500Z", Kind: "tool_call", Agent: "implementer", Tool: tool, Detail: tool},
	}}
	m.detailFor = "r1"
	m.detailTab = detailTabIndex("tools")
	m.detailSelectedSeq = 2
	d.Tool = tool
	m.toolCard = toolCardState{runID: "r1", seq: 2, data: &d}
	return m
}

func TestToolCardPainelStatus(t *testing.T) {
	colorTest(t)
	casos := []struct {
		nome, result, simbolo string
		estilo                lipgloss.Style
	}{
		{"ok", "ok: 3 matches", "✓", lipgloss.Style{}},
		{"erro", "ERROR: file not found: a.go", "✗", styleFailed},
		{"bloqueio", "BLOCKED: path outside the project", "⊘", styleBlocked},
	}
	for _, c := range casos {
		m := toolCardModel(t, "grep", EventPayload{Args: `{"pattern":"func main","path":"src","limit":20}`, Result: c.result})
		view := m.renderDetailEventPanel(90, 30)
		plain := stripANSI(view)
		for _, want := range []string{c.simbolo + " grep · 1,5s · implementer", "pattern: func main", "path: src", "limit: 20", "resultado · ", c.result} {
			if !strings.Contains(plain, want) {
				t.Errorf("%s: card sem %q:\n%s", c.nome, want, plain)
			}
		}
		if strings.Index(plain, "pattern:") > strings.Index(plain, "path:") {
			t.Errorf("%s: argumentos fora da ordem do JSON:\n%s", c.nome, plain)
		}
		if c.simbolo != "✓" && !strings.Contains(view, c.estilo.Render(c.result)) {
			t.Errorf("%s: resultado sem a cor do %s:\n%q", c.nome, c.nome, view)
		}
		if c.simbolo == "✓" && (strings.Contains(view, styleFailed.Render(c.result)) || strings.Contains(view, styleBlocked.Render(c.result))) {
			t.Errorf("ok: resultado não deveria ter cor de erro")
		}
	}
}

func TestToolCardValorLongoRecolhido(t *testing.T) {
	m := toolCardModel(t, "run_command", EventPayload{Args: `{"command":"set -e\nbun test\nbun run check"}`, Result: "exit=0"})
	plain := stripANSI(m.renderDetailEventPanel(90, 30))
	if !strings.Contains(plain, "command: set -e … (+2 linhas)") {
		t.Fatalf("valor de várias linhas deveria recolher:\n%s", plain)
	}
}

func TestToolCardEditDiff(t *testing.T) {
	colorTest(t)
	args := `{"path":"src/a.go","old":"func a() {\n\treturn 1\n}","new":"func a() {\n\treturn 2\n}"}`
	m := toolCardModel(t, "edit_file", EventPayload{Args: args, Result: "ok: src/a.go edited"})
	view := m.renderDetailEventPanel(90, 30)
	plain := stripANSI(view)
	for _, want := range []string{"path: src/a.go", "diff src/a.go", "@@ -1,3 +1,3 @@", "  func a() {", "-     return 1", "+     return 2", "  }"} {
		if !strings.Contains(plain, want) {
			t.Errorf("diff sem %q:\n%s", want, plain)
		}
	}
	if strings.Contains(plain, "old:") || strings.Contains(plain, "new:") {
		t.Errorf("old/new viram diff, não chave/valor:\n%s", plain)
	}
	if !strings.Contains(view, styleDiffDel.Render("-     return 1")) || !strings.Contains(view, styleDiffAdd.Render("+     return 2")) {
		t.Errorf("removida em vermelho e adicionada em verde:\n%q", view)
	}
	if strings.Contains(plain, "argumentos truncados") {
		t.Errorf("argumentos completos não têm a nota:\n%s", plain)
	}
}

func TestToolCardWriteSoAdicoes(t *testing.T) {
	m := toolCardModel(t, "write_file", EventPayload{Args: `{"path":"novo.txt","content":"linha 1\nlinha 2"}`, Result: "ok: novo.txt written (15 chars, 2 lines)"})
	plain := stripANSI(m.renderDetailEventPanel(90, 30))
	if !strings.Contains(plain, "+ linha 1") || !strings.Contains(plain, "+ linha 2") || !strings.Contains(plain, "@@ -0,0 +1,2 @@") {
		t.Fatalf("write deveria mostrar o conteúdo como adições:\n%s", plain)
	}
	for _, l := range strings.Split(plain, "\n") {
		if strings.HasPrefix(l, "- ") {
			t.Fatalf("write de arquivo novo não tem remoção: %q", l)
		}
	}
}

func TestToolCardArgumentosTruncados(t *testing.T) {
	// args do log (trim do hx: 300 chars + "…"), sem a llm_call com os completos
	args := `{"path":"src/a.go","old":"linha 1\nlinha 2\nlinha 3","new":"linha 1\nLINHA 2\nli…`
	m := toolCardModel(t, "edit_file", EventPayload{Args: args, ArgsTruncated: true, Result: "ok: src/a.go edited"})
	plain := stripANSI(m.renderDetailEventPanel(90, 30))
	for _, want := range []string{"argumentos truncados", "diff src/a.go", "- linha 2", "+ LINHA 2", "+ li"} {
		if !strings.Contains(plain, want) {
			t.Errorf("truncado sem %q:\n%s", want, plain)
		}
	}
	// sem o campo da API, o "…" no fim de um JSON incompleto também conta como corte
	m = toolCardModel(t, "write_file", EventPayload{Args: `{"path":"b.txt","content":"x\ny…`, Result: "ok"})
	plain = stripANSI(m.renderDetailEventPanel(90, 30))
	if !strings.Contains(plain, "argumentos truncados") || !strings.Contains(plain, "+ y") {
		t.Fatalf("corte sem argsTruncated:\n%s", plain)
	}
}

func TestScanArgs(t *testing.T) {
	f, ok := scanArgs(`{"b":"x\"y","a":[1,{"c":"}"}],"n":null}`)
	if !ok || len(f) != 3 || f[0].Key != "b" || f[0].Value != `x"y` || f[1].Value != `[1,{"c":"}"}]` || f[2].Value != "null" {
		t.Fatalf("objeto completo: %+v %v", f, ok)
	}
	f, ok = scanArgs(`{"path":"a","old":"ab\ncd\u00e…`)
	if ok || len(f) != 2 || !f[1].Partial || f[1].Value != "ab\ncd" {
		t.Fatalf("cortado: %+v %v", f, ok)
	}
	if f, ok := scanArgs("não é json"); ok || f != nil {
		t.Fatalf("texto cru: %+v %v", f, ok)
	}
}

func TestToolCardLongoCortadoNoPainel(t *testing.T) {
	m := toolCardModel(t, "read_file", EventPayload{Args: `{"path":"a"}`, Result: strings.Repeat("linha\n", 50)})
	plain := stripANSI(m.renderDetailEventPanel(90, 12))
	if n := len(strings.Split(plain, "\n")); n > 12 {
		t.Fatalf("painel de 12 linhas com %d", n)
	}
	if !strings.Contains(plain, "Enter abre o card inteiro") {
		t.Fatalf("card cortado deveria apontar a tela inteira:\n%s", plain)
	}
}

func TestToolCardBuscaPayload(t *testing.T) {
	m := toolCardModel(t, "grep", EventPayload{})
	m.toolCard = toolCardState{}
	m, cmd := m.ensureToolCard(false)
	if cmd == nil || !m.toolCard.loading || m.toolCard.seq != 2 {
		t.Fatalf("tool_call selecionado na aba tools deveria buscar o payload: %+v", m.toolCard)
	}
	plain := stripANSI(m.renderDetailEventPanel(90, 30))
	if !strings.Contains(plain, "carregando…") || !strings.Contains(plain, "grep · 1,5s · implementer") {
		t.Fatalf("enquanto carrega, o card mostra o que a linha do tempo tem:\n%s", plain)
	}
	if _, again := m.ensureToolCard(false); again != nil {
		t.Fatal("busca em andamento não repete")
	}
	tm, _ := m.onToolCard(toolCardMsg{runID: "r1", seq: 2, payload: EventPayload{Tool: "grep", Args: `{"pattern":"x"}`, Result: "ok"}})
	m = tm.(model)
	if m.toolCard.loading || m.toolCard.data == nil || m.toolCard.data.Args != `{"pattern":"x"}` {
		t.Fatalf("resposta deveria ficar no card: %+v", m.toolCard)
	}
	if _, again := m.ensureToolCard(true); again != nil {
		t.Fatal("payload completo não é rebuscado no tick")
	}
	m.toolCard.err = errors.New("falhou")
	if _, again := m.ensureToolCard(true); again == nil {
		t.Fatal("erro é rebuscado no tick")
	}
	// fora da aba tools nada é buscado
	m.toolCard = toolCardState{}
	m.detailTab = 0
	if _, cmd := m.ensureToolCard(false); cmd != nil {
		t.Fatal("aba tudo não busca o card")
	}
}

func TestToolCardNaTelaDePayload(t *testing.T) {
	m := toolCardModel(t, "edit_file", EventPayload{})
	d := EventPayload{Tool: "edit_file", Args: `{"path":"a","old":"x","new":"y"}`, Result: "ok: a edited"}
	m.payload = payloadState{open: true, seq: 2, kind: "tool_call", agent: "implementer", tab: payloadTabTools, data: &d}
	plain := stripANSI(strings.Join(m.payloadBody(), "\n"))
	for _, want := range []string{"✓ edit_file · 1,5s · implementer", "argumentos", "diff a", "- x", "+ y", "resultado · "} {
		if !strings.Contains(plain, want) {
			t.Errorf("aba ferramentas da tela de payload sem %q:\n%s", want, plain)
		}
	}
}

func TestFormatToolDuration(t *testing.T) {
	v := func(f float64) *float64 { return &f }
	for _, c := range []struct {
		ms   *float64
		want string
	}{{nil, "—"}, {v(320.4), "320ms"}, {v(1500), "1,5s"}, {v(125000), "2m5s"}} {
		if got := formatToolDuration(c.ms); got != c.want {
			t.Errorf("formatToolDuration(%v) = %q, quer %q", c.ms, got, c.want)
		}
	}
}
