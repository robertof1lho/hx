package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const thisBuild = "0.4.2+abc1234"

var (
	hxServe  = &ListenerProc{PID: 4242, UID: 1000, Argv: []string{"/home/u/.local/bin/hx-exe", "observatorio", "serve"}}
	bunServe = &ListenerProc{PID: 4243, UID: 1000, Argv: []string{"bun", "src/server.ts"}}
	nginx    = &ListenerProc{PID: 77, UID: 1000, Argv: []string{"python3", "-m", "http.server", "4317"}}
)

func found(build string) VersionProbe {
	v, c, _ := strings.Cut(build, "+")
	return VersionProbe{Found: true, Version: APIVersion{Version: v, Commit: c, PID: 4242}}
}

func TestJudgePort(t *testing.T) {
	cases := []struct {
		name     string
		expected string
		ver      VersionProbe
		looks    bool
		proc     *ListenerProc
		want     portVerdict
		notice   bool
	}{
		{"mesmo build: reusa", thisBuild, found(thisBuild), true, hxServe, verdictReuse, false},
		{"sem identidade esperada (TUI sem o hx): reusa como antes", "", found("0.4.1+old"), true, hxServe, verdictReuse, false},
		{"outro build, hx observatorio serve: troca", thisBuild, found("0.4.1+old"), true, hxServe, verdictReplace, false},
		{"outro build, bun src/server.ts: troca", thisBuild, found("0.4.1+old"), true, bunServe, verdictReplace, false},
		{"sem /api/version mas fala como a API, processo do observatório: troca", thisBuild, VersionProbe{}, true, hxServe, verdictReplace, false},
		{"sem /api/version e não fala como a API: não mexe", thisBuild, VersionProbe{}, false, hxServe, verdictForeign, true},
		{"outro programa na porta: não mexe", thisBuild, VersionProbe{}, true, nginx, verdictForeign, true},
		{"outro build mas processo de outro usuário: não mexe", thisBuild, found("0.4.1+old"), true, &ListenerProc{PID: 1, UID: 0, Argv: hxServe.Argv}, verdictForeign, true},
		{"outro build e processo não identificado: não mexe", thisBuild, found("0.4.1+old"), true, nil, verdictForeign, true},
	}
	for _, c := range cases {
		got, notice := judgePort(c.expected, c.ver, c.looks, c.proc, 1000)
		if got != c.want {
			t.Errorf("%s: veredito %d, quero %d", c.name, got, c.want)
		}
		if (notice != "") != c.notice {
			t.Errorf("%s: aviso %q", c.name, notice)
		}
	}
}

func TestIsObservatorioArgv(t *testing.T) {
	yes := [][]string{
		{"hx-exe", "observatorio", "serve"},
		{"/home/u/.local/bin/hx", "observatorio", "serve", "/x/observatorio.toml"},
		{"bun", "src/cli.ts", "observatorio", "serve"},
		{"/usr/bin/bun", "--watch", "src/server.ts"},
		{"bun", "/home/u/hx/observatorio/src/server.ts"},
	}
	no := [][]string{
		{},
		{"python3", "-m", "http.server"},
		{"hx", "observatorio"},
		{"node", "src/server.ts"},
		{"bun", "src/cli.ts", "run"},
	}
	for _, a := range yes {
		if !isObservatorioArgv(a) {
			t.Errorf("deveria reconhecer %v", a)
		}
	}
	for _, a := range no {
		if isObservatorioArgv(a) {
			t.Errorf("não deveria reconhecer %v", a)
		}
	}
}

// oldAPI simula uma API na porta: `version` vazio = anterior a /api/version (404).
func oldAPI(version string, projects string) *httptest.Server {
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/version":
			if version == "" {
				w.WriteHeader(404)
				w.Write([]byte(`{"error":"rota não encontrada"}`))
				return
			}
			v, c, _ := strings.Cut(version, "+")
			w.Write([]byte(`{"version":"` + v + `","commit":"` + c + `","pid":4242}`))
		case "/api/projects":
			w.Write([]byte(projects))
		default:
			w.WriteHeader(404)
		}
	}))
}

type killRecorder struct {
	pids   []int
	onKill func()
}

func (k *killRecorder) kill(pid int) error {
	k.pids = append(k.pids, pid)
	if k.onKill != nil {
		k.onKill()
	}
	return nil
}

func guardFor(proc *ListenerProc, k *killRecorder) *StaleGuard {
	return &StaleGuard{
		Expected: thisBuild, Port: 4317, MyUID: 1000,
		Listener: func(int) *ListenerProc { return proc },
		Kill:     k.kill,
	}
}

func TestEnsureAPIReusaMesmoBuild(t *testing.T) {
	old := oldAPI(thisBuild, "[]")
	defer old.Close()
	c := NewClient(old.URL)
	l := &fakeLauncher{}
	k := &killRecorder{}
	stop, notice, err := EnsureAPI(c, l, "/repo", true, time.Second, guardFor(hxServe, k))
	stop()
	if err != nil || notice != "" || len(l.started) != 0 || len(k.pids) != 0 || l.stopped != 0 {
		t.Fatalf("mesmo build deveria reusar: err=%v notice=%q started=%v kills=%v", err, notice, l.started, k.pids)
	}
}

