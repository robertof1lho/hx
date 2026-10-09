package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
)

// Ações sobre um run (tui/run_actions.go): `p` pausa/continua e `d` apaga com confirmação y/N,
// na lista de runs e no detalhe. O servidor de teste imita a API e registra cada ação pedida.

const actionRuns = `[
 {"runId":"r-vivo","task":"rodando","outcome":"running","phases":[],"usdEquivalent":0,"tokens":0,"cacheHitRate":0,"elapsedS":1,"startedAt":"2026-10-08T12:00:00Z","endedAt":null,"lastEventAt":"2026-10-08T12:00:00Z","failureClass":null,"warnings":[],"paused":false},
 {"runId":"r-pausa","task":"congelado","outcome":"running","phases":[],"usdEquivalent":0,"tokens":0,"cacheHitRate":0,"elapsedS":1,"startedAt":"2026-10-08T11:00:00Z","endedAt":null,"lastEventAt":"2026-10-07T11:00:00Z","failureClass":null,"warnings":[],"paused":true},
 {"runId":"r-fim","task":"terminado","outcome":"completed","phases":[],"usdEquivalent":0,"tokens":0,"cacheHitRate":0,"elapsedS":1,"startedAt":"2026-10-08T10:00:00Z","endedAt":"2026-10-08T10:01:00Z","lastEventAt":"2026-10-08T10:01:00Z","failureClass":null,"warnings":[],"paused":false}
]`

type actionServer struct {
	*httptest.Server
	mu    sync.Mutex
	calls []string
}

func (s *actionServer) got() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.calls...)
}

func newActionServer(t *testing.T, refuse bool) *actionServer {
	t.Helper()
	s := &actionServer{}
	mux := http.NewServeMux()
	mux.HandleFunc("/api/projects", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`[{"name":"x","runs":3}]`))
	})
	mux.HandleFunc("/api/projects/x/runs", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(actionRuns))
	})
	mux.HandleFunc("/api/projects/x/runs/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			w.Write([]byte(`{"summary":{"runId":"r","task":"t","outcome":"running","phases":[],"warnings":[]},"timeline":[]}`))
			return
		}
		if r.Header.Get("x-observatorio-acao") != "1" {
			w.WriteHeader(http.StatusForbidden)
			w.Write([]byte(`{"error":"ação sem o cabeçalho"}`))
			return
		}
		s.mu.Lock()
		s.calls = append(s.calls, r.Method+" "+r.URL.RequestURI())
		s.mu.Unlock()
		if refuse {
			w.WriteHeader(http.StatusConflict)
			w.Write([]byte(`{"ok":false,"message":"run r-vivo está rodando: interrompa antes (hx_interrupt) ou use --force"}`))
			return
		}
		w.Write([]byte(`{"ok":true,"message":"feito"}`))
	})
	s.Server = httptest.NewServer(mux)
	t.Cleanup(s.Close)
	return s
}

func actionModel(t *testing.T, s *actionServer) model {
	t.Helper()
	c := NewClient(s.URL)
	m := newModel(c, fixedClock(time.Date(2026, 10, 8, 12, 0, 30, 0, time.UTC)))
	m.width, m.height = 140, 30
	ps, err := c.Projects()
	if err != nil {
		t.Fatal(err)
	}
	tm, _ := m.onProjects(projectsMsg{projects: ps})
	m = tm.(model)
	rs, err := c.Runs("x")
	if err != nil {
		t.Fatal(err)
	}
	tm, _ = m.onRuns(runsMsg{project: "x", runs: rs})
	m = tm.(model)
	m.focus = focusRuns
	return m
}

func selectRun(t *testing.T, m model, id string) model {
	t.Helper()
	for i, r := range m.visibleRuns() {
		if r.RunID == id {
			m.runIdx = i
			return m
		}
	}
	t.Fatalf("run %s não está na lista", id)
	return m
}

// applyAction executa o comando da ação e entrega a mensagem ao modelo (a recarga da lista que vem
// depois não é executada aqui).
func applyAction(t *testing.T, m model, cmd tea.Cmd) model {
	t.Helper()
	if cmd == nil {
		t.Fatalf("esperava um comando de ação")
	}
	msg := cmd()
	if _, ok := msg.(runActionMsg); !ok {
		t.Fatalf("esperava runActionMsg, veio %T", msg)
	}
	tm, _ := m.Update(msg)
	return tm.(model)
}

func TestPausedRunShowsBadgeNotStalled(t *testing.T) {
	m := actionModel(t, newActionServer(t, false))
	m = selectRun(t, m, "r-pausa")
	view := m.View()
	if !strings.Contains(view, "‖") || !strings.Contains(view, "[pausado]") {
		t.Fatalf("run pausado deveria ter o selo ‖ [pausado]:\n%s", view)
	}
	r, _ := m.currentRun()
	if m.runRowStalled(r) {
		t.Fatalf("run pausado (sem eventos há 1 dia) não pode contar como parado")
	}
	if runLabel(r, false) != "pausado" {
		t.Fatalf("rótulo do run pausado: %q", runLabel(r, false))
	}
}

