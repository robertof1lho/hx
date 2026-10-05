// Comandos Bubble Tea que buscam dados na API (tui/client.go) e as mensagens que eles
// produzem. Cada busca roda numa goroutine própria do Bubble Tea (tea.Cmd) e nunca bloqueia
// o loop de eventos.
package main

import (
	"time"

	tea "github.com/charmbracelet/bubbletea"
)

type tickMsg struct{}

type projectsMsg struct {
	projects []Project
	err      error
}

type runsMsg struct {
	project string
	runs    []RunSummary
	err     error
}

type runDetailMsg struct {
	project string
	runID   string
	detail  RunDetail
	err     error
}

func tickCmd() tea.Cmd {
	return tea.Tick(refreshInterval, func(time.Time) tea.Msg { return tickMsg{} })
}

func fetchProjectsCmd(c *Client) tea.Cmd {
	return func() tea.Msg {
		ps, err := c.Projects()
		return projectsMsg{projects: ps, err: err}
	}
}

func fetchRunsCmd(c *Client, project string) tea.Cmd {
	return func() tea.Msg {
		rs, err := c.Runs(project)
		return runsMsg{project: project, runs: rs, err: err}
	}
}

func fetchDetailCmd(c *Client, project, runID string) tea.Cmd {
	return func() tea.Msg {
		d, err := c.RunDetail(project, runID)
		return runDetailMsg{project: project, runID: runID, detail: d, err: err}
	}
}
