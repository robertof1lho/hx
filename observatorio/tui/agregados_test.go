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
)

func agregadosServer(t *testing.T, aggFile, alertsFile string) *httptest.Server {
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
	serve("/api/aggregates", aggFile)
	serve("/api/alerts", alertsFile)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv
}

func emptyAlertsFile(t *testing.T) string {
	t.Helper()
	p := t.TempDir() + "/alerts.json"
	if err := os.WriteFile(p, []byte("[]"), 0o644); err != nil {
		t.Fatal(err)
	}
	return p
}

// runCmd executa o comando e devolve a mensagem (nil-safe).
func runCmd(c tea.Cmd) tea.Msg {
	if c == nil {
		return nil
	}
	return c()
}

func keyMsg(k string) tea.KeyMsg {
	switch k {
	case "esc":
		return tea.KeyMsg{Type: tea.KeyEsc}
	}
	return tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(k)}
}

func press1(m model, k string) (model, tea.Cmd) {
	tm, cmd := m.Update(keyMsg(k))
	return tm.(model), cmd
}

func apply1(m model, msg tea.Msg) model {
	tm, _ := m.Update(msg)
	return tm.(model)
}

func agModel(t *testing.T, alertsFile string, w, h int) model {
	t.Helper()
	srv := agregadosServer(t, "testdata/aggregates.json", alertsFile)
	m := newPainelModel(NewClient(srv.URL), fixedClock(time.Date(2026, 10, 5, 16, 50, 47, 0, time.UTC)))
	m.width, m.height = w, h
	return m
}

func agAssertWidths(t *testing.T, name, view string, w int) {
	t.Helper()
	for i, l := range strings.Split(view, "\n") {
		if lw := lipgloss.Width(l); lw > w {
			t.Errorf("%s: linha %d com largura %d > %d: %q", name, i, lw, w, l)
		}
	}
}

func TestGastosAbreComGEVoltaComEsc(t *testing.T) {
	m := agModel(t, "testdata/alerts.json", 120, 200) // alta: a tela de agregados cresceu (métricas da janela) e rola com j/k
	m, cmd := press1(m, "g")
	if m.screen != screenGastos {
		t.Fatalf("g deveria abrir gastos, screen=%v", m.screen)
	}
	if _, ok := runCmd(cmd).(tea.BatchMsg); !ok {
		t.Fatalf("g deveria buscar relatório e resumo num lote")
	}
	// Os agregados dos últimos 10 dias ficam no dashboard, que `A` abre também de Gastos.
	m, _ = press1(m, "A")
	m = apply1(m, runCmd(fetchAggregatesCmd(m.client)))
	v := m.View()
	for _, want := range []string{"claude-opus-4-1", "por papel", "implementer", "—", "validation_failed", "ECONNRESET", "total US$106.95", "10-05"} {
		if !strings.Contains(v, want) {
			t.Errorf("gastos sem %q:\n%s", want, v)
		}
	}
	m, _ = press1(m, "esc") // fecha o dashboard: volta a Gastos
	if m.screen != screenGastos || m.rel.agregados {
		t.Fatalf("Esc no dashboard aberto de Gastos volta a Gastos, screen=%v agregados=%v", m.screen, m.rel.agregados)
	}
	m, _ = press1(m, "esc")
	if m.screen != screenPainel {
		t.Fatalf("Esc deveria voltar ao painel, screen=%v", m.screen)
	}
}

func TestAlertasAbreComAEVoltaComEsc(t *testing.T) {
	m := agModel(t, "testdata/alerts.json", 120, 40)
	m, cmd := press1(m, "a")
	if m.screen != screenAlertas {
		t.Fatalf("a deveria abrir alertas, screen=%v", m.screen)
	}
	m = apply1(m, runCmd(cmd))
	v := m.View()
	for _, want := range []string{"crítico", "atenção", "vm_inacessivel", "vm-inacessivel", "custo_diario", "cache hit de 18%"} {
		if !strings.Contains(v, want) {
			t.Errorf("alertas sem %q:\n%s", want, v)
		}
	}
	m, _ = press1(m, "esc")
	if m.screen != screenPainel {
		t.Fatalf("Esc deveria voltar ao painel, screen=%v", m.screen)
	}
}

// Revisão sem independência de família e correção sem progresso (runs do finance-plan, 2026-10-12):
// o tipo cru não cabe nas 15 colunas, então a linha mostra um rótulo curto em português.
func TestAlertasRevisaoDegradadaECorrecaoSemProgresso(t *testing.T) {
	m := agModel(t, "testdata/alerts-revisao.json", 140, 40)
	m, cmd := press1(m, "a")
	m = apply1(m, runCmd(cmd))
	v := m.View()
	for _, want := range []string{"revisão degrad.", "sem progresso", "pediu gpt-5.6-terra", "CORRECT sem mudança", "07b085"} {
		if !strings.Contains(v, want) {
			t.Errorf("alertas sem %q:\n%s", want, v)
		}
	}
	for _, cru := range []string{"revisao_degrad", "correcao_sem_pr"} {
		if strings.Contains(v, cru) {
			t.Errorf("linha mostra o tipo cru %q em vez do rótulo:\n%s", cru, v)
		}
	}
	agAssertWidths(t, "alertas-revisao", v, 140)
	// a cópia leva o tipo cru (é o que se procura no código e nos logs)
	if c := alertCopyText(m.painel.alerts[1]); !strings.Contains(c, "tipo: correcao_sem_progresso") {
		t.Errorf("cópia sem o tipo cru:\n%s", c)
	}
}

