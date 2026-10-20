package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
)

func painelServer(t *testing.T) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	serve := func(route, file string) {
		mux.HandleFunc(route, func(w http.ResponseWriter, r *http.Request) {
			data, err := os.ReadFile(file)
			if err != nil {
				t.Fatalf("lendo %s: %v", file, err)
			}
			w.Header().Set("content-type", "application/json; charset=utf-8")
			w.Write(data)
		})
	}
	serve("/api/vms", "testdata/painel-vms.json")
	for _, n := range []string{"planner", "vm-degradada", "vm-inacessivel", "vm-auth"} {
		serve("/api/vms/"+n, "testdata/painel-vm-"+n+".json")
		serve("/api/vms/"+n+"/series", "testdata/painel-vm-"+n+"-series.json")
	}
	serve("/api/proxies", "testdata/painel-proxies.json")
	for _, n := range []string{"local", "planner"} {
		serve("/api/proxies/"+n, "testdata/painel-proxy-"+n+".json")
		serve("/api/proxies/"+n+"/series", "testdata/painel-proxy-"+n+"-series.json")
	}
	serve("/api/sessions", "testdata/painel-sessions.json")
	serve("/api/sessions/series", "testdata/painel-sessions-series.json")
	serve("/api/local", "testdata/painel-local.json")
	return httptest.NewServer(mux)
}

// painelModel devolve um model do painel já com todos os dados das fixtures aplicados.
func painelModel(t *testing.T, w, h int) model {
	t.Helper()
	srv := painelServer(t)
	t.Cleanup(srv.Close)
	now := time.Date(2026, 10, 5, 16, 50, 47, 0, time.UTC)
	m := newPainelModel(NewClient(srv.URL), fixedClock(now))
	m.width, m.height = w, h
	// Os testes de navegação contam Tab a partir da ¹; o foco inicial real (⁴) tem teste próprio.
	m.painel.focus = boxVms

	apply := func(msg tea.Msg) {
		tm, _ := m.Update(msg)
		m = tm.(model)
	}
	c := m.client
	vms, err := c.Vms()
	if err != nil {
		t.Fatal(err)
	}
	apply(vmsMsg{vms: vms})
	for _, v := range vms {
		d, err := c.Vm(v.Name)
		if err != nil {
			t.Fatal(err)
		}
		s, _ := c.VmSeries(v.Name)
		apply(vmDetailMsg{name: v.Name, detail: d, series: s})
	}
	ps, err := c.Proxies()
	if err != nil {
		t.Fatal(err)
	}
	apply(proxiesMsg{proxies: ps})
	for _, p := range ps {
		d, err := c.Proxy(p.Name)
		if err != nil {
			t.Fatal(err)
		}
		s, _ := c.ProxySeries(p.Name)
		apply(proxyDetailMsg{name: p.Name, detail: d, series: s})
	}
	sr, err := c.Sessions()
	if err != nil {
		t.Fatal(err)
	}
	ss, _ := c.SessionsSeries()
	apply(sessionsMsg{resp: sr, series: ss})
	ls, err := c.Local()
	if err != nil {
		t.Fatal(err)
	}
	apply(localMsg{snap: ls})
	return m
}

func press(m model, keys ...string) model {
	for _, k := range keys {
		var msg tea.KeyMsg
		switch k {
		case "tab":
			msg = tea.KeyMsg{Type: tea.KeyTab}
		case "left":
			msg = tea.KeyMsg{Type: tea.KeyLeft}
		case "right":
			msg = tea.KeyMsg{Type: tea.KeyRight}
		case "enter":
			msg = tea.KeyMsg{Type: tea.KeyEnter}
		case "esc":
			msg = tea.KeyMsg{Type: tea.KeyEsc}
		default:
			msg = tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(k)}
		}
		tm, _ := m.Update(msg)
		m = tm.(model)
	}
	return m
}

func assertFits(t *testing.T, view string, w, h int) {
	t.Helper()
	lines := strings.Split(view, "\n")
	if len(lines) > h {
		t.Fatalf("view tem %d linhas > %d", len(lines), h)
	}
	for i, l := range lines {
		if lipgloss.Width(l) > w {
			t.Fatalf("linha %d tem largura %d > %d: %q", i, lipgloss.Width(l), w, l)
		}
	}
}