func TestEnsureAPITrocaAPIDeOutroBuild(t *testing.T) {
	for _, version := range []string{"0.4.1+old", ""} { // outro build; anterior a /api/version
		old := oldAPI(version, "[]")
		fresh := oldAPI(thisBuild, "[]")
		c := NewClient(old.URL)
		k := &killRecorder{onKill: old.Close} // o processo antigo sai: a porta para de responder
		l := &fakeLauncher{bringUp: fresh, client: c}
		stop, notice, err := EnsureAPI(c, l, "/repo", true, 2*time.Second, guardFor(hxServe, k))
		if err != nil || notice != "" {
			t.Fatalf("%q: err=%v notice=%q", version, err, notice)
		}
		if len(k.pids) != 1 || k.pids[0] != hxServe.PID {
			t.Fatalf("%q: deveria encerrar o pid %d: %v", version, hxServe.PID, k.pids)
		}
		if len(l.started) != 1 {
			t.Fatalf("%q: deveria subir a API deste build: %v", version, l.started)
		}
		stop()
		if l.stopped != 1 {
			t.Fatalf("%q: a TUI passa a ser dona da API e a encerra ao sair", version)
		}
		fresh.Close()
	}
}

func TestEnsureAPINaoMataQuemNaoEhObservatorio(t *testing.T) {
	cases := []struct {
		name     string
		version  string
		projects string
		proc     *ListenerProc
	}{
		{"outro programa respondendo HTTP", "", "[]", nginx},
		{"processo com cara de observatório mas HTTP que não é a API", "", "<html>", hxServe},
		{"outro build mas outro usuário", "0.4.1+old", "[]", &ListenerProc{PID: 9, UID: 0, Argv: hxServe.Argv}},
	}
	for _, cs := range cases {
		srv := oldAPI(cs.version, cs.projects)
		c := NewClient(srv.URL)
		k := &killRecorder{}
		l := &fakeLauncher{}
		stop, notice, err := EnsureAPI(c, l, "/repo", true, time.Second, guardFor(cs.proc, k))
		stop()
		srv.Close()
		if err != nil {
			t.Fatalf("%s: erro %v", cs.name, err)
		}
		if len(k.pids) != 0 || len(l.started) != 0 {
			t.Fatalf("%s: não deveria encerrar nem subir nada: kills=%v started=%v", cs.name, k.pids, l.started)
		}
		if notice == "" || strings.Contains(notice, "\n") {
			t.Fatalf("%s: quero um aviso de uma linha, veio %q", cs.name, notice)
		}
	}
}

func TestNewStaleGuard(t *testing.T) {
	env := map[string]string{"HX_OBSERVATORIO_BUILD": thisBuild}
	get := func(k string) string { return env[k] }
	g := newStaleGuard("http://127.0.0.1:4317", get)
	if g == nil || g.Port != 4317 || g.Expected != thisBuild {
		t.Fatalf("guarda local: %+v", g)
	}
	if newStaleGuard("http://outra-maquina:4317", get) != nil {
		t.Fatal("API remota: não se encerra processo de outra máquina")
	}
	if newStaleGuard("http://127.0.0.1:4317", func(string) string { return "" }) != nil {
		t.Fatal("sem HX_OBSERVATORIO_BUILD não há o que comparar")
	}
}

// /proc falso: socket em LISTEN na 4317 (0x10DD) com inode 999, aberto pelo pid 123.
func TestFindListenerEProcAlive(t *testing.T) {
	root := t.TempDir()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	must(os.MkdirAll(filepath.Join(root, "net"), 0o755))
	header := "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n"
	must(os.WriteFile(filepath.Join(root, "net", "tcp"), []byte(header+
		"   0: 0100007F:10DD 00000000:0000 01 00000000:00000000 00:00000000 00000000  1000        0 555 1\n"+
		"   1: 0100007F:10DD 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 999 1\n"), 0o644))
	for pid, sock := range map[string]string{"50": "socket:[555]", "123": "socket:[999]"} {
		must(os.MkdirAll(filepath.Join(root, pid, "fd"), 0o755))
		must(os.Symlink(sock, filepath.Join(root, pid, "fd", "3")))
		must(os.WriteFile(filepath.Join(root, pid, "cmdline"), []byte("hx-exe\x00observatorio\x00serve\x00"), 0o644))
		must(os.WriteFile(filepath.Join(root, pid, "status"), []byte("Name:\thx-exe\nUid:\t1000\t1000\t1000\t1000\n"), 0o644))
		must(os.WriteFile(filepath.Join(root, pid, "stat"), []byte(pid+" (hx-exe) S 1 2 3"), 0o644))
	}
	p := findListener(root, 4317)
	if p == nil || p.PID != 123 || p.UID != 1000 || strings.Join(p.Argv, " ") != "hx-exe observatorio serve" {
		t.Fatalf("listener: %+v", p)
	}
	if findListener(root, 4318) != nil {
		t.Fatal("ninguém escuta na 4318")
	}
	if !procAlive(root, 123) {
		t.Fatal("pid 123 está vivo")
	}
	must(os.WriteFile(filepath.Join(root, "123", "stat"), []byte("123 (hx-exe) Z 1 2 3"), 0o644))
	if procAlive(root, 123) || procAlive(root, 9999) {
		t.Fatal("zumbi e pid inexistente contam como mortos")
	}
}

// O aviso fica na 1ª linha do painel e a altura total não muda (o painel desconta a linha).
func TestApiNoticeNoTopoDoPainelSemEstourarAAltura(t *testing.T) {
	m := newPainelModel(NewClient("http://127.0.0.1:1"), fixedClock(time.Date(2026, 10, 5, 16, 50, 47, 0, time.UTC)))
	m.width, m.height = 120, 30
	sem := m.View()
	m.apiNotice = "porta da API ocupada por algo que não é a API do observatório (pid 77: python3)"
	com := m.View()
	lines := strings.Split(com, "\n")
	if !strings.Contains(lines[0], "não é a API do observatório") {
		t.Fatalf("aviso deveria abrir a tela: %q", lines[0])
	}
	if len(lines) != len(strings.Split(sem, "\n")) {
		t.Fatalf("altura mudou: %d linhas com aviso, %d sem", len(lines), len(strings.Split(sem, "\n")))
	}
}
