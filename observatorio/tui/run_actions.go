// Ações sobre um run a partir da TUI: `p` pausa/continua e `d` apaga (com confirmação y/N), na
// lista de runs e no detalhe. A TUI só chama a API (POST …/pause, POST …/continue,
// DELETE …/runs/<id>[?force=1]); quem decide e executa é o hx, chamado pelo servidor.
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"time"

	tea "github.com/charmbracelet/bubbletea"
)

// actionTimeout: apagar com --force espera o run parar (até ~40 s no hx); a leitura segue com 5 s.
const actionTimeout = 90 * time.Second

// ActionResult é a resposta `{ ok, message }` das rotas de ação.
type ActionResult struct {
	OK      bool   `json:"ok"`
	Message string `json:"message"`
}

// RunAction faz a ação `pause`, `continue` ou `delete` sobre o run. Recusa do hx (409) não é
// erro de transporte: volta como ActionResult com OK=false e a mensagem do hx.
func (c *Client) RunAction(project, runID, action string, force bool) (ActionResult, error) {
	path := "/api/projects/" + url.PathEscape(project) + "/runs/" + url.PathEscape(runID)
	method := http.MethodPost
	switch action {
	case "pause", "continue":
		path += "/" + action
	case "delete":
		method = http.MethodDelete
		if force {
			path += "?force=1"
		}
	default:
		return ActionResult{}, fmt.Errorf("ação desconhecida: %s", action)
	}
	return c.action(method, path)
}

// action manda uma rota de ação (POST/DELETE) com o cabeçalho exigido e lê `{ ok, message }`.
func (c *Client) action(method, path string) (ActionResult, error) {
	req, err := http.NewRequest(method, c.BaseURL+path, nil)
	if err != nil {
		return ActionResult{}, err
	}
	// A API só aceita ação com este cabeçalho (src/server.ts ACTION_HEADER): barra o POST simples
	// que um site aberto no navegador mandaria para a porta local.
	req.Header.Set("x-observatorio-acao", "1")
	hc := &http.Client{Timeout: actionTimeout}
	if c.HTTP != nil {
		hc.Transport = c.HTTP.Transport
	}
	resp, err := hc.Do(req)
	if err != nil {
		return ActionResult{}, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return ActionResult{}, err
	}
	var out struct {
		OK      bool   `json:"ok"`
		Message string `json:"message"`
		Error   string `json:"error"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return ActionResult{}, fmt.Errorf("%s: status %d: %s", path, resp.StatusCode, string(body))
	}
	msg := out.Message
	if msg == "" {
		msg = out.Error
	}
	return ActionResult{OK: out.OK && resp.StatusCode == 200, Message: msg}, nil
}

type runActionMsg struct {
	project string
	runID   string
	action  string
	result  ActionResult
	err     error
}

func runActionCmd(c *Client, project, runID, action string, force bool) tea.Cmd {
	return func() tea.Msg {
		r, err := c.RunAction(project, runID, action, force)
		return runActionMsg{project: project, runID: runID, action: action, result: r, err: err}
	}
}

// pendingDelete: o `d` foi apertado e a TUI espera o y/N.
type pendingDelete struct {
	project string
	runID   string
	// live: o run está rodando ou pausado; confirmar o interrompe antes (force).
	live bool
}

// runIsLive: o run ainda tem processo (em andamento ou pausado).
func runIsLive(r RunSummary) bool {
	return r.Outcome == "running" || r.Paused
}

// onRunActionKey trata `p` e `d` sobre o run selecionado; ok=false quando a tecla não é dela.
func (m model) onRunActionKey(key string) (model, tea.Cmd, bool) {
	if key != "p" && key != "d" {
		return m, nil, false
	}
	p, okP := m.currentProject()
	r, okR := m.currentRun()
	if !okP || !okR {
		return m, nil, true
	}
	if key == "d" {
		m.confirmDelete = &pendingDelete{project: p.Name, runID: r.RunID, live: runIsLive(r)}
		m.actionNote = ""
		return m, nil, true
	}
	switch {
	case r.Paused:
		m.actionNote = "continuando " + r.RunID + "…"
		return m, runActionCmd(m.client, p.Name, r.RunID, "continue", false), true
	case r.Outcome == "running":
		m.actionNote = "pausando " + r.RunID + "…"
		return m, runActionCmd(m.client, p.Name, r.RunID, "pause", false), true
	default:
		m.actionNote = "run " + r.RunID + " não está rodando: nada a pausar"
		return m, nil, true
	}
}

// onConfirmDeleteKey: só `y`/`Y` apaga; qualquer outra tecla cancela (padrão N).
func (m model) onConfirmDeleteKey(key string) (tea.Model, tea.Cmd) {
	pd := m.confirmDelete
	m.confirmDelete = nil
	if pd == nil {
		return m, nil
	}
	if key != "y" && key != "Y" {
		m.actionNote = "apagar cancelado"
		return m, nil
	}
	m.actionNote = "apagando " + pd.runID + "…"
	return m, runActionCmd(m.client, pd.project, pd.runID, "delete", pd.live)
}

func (m model) onRunAction(msg runActionMsg) (tea.Model, tea.Cmd) {
	switch {
	case msg.err != nil:
		m.actionNote = "erro: " + msg.err.Error()
	case msg.result.OK:
		m.actionNote = msg.result.Message
	default:
		m.actionNote = "recusado: " + msg.result.Message
	}
	if msg.err == nil && msg.result.OK && msg.action == "delete" && m.screen == screenDetail && m.currentRunID() == msg.runID {
		m = m.leaveDetail()
	}
	return m, fetchRunsCmd(m.client, msg.project)
}

// confirmPrompt: a pergunta do `d`, na linha de rodapé.
func (m model) confirmPrompt() string {
	pd := m.confirmDelete
	if pd == nil {
		return ""
	}
	if pd.live {
		return "apagar o run " + pd.runID + "? Ele ainda está vivo e será interrompido antes. (y/N)"
	}
	return "apagar o run " + pd.runID + " (trace, report e snapshot)? (y/N)"
}

// actionLine: a pergunta pendente (de um run ou de um projeto) ou o resultado da última ação; ""
// sem nada a mostrar.
func (m model) actionLine() string {
	if p := m.projectPrompt(); p != "" {
		return styleFailed.Render(truncate(p, m.width))
	}
	if p := m.confirmPrompt(); p != "" {
		return styleFailed.Render(truncate(p, m.width))
	}
	if m.actionNote != "" {
		return truncate(m.actionNote, m.width)
	}
	return ""
}
