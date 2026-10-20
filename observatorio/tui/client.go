// Cliente HTTP da API do observatório (src/server.ts). Só leitura, sem estado.
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"time"
)

const DefaultAPIURL = "http://127.0.0.1:4317"

// Client fala com a API do observatório. HTTP é injetável para testes.
type Client struct {
	BaseURL string
	HTTP    *http.Client
}

// NewClient cria um cliente com timeout curto (a TUI não deve travar esperando a rede).
func NewClient(baseURL string) *Client {
	return &Client{BaseURL: baseURL, HTTP: &http.Client{Timeout: 5 * time.Second}}
}

func (c *Client) get(path string, out interface{}) error {
	resp, err := c.HTTP.Get(c.BaseURL + path)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return err
	}
	if resp.StatusCode != 200 {
		return fmt.Errorf("%s: status %d: %s", path, resp.StatusCode, string(body))
	}
	if err := json.Unmarshal(body, out); err != nil {
		return fmt.Errorf("%s: resposta inválida: %w", path, err)
	}
	return nil
}

// Aggregates lê `GET /api/aggregates?dias=N` (todos os projetos).
func (c *Client) Aggregates(dias int) (Aggregates, error) {
	return c.AggregatesProjeto(dias, "")
}

// AggregatesProjeto lê `GET /api/aggregates?dias=N&projeto=<nome>`; projeto "" = o geral.
func (c *Client) AggregatesProjeto(dias int, projeto string) (Aggregates, error) {
	var out Aggregates
	path := "/api/aggregates?dias=" + strconv.Itoa(dias)
	if projeto != "" {
		path += "&projeto=" + url.QueryEscape(projeto)
	}
	if err := c.get(path, &out); err != nil {
		return Aggregates{}, err
	}
	return out, nil
}

// Alerts lê `GET /api/alerts`.
func (c *Client) Alerts() ([]Alert, error) {
	var out []Alert
	if err := c.get("/api/alerts", &out); err != nil {
		return nil, err
	}
	return out, nil
}

// Projects lê `GET /api/projects`.
func (c *Client) Projects() ([]Project, error) {
	var out []Project
	if err := c.get("/api/projects", &out); err != nil {
		return nil, err
	}
	return out, nil
}

// Runs lê `GET /api/projects/:name/runs`.
func (c *Client) Runs(project string) ([]RunSummary, error) {
	var out []RunSummary
	path := "/api/projects/" + url.PathEscape(project) + "/runs"
	if err := c.get(path, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// RunDetail lê `GET /api/projects/:name/runs/:runId`.
func (c *Client) RunDetail(project, runID string) (RunDetail, error) {
	var out RunDetail
	path := "/api/projects/" + url.PathEscape(project) + "/runs/" + url.PathEscape(runID)
	if err := c.get(path, &out); err != nil {
		return RunDetail{}, err
	}
	return out, nil
}

// EventPayload lê `GET /api/projects/:name/runs/:runId/events/:seq[?full=1]`.
func (c *Client) EventPayload(project, runID string, seq int, full bool) (EventPayload, error) {
	var out EventPayload
	path := "/api/projects/" + url.PathEscape(project) + "/runs/" + url.PathEscape(runID) +
		"/events/" + strconv.Itoa(seq)
	if full {
		path += "?full=1"
	}
	if err := c.get(path, &out); err != nil {
		return EventPayload{}, err
	}
	return out, nil
}

// Conversation lê `GET /api/projects/:name/runs/:runId/conversation` (aba "conversa").
func (c *Client) Conversation(project, runID string) (Conversation, error) {
	var out Conversation
	path := "/api/projects/" + url.PathEscape(project) + "/runs/" + url.PathEscape(runID) + "/conversation"
	if err := c.get(path, &out); err != nil {
		return Conversation{}, err
	}
	return out, nil
}

// Evals lê `GET /api/evals` (mais novo primeiro).
func (c *Client) Evals() ([]EvalListItem, error) {
	var out []EvalListItem
	if err := c.get("/api/evals", &out); err != nil {
		return nil, err
	}
	return out, nil
}

// Eval lê `GET /api/evals/:id`.
func (c *Client) Eval(id string) (EvalDetail, error) {
	var out EvalDetail
	if err := c.get("/api/evals/"+url.PathEscape(id), &out); err != nil {
		return EvalDetail{}, err
	}
	return out, nil
}

// EvalsCompare lê `GET /api/evals/compare?a=&b=`.
func (c *Client) EvalsCompare(a, b string) (EvalCompare, error) {
	var out EvalCompare
	path := "/api/evals/compare?a=" + url.QueryEscape(a) + "&b=" + url.QueryEscape(b)
	if err := c.get(path, &out); err != nil {
		return EvalCompare{}, err
	}
	return out, nil
}

// Up verifica se a API responde (qualquer resposta HTTP, mesmo erro, conta como "de pé";
// só a falha de conexão conta como fora do ar).
func (c *Client) Up() bool {
	resp, err := c.HTTP.Get(c.BaseURL + "/api/projects")
	if err != nil {
		return false
	}
	resp.Body.Close()
	return true
}
