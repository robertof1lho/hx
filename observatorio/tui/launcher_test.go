package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// No binário do hx a TUI é extraída e lançada pelo `hx observatorio`, que põe o próprio
// executável em HX_OBSERVATORIO_EXE: a API sobe como `<hx> observatorio serve`, sem bun nem fonte.
func TestServerLauncherNoBinarioDoHx(t *testing.T) {
	env := map[string]string{"HX_OBSERVATORIO_EXE": "/usr/local/bin/hx"}
	l := serverLauncher(func(k string) string { return env[k] })
	hx, ok := l.(HxServerLauncher)
	if !ok {
		t.Fatalf("esperava HxServerLauncher, veio %T", l)
	}
	got := hx.Argv()
	want := []string{"/usr/local/bin/hx", "observatorio", "serve"}
	if len(got) != len(want) {
		t.Fatalf("argv = %v, quero %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("argv = %v, quero %v", got, want)
		}
	}
	if _, ok := serverLauncher(func(string) string { return "" }).(BunServerLauncher); !ok {
		t.Fatal("sem HX_OBSERVATORIO_EXE o launcher continua `bun src/server.ts`")
	}
}

// fakeLauncher registra chamadas sem subir processo real; opcionalmente abre um servidor
// de teste em Start para simular a API respondendo depois do "spawn".
type fakeLauncher struct {
	started []string // repoRoot de cada Start
	stopped int
	bringUp *httptest.Server // se não-nil, redireciona o client para ele em Start
	client  *Client
}

func (f *fakeLauncher) Start(repoRoot string) (interface{}, error) {
	f.started = append(f.started, repoRoot)
	if f.bringUp != nil && f.client != nil {
		f.client.BaseURL = f.bringUp.URL
	}
	return "handle", nil
}

func (f *fakeLauncher) Stop(handle interface{}) {
	f.stopped++
}

func TestEnsureAPIDoesNothingWhenAPIAlreadyUp(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("[]"))
	}))
	defer srv.Close()

	c := NewClient(srv.URL)
	launcher := &fakeLauncher{}
	stop, _, err := EnsureAPI(c, launcher, "/repo", true, time.Second, nil)
	if err != nil {
		t.Fatalf("erro inesperado: %v", err)
	}
	stop()
	if len(launcher.started) != 0 {
		t.Fatalf("não deveria ter subido processo: %v", launcher.started)
	}
	if launcher.stopped != 0 {
		t.Fatalf("não deveria ter parado nada: %d", launcher.stopped)
	}
}

func TestEnsureAPISpawnsServerWithRightCommandAndDir(t *testing.T) {
	bringUp := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("[]"))
	}))
	defer bringUp.Close()

	c := NewClient("http://127.0.0.1:1") // porta inválida: API "fora do ar" até o spawn
	launcher := &fakeLauncher{bringUp: bringUp, client: c}
	stop, _, err := EnsureAPI(c, launcher, "/repo/pai/da/tui", true, 2*time.Second, nil)
	if err != nil {
		t.Fatalf("erro inesperado: %v", err)
	}
	if len(launcher.started) != 1 || launcher.started[0] != "/repo/pai/da/tui" {
		t.Fatalf("deveria ter subido o servidor em /repo/pai/da/tui: %v", launcher.started)
	}
	stop()
	if launcher.stopped != 1 {
		t.Fatalf("deveria ter parado o processo ao sair: %d", launcher.stopped)
	}
}

func TestEnsureAPIWithoutSpawnReturnsSetupMessage(t *testing.T) {
	c := NewClient("http://127.0.0.1:1") // API fora do ar
	launcher := &fakeLauncher{}
	_, _, err := EnsureAPI(c, launcher, "/repo", false, time.Second, nil)
	if err == nil {
		t.Fatalf("esperava erro quando a API está fora e --spawn desligado")
	}
	if len(launcher.started) != 0 {
		t.Fatalf("não deveria ter tentado subir processo sem --spawn")
	}
	if err.Error() != string(errAPIOff) {
		t.Fatalf("mensagem inesperada: %s", err.Error())
	}
}

func TestBunServerLauncherUsesCorrectCommand(t *testing.T) {
	// Garante só que a implementação real existe com a assinatura certa; não a executa
	// de fato aqui (os outros testes usam o fake).
	var _ ProcessLauncher = BunServerLauncher{}
}

func TestRepoRootFromTuiDir(t *testing.T) {
	if got := repoRootFromTuiDir("/home/x/observatorio/tui"); got != "/home/x/observatorio" {
		t.Fatalf("repoRootFromTuiDir: %s", got)
	}
}