// C1
func TestPainelQuatroCaixasNumeradasEFoco(t *testing.T) {
	m := painelModel(t, 120, 40)
	v := m.View()
	for _, s := range []string{"╭¹vms", "╭²proxy", "╭³", "╭⁴"} {
		if !strings.Contains(v, s) {
			t.Fatalf("faltou %q:\n%s", s, v)
		}
	}
	if newPainelState().focus != boxSessoes {
		t.Fatalf("foco inicial deveria ser ⁴sessões (onde ↑↓ selecionam)")
	}
	m2 := press(m, "tab")
	if m2.painel.focus != boxProxy {
		t.Fatalf("Tab deveria focar ², foco=%d", m2.painel.focus)
	}
	// (a cor da borda focada não aparece no texto sem terminal colorido; o foco é o estado)
	m3 := press(m, "2")
	if strings.Contains(m3.View(), "╭²") {
		t.Fatalf("tecla 2 deveria esconder a caixa ²")
	}
	m3 = press(m3, "tab")
	if m3.painel.focus != boxServicos {
		t.Fatalf("Tab deveria pular a caixa escondida, foco=%d", m3.painel.focus)
	}
	if !strings.Contains(press(m3, "2").View(), "╭²proxy") {
		t.Fatalf("tecla 2 de novo deveria mostrar ²")
	}
}

// C3
func TestPainelVmsQuatroEstados(t *testing.T) {
	m := painelModel(t, 140, 50)
	v := m.View()
	for _, s := range []string{"●", "▲", "✗", "⊘", "■", "load ", "KiB/s", "planner", "vm-degradada", "vm-inacessivel", "vm-auth",
		"saúde HTTP 500", "Connection refused", "permission denied", "cpu", "mem", "swp", "dsk"} {
		if !strings.Contains(v, s) {
			t.Fatalf("faltou %q:\n%s", s, v)
		}
	}
	if !strings.ContainsAny(v, "▂▃▄▅▆▇█") {
		t.Fatalf("faltou sparkline de blocos:\n%s", v)
	}
}

// C4
func TestPainelProxyLocalEPlanner(t *testing.T) {
	m := painelModel(t, 140, 50)
	v := m.View()
	for _, s := range []string{"local", "degradado", "req/min", "p95", "erro", "Claude", "Codex",
		"cooldown", "✓", "claude-opus-5-5", "tok/s p50", "falhas upstream: 2"} {
		if !strings.Contains(v, s) {
			t.Fatalf("faltou %q:\n%s", s, v)
		}
	}
	if strings.Contains(v, "sem chave") {
		t.Fatalf("local não deveria mostrar sem chave")
	}
	m = press(m, "right")
	if m.painel.proxyIdx != 1 {
		t.Fatalf("→ deveria trocar de proxy")
	}
	v = m.View()
	if !strings.Contains(v, "sem chave") || !strings.Contains(v, "planner") || strings.Contains(v, "claude-opus-5-5") {
		t.Fatalf("planner deveria mostrar sem chave e nenhum modelo:\n%s", v)
	}
	if !strings.Contains(v, "falhas upstream: 0") {
		t.Fatalf("faltou falhas upstream: 0:\n%s", v)
	}
	m = press(m, "left")
	if m.painel.proxyIdx != 0 {
		t.Fatalf("← deveria voltar")
	}
}

// Trocar de proxy (← →) não muda a altura da linha de cima: ela cabe o maior proxy, não o atual.
func TestPainelProxyTrocaMantemAltura(t *testing.T) {
	m := painelModel(t, 140, 80)
	if m.painel.proxyIdx != 0 || len(m.painel.proxies) < 2 {
		t.Fatalf("fixture deveria ter 2 proxies")
	}
	m.painel.visible[boxVms] = false // só o proxy decide a altura
	a := m.topRowHeight(80, 70, 70)
	m = press(m, "right")
	b := m.topRowHeight(80, 70, 70)
	if a != b {
		t.Fatalf("altura da linha de cima mudou ao trocar de proxy: %d → %d", a, b)
	}
}