func TestAlertTipoLabel(t *testing.T) {
	for tipo, want := range map[string]string{
		"revisao_degradada":      "revisão degrad.",
		"correcao_sem_progresso": "sem progresso",
		"run_falhou":             "run_falhou",
	} {
		if got := alertTipoLabel(tipo); got != want {
			t.Errorf("alertTipoLabel(%q) = %q, quer %q", tipo, got, want)
		}
	}
}

func TestAlertasVazioMostraNenhumAlerta(t *testing.T) {
	m := agModel(t, emptyAlertsFile(t), 120, 40)
	m, cmd := press1(m, "a")
	m = apply1(m, runCmd(cmd))
	if !strings.Contains(m.View(), "nenhum alerta") {
		t.Errorf("esperava 'nenhum alerta':\n%s", m.View())
	}
}

func TestSeloDeAlertasNaBordaDoPainel(t *testing.T) {
	m := agModel(t, "testdata/alerts.json", 120, 40)
	m = apply1(m, runCmd(fetchAlertsCmd(m.client)))
	if m.alertCount() != 4 {
		t.Fatalf("contagem de alertas = %d, quer 4", m.alertCount())
	}
	top := strings.Split(m.View(), "\n")[0]
	if !strings.Contains(top, "⚠ 4") {
		t.Errorf("borda superior sem selo '⚠ 4': %q", top)
	}

	m2 := agModel(t, emptyAlertsFile(t), 120, 40)
	m2 = apply1(m2, runCmd(fetchAlertsCmd(m2.client)))
	if strings.Contains(m2.View(), "⚠") {
		t.Errorf("selo deveria sumir com 0 alertas")
	}
}

func TestPainelBuscaAlertasNoRefresh(t *testing.T) {
	m := agModel(t, "testdata/alerts.json", 120, 40)
	m.painel.lastSlowFetch = m.painelNow()
	tm, cmd := m.Update(tickMsg{})
	_ = tm
	if cmd == nil {
		t.Fatal("tick sem comando")
	}
	found := false
	var walk func(msg tea.Msg)
	walk = func(msg tea.Msg) {
		switch v := msg.(type) {
		case alertsMsg:
			found = len(v.alerts) == 4
		case tea.BatchMsg:
			for _, c := range v {
				if c != nil {
					// ticks dormem; só roda os que respondem rápido o bastante
					done := make(chan tea.Msg, 1)
					go func() { done <- c() }()
					select {
					case r := <-done:
						walk(r)
					case <-time.After(300 * time.Millisecond):
					}
				}
			}
		}
	}
	walk(cmd())
	if !found {
		t.Error("o tick do painel deveria buscar /api/alerts")
	}
}

func TestAgregadosLarguras(t *testing.T) {
	for _, w := range []int{90, 200} {
		m := agModel(t, "testdata/alerts.json", w, 60)
		m = apply1(m, runCmd(fetchAlertsCmd(m.client)))
		m = apply1(m, runCmd(fetchAggregatesCmd(m.client)))

		agAssertWidths(t, "painel", m.View(), w)

		g, _ := press1(m, "g")
		agAssertWidths(t, "gastos", g.View(), w)

		a, _ := press1(m, "a")
		agAssertWidths(t, "alertas", a.View(), w)
	}
}

func TestGastosCarregandoEErro(t *testing.T) {
	m := agModel(t, "testdata/alerts.json", 90, 30)
	m, _ = press1(m, "g")
	m, _ = press1(m, "A")
	if !strings.Contains(m.View(), "carregando") {
		t.Errorf("esperava 'carregando'")
	}
	m = apply1(m, aggregatesMsg{err: os.ErrNotExist})
	v := m.View()
	if !strings.Contains(v, "erro") {
		t.Errorf("esperava erro:\n%s", v)
	}
	agAssertWidths(t, "gastos-erro", v, 90)
}

// Emenda ADR-0024 do hx (run finance-plan 0cf6b3): o alerta de halted_needs_authority mostra os
// caminhos bloqueados na linha, cortados na largura; a cópia leva o motivo inteiro.
func TestAlertasNeedsAuthorityMostraCaminhos(t *testing.T) {
	m := agModel(t, "testdata/alerts-autoridade.json", 160, 40)
	m, cmd := press1(m, "a")
	m = apply1(m, runCmd(cmd))
	v := m.View()
	for _, want := range []string{"⊘ bloqueado sem autoridade: docs/adr/ADR-0009", "…"} {
		if !strings.Contains(v, want) {
			t.Errorf("alertas sem %q:\n%s", want, v)
		}
	}
	if strings.Contains(v, "halted_needs_authority (config)") {
		t.Errorf("a linha deveria trocar o desfecho cru pelo símbolo:\n%s", v)
	}
	agAssertWidths(t, "alertas-autoridade", v, 160)
	if c := alertCopyText(m.painel.alerts[0]); !strings.Contains(c, ".hx/config.toml") || !strings.Contains(c, "halted_needs_authority (config)") {
		t.Errorf("cópia sem o motivo inteiro:\n%s", c)
	}
}

func TestAlertMotivoLinhaSoMexeEmNeedsAuthority(t *testing.T) {
	a := Alert{Tipo: "run_falhou", Motivo: "halted_budget (budget)"}
	if got := alertMotivoLinha(a); got != a.Motivo {
		t.Errorf("outro desfecho mudou: %q", got)
	}
	b := Alert{Tipo: "run_falhou", Motivo: "halted_needs_authority: bloqueado sem autoridade: x"}
	if got := alertMotivoLinha(b); got != "⊘ bloqueado sem autoridade: x" {
		t.Errorf("sem classe: %q", got)
	}
}
