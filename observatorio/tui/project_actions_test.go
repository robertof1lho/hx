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

// Ações sobre um projeto (tui/project_actions.go): `d` esquece, `D` esquece e apaga os runs (2ª
// pergunta antes de interromper runs vivos), `H` lista os ocultos e Enter mostra de novo.

type projServer struct {
	*httptest.Server
	mu    sync.Mutex
	calls []string
}

func (s *projServer) got() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.calls...)
}

func newProjServer(t *testing.T) *projServer {
	t.Helper()
	s := &projServer{}
	mux := http.NewServeMux()
	mux.HandleFunc("/api/projects", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("hidden") == "1" {
			w.Write([]byte(`[{"name":"velho","runs":2,"root":"/p/velho"},{"name":"antigo","runs":0,"root":"/p/antigo"}]`))
			return
		}
		w.Write([]byte(`[{"name":"x","runs":3},{"name":"y","runs":1}]`))
	})
	mux.HandleFunc("/api/projects/x/runs", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(actionRuns)) // 2 vivos (rodando e pausado) e 1 terminado
	})
	mux.HandleFunc("/api/projects/y/runs", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`[{"runId":"r1","task":"t","outcome":"completed","phases":[],"warnings":[],"paused":false}]`))
	})
	mux.HandleFunc("/api/projects/", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-observatorio-acao") != "1" {
			w.WriteHeader(http.StatusForbidden)
			w.Write([]byte(`{"error":"ação sem o cabeçalho"}`))
			return
		}
		s.mu.Lock()
		s.calls = append(s.calls, r.Method+" "+r.URL.RequestURI())
		s.mu.Unlock()
		w.Write([]byte(`{"ok":true,"message":"projeto esquecido"}`))
	})
	s.Server = httptest.NewServer(mux)
	t.Cleanup(s.Close)
	return s
}

func projModel(t *testing.T, s *projServer) model {
	t.Helper()
	c := NewClient(s.URL)
	m := newModel(c, fixedClock(time.Date(2026, 10, 8, 12, 0, 30, 0, time.UTC)))
	m.width, m.height = 200, 30
	ps, err := c.Projects()
	if err != nil {
		t.Fatal(err)
	}
	tm, _ := m.onProjects(projectsMsg{projects: ps})
	m = tm.(model)
	for _, name := range []string{"x", "y"} {
		rs, err := c.Runs(name)
		if err != nil {
			t.Fatal(err)
		}
		tm, _ = m.onRuns(runsMsg{project: name, runs: rs})
		m = tm.(model)
	}
	m.focus = focusProjects
	return m
}

func pkey(m model, key string) (model, tea.Cmd) {
	var msg tea.KeyMsg
	if len([]rune(key)) == 1 {
		msg = tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(key)}
	} else if key == "enter" {
		msg = tea.KeyMsg{Type: tea.KeyEnter}
	} else if key == "esc" {
		msg = tea.KeyMsg{Type: tea.KeyEsc}
	}
	tm, cmd := m.Update(msg)
	return tm.(model), cmd
}

func runProjectCmd(t *testing.T, m model, cmd tea.Cmd) model {
	t.Helper()
	if cmd == nil {
		t.Fatal("esperava um comando de ação")
	}
	msg := cmd()
	if _, ok := msg.(projectActionMsg); !ok {
		t.Fatalf("esperava projectActionMsg, veio %T", msg)
	}
	tm, _ := m.Update(msg)
	return tm.(model)
}

func TestProjectForgetAsksAndDefaultsToNo(t *testing.T) {
	s := newProjServer(t)
	m := projModel(t, s)
	m, cmd := pkey(m, "d")
	if cmd != nil {
		t.Fatal("d não pode agir antes da confirmação")
	}
	want := `Remover "x" do observatório? Os 3 runs ficam no disco. [y/N]`
	if got := m.projectPrompt(); got != want {
		t.Fatalf("pergunta = %q, quero %q", got, want)
	}
	if !strings.Contains(m.View(), "Remover \"x\" do observatório?") {
		t.Fatal("a pergunta não aparece na tela")
	}
	m, cmd = pkey(m, "n")
	if cmd != nil || m.confirmProject != nil || len(s.got()) != 0 {
		t.Fatalf("N cancela sem chamar a API: %v", s.got())
	}
	m, _ = pkey(m, "d")
	m, cmd = pkey(m, "enter") // qualquer tecla que não y cancela
	if cmd != nil || len(s.got()) != 0 {
		t.Fatal("Enter não confirma")
	}
	m, _ = pkey(m, "d")
	m, cmd = pkey(m, "y")
	m = runProjectCmd(t, m, cmd)
	if got := s.got(); len(got) != 1 || got[0] != "DELETE /api/projects/x" {
		t.Fatalf("chamadas = %v", got)
	}
	if m.actionNote != "projeto esquecido" {
		t.Fatalf("nota = %q", m.actionNote)
	}
	if _, cached := m.runsByProject["x"]; cached {
		t.Fatal("o cache de runs do projeto removido deveria ser descartado")
	}
}

