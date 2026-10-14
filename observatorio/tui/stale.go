// API de outro build na porta (ADR-0041 do hx): depois de reinstalar o hx-exe, um `hx observatorio
// serve` antigo continua escutando e a TUI nova falaria com código velho sem perceber. Ao abrir, a
// TUI compara o build que o hx lhe passou (HX_OBSERVATORIO_BUILD) com o de `GET /api/version`; se
// difere (ou a API é anterior ao endpoint) e quem escuta é uma API do observatório deste usuário,
// encerra esse processo e sobe a sua. Outro programa na porta nunca é encerrado: só um aviso.
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// APIVersion é a resposta de `GET /api/version`.
type APIVersion struct {
	Version string `json:"version"`
	Commit  string `json:"commit"`
	PID     int    `json:"pid"`
}

// Build é a identidade no formato de HX_OBSERVATORIO_BUILD (`<versão>+<commit>`).
func (v APIVersion) Build() string { return v.Version + "+" + v.Commit }

// VersionProbe é o que `GET /api/version` revelou: Found=false quando a API não tem o endpoint
// (anterior a ele) ou a resposta não é a esperada.
type VersionProbe struct {
	Found   bool
	Version APIVersion
}

// Version lê `GET /api/version`.
func (c *Client) Version() VersionProbe {
	var v APIVersion
	if err := c.get("/api/version", &v); err != nil || v.Version == "" {
		return VersionProbe{}
	}
	return VersionProbe{Found: true, Version: v}
}

// LooksLikeAPI: `GET /api/projects` responde 200 com uma lista JSON, como a API do observatório.
func (c *Client) LooksLikeAPI() bool {
	resp, err := c.HTTP.Get(c.BaseURL + "/api/projects")
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil || resp.StatusCode != 200 {
		return false
	}
	var list []json.RawMessage
	return json.Unmarshal(body, &list) == nil
}

// ListenerProc é o processo que escuta na porta da API.
type ListenerProc struct {
	PID  int
	UID  int
	Argv []string
}

func (p ListenerProc) describe() string {
	return fmt.Sprintf("pid %d: %s", p.PID, strings.Join(p.Argv, " "))
}

// isObservatorioArgv: o processo é uma API do observatório — `hx… observatorio serve` (binário
// do hx ou `bun src/cli.ts observatorio serve`) ou `bun … src/server.ts` do checkout.
func isObservatorioArgv(argv []string) bool {
	if len(argv) == 0 {
		return false
	}
	exe := filepath.Base(argv[0])
	isBun := exe == "bun"
	if strings.HasPrefix(exe, "hx") || isBun {
		for i := 1; i+1 < len(argv); i++ {
			if argv[i] == "observatorio" && argv[i+1] == "serve" {
				return true
			}
		}
	}
	if isBun {
		for _, a := range argv[1:] {
			if a == "src/server.ts" || strings.HasSuffix(a, "/src/server.ts") {
				return true
			}
		}
	}
	return false
}

type portVerdict int

const (
	verdictReuse   portVerdict = iota // mesma build (ou nada a comparar): usa a API que está lá
	verdictReplace                    // API do observatório de outro build: encerra e sobe a atual
	verdictForeign                    // não dá para trocar com segurança: usa a que está lá, com aviso
)

// judgePort decide o que fazer com quem já responde na porta. `expected` vazio (TUI aberta sem o
// hx, sem identidade a comparar) mantém o comportamento antigo. `proc` nil: o processo que escuta
// não foi identificado (outro usuário, sem /proc).
func judgePort(expected string, ver VersionProbe, looksLikeAPI bool, proc *ListenerProc, myUID int) (portVerdict, string) {
	if expected == "" {
		return verdictReuse, ""
	}
	if ver.Found && ver.Version.Build() == expected {
		return verdictReuse, ""
	}
	if !ver.Found && !looksLikeAPI {
		who := "processo não identificado"
		if proc != nil {
			who = proc.describe()
		}
		return verdictForeign, fmt.Sprintf("porta da API ocupada por algo que não é a API do observatório (%s)", who)
	}
	stale := "API do observatório anterior a /api/version"
	if ver.Found {
		stale = fmt.Sprintf("API do observatório de outro build (%s; este é %s)", ver.Version.Build(), expected)
	}
	if proc == nil {
		return verdictForeign, stale + " na porta; não identifiquei o processo para trocá-la"
	}
	if proc.UID != myUID || !isObservatorioArgv(proc.Argv) {
		return verdictForeign, fmt.Sprintf("%s na porta, mas o processo não é uma API do observatório deste usuário (%s); usando-a assim mesmo", stale, proc.describe())
	}
	return verdictReplace, ""
}

// StaleGuard reúne o que a troca precisa; tudo injetável para os testes.
type StaleGuard struct {
	Expected string // HX_OBSERVATORIO_BUILD
	Port     int
	MyUID    int
	// Listener acha o processo que escuta em Port (nil se não identificou).
	Listener func(port int) *ListenerProc
	// Kill encerra o processo (SIGTERM, espera, SIGKILL) e só volta quando ele não existe mais.
	Kill func(pid int) error
}

