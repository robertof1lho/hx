// TUI do observatório em Bubble Tea (Go). Os dados vêm da API HTTP do observatório
// (src/server.ts via tui/client.go): esta TUI não lê arquivos de run.
package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"time"

	tea "github.com/charmbracelet/bubbletea"
)

func main() {
	apiURL := flag.String("api", DefaultAPIURL, "URL da API do observatório")
	spawn := flag.Bool("spawn", true, "sobe a API se ela não responder (`bun src/server.ts`; no binário do hx, `hx observatorio serve`)")
	flag.Parse()

	client := NewClient(*apiURL)

	exe, err := os.Executable()
	repoRoot := "."
	if err == nil {
		repoRoot = repoRootFromTuiDir(filepath.Dir(exe))
	}

	stop, apiErr := EnsureAPI(client, serverLauncher(os.Getenv), repoRoot, *spawn, spawnWait)
	defer stop()

	m := newPainelModel(client, time.Now)
	m.apiErr = apiErr

	if _, err := tea.NewProgram(m).Run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