// C7
func TestPainelIntervaloPausaRelogio(t *testing.T) {
	m := painelModel(t, 140, 50)
	v := m.View()
	if !strings.Contains(v, "16:50:47") {
		t.Fatalf("relógio injetado ausente:\n%s", v)
	}
	if !strings.Contains(v, "2000ms") {
		t.Fatalf("intervalo padrão ausente:\n%s", v)
	}
	m = press(m, "+")
	if !strings.Contains(m.View(), "5000ms") {
		t.Fatalf("+ deveria dar 5000ms")
	}
	m = press(m, "-", "-")
	if !strings.Contains(m.View(), "1000ms") {
		t.Fatalf("- - deveria dar 1000ms")
	}
	if strings.Contains(m.View(), "pausa") {
		t.Fatalf("não deveria estar pausado")
	}
	m = press(m, "p")
	if !m.paused || !strings.Contains(m.View(), "pausa") {
		t.Fatalf("p deveria pausar e mostrar `pausa`")
	}
	if _, cmd := m.Update(tickMsg{}); cmd == nil {
		t.Fatalf("pausado, o tick ainda se reagenda")
	}
	// Com a 1ª caixa escondida, o relógio migra para a próxima visível.
	m = press(m, "1")
	if !strings.Contains(m.View(), "16:50:47") {
		t.Fatalf("relógio deveria seguir a 1ª caixa visível")
	}
}

func TestPainelAjudaEQuit(t *testing.T) {
	m := painelModel(t, 120, 40)
	m = press(m, "?")
	if !m.showHelp || !strings.Contains(m.View(), "ajuda") || !strings.Contains(m.View(), "Tab") {
		t.Fatalf("? deveria mostrar a ajuda")
	}
	assertFits(t, m.View(), 120, 40)
	m = press(m, "?")
	if m.showHelp {
		t.Fatalf("? de novo fecha")
	}
	_, cmd := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("q")})
	if cmd == nil {
		t.Fatalf("q deveria sair")
	}
}

// C8
func TestPainelLayoutLargurasELimites(t *testing.T) {
	// 200×50: ocupa a tela, nada passa de 200 colunas nem de 50 linhas.
	m := painelModel(t, 200, 50)
	v := m.View()
	assertFits(t, v, 200, 50)
	if n := len(strings.Split(v, "\n")); n != 50 {
		t.Fatalf("200×50 deveria ocupar 50 linhas, ocupou %d", n)
	}
	// Largura 200: colunas lado a lado (¹ e ² na mesma linha).
	for _, l := range strings.Split(v, "\n") {
		if strings.Contains(l, "╭¹vms") {
			if !strings.Contains(l, "╭²proxy") {
				t.Fatalf("largura 200 deveria pôr ¹ e ² lado a lado: %q", l)
			}
			break
		}
	}
	// Muito larga: centraliza em 200 colunas úteis.
	assertFits(t, painelModel(t, 260, 50).View(), 260, 50)

	// 90: empilha 1→4, cada uma em sua linha.
	m = painelModel(t, 90, 60)
	v = m.View()
	assertFits(t, v, 90, 60)
	pos := []int{}
	for _, s := range []string{"╭¹vms", "╭²proxy", "╭³", "╭⁴"} {
		idx := -1
		for i, l := range strings.Split(v, "\n") {
			if strings.HasPrefix(l, "\x1b") || true {
				if strings.Contains(l, s) {
					idx = i
					break
				}
			}
		}
		if idx < 0 {
			t.Fatalf("faltou %q em 90 colunas:\n%s", s, v)
		}
		pos = append(pos, idx)
	}
	for i := 1; i < 4; i++ {
		if pos[i] <= pos[i-1] {
			t.Fatalf("largura 90 deveria empilhar 1→4: %v", pos)
		}
	}
	// Tamanhos pequenos e caixas escondidas nunca estouram.
	for _, sz := range [][2]int{{100, 24}, {80, 20}, {60, 15}, {120, 30}} {
		for _, keys := range [][]string{nil, {"1"}, {"2", "4"}, {"1", "2", "3"}} {
			mm := press(painelModel(t, sz[0], sz[1]), keys...)
			assertFits(t, mm.View(), sz[0], sz[1])
		}
	}
	assertFits(t, press(painelModel(t, 120, 40), "1", "2", "3", "4").View(), 120, 40)
}