// newStaleGuard monta o guarda real: só para API local (não se encerra processo de outra máquina).
func newStaleGuard(apiURL string, getenv func(string) string) *StaleGuard {
	expected := getenv("HX_OBSERVATORIO_BUILD")
	if expected == "" {
		return nil
	}
	u, err := url.Parse(apiURL)
	if err != nil {
		return nil
	}
	if h := u.Hostname(); h != "127.0.0.1" && h != "localhost" && h != "::1" {
		return nil
	}
	port, err := strconv.Atoi(u.Port())
	if err != nil {
		return nil
	}
	return &StaleGuard{
		Expected: expected,
		Port:     port,
		MyUID:    os.Getuid(),
		Listener: func(p int) *ListenerProc { return findListener("/proc", p) },
		Kill:     func(pid int) error { return killAndWait("/proc", pid, 3*time.Second) },
	}
}

// findListener acha, pelo /proc (Linux), o processo com um socket TCP em LISTEN na porta: o inode
// do socket em net/tcp{,6} e o pid cujo fd aponta para `socket:[inode]`. Só enxerga os fds dos
// processos que o usuário pode ler (os dele).
func findListener(procRoot string, port int) *ListenerProc {
	inodes := map[string]bool{}
	for _, f := range []string{"net/tcp", "net/tcp6"} {
		data, err := os.ReadFile(filepath.Join(procRoot, f))
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(data), "\n")[1:] {
			fs := strings.Fields(line)
			if len(fs) < 10 || fs[3] != "0A" { // 0A = LISTEN
				continue
			}
			i := strings.LastIndex(fs[1], ":")
			if i < 0 {
				continue
			}
			if p, err := strconv.ParseInt(fs[1][i+1:], 16, 32); err == nil && int(p) == port {
				inodes["socket:["+fs[9]+"]"] = true
			}
		}
	}
	if len(inodes) == 0 {
		return nil
	}
	entries, err := os.ReadDir(procRoot)
	if err != nil {
		return nil
	}
	for _, e := range entries {
		pid, err := strconv.Atoi(e.Name())
		if err != nil {
			continue
		}
		fdDir := filepath.Join(procRoot, e.Name(), "fd")
		fds, err := os.ReadDir(fdDir)
		if err != nil {
			continue
		}
		for _, fd := range fds {
			if target, err := os.Readlink(filepath.Join(fdDir, fd.Name())); err == nil && inodes[target] {
				return readProc(procRoot, pid)
			}
		}
	}
	return nil
}

// readProc lê argv (cmdline) e uid real (status) de um processo.
func readProc(procRoot string, pid int) *ListenerProc {
	dir := filepath.Join(procRoot, strconv.Itoa(pid))
	raw, err := os.ReadFile(filepath.Join(dir, "cmdline"))
	if err != nil {
		return nil
	}
	argv := strings.Split(strings.TrimRight(string(raw), "\x00"), "\x00")
	status, err := os.ReadFile(filepath.Join(dir, "status"))
	if err != nil {
		return nil
	}
	uid := -1
	for _, line := range strings.Split(string(status), "\n") {
		if fs := strings.Fields(line); len(fs) >= 2 && fs[0] == "Uid:" {
			uid, _ = strconv.Atoi(fs[1])
		}
	}
	if uid < 0 {
		return nil
	}
	return &ListenerProc{PID: pid, UID: uid, Argv: argv}
}

// procAlive: o processo existe e não é zumbi (um zumbi já soltou a porta; quem o subiu ainda não
// o recolheu, e o pid continua reservado até lá).
func procAlive(procRoot string, pid int) bool {
	data, err := os.ReadFile(filepath.Join(procRoot, strconv.Itoa(pid), "stat"))
	if err != nil {
		return false
	}
	s := string(data)
	i := strings.LastIndex(s, ")")
	if i < 0 || i+2 >= len(s) {
		return false
	}
	state := s[i+2]
	return state != 'Z' && state != 'X'
}

// killAndWait manda SIGTERM, espera até `grace` e, se o processo continua vivo, SIGKILL.
func killAndWait(procRoot string, pid int, grace time.Duration) error {
	p, err := os.FindProcess(pid)
	if err != nil {
		return err
	}
	if err := p.Signal(syscall.SIGTERM); err != nil {
		return err
	}
	if waitGone(procRoot, pid, grace) {
		return nil
	}
	_ = p.Signal(syscall.SIGKILL)
	if waitGone(procRoot, pid, time.Second) {
		return nil
	}
	return fmt.Errorf("pid %d não saiu", pid)
}

func waitGone(procRoot string, pid int, d time.Duration) bool {
	deadline := time.Now().Add(d)
	for {
		if !procAlive(procRoot, pid) {
			return true
		}
		if time.Now().After(deadline) {
			return false
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// check examina quem responde na porta e, se for uma API do observatório de outro build, a
// encerra. Devolve replaced=true quando a porta ficou livre para subir a API atual; senão, o
// aviso (vazio quando a API é reutilizável).
func (g *StaleGuard) check(client *Client) (replaced bool, notice string) {
	ver := client.Version()
	if ver.Found && ver.Version.Build() == g.Expected {
		return false, ""
	}
	looks := ver.Found || client.LooksLikeAPI()
	var proc *ListenerProc
	if g.Listener != nil {
		proc = g.Listener(g.Port)
	}
	verdict, notice := judgePort(g.Expected, ver, looks, proc, g.MyUID)
	if verdict != verdictReplace || proc == nil {
		return false, notice
	}
	if err := g.Kill(proc.PID); err != nil {
		return false, fmt.Sprintf("não consegui encerrar a API antiga (%s): %v", proc.describe(), err)
	}
	return true, ""
}