func TestProjectDeleteRunsWithLiveRunsNeedsSecondConfirmation(t *testing.T) {
	s := newProjServer(t)
	m := projModel(t, s)
	m, _ = pkey(m, "D")
	p := m.projectPrompt()
	for _, want := range []string{`Remover "x" e APAGAR os 3 runs (só .ai/runs; o código do projeto não é tocado)?`, "2 runs vivos serão interrompidos", "[y/N]"} {
		if !strings.Contains(p, want) {
			t.Fatalf("pergunta %q sem %q", p, want)
		}
	}
	m, cmd := pkey(m, "y")
	if cmd != nil {
		t.Fatal("com runs vivos, o 1º y não age: pede a 2ª confirmação")
	}
	if !strings.Contains(m.projectPrompt(), "interromper 2 runs vivos") {
		t.Fatalf("2ª pergunta = %q", m.projectPrompt())
	}
	m, cmd = pkey(m, "n")
	if cmd != nil || m.confirmProject != nil || len(s.got()) != 0 {
		t.Fatal("N na 2ª pergunta cancela tudo")
	}
	m, _ = pkey(m, "D")
	m, _ = pkey(m, "y")
	m, cmd = pkey(m, "y")
	runProjectCmd(t, m, cmd)
	if got := s.got(); len(got) != 1 || got[0] != "DELETE /api/projects/x?force=1&runs=1" {
		t.Fatalf("chamadas = %v", got)
	}
}

func TestProjectDeleteRunsWithoutLiveRunsSkipsForce(t *testing.T) {
	s := newProjServer(t)
	m := projModel(t, s)
	m, _ = pkey(m, "j") // y: 1 run terminado
	m, _ = pkey(m, "D")
	if strings.Contains(m.projectPrompt(), "interrompido") {
		t.Fatalf("sem runs vivos não fala em interromper: %q", m.projectPrompt())
	}
	m, cmd := pkey(m, "y")
	runProjectCmd(t, m, cmd)
	if got := s.got(); len(got) != 1 || got[0] != "DELETE /api/projects/y?runs=1" {
		t.Fatalf("chamadas = %v", got)
	}
}

func TestProjectKeysOnlyOnProjectsList(t *testing.T) {
	s := newProjServer(t)
	m := projModel(t, s)
	m.focus = focusRuns
	m, _ = pkey(m, "D")
	if m.confirmProject != nil {
		t.Fatal("D na lista de runs não pergunta pelo projeto")
	}
	m, _ = pkey(m, "d")
	if m.confirmProject != nil || m.confirmDelete == nil {
		t.Fatal("d na lista de runs continua apagando o run")
	}
}

func TestHiddenListAndUnhide(t *testing.T) {
	s := newProjServer(t)
	m := projModel(t, s)
	m, cmd := pkey(m, "H")
	if m.hidden == nil || cmd == nil {
		t.Fatal("H abre a lista de ocultos e a busca")
	}
	if !strings.Contains(m.View(), "carregando") {
		t.Fatal("antes da resposta, carregando…")
	}
	tm, _ := m.Update(cmd())
	m = tm.(model)
	v := m.View()
	for _, want := range []string{"projetos ocultos", "velho", "/p/velho", "2 runs", "antigo"} {
		if !strings.Contains(v, want) {
			t.Fatalf("tela sem %q:\n%s", want, v)
		}
	}
	m, _ = pkey(m, "j")
	m, cmd = pkey(m, "enter")
	m = runProjectCmd(t, m, cmd)
	if got := s.got(); len(got) != 1 || got[0] != "POST /api/projects/antigo/show" {
		t.Fatalf("chamadas = %v", got)
	}
	if m.hidden == nil {
		t.Fatal("a lista continua aberta depois de mostrar")
	}
	m, _ = pkey(m, "esc")
	if m.hidden != nil {
		t.Fatal("Esc fecha a lista de ocultos")
	}
}
