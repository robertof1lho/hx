// TUI do observatório em Bubble Tea (Go). Esqueleto: a F3d (hx) implementa as telas.
// Os dados vêm da API HTTP do observatório (src/server.ts): esta TUI não lê arquivos de run.
package main

import (
	"fmt"
	"os"

	_ "github.com/charmbracelet/bubbles/table"
	tea "github.com/charmbracelet/bubbletea"
	_ "github.com/charmbracelet/lipgloss"
)

type model struct{}

func (model) Init() tea.Cmd { return nil }
func (m model) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	if k, ok := msg.(tea.KeyMsg); ok && k.String() == "q" {
		return m, tea.Quit
	}
	return m, nil
}
func (model) View() string { return "observatório (esqueleto) — q sai\n" }

func main() {
	if _, err := tea.NewProgram(model{}).Run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
