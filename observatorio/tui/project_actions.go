// Ações sobre um projeto a partir da lista de projetos (ADR-0039 do hx): `d` esquece o projeto (os
// runs ficam no disco), `D` esquece e apaga os runs (só .ai/runs; o código não é tocado) e `H` abre
// a lista de ocultos, onde Enter mostra o projeto de novo. Toda pergunta tem padrão N. A TUI só
// chama a API (DELETE /api/projects/<nome>[?runs=1&force=1], POST …/show, GET ?hidden=1); quem
// decide e executa é o hx (`hx projects rm|show`), chamado pelo servidor.
package main

import (
	"fmt"
	"net/http"
	"net/url"
	"strings"

	tea "github.com/charmbracelet/bubbletea"
)

// HiddenProjects lê `GET /api/projects?hidden=1`.
func (c *Client) HiddenProjects() ([]Project, error) {
	var out []Project
	if err := c.get("/api/projects?hidden=1", &out); err != nil {
		return nil, err
	}
	return out, nil
}

// ProjectAction esquece (`rm`, com `runs` e `force` opcionais) ou mostra de novo (`show`) o
// projeto. Recusa do hx (409) volta como ActionResult com OK=false.
func (c *Client) ProjectAction(project, action string, runs, force bool) (ActionResult, error) {
	path := "/api/projects/" + url.PathEscape(project)
	switch action {
	case "rm":
		q := url.Values{}
		if runs {
			q.Set("runs", "1")
			if force {
				q.Set("force", "1")
			}
		}
		if len(q) > 0 {
			path += "?" + q.Encode()
		}
		return c.action(http.MethodDelete, path)
	case "show":
		return c.action(http.MethodPost, path+"/show")
	}
	return ActionResult{}, fmt.Errorf("ação desconhecida: %s", action)
}

type projectActionMsg struct {
	project string
	action  string
	result  ActionResult
	err     error
}

func projectActionCmd(c *Client, project, action string, runs, force bool) tea.Cmd {
	return func() tea.Msg {
		r, err := c.ProjectAction(project, action, runs, force)
		return projectActionMsg{project: project, action: action, result: r, err: err}
	}
}

type hiddenProjectsMsg struct {
	projects []Project
	err      error
}

func fetchHiddenCmd(c *Client) tea.Cmd {
	return func() tea.Msg {
		ps, err := c.HiddenProjects()
		return hiddenProjectsMsg{projects: ps, err: err}
	}
}

// pendingProject: `d` ou `D` apertado na lista de projetos, esperando y/N.
type pendingProject struct {
	name string
	runs int
	// live: runs vivos (rodando ou pausados) do projeto; com `D`, confirmá-los pede a 2ª pergunta.
	live int
	// deleteRuns: `D` (apagar os runs também).
	deleteRuns bool
	// second: a 1ª confirmação já veio; esta é a de interromper os runs vivos (force).
	second bool
}

// hiddenState: a lista de projetos ocultos (`H`), sobre a tela principal.
type hiddenState struct {
	list   []Project
	idx    int
	loaded bool
	err    error
}

// projectRunCounts: runs e runs vivos do projeto, pelo cache da lista de runs (ou o total da API).
func (m model) projectRunCounts(p Project) (total, live int) {
	runs, ok := m.runsByProject[p.Name]
	if !ok {
		return p.Runs, 0
	}
	for _, r := range runs {
		if runIsLive(r) {
			live++
		}
	}
	return len(runs), live
}

func plural(n int, one, many string) string {
	if n == 1 {
		return fmt.Sprintf("%d %s", n, one)
	}
	return fmt.Sprintf("%d %s", n, many)
}

// onProjectActionKey trata `d`, `D` e `H` com o foco na lista de projetos; ok=false se a tecla não é dela.
func (m model) onProjectActionKey(key string) (model, tea.Cmd, bool) {
	switch key {
	case "H":
		m.hidden = &hiddenState{}
		m.actionNote = ""
		return m, fetchHiddenCmd(m.client), true
	case "d", "D":
		p, ok := m.currentProject()
		if !ok {
			return m, nil, true
		}
		total, live := m.projectRunCounts(p)
		m.confirmProject = &pendingProject{name: p.Name, runs: total, live: live, deleteRuns: key == "D"}
		m.actionNote = ""
		return m, nil, true
	}
	return m, nil, false
}

// onConfirmProjectKey: só `y`/`Y` segue; qualquer outra tecla cancela (padrão N). Com `D` e runs
// vivos, o 1º `y` leva à 2ª pergunta e só o 2º `y` manda force=1.
func (m model) onConfirmProjectKey(key string) (tea.Model, tea.Cmd) {
	pp := m.confirmProject
	m.confirmProject = nil
	if pp == nil {
		return m, nil
	}
	if key != "y" && key != "Y" {
		m.actionNote = "remover projeto cancelado"
		return m, nil
	}
	if pp.deleteRuns && pp.live > 0 && !pp.second {
		next := *pp
		next.second = true
		m.confirmProject = &next
		return m, nil
	}
	if pp.deleteRuns {
		m.actionNote = "apagando os runs de " + pp.name + "…"
	} else {
		m.actionNote = "removendo " + pp.name + " do observatório…"
	}
	return m, projectActionCmd(m.client, pp.name, "rm", pp.deleteRuns, pp.deleteRuns && pp.live > 0)
}

