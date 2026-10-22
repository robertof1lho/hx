package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
	"github.com/muesli/termenv"
)

func fptr(v float64) *float64 { return &v }

// dashAgg: agregados sintéticos com agentes, skills com falha e dois projetos.
func dashAgg() Aggregates {
	return Aggregates{
		JanelaDias: 10,
		PorProjeto: []ProjetoAgg{
			{Projeto: "observatorio", Runs: 12, Usd: 30.5, RunsEncerrados: 10, RunsFalhos: 3, TaxaFalha: fptr(0.3)},
			{Projeto: "hx", Runs: 4, Usd: 2.25, RunsEncerrados: 0, RunsFalhos: 0, TaxaFalha: nil},
		},
		Agentes: []AgenteAgg{
			{Agente: "implementer", Inicios: 14, Delegacoes: 9, DelegacoesFalhas: 2, Chamadas: 321, Usd: 18.4,
				Ferramentas: 870, FerramentasFalhas: 41, Runs: 8, RunsEncerrados: 8, RunsFalhos: 1, TaxaFalha: fptr(0.125)},
			{Agente: "reviewer", Inicios: 5, Chamadas: 40, Usd: 3.1, Ferramentas: 60, Runs: 3, TaxaFalha: nil},
			{Agente: "planner", Inicios: 2, Chamadas: 7, Usd: 0.4, Ferramentas: 5, Runs: 2, RunsEncerrados: 2, TaxaFalha: fptr(0)},
		},
		Skills: []SkillAgg{
			{Skill: "implementacao", Explicitas: 6, Eager: 11, Runs: 7, RunsEncerrados: 6, RunsFalhos: 3, TaxaFalha: fptr(0.5)},
			{Skill: "tdd", Explicitas: 0, Eager: 4, Runs: 2, TaxaFalha: nil},
		},
		Ferramentas: []FerramentaAgg{{Ferramenta: "read_file", Chamadas: 500, Erros: 3, TaxaErro: 0.006, Parcela: 0.5}},
	}
}

// dashModel: tela de agregados aberta com dados sintéticos já carregados.
func dashModel(t *testing.T, w, h int, a Aggregates) model {
	t.Helper()
	m := newPainelModel(NewClient("http://127.0.0.1:1"), fixedClock(time.Date(2026, 10, 19, 12, 0, 0, 0, time.UTC)))
	m.width, m.height = w, h
	m.screen = screenGastos
	m.rel.agregados = true
	m.gastos.agg, m.gastos.loaded = &a, true
	return m
}

func dashLine(v, sub string) string {
	for _, l := range strings.Split(v, "\n") {
		if strings.Contains(l, sub) {
			return l
		}
	}
	return ""
}

func TestDashboardAgentes(t *testing.T) {
	v := dashModel(t, 120, 300, dashAgg()).View()
	if !strings.Contains(v, "agentes") {
		t.Fatalf("sem a caixa de agentes:\n%s", v)
	}
	l := dashLine(v, "implementer")
	for _, want := range []string{"14", "9 ✗2", "321", "US$18.40", "870 ✗41", "▲ 12.5%"} {
		if !strings.Contains(l, want) {
			t.Errorf("linha do implementer sem %q: %q", want, l)
		}
	}
	if l := dashLine(v, "reviewer"); !strings.Contains(l, "—") {
		t.Errorf("taxa nil deveria ser —: %q", l)
	}
	if l := dashLine(v, "planner"); !strings.Contains(l, "✓ 0.0%") {
		t.Errorf("taxa 0 deveria vir com ✓: %q", l)
	}
}

func TestDashboardSkillsComFalha(t *testing.T) {
	v := dashModel(t, 120, 300, dashAgg()).View()
	if !strings.Contains(v, "% falha") {
		t.Errorf("skills sem a coluna de falha:\n%s", v)
	}
	l := dashLine(v, "implementacao")
	for _, want := range []string{"6", "11", "7", "✗ 50.0%"} {
		if !strings.Contains(l, want) {
			t.Errorf("linha da skill sem %q: %q", want, l)
		}
	}
	if l := dashLine(v, " tdd"); !strings.Contains(l, "—") {
		t.Errorf("skill sem run encerrado deveria mostrar —: %q", l)
	}
}

