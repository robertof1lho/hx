package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
)

type gastosFake struct {
	srv       *httptest.Server
	posts     atomic.Int32
	forced    atomic.Int32
	falha     atomic.Bool
	lastPerid atomic.Value
	lastSince atomic.Value
	visitas   atomic.Value
}

func newGastosFake(t *testing.T) *gastosFake {
	t.Helper()
	f := &gastosFake{}
	mux := http.NewServeMux()
	file := func(w http.ResponseWriter, name string) {
		data, err := os.ReadFile("testdata/" + name)
		if err != nil {
			t.Fatalf("lendo %s: %v", name, err)
		}
		w.Header().Set("content-type", "application/json")
		w.Write(data)
	}
	mux.HandleFunc("/api/gastos", func(w http.ResponseWriter, r *http.Request) {
		f.lastPerid.Store(r.URL.Query().Get("period"))
		f.lastSince.Store(r.URL.Query().Get("since"))
		file(w, "gastos.json")
	})
	mux.HandleFunc("/api/gastos/visita", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.Header.Get("x-observatorio-acao") != "1" {
			w.WriteHeader(403)
			return
		}
		b, _ := io.ReadAll(r.Body)
		f.visitas.Store(string(b))
		w.Write([]byte(`{"ok":true}`))
	})
	mux.HandleFunc("/api/gastos/resumo", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			if r.Header.Get("x-observatorio-acao") != "1" {
				w.WriteHeader(403)
				return
			}
			f.posts.Add(1)
			if r.URL.Query().Get("force") == "1" {
				f.forced.Add(1)
			}
		}
		if f.falha.Load() {
			file(w, "resumo-falha.json")
			return
		}
		file(w, "resumo.json")
	})
	mux.HandleFunc("/api/gastos/resumos", func(w http.ResponseWriter, r *http.Request) { file(w, "resumos.json") })
	mux.HandleFunc("/api/cc-sessions", func(w http.ResponseWriter, r *http.Request) { file(w, "cc-sessions.json") })
	mux.HandleFunc("/api/aggregates", func(w http.ResponseWriter, r *http.Request) { file(w, "aggregates.json") })
	mux.HandleFunc("/api/alerts", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("[]")) })
	mux.HandleFunc("/api/projects", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`[{"name":"loja","runs":1}]`))
	})
	mux.HandleFunc("/api/projects/loja/runs", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`[{"runId":"20261008T100000-aaa111","task":"t","outcome":"completed","phases":[],"usdEquivalent":1,"tokens":1,"cacheHitRate":0,"elapsedS":1,"startedAt":null,"endedAt":null,"lastEventAt":null,"failureClass":null,"warnings":[],"worktree":"loja","branch":null,"paused":false}]`))
	})
	mux.HandleFunc("/api/projects/loja/runs/20261008T100000-aaa111", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"summary":{"runId":"20261008T100000-aaa111","task":"t","outcome":"completed","phases":[],"usdEquivalent":1,"tokens":1,"cacheHitRate":0,"elapsedS":1,"startedAt":null,"endedAt":null,"lastEventAt":null,"failureClass":null,"warnings":[],"worktree":"loja","branch":null,"paused":false},"timeline":[],
		"ccSession":{"sessionId":"sess-1","sessionName":"refatora o login","model":"claude-opus-4-1","effort":"high","version":"2.1.0","permissionMode":"auto","sessionCostUsd":2.5,
		"atLink":{"at":"2026-10-08T09:30:00Z","costUsd":1,"durationMs":1000},"atEnd":{"at":"2026-10-08T09:40:00Z","costUsd":1.4,"durationMs":61000},"live":false,"deltaUsd":0.4,"deltaDurationMs":60000}}`))
	})
	f.srv = httptest.NewServer(mux)
	t.Cleanup(f.srv.Close)
	return f
}

// drain roda o comando (e lotes) e aplica as mensagens que voltam rápido.
func drain(t *testing.T, m model, cmd tea.Cmd) model {
	t.Helper()
	var walk func(msg tea.Msg)
	walk = func(msg tea.Msg) {
		switch v := msg.(type) {
		case nil:
		case tea.BatchMsg:
			for _, c := range v {
				if c == nil {
					continue
				}
				done := make(chan tea.Msg, 1)
				go func() { done <- c() }()
				select {
				case r := <-done:
					walk(r)
				case <-time.After(500 * time.Millisecond):
				}
			}
		default:
			var c tea.Cmd
			var tm tea.Model
			tm, c = m.Update(v)
			m = tm.(model)
			if c != nil {
				done := make(chan tea.Msg, 1)
				go func() { done <- c() }()
				select {
				case r := <-done:
					if _, isTick := r.(tickMsg); !isTick {
						walk(r)
					}
				case <-time.After(500 * time.Millisecond):
				}
			}
		}
	}
	if cmd != nil {
		walk(cmd())
	}
	return m
}

func gastosModel(t *testing.T, w, h int) (model, *gastosFake) {
	t.Helper()
	f := newGastosFake(t)
	m := newPainelModel(NewClient(f.srv.URL), fixedClock(time.Date(2026, 10, 8, 12, 0, 0, 0, time.UTC)))
	m.width, m.height = w, h
	tm, cmd := m.Update(keyMsg("g"))
	return drain(t, tm.(model), cmd), f
}

func TestGastosRelatorioMostraTotaisModelosCarosEResumo(t *testing.T) {
	m, _ := gastosModel(t, 140, 50)
	if m.screen != screenGastos {
		t.Fatalf("g deveria abrir gastos")
	}
	v := m.View()
	for _, want := range []string{
		"gastos — hoje", "total US$4.95", "▲ US$1.25", "Claude Code", "1 sess.", "effort high",
		"hx ", "4 runs", "✓2 ✗1 ⟳1", "desperdício US$0.50 (20%)",
		"por modelo", "claude-sonnet-5", "CC stat", "CC otel", "claude-haiku-4-5", "OpenTelemetry", "50%", "80%",
		"mais caros", "aaa111", "halted_max_iterations",
		"Resumo do LLM (claude-haiku-4-5-20251001 · só números agregados)", botaoResumo,
		"O gasto subiu US$ 1,25", "1. Revise o run bbb222", "20% do gasto do hx",
	} {
		if !strings.Contains(v, want) {
			t.Errorf("gastos sem %q:\n%s", want, v)
		}
	}
	agAssertWidths(t, "gastos", v, 140)
	if n := len(strings.Split(v, "\n")); n != 50 {
		t.Errorf("a tela de gastos deveria ter altura fixa 50, tem %d", n)
	}
}

func TestGastosPeriodoComSetas(t *testing.T) {
	m, f := gastosModel(t, 120, 50)
	tm, cmd := m.Update(tea.KeyMsg{Type: tea.KeyRight})
	m = drain(t, tm.(model), cmd)
	if m.rel.periodo() != "24h" || f.lastPerid.Load() != "24h" {
		t.Fatalf("→ deveria ir para 24h, foi %q (pedido %v)", m.rel.periodo(), f.lastPerid.Load())
	}
	tm, _ = m.Update(tea.KeyMsg{Type: tea.KeyLeft})
	tm, _ = tm.(model).Update(tea.KeyMsg{Type: tea.KeyLeft})
	if tm.(model).rel.periodo() != "today" {
		t.Fatalf("← para no primeiro período")
	}
}

func TestBotaoResumoCliqueEEstados(t *testing.T) {
	m, f := gastosModel(t, 120, 50)
	lines, hit := m.gastosLayout()
	if !hit.ok || !strings.Contains(lines[hit.row], botaoResumo) {
		t.Fatalf("botão fora da linha calculada: %+v %q", hit, lines[hit.row])
	}
	// clique fora do botão: nada
	tm, cmd := m.Update(tea.MouseMsg{X: hit.x0 - 3, Y: hit.row, Action: tea.MouseActionPress, Button: tea.MouseButtonLeft})
	if cmd != nil || tm.(model).rel.gerando {
		t.Fatalf("clique fora do botão não deveria gerar")
	}
	// clique com o botão direito: nada
	if _, cmd := m.Update(tea.MouseMsg{X: hit.x0, Y: hit.row, Action: tea.MouseActionPress, Button: tea.MouseButtonRight}); cmd != nil {
		t.Fatalf("botão direito não gera")
	}
	// clique esquerdo no botão: gerando, botão desabilitado
	tm, cmd = m.Update(tea.MouseMsg{X: hit.x0 + 2, Y: hit.row, Action: tea.MouseActionPress, Button: tea.MouseButtonLeft})
	m2 := tm.(model)
	if cmd == nil || !m2.rel.gerando {
		t.Fatalf("clique no botão deveria gerar")
	}
	if v := m2.View(); !strings.Contains(v, "gerando…") || strings.Contains(v, botaoResumo) {
		t.Errorf("com o pedido no ar o botão vira 'gerando…':\n%s", v)
	}
	// clique duplo e `r` com o pedido no ar: nada
	if _, c := m2.Update(tea.MouseMsg{X: hit.x0 + 2, Y: hit.row, Action: tea.MouseActionPress, Button: tea.MouseButtonLeft}); c != nil {
		t.Fatalf("clique duplo não deveria pedir de novo")
	}
	if _, c := m2.Update(keyMsg("r")); c != nil {
		t.Fatalf("r com pedido no ar não deveria pedir de novo")
	}
	m2 = apply1(m2, runCmd(cmd))
	if m2.rel.gerando || f.posts.Load() != 1 {
		t.Fatalf("resposta deveria liberar o botão (gerando=%v, posts=%d)", m2.rel.gerando, f.posts.Load())
	}
	if !strings.Contains(m2.View(), botaoResumo) {
		t.Errorf("botão deveria voltar ao normal")
	}
}

func TestBotaoResumoComTelaLargaCentralizada(t *testing.T) {
	m, _ := gastosModel(t, 240, 50)
	_, hit := m.gastosLayout()
	pad := (240 - maxContentWidth) / 2
	if !m.hitBotaoResumo(hit.x0+pad, hit.row) || m.hitBotaoResumo(hit.x0, hit.row) {
		t.Fatalf("o clique precisa contar o recuo da centralização")
	}
}

func TestResumoTeclasRERForca(t *testing.T) {
	m, f := gastosModel(t, 120, 50)
	tm, cmd := m.Update(keyMsg("r"))
	m = drain(t, tm.(model), cmd)
	tm, cmd = m.Update(keyMsg("R"))
	drain(t, tm.(model), cmd)
	if f.posts.Load() != 2 || f.forced.Load() != 1 {
		t.Fatalf("r e R: posts=%d forced=%d", f.posts.Load(), f.forced.Load())
	}
}

func TestResumoFalhaMostraMotivo(t *testing.T) {
	m, f := gastosModel(t, 120, 50)
	f.falha.Store(true)
	tm, cmd := m.Update(keyMsg("r"))
	m = drain(t, tm.(model), cmd)
	v := m.View()
	if !strings.Contains(v, "sem cota") || !strings.Contains(v, "total US$4.95") {
		t.Errorf("falha do resumo deveria mostrar o motivo e manter os números:\n%s", v)
	}
}

func TestEnterAbreRunCaroEEscVoltaAGastos(t *testing.T) {
	m, _ := gastosModel(t, 120, 50)
	tm, cmd := m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	m = drain(t, tm.(model), cmd)
	if m.screen != screenDetail {
		t.Fatalf("Enter num run caro deveria abrir o detalhe, screen=%v nota=%q", m.screen, m.rel.nota)
	}
	v := m.View()
	for _, want := range []string{"Sessão do Claude Code", "refatora o login", "effort high", "custo do CC durante o run US$0.40", "US$1.00 → US$1.40", "sessão US$2.50"} {
		if !strings.Contains(v, want) {
			t.Errorf("detalhe sem %q:\n%s", want, v)
		}
	}
	tm, _ = m.Update(keyMsg("esc"))
	if tm.(model).screen != screenGastos {
		t.Fatalf("Esc do detalhe deveria voltar a Gastos")
	}
}

func TestHistoricoDosResumos(t *testing.T) {
	m, _ := gastosModel(t, 120, 50)
	tm, cmd := m.Update(keyMsg("h"))
	m = drain(t, tm.(model), cmd)
	v := m.View()
	for _, want := range []string{"Memória (resumos 1–7)", "histórico dos resumos — hoje", "US$4.95", "O gasto subiu US$ 1,25 desde o último resumo.", "Gasto estável."} {
		if !strings.Contains(v, want) {
			t.Errorf("histórico sem %q:\n%s", want, v)
		}
	}
	m, _ = press1(m, "j")
	tm, _ = m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	m = tm.(model)
	if m.rel.histOpen == nil || m.rel.histOpen.ID != 2 {
		t.Fatalf("Enter deveria abrir o resumo #2")
	}
	if v := m.View(); !strings.Contains(v, "resumo #2") || !strings.Contains(v, "Sem sugestões") {
		t.Errorf("resumo aberto:\n%s", v)
	}
	m, _ = press1(m, "esc")
	if m.rel.histOpen != nil || !m.rel.historico {
		t.Fatalf("Esc fecha o resumo aberto e fica na lista")
	}
	m, _ = press1(m, "esc")
	if m.rel.historico || m.screen != screenGastos {
		t.Fatalf("Esc sai do histórico")
	}
	// clique não faz nada com o histórico aberto
	m.rel.historico = true
	if _, c := m.Update(tea.MouseMsg{X: 1, Y: 1, Action: tea.MouseActionPress, Button: tea.MouseButtonLeft}); c != nil {
		t.Fatalf("clique no histórico não gera resumo")
	}
}

func TestTelaSessoesDoClaudeCode(t *testing.T) {
	f := newGastosFake(t)
	m := newPainelModel(NewClient(f.srv.URL), fixedClock(time.Date(2026, 10, 8, 12, 0, 0, 0, time.UTC)))
	m.width, m.height = 140, 40
	tm, cmd := m.Update(keyMsg("C"))
	m = drain(t, tm.(model), cmd)
	if m.screen != screenCC {
		t.Fatalf("C deveria abrir as sessões do Claude Code")
	}
	v := m.View()
	for _, want := range []string{"sessões do Claude Code", "refatora o login", "Opus", "high", "US$2.50", "10m0s", "54.0k", "US$0.75", "US$3.25", "total com o hx US$3.25", "runs da sessão", "CC no run   US$0.40", "loja/20261008T093000-abc123", "linhas +40 −3"} {
		if !strings.Contains(v, want) {
			t.Errorf("sessões sem %q:\n%s", want, v)
		}
	}
	agAssertWidths(t, "cc", v, 140)
	m, _ = press1(m, "esc")
	if m.screen != screenPainel {
		t.Fatalf("Esc volta ao painel")
	}
}

func TestGastosBCicliaAReferenciaDoDelta(t *testing.T) {
	m, f := gastosModel(t, 140, 50)
	if got := f.lastSince.Load(); got != "change" {
		t.Fatalf("referência inicial = %v, queria change", got)
	}
	if !strings.Contains(m.View(), "referência: desde a última mudança") {
		t.Fatalf("o cabeçalho deveria mostrar a referência ativa:\n%s", m.View())
	}
	want := []string{"period", "yesterday", "visit", "change"}
	nomes := []string{"desde o início do período", "desde ontem 00:00", "desde a última vez que abri", "desde a última mudança"}
	for i, w := range want {
		tm, cmd := m.Update(keyMsg("b"))
		m = drain(t, tm.(model), cmd)
		if got := f.lastSince.Load(); got != w {
			t.Fatalf("depois de %d b: since = %v, queria %s", i+1, got, w)
		}
		if !strings.Contains(m.View(), "referência: "+nomes[i]) {
			t.Fatalf("cabeçalho sem %q:\n%s", nomes[i], m.View())
		}
	}
}

func TestGastosSalvaOTotalVistoAoSair(t *testing.T) {
	m, f := gastosModel(t, 140, 50)
	if err := m.salvaVisita(); err != nil {
		t.Fatal(err)
	}
	got, _ := f.visitas.Load().(string)
	if !strings.Contains(got, `"today":4.95`) {
		t.Fatalf("a visita deveria levar o total de hoje: %q", got)
	}
}

func TestCCMostraModelosComAFonteESplit(t *testing.T) {
	f := newGastosFake(t)
	m := newPainelModel(NewClient(f.srv.URL), fixedClock(time.Date(2026, 10, 8, 12, 0, 0, 0, time.UTC)))
	m.width, m.height = 140, 50
	tm, cmd := m.Update(keyMsg("C"))
	m = drain(t, tm.(model), cmd)
	v := m.View()
	for _, want := range []string{"claude-opus-4-1", "fonte otel", "cache 90%", "principal US$2.00", "subagentes US$0.20"} {
		if !strings.Contains(v, want) {
			t.Fatalf("tela C sem %q:\n%s", want, v)
		}
	}
}