// projectPrompt: a pergunta pendente de `d`/`D`; "" sem nenhuma.
func (m model) projectPrompt() string {
	pp := m.confirmProject
	if pp == nil {
		return ""
	}
	runs := plural(pp.runs, "run", "runs")
	if !pp.deleteRuns {
		rest := fmt.Sprintf("Os %s ficam no disco.", runs)
		if pp.runs == 1 {
			rest = "O único run fica no disco."
		}
		return fmt.Sprintf("Remover %q do observatório? %s [y/N]", pp.name, rest)
	}
	if pp.second {
		return fmt.Sprintf("Confirma: interromper %s de %q e apagar tudo? [y/N]", plural(pp.live, "run vivo", "runs vivos"), pp.name)
	}
	q := fmt.Sprintf("Remover %q e APAGAR os %s (só .ai/runs; o código do projeto não é tocado)?", pp.name, runs)
	if pp.live > 0 {
		q += " " + plural(pp.live, "run vivo será interrompido", "runs vivos serão interrompidos") + "."
	}
	return q + " [y/N]"
}

func (m model) onProjectAction(msg projectActionMsg) (tea.Model, tea.Cmd) {
	switch {
	case msg.err != nil:
		m.actionNote = "erro: " + msg.err.Error()
	case msg.result.OK:
		m.actionNote = msg.result.Message
	default:
		m.actionNote = "recusado: " + msg.result.Message
	}
	cmds := []tea.Cmd{fetchProjectsCmd(m.client)}
	if msg.err == nil && msg.result.OK {
		delete(m.runsByProject, msg.project)
		delete(m.runsErr, msg.project)
		if msg.action == "show" {
			cmds = append(cmds, fetchRunsCmd(m.client, msg.project))
		}
	}
	if m.hidden != nil {
		cmds = append(cmds, fetchHiddenCmd(m.client))
	}
	return m, tea.Batch(cmds...)
}

func (m model) onHiddenProjects(msg hiddenProjectsMsg) (tea.Model, tea.Cmd) {
	if m.hidden == nil {
		return m, nil
	}
	h := *m.hidden
	h.loaded = true
	h.err = msg.err
	if msg.err == nil {
		h.list = msg.projects
	}
	h.idx = clampIdx(h.idx, len(h.list))
	m.hidden = &h
	return m, nil
}

// onHiddenKey: j/k movem, Enter mostra o projeto de novo, Esc/H/q fecham a lista.
func (m model) onHiddenKey(key string) (tea.Model, tea.Cmd) {
	h := *m.hidden
	switch key {
	case "ctrl+c":
		return m, tea.Quit
	case "esc", "H", "q", "backspace":
		m.hidden = nil
		return m, nil
	case "j", "down":
		h.idx = clampIdx(h.idx+1, len(h.list))
	case "k", "up":
		h.idx = clampIdx(h.idx-1, len(h.list))
	case "r":
		m.hidden = &h
		return m, fetchHiddenCmd(m.client)
	case "enter", "s":
		if len(h.list) == 0 {
			return m, nil
		}
		p := h.list[clampIdx(h.idx, len(h.list))]
		m.actionNote = "mostrando " + p.Name + "…"
		m.hidden = &h
		return m, projectActionCmd(m.client, p.Name, "show", false, false)
	}
	m.hidden = &h
	return m, nil
}

// renderHidden: a lista de ocultos, no lugar dos painéis.
func (m model) renderHidden() string {
	h := m.hidden
	lines := []string{styleHeader.Render("observatório › projetos ocultos"), ""}
	switch {
	case !h.loaded:
		lines = append(lines, styleDim.Render("carregando…"))
	case h.err != nil:
		lines = append(lines, styleFailed.Render("erro: "+h.err.Error()))
	case len(h.list) == 0:
		lines = append(lines, styleDim.Render("(nenhum projeto oculto)"))
	default:
		for i, p := range h.list {
			line := fmt.Sprintf("%-24s %6s  %s", truncate(p.Name, 24), plural(p.Runs, "run", "runs"), p.Root)
			line = truncate(line, m.width-2)
			if i == h.idx {
				line = styleSelected.Render("▸ " + line)
			} else {
				line = "  " + line
			}
			lines = append(lines, line)
		}
	}
	lines = append(lines, "")
	if m.actionNote != "" {
		lines = append(lines, truncate(m.actionNote, m.width))
	}
	lines = append(lines, styleDim.Render(truncate("j/k mover · Enter mostrar de novo no observatório · r recarregar · Esc/H voltar", m.width)))
	return strings.Join(lines, "\n")
}