func TestPTogglesPauseAndContinueOnRunsList(t *testing.T) {
	s := newActionServer(t, false)
	m := actionModel(t, s)

	m = selectRun(t, m, "r-vivo")
	m, cmd := pressKey(m, "p")
	m = applyAction(t, m, cmd)
	m = selectRun(t, m, "r-pausa")
	m, cmd = pressKey(m, "p")
	m = applyAction(t, m, cmd)
	m = selectRun(t, m, "r-fim")
	m, cmd = pressKey(m, "p")
	if cmd != nil {
		t.Fatalf("run terminado não tem o que pausar")
	}
	if !strings.Contains(m.View(), "não está rodando") {
		t.Fatalf("deveria explicar que o run não está rodando:\n%s", m.View())
	}
	want := []string{"POST /api/projects/x/runs/r-vivo/pause", "POST /api/projects/x/runs/r-pausa/continue"}
	if got := s.got(); strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("ações: %v, esperava %v", got, want)
	}
	if m.paused {
		t.Fatalf("`p` não deve congelar a atualização da tela")
	}
}

func TestDeleteAsksConfirmationAndDefaultsToNo(t *testing.T) {
	s := newActionServer(t, false)
	m := actionModel(t, s)
	m = selectRun(t, m, "r-fim")

	m, cmd := pressKey(m, "d")
	if cmd != nil {
		t.Fatalf("d só pergunta; não apaga")
	}
	if !strings.Contains(m.View(), "apagar o run r-fim") || !strings.Contains(m.View(), "(y/N)") {
		t.Fatalf("deveria mostrar a pergunta y/N:\n%s", m.View())
	}
	m, cmd = pressKey(m, "n")
	if cmd != nil || len(s.got()) != 0 {
		t.Fatalf("n cancela sem chamar a API")
	}
	m, _ = pressKey(m, "d")
	m, cmd = pressKey(m, "enter") // Enter também é "não" (padrão N)
	if cmd != nil || m.confirmDelete != nil {
		t.Fatalf("Enter cancela")
	}

	m, _ = pressKey(m, "d")
	m, cmd = pressKey(m, "y")
	m = applyAction(t, m, cmd)
	m = selectRun(t, m, "r-vivo")
	m, _ = pressKey(m, "d")
	if !strings.Contains(m.View(), "será interrompido") {
		t.Fatalf("run vivo: a pergunta avisa que ele será interrompido:\n%s", m.View())
	}
	m, cmd = pressKey(m, "y")
	_ = applyAction(t, m, cmd)
	want := []string{"DELETE /api/projects/x/runs/r-fim", "DELETE /api/projects/x/runs/r-vivo?force=1"}
	if got := s.got(); strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("ações: %v, esperava %v", got, want)
	}
}

func TestDetailKeysPauseAndDeleteThenLeave(t *testing.T) {
	s := newActionServer(t, false)
	m := actionModel(t, s)
	m = selectRun(t, m, "r-pausa")
	m, _ = pressKey(m, "enter")
	if m.screen != screenDetail {
		t.Fatalf("Enter deveria abrir o detalhe")
	}
	if !strings.Contains(m.View(), "pausado") {
		t.Fatalf("cabeçalho do detalhe deveria dizer pausado:\n%s", m.View())
	}
	m, cmd := pressKey(m, "p")
	m = applyAction(t, m, cmd)
	m, _ = pressKey(m, "d")
	m, cmd = pressKey(m, "y")
	m = applyAction(t, m, cmd)
	if m.screen != screenMain {
		t.Fatalf("apagado o run aberto, o detalhe fecha")
	}
	want := []string{"POST /api/projects/x/runs/r-pausa/continue", "DELETE /api/projects/x/runs/r-pausa?force=1"}
	if got := s.got(); strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("ações: %v, esperava %v", got, want)
	}
}

func TestRefusedActionShowsHxMessage(t *testing.T) {
	s := newActionServer(t, true)
	m := actionModel(t, s)
	r, err := m.client.RunAction("x", "r-vivo", "delete", false)
	if err != nil || r.OK || !strings.Contains(r.Message, "--force") {
		t.Fatalf("409 vira OK=false com a mensagem do hx: %+v %v", r, err)
	}
	m = selectRun(t, m, "r-vivo")
	m, cmd := pressKey(m, "p")
	m = applyAction(t, m, cmd)
	if !strings.Contains(m.View(), "recusado:") {
		t.Fatalf("a recusa aparece na tela:\n%s", m.View())
	}
}