func TestBorderRowNuncaPassaDaLargura(t *testing.T) {
	bs := lipgloss.NewStyle()
	for w := 4; w < 60; w++ {
		r := borderRow("╭", "╮", w, borderLabels{left: "¹vms", mid: "16:50:47", right: "2000ms"}, bs)
		if lipgloss.Width(r) != w {
			t.Fatalf("w=%d largura=%d: %q", w, lipgloss.Width(r), r)
		}
	}
	if r := borderRow("╭", "╮", 30, borderLabels{left: "¹vms"}, bs); !strings.HasPrefix(r, "╭¹vms──") {
		t.Fatalf("título embutido: %q", r)
	}
}

func TestPainelEnterNaCaixaSessoesAbreRunsEEscVolta(t *testing.T) {
	m := painelModel(t, 120, 40)

	// (a) r abre a tela de runs; Esc volta ao painel.
	m1 := press(m, "r")
	if m1.screen != screenMain {
		t.Fatalf("r deveria abrir a tela de runs, tela=%d", m1.screen)
	}
	m1 = press(m1, "esc")
	if m1.screen != screenPainel {
		t.Fatalf("Esc deveria voltar ao painel, tela=%d", m1.screen)
	}

	// (b) Enter em sessão hx (3ª) abre o detalhe do run; Esc volta ao painel.
	// Projetos e runs vêm das fixtures de runs; a sessão hx do painel (fixture própria) é
	// apontada para um run real delas.
	m = painelModel(t, 120, 40)
	var projs []Project
	var runs []RunSummary
	for file, dst := range map[string]any{"testdata/projects.json": &projs, "testdata/runs-observatorio.json": &runs} {
		data, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(data, dst); err != nil {
			t.Fatalf("%s: %v", file, err)
		}
	}
	if len(projs) == 0 || len(runs) == 0 {
		t.Fatalf("fixtures vazias: %d projetos, %d runs", len(projs), len(runs))
	}
	m.projectsLoaded = true
	m.projects = projs
	m.runsByProject[projs[0].Name] = runs
	r := *m.painel.sessions
	r.Sessoes = append([]Sessao(nil), r.Sessoes...)
	proj := projs[0].Name
	r.Sessoes[2].Projeto, r.Sessoes[2].ID = &proj, runs[0].RunID
	m.painel.sessions = &r
	m = press(m, "tab", "tab", "tab")
	// (c) Enter em sessão cc (cursor na 1ª) não muda de tela.
	if mc := press(m, "enter"); mc.screen != screenPainel {
		t.Fatalf("Enter em sessão cc não deveria mudar de tela, tela=%d", mc.screen)
	}
	m = press(m, "down", "down", "enter")
	if m.screen != screenDetail {
		t.Fatalf("Enter em sessão hx deveria abrir o detalhe do run, tela=%d", m.screen)
	}
	m = press(m, "esc")
	if m.screen != screenPainel {
		t.Fatalf("Esc deveria voltar ao painel, tela=%d", m.screen)
	}
}

func TestPainelServicosESessoesMinimos(t *testing.T) {
	m := painelModel(t, 160, 50)
	v := m.View()
	if !strings.Contains(v, "3 ativas") {
		t.Fatalf("borda de ⁴ deveria mostrar o total de sessões:\n%s", v)
	}
	// a coluna `sessão` é truncada em 160 colunas; o título completo vem de sessView largo.
	rows, _, _ := m.sessView(170)
	v += "\n" + strings.Join(rows, "\n")
	for _, s := range []string{"llm19", "painel btop", "cont"} {
		if !strings.Contains(v, s) {
			t.Fatalf("faltou %q:\n%s", s, v)
		}
	}
}
