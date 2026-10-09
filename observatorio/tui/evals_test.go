package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/muesli/termenv"
)

const (
	ansiRed   = "\x1b[38;2;255;95;95m"
	ansiGreen = "\x1b[38;2;95;215;95m"
)

func evalsServer(t *testing.T) *httptest.Server {
	t.Helper()
	file := func(w http.ResponseWriter, name string) {
		data, err := os.ReadFile("testdata/" + name)
		if err != nil {
			t.Fatalf("lendo %s: %v", name, err)
		}
		w.Header().Set("content-type", "application/json; charset=utf-8")
		w.Write(data)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/api/evals", func(w http.ResponseWriter, r *http.Request) { file(w, "evals-list.json") })
	mux.HandleFunc("/api/evals/", func(w http.ResponseWriter, r *http.Request) {
		id := strings.TrimPrefix(r.URL.Path, "/api/evals/")
		if id == "compare" {
			if r.URL.Query().Get("a") == "" || r.URL.Query().Get("b") == "" {
				http.Error(w, "faltou a/b", 400)
				return
			}
			file(w, "evals-compare.json")
			return
		}
		file(w, "evals-"+id+".json")
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv
}

// run executa o comando (e os de um Batch) e devolve as mensagens ao modelo.
func runEvalsAll(m model, cmd tea.Cmd) model {
	if cmd == nil {
		return m
	}
	switch msg := cmd().(type) {
	case tea.BatchMsg:
		for _, c := range msg {
			m = runEvalsAll(m, c)
		}
	case nil:
	default:
		tm, next := m.Update(msg)
		m = runEvalsAll(tm.(model), next)
	}
	return m
}

func isEvalsMsg(msg tea.Msg) bool {
	switch msg.(type) {
	case evalsMsg, evalDetailMsg, evalCompareMsg:
		return true
	}
	return false
}

// evalsKey envia a tecla e resolve só os comandos de evals (ignora ticks/painel).
func evalsKey(m model, k string) model {
	var msg tea.KeyMsg
	switch k {
	case "esc":
		msg = tea.KeyMsg{Type: tea.KeyEsc}
	default:
		msg = tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(k)}
	}
	tm, cmd := m.Update(msg)
	return runEvalsCmd(tm.(model), cmd)
}

func runEvalsCmd(m model, cmd tea.Cmd) model {
	if cmd == nil {
		return m
	}
	msg := cmd()
	if b, ok := msg.(tea.BatchMsg); ok {
		for _, c := range b {
			m = runEvalsCmd(m, c)
		}
		return m
	}
	if msg == nil || !isEvalsMsg(msg) {
		return m
	}
	tm, next := m.Update(msg)
	return runEvalsCmd(tm.(model), next)
}

func evalsModel(t *testing.T, w, h int) model {
	t.Helper()
	srv := evalsServer(t)
	m := newPainelModel(NewClient(srv.URL), fixedClock(time.Date(2026, 10, 5, 16, 50, 47, 0, time.UTC)))
	m.width, m.height = w, h
	return m
}

func openEvals(t *testing.T, w, h int) model {
	t.Helper()
	m := evalsModel(t, w, h)
	return evalsKey(m, "e")
}

// C4
func TestEvalsAbreComEscVoltaEMostraListaResumoECasos(t *testing.T) {
	m := openEvals(t, 140, 40)
	if m.screen != screenEvals {
		t.Fatalf("e deveria abrir a tela evals, screen=%d", m.screen)
	}
	v := m.View()
	for _, s := range []string{"╭¹ baselines", "² resumo", "³ casos", "df34c2d", "f05ae73",
		"0.875", "87.5%", "24 tentativas", "08-fila-resumo", "01-visao-geral", "✓", "✗", "US$0.55", "463.9k"} {
		if !strings.Contains(v, s) {
			t.Fatalf("faltou %q:\n%s", s, v)
		}
	}
	// o caso 08 falhou nas 3 tentativas: linha dele só tem ✗
	for _, l := range strings.Split(v, "\n") {
		if strings.Contains(l, "08-fila-resumo") && (!strings.Contains(l, "✗ ✗ ✗") || strings.Contains(l, "✓")) {
			t.Fatalf("08-fila-resumo deveria ter ✗ ✗ ✗: %q", l)
		}
	}
	// j seleciona f05ae73 (sem tokensPerResolved/passes): busca o detalhe e mostra "—"
	m2 := evalsKey(m, "j")
	v2 := m2.View()
	if !strings.Contains(v2, "15 tentativas") || !strings.Contains(v2, "tokens/resolvido —") || !strings.Contains(v2, "04-revisoes") {
		t.Fatalf("detalhe do f05ae73 não apareceu:\n%s", v2)
	}
	if strings.Contains(v2, "08-fila-resumo") {
		t.Fatalf("casos do df34c2d não deveriam aparecer:\n%s", v2)
	}
	// Esc volta ao painel
	m3 := evalsKey(m2, "esc")
	if m3.screen != screenPainel || !strings.Contains(m3.View(), "╭¹vms") {
		t.Fatalf("Esc deveria voltar ao painel, screen=%d", m3.screen)
	}
}

// C5
func TestEvalsComparacaoABComSinalECor(t *testing.T) {
	prev := lipgloss.ColorProfile()
	lipgloss.SetColorProfile(termenv.TrueColor)
	t.Cleanup(func() { lipgloss.SetColorProfile(prev) })

	m := openEvals(t, 200, 50)
	m = evalsKey(m, "j") // afc389 (f05ae73) = A
	m = evalsKey(m, "c")
	if m.evals.markA != "afc389262470" {
		t.Fatalf("c deveria marcar A, markA=%q", m.evals.markA)
	}
	if !strings.Contains(lipgloss.NewStyle().Render(m.View()), "A ") {
		t.Fatalf("lista sem indicação de A")
	}
	m = evalsKey(m, "k") // 9cceeb (df34c2d) = B
	m = evalsKey(m, "c")
	if !m.evals.showCmp || m.evals.cmp == nil {
		t.Fatalf("c com outro selecionado deveria abrir a comparação: %+v", m.evals.cmpErr)
	}
	v := m.View()
	for _, s := range []string{"³ A × B", "08-fila-resumo", "01-visao-geral"} {
		if !strings.Contains(v, s) {
			t.Fatalf("faltou %q:\n%s", s, v)
		}
	}
	// pass1 caiu (maior é melhor) → vermelho com "−"; iterações caíram (menor é melhor) → verde "−";
	// US$/resolvido subiu → vermelho com "+"; tokens/caso caíram → verde.
	for _, s := range []string{ansiRed + "−0.1", ansiGreen + "−5.3", ansiRed + "+0.55", ansiGreen + "−35.5k"} {
		if !strings.Contains(v, s) {
			t.Fatalf("faltou %q no View:\n%s", s, v)
		}
	}
	// cache caiu (maior é melhor) → vermelho
	if !strings.Contains(v, ansiRed+"−3.3pp") {
		t.Fatalf("cache deveria ser vermelho −3.3pp:\n%s", v)
	}
	// valores A e B visíveis
	if !strings.Contains(v, "1.00") || !strings.Contains(v, "0.88") {
		t.Fatalf("valores A/B do pass1 ausentes:\n%s", v)
	}
	// Esc volta ao resumo, outro Esc ao painel
	m = evalsKey(m, "esc")
	if m.screen != screenEvals || m.evals.showCmp || !strings.Contains(m.View(), "³ casos") {
		t.Fatalf("Esc deveria voltar ao resumo")
	}
	m = evalsKey(m, "esc")
	if m.screen != screenPainel {
		t.Fatalf("segundo Esc deveria voltar ao painel")
	}
}

// A fixture não tem caso com piorou=true: o teste marca um caso em memória e o põe na frente (como a
// API faz) para verificar o marcador e que a ordem da API é preservada.
func TestEvalsCasoPiorouMarcadoEMantemOrdemDaAPI(t *testing.T) {
	m := openEvals(t, 200, 50)
	m = evalsKey(m, "j")
	m = evalsKey(m, "c")
	m = evalsKey(m, "k")
	m = evalsKey(m, "c")
	if m.evals.cmp == nil {
		t.Fatal("comparação não carregou")
	}
	c := *m.evals.cmp
	casos := append([]EvalCompareCase{}, c.Casos...)
	last := casos[len(casos)-3] // 06-plano-diario
	last.Piorou = true
	casos = append([]EvalCompareCase{last}, append(casos[:len(casos)-3], casos[len(casos)-2:]...)...)
	c.Casos = casos
	m.evals.cmp = &c
	v := m.View()
	if !strings.Contains(v, "▼ piorou") {
		t.Fatalf("faltou marcador ▼ piorou:\n%s", v)
	}
	if strings.Index(v, "06-plano-diario") > strings.Index(v, "01-visao-geral") {
		t.Fatalf("a ordem da API (piorou primeiro) deveria ser mantida:\n%s", v)
	}
	// valores ausentes (a=null) aparecem como "—", sem pânico
	if !strings.Contains(v, "—") {
		t.Fatalf("faltou — para valor ausente:\n%s", v)
	}
}

func TestEvalsCDesmarcaAQuandoIgualAoSelecionado(t *testing.T) {
	m := openEvals(t, 140, 40)
	m = evalsKey(m, "c")
	if m.evals.markA == "" {
		t.Fatal("c deveria marcar A")
	}
	m = evalsKey(m, "c")
	if m.evals.markA != "" || m.evals.showCmp {
		t.Fatalf("c no próprio A deveria desmarcar: %+v", m.evals.markA)
	}
}

// C6
func TestEvalsLayoutEmpilhaEmLarguraEstreitaENaoEstoura(t *testing.T) {
	for _, tc := range []struct{ w, h int }{{90, 40}, {200, 50}, {100, 30}, {60, 40}} {
		m := openEvals(t, tc.w, tc.h)
		check := func(label string, m model) {
			t.Helper()
			v := m.View()
			for i, l := range strings.Split(v, "\n") {
				if lipgloss.Width(l) > tc.w {
					t.Fatalf("%s %dx%d: linha %d com largura %d > %d: %q", label, tc.w, tc.h, i, lipgloss.Width(l), tc.w, l)
				}
			}
			if n := len(strings.Split(v, "\n")); n > tc.h {
				t.Fatalf("%s %dx%d: %d linhas > %d", label, tc.w, tc.h, n, tc.h)
			}
		}
		check("resumo", m)
		m = evalsKey(m, "j")
		m = evalsKey(m, "c")
		m = evalsKey(m, "k")
		m = evalsKey(m, "c")
		if m.evals.cmp == nil {
			t.Fatal("comparação não carregou")
		}
		check("comparação", m)
		if tc.w == 90 {
			for _, l := range strings.Split(m.View(), "\n") {
				if strings.Contains(l, "¹ baselines") && strings.Contains(l, "² resumo") {
					t.Fatalf("em 90 colunas as caixas deveriam empilhar: %q", l)
				}
			}
		}
		if tc.w == 200 {
			ok := false
			for _, l := range strings.Split(m.View(), "\n") {
				if strings.Contains(l, "¹ baselines") && strings.Contains(l, "² resumo") {
					ok = true
				}
			}
			if !ok {
				t.Fatalf("em 200 colunas ¹ e ² deveriam ficar lado a lado")
			}
		}
	}
}

func TestEvalsErroDeAPIViraTextoSemPanico(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "quebrou", 500)
	}))
	defer srv.Close()
	m := newPainelModel(NewClient(srv.URL), fixedClock(time.Now()))
	m.width, m.height = 120, 30
	m = evalsKey(m, "e")
	v := m.View()
	if !strings.Contains(v, "erro ao carregar evals") || !strings.Contains(v, "500") {
		t.Fatalf("erro deveria aparecer na tela:\n%s", v)
	}
	m = evalsKey(m, "j")
	m = evalsKey(m, "c")
	_ = m.View()
}
