package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"testing"
)

// serveTestdata cria um servidor HTTP que responde com o arquivo de testdata/ cujo nome
// bate com a rota pedida, imitando as respostas reais da API do observatório (src/server.ts).
func serveTestdata(t *testing.T, routes map[string]string) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	for route, file := range routes {
		path := file
		mux.HandleFunc(route, func(w http.ResponseWriter, r *http.Request) {
			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatalf("lendo %s: %v", path, err)
			}
			w.Header().Set("content-type", "application/json; charset=utf-8")
			w.Write(data)
		})
	}
	return httptest.NewServer(mux)
}

func TestClientProjects(t *testing.T) {
	srv := serveTestdata(t, map[string]string{
		"/api/projects": "testdata/projects.json",
	})
	defer srv.Close()

	c := NewClient(srv.URL)
	projects, err := c.Projects()
	if err != nil {
		t.Fatalf("Projects: %v", err)
	}
	if len(projects) != 2 {
		t.Fatalf("esperava 2 projetos, veio %d", len(projects))
	}
	if projects[0].Name != "observatorio" || projects[0].Runs != 7 {
		t.Fatalf("projeto[0] inesperado: %+v", projects[0])
	}
	if projects[1].Name != "hx" || projects[1].Runs != 9 {
		t.Fatalf("projeto[1] inesperado: %+v", projects[1])
	}
}

func TestClientRuns(t *testing.T) {
	srv := serveTestdata(t, map[string]string{
		"/api/projects/observatorio/runs": "testdata/runs-observatorio.json",
	})
	defer srv.Close()

	c := NewClient(srv.URL)
	runs, err := c.Runs("observatorio")
	if err != nil {
		t.Fatalf("Runs: %v", err)
	}
	if len(runs) != 7 {
		t.Fatalf("esperava 7 runs, veio %d", len(runs))
	}
	first := runs[0]
	if first.RunID != "20261005T012820-368612" {
		t.Fatalf("runId inesperado: %s", first.RunID)
	}
	if first.Outcome != "halted_no_progress" {
		t.Fatalf("outcome inesperado: %s", first.Outcome)
	}
	if first.FailureClass == nil || *first.FailureClass != "agent" {
		t.Fatalf("failureClass inesperado: %v", first.FailureClass)
	}
	if first.Tokens != 869287 {
		t.Fatalf("tokens inesperado: %d", first.Tokens)
	}
	// Run em andamento: startedAt presente, endedAt null.
	running := runs[len(runs)-1]
	if running.Outcome != "running" || running.EndedAt != nil {
		t.Fatalf("run em andamento inesperado: %+v", running)
	}
}

func TestClientRunsEmpty(t *testing.T) {
	srv := serveTestdata(t, map[string]string{
		"/api/projects/hx/runs": "testdata/runs-hx.json",
	})
	defer srv.Close()

	c := NewClient(srv.URL)
	runs, err := c.Runs("hx")
	if err != nil {
		t.Fatalf("Runs: %v", err)
	}
	if len(runs) != 9 {
		t.Fatalf("esperava 9 runs, veio %d", len(runs))
	}
	for _, r := range runs {
		if r.Outcome != "empty" {
			t.Fatalf("esperava outcome=empty, veio %s", r.Outcome)
		}
		if len(r.Warnings) == 0 {
			t.Fatalf("run vazio deveria ter aviso: %+v", r)
		}
	}
}

func TestClientRunDetail(t *testing.T) {
	srv := serveTestdata(t, map[string]string{
		"/api/projects/observatorio/runs/20261005T012820-368612": "testdata/run-20261005T012820-368612.json",
	})
	defer srv.Close()

	c := NewClient(srv.URL)
	detail, err := c.RunDetail("observatorio", "20261005T012820-368612")
	if err != nil {
		t.Fatalf("RunDetail: %v", err)
	}
	if detail.Summary.RunID != "20261005T012820-368612" {
		t.Fatalf("runId inesperado: %s", detail.Summary.RunID)
	}
	if len(detail.Timeline) == 0 {
		t.Fatalf("esperava eventos na linha do tempo")
	}
	first := detail.Timeline[0]
	if first.Kind != "run_start" || first.Seq != 1 {
		t.Fatalf("primeiro evento inesperado: %+v", first)
	}
	last := detail.Timeline[len(detail.Timeline)-1]
	if last.Kind != "run_end" {
		t.Fatalf("último evento inesperado: %+v", last)
	}
}

func TestClientUpDetectsConnectionFailure(t *testing.T) {
	c := NewClient("http://127.0.0.1:1") // porta inválida: falha de conexão garantida
	c.HTTP.Timeout = 300_000_000         // 300ms, só pra não travar o teste
	if c.Up() {
		t.Fatalf("esperava Up()=false para servidor inexistente")
	}
}
