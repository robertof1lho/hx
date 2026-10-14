// Sobe `bun src/server.ts` na raiz do repositório quando a API não responde e `--spawn`
// está ligado; encerra esse processo ao sair. O lançador é injetável para testar sem
// subir processo real (ver launcher_test.go).
package main

import (
	"os/exec"
	"path/filepath"
	"time"
)

// ProcessLauncher inicia e encerra o servidor do observatório. A implementação real usa
// `bun src/server.ts`; os testes usam um fake que só registra as chamadas.
type ProcessLauncher interface {
	// Start sobe o servidor a partir de `repoRoot` (diretório pai de tui/) e devolve um
	// identificador opaco para Stop, ou erro se não conseguiu nem iniciar o processo.
	Start(repoRoot string) (handle interface{}, err error)
	// Stop encerra o processo iniciado por Start.
	Stop(handle interface{})
}

// BunServerLauncher é o ProcessLauncher real: `bun src/server.ts` na raiz do repositório.
type BunServerLauncher struct{}

func (BunServerLauncher) Start(repoRoot string) (interface{}, error) {
	cmd := exec.Command("bun", "src/server.ts")
	cmd.Dir = repoRoot
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	return cmd, nil
}

func (BunServerLauncher) Stop(handle interface{}) {
	cmd, ok := handle.(*exec.Cmd)
	if !ok || cmd.Process == nil {
		return
	}
	_ = cmd.Process.Kill()
	_, _ = cmd.Process.Wait()
}

// HxServerLauncher sobe a API pelo binário do hx (`<hx> observatorio serve`): é o caso da TUI
// embutida no binário, extraída e lançada por `hx observatorio`, sem bun nem o fonte.
type HxServerLauncher struct{ Exe string }

// Argv é o comando que Start roda.
func (l HxServerLauncher) Argv() []string {
	return []string{l.Exe, "observatorio", "serve"}
}

func (l HxServerLauncher) Start(_ string) (interface{}, error) {
	argv := l.Argv()
	cmd := exec.Command(argv[0], argv[1:]...)
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	return cmd, nil
}

func (HxServerLauncher) Stop(handle interface{}) { BunServerLauncher{}.Stop(handle) }

// serverLauncher escolhe o lançador: com HX_OBSERVATORIO_EXE (posto por `hx observatorio` no
// binário), o próprio hx; sem ele, `bun src/server.ts` do checkout.
func serverLauncher(getenv func(string) string) ProcessLauncher {
	if exe := getenv("HX_OBSERVATORIO_EXE"); exe != "" {
		return HxServerLauncher{Exe: exe}
	}
	return BunServerLauncher{}
}

// repoRootFromTuiDir devolve o diretório pai de tui/ (raiz do repositório), a partir do
// diretório onde o binário roda.
func repoRootFromTuiDir(tuiDir string) string {
	return filepath.Dir(tuiDir)
}

// EnsureAPI garante que a API responde: se já responde, reusa (salvo uma API de outro build, que
// `guard` troca; ver stale.go); se `spawn` está ligado, sobe o servidor com `launcher` e espera até
// `wait` (ou até responder, checando a cada 100ms); se `spawn` está desligado e a API não responde,
// devolve erro com a mensagem do item 6 (o comando para subir o servidor). `notice` é um aviso de
// uma linha para a TUI (porta ocupada por algo que não se pôde trocar).
func EnsureAPI(client *Client, launcher ProcessLauncher, repoRoot string, spawn bool, wait time.Duration, guard *StaleGuard) (stop func(), notice string, err error) {
	noop := func() {}
	if client.Up() {
		if !spawn || guard == nil {
			return noop, "", nil
		}
		replaced, notice := guard.check(client)
		if !replaced {
			return noop, notice, nil
		}
		// A API antiga saiu: segue para subir a deste build, que esta TUI encerra ao sair.
	} else if !spawn {
		return noop, "", errAPIOff
	}
	handle, startErr := launcher.Start(repoRoot)
	if startErr != nil {
		return noop, "", startErr
	}
	deadline := time.Now().Add(wait)
	for time.Now().Before(deadline) {
		if client.Up() {
			return func() { launcher.Stop(handle) }, "", nil
		}
		time.Sleep(100 * time.Millisecond)
	}
	// Não respondeu a tempo: ainda devolve `stop` para encerrar o processo que subimos.
	return func() { launcher.Stop(handle) }, "", errAPITimeout
}

type apiError string

func (e apiError) Error() string { return string(e) }

const (
	errAPIOff     apiError = "API do observatório fora do ar. Suba-a com: bun src/server.ts (ou use --spawn)"
	errAPITimeout apiError = "API do observatório não respondeu a tempo depois de subir o servidor"
)
