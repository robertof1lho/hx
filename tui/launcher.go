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

// repoRootFromTuiDir devolve o diretório pai de tui/ (raiz do repositório), a partir do
// diretório onde o binário roda.
func repoRootFromTuiDir(tuiDir string) string {
	return filepath.Dir(tuiDir)
}

// EnsureAPI garante que a API responde: se já responde, não faz nada; se `spawn` está
// ligado, sobe o servidor com `launcher` e espera até `wait` (ou até responder, checando
// a cada 100ms); se `spawn` está desligado e a API não responde, devolve erro com a
// mensagem do item 6 (o comando para subir o servidor).
func EnsureAPI(client *Client, launcher ProcessLauncher, repoRoot string, spawn bool, wait time.Duration) (stop func(), err error) {
	noop := func() {}
	if client.Up() {
		return noop, nil
	}
	if !spawn {
		return noop, errAPIOff
	}
	handle, startErr := launcher.Start(repoRoot)
	if startErr != nil {
		return noop, startErr
	}
	deadline := time.Now().Add(wait)
	for time.Now().Before(deadline) {
		if client.Up() {
			return func() { launcher.Stop(handle) }, nil
		}
		time.Sleep(100 * time.Millisecond)
	}
	// Não respondeu a tempo: ainda devolve `stop` para encerrar o processo que subimos.
	return func() { launcher.Stop(handle) }, errAPITimeout
}

type apiError string

func (e apiError) Error() string { return string(e) }

const (
	errAPIOff     apiError = "API do observatório fora do ar. Suba-a com: bun src/server.ts (ou use --spawn)"
	errAPITimeout apiError = "API do observatório não respondeu a tempo depois de subir o servidor"
)