func TestDashboardPorProjetoSoNoGeral(t *testing.T) {
	m := dashModel(t, 120, 300, dashAgg())
	v := m.View()
	if !strings.Contains(v, "por projeto") || !strings.Contains(v, "· geral") {
		t.Fatalf("o geral mostra a caixa por projeto e o escopo no título:\n%s", v)
	}
	l := dashLine(v, "observatorio")
	for _, want := range []string{"12", "US$30.50", "10 ✗3", "✗ 30.0%"} {
		if !strings.Contains(l, want) {
			t.Errorf("linha do projeto sem %q: %q", want, l)
		}
	}
	if l := dashLine(v, "│ hx "); !strings.Contains(l, "—") {
		t.Errorf("projeto sem run encerrado deveria mostrar —: %q", l)
	}
	m.gastos.projeto = "hx"
	v = m.View()
	if strings.Contains(v, "por projeto") {
		t.Errorf("no escopo de um projeto a caixa por projeto some:\n%s", v)
	}
	if !strings.Contains(v, "· projeto hx") {
		t.Errorf("título sem o escopo do projeto:\n%s", v)
	}
}

// dashServer devolve agregados sintéticos e anota a query de cada pedido.
func dashServer(t *testing.T) (*httptest.Server, func() []string) {
	t.Helper()
	var mu sync.Mutex
	var queries []string
	mux := http.NewServeMux()
	mux.HandleFunc("/api/aggregates", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		queries = append(queries, r.URL.RawQuery)
		mu.Unlock()
		a := dashAgg()
		if p := r.URL.Query().Get("projeto"); p != "" {
			a.PorProjeto = []ProjetoAgg{{Projeto: p, Runs: 1}}
		}
		w.Header().Set("content-type", "application/json")
		json.NewEncoder(w).Encode(a)
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv, func() []string {
		mu.Lock()
		defer mu.Unlock()
		return append([]string(nil), queries...)
	}
}

func TestDashboardPCiclaOsProjetos(t *testing.T) {
	srv, queries := dashServer(t)
	m := newPainelModel(NewClient(srv.URL), fixedClock(time.Date(2026, 10, 19, 12, 0, 0, 0, time.UTC)))
	m.width, m.height = 120, 60
	m.screen = screenGastos
	m.rel.agregados = true
	m = apply1(m, runCmd(m.fetchAggregates()))
	if got := m.gastos.projetos; len(got) != 2 || got[0] != "observatorio" || got[1] != "hx" {
		t.Fatalf("projetos do ciclo = %v", got)
	}
	want := []string{"observatorio", "hx", ""}
	for _, p := range want {
		var cmd tea.Cmd
		m, cmd = press1(m, "p")
		if m.gastos.projeto != p {
			t.Fatalf("p: escopo %q, quer %q", m.gastos.projeto, p)
		}
		m = apply1(m, runCmd(cmd))
		if !m.gastos.loaded {
			t.Fatalf("escopo %q: resposta não aplicada", p)
		}
	}
	qs := queries()
	wantQ := []string{"dias=10", "dias=10&projeto=observatorio", "dias=10&projeto=hx", "dias=10"}
	if strings.Join(qs, "|") != strings.Join(wantQ, "|") {
		t.Errorf("queries = %v, quer %v", qs, wantQ)
	}
	// o ciclo continua com a lista do geral, não com o porProjeto de um projeto só
	if len(m.gastos.projetos) != 2 {
		t.Errorf("projetos depois do ciclo = %v", m.gastos.projetos)
	}
}

func TestDashboardDescartaRespostaDeOutroEscopo(t *testing.T) {
	m := dashModel(t, 120, 60, dashAgg())
	m.gastos.projeto = "hx"
	m.gastos.loaded, m.gastos.agg = false, nil
	m = apply1(m, aggregatesMsg{agg: dashAgg(), projeto: ""})
	if m.gastos.loaded {
		t.Errorf("resposta do geral não deveria valer para o escopo hx")
	}
}

func TestDashboardAAbreDoPainel(t *testing.T) {
	srv, queries := dashServer(t)
	m := newPainelModel(NewClient(srv.URL), fixedClock(time.Date(2026, 10, 19, 12, 0, 0, 0, time.UTC)))
	m.width, m.height = 120, 60
	m, cmd := press1(m, "A")
	if m.screen != screenGastos || !m.rel.agregados {
		t.Fatalf("A deveria abrir os agregados: screen=%v agregados=%v", m.screen, m.rel.agregados)
	}
	if cmd == nil {
		t.Fatal("A deveria buscar os dados")
	}
	m = apply1(m, runCmd(m.fetchAggregates()))
	if !strings.Contains(m.View(), "agentes") {
		t.Errorf("A sem a caixa de agentes:\n%s", m.View())
	}
	if len(queries()) == 0 {
		t.Errorf("nenhum pedido a /api/aggregates")
	}
	m, _ = press1(m, "esc")
	if m.screen != screenPainel {
		t.Errorf("Esc depois de A volta ao painel, screen=%v", m.screen)
	}
}

func TestDashboardLarguras(t *testing.T) {
	long := dashAgg()
	long.Agentes = append(long.Agentes, AgenteAgg{Agente: strings.Repeat("agente-com-nome-longo-", 6), Delegacoes: 12345,
		DelegacoesFalhas: 999, Ferramentas: 123456, FerramentasFalhas: 9999, Usd: 12345.67, TaxaFalha: fptr(1)})
	long.PorProjeto = append(long.PorProjeto, ProjetoAgg{Projeto: strings.Repeat("projeto-", 20), RunsEncerrados: 100, RunsFalhos: 100, TaxaFalha: fptr(1)})
	for _, w := range []int{80, 120, 200} {
		agAssertWidths(t, "dashboard", dashModel(t, w, 400, long).View(), w)
		m := dashModel(t, w, 400, long)
		m.gastos.projeto = "hx"
		agAssertWidths(t, "dashboard-projeto", m.View(), w)
	}
}

// Sem cor (NO_COLOR), falha e sucesso continuam distintos pelo símbolo.
func TestDashboardSemCorTemSimbolo(t *testing.T) {
	prev := lipgloss.ColorProfile()
	lipgloss.SetColorProfile(termenv.Ascii)
	t.Cleanup(func() { lipgloss.SetColorProfile(prev) })
	v := dashModel(t, 120, 300, dashAgg()).View()
	for _, want := range []string{"✗ 50.0%", "▲ 12.5%", "✓ 0.0%", "9 ✗2", "10 ✗3"} {
		if !strings.Contains(v, want) {
			t.Errorf("sem cor, falta %q", want)
		}
	}
}

// Gastos não tem mais o `t`: o rodapé aponta o dashboard (`A`), que abre de Gastos e volta a ele.
func TestGastosSemTEComADashboard(t *testing.T) {
	prev := lipgloss.ColorProfile()
	lipgloss.SetColorProfile(termenv.Ascii)
	t.Cleanup(func() { lipgloss.SetColorProfile(prev) })
	srv, queries := dashServer(t)
	m := newPainelModel(NewClient(srv.URL), fixedClock(time.Date(2026, 10, 19, 12, 0, 0, 0, time.UTC)))
	m.width, m.height = 120, 60
	m, _ = press1(m, "g")
	v := m.View()
	if !strings.Contains(v, "A dashboard") || strings.Contains(v, "t últimos") {
		t.Errorf("rodapé de Gastos deveria apontar A dashboard, sem t:\n%s", v)
	}
	if len(queries()) != 0 {
		t.Errorf("Gastos sozinho não busca agregados: %v", queries())
	}
	m, cmd := press1(m, "t")
	if m.rel.agregados || cmd != nil {
		t.Fatalf("t não faz mais nada em Gastos")
	}
	m, cmd = press1(m, "A")
	if m.screen != screenGastos || !m.rel.agregados || m.gastos.direto || cmd == nil {
		t.Fatalf("A em Gastos abre o dashboard: screen=%v agregados=%v direto=%v", m.screen, m.rel.agregados, m.gastos.direto)
	}
	m = apply1(m, runCmd(cmd))
	if !strings.Contains(m.View(), "agentes") {
		t.Errorf("dashboard sem agentes:\n%s", m.View())
	}
	if strings.Contains(m.View(), " t ") {
		t.Errorf("rodapé do dashboard ainda cita t:\n%s", m.View())
	}
	m, _ = press1(m, "esc")
	if m.screen != screenGastos || m.rel.agregados {
		t.Fatalf("Esc no dashboard aberto de Gastos volta a Gastos: screen=%v agregados=%v", m.screen, m.rel.agregados)
	}
	m, _ = press1(m, "esc")
	if m.screen != screenPainel {
		t.Fatalf("Esc em Gastos volta ao painel: screen=%v", m.screen)
	}
	// do painel: A abre e Esc volta direto ao painel
	m, _ = press1(m, "A")
	if !m.rel.agregados || !m.gastos.direto {
		t.Fatalf("A no painel abre o dashboard direto")
	}
	m, _ = press1(m, "esc")
	if m.screen != screenPainel || m.rel.agregados {
		t.Fatalf("Esc no dashboard aberto do painel volta ao painel: screen=%v", m.screen)
	}
}

func TestGastosRodapeLarguras(t *testing.T) {
	srv, _ := dashServer(t)
	for _, w := range []int{80, 120, 200} {
		m := newPainelModel(NewClient(srv.URL), fixedClock(time.Date(2026, 10, 19, 12, 0, 0, 0, time.UTC)))
		m.width, m.height = w, 40
		m, _ = press1(m, "g")
		agAssertWidths(t, "gastos", m.View(), w)
		m, cmd := press1(m, "A")
		m = apply1(m, runCmd(cmd))
		agAssertWidths(t, "dashboard-de-gastos", m.View(), w)
	}
}
