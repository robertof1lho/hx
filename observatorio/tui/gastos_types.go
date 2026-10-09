// Tipos e cliente do relatório "Gastos" (GET /api/gastos, GET/POST /api/gastos/resumo, GET
// /api/gastos/resumos) e das sessões do Claude Code ligadas aos runs (GET /api/cc-sessions;
// ADR-0040 do hx).
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"time"
)

// OrigemUso: o gasto de um modelo dividido por query_source do Claude Code (OpenTelemetry).
type OrigemUso struct {
	Usd    float64 `json:"usd"`
	Tokens float64 `json:"tokens"`
}

type PorOrigem struct {
	Main      OrigemUso `json:"main"`
	Subagent  OrigemUso `json:"subagent"`
	Auxiliary OrigemUso `json:"auxiliary"`
}

// GastosModelo: uma linha da tabela por modelo. Origem "cc" com fonte "otel" traz tokens reais por
// modelo do OpenTelemetry; com fonte "statusline" é o Claude Code inteiro no modelo da sessão.
type GastosModelo struct {
	Modelo       string     `json:"modelo"`
	Origem       string     `json:"origem"`
	Fonte        string     `json:"fonte"`
	PorOrigem    *PorOrigem `json:"porOrigem"`
	Usd          float64    `json:"usd"`
	Chamadas     *int       `json:"chamadas"`
	Tokens       *int       `json:"tokens"`
	CacheHitRate *float64   `json:"cacheHitRate"`
	SerieHoras   []float64  `json:"serieHoras"`
	Nota         string     `json:"nota"`
}

type RunCaro struct {
	Projeto string  `json:"projeto"`
	RunID   string  `json:"runId"`
	Outcome string  `json:"outcome"`
	Usd     float64 `json:"usd"`
}

type GastosReport struct {
	Periodo  string  `json:"periodo"`
	GeradoEm string  `json:"geradoEm"`
	Desde    *string `json:"desde"`
	Total    struct {
		Usd   float64 `json:"usd"`
		CcUsd float64 `json:"ccUsd"`
		HxUsd float64 `json:"hxUsd"`
	} `json:"total"`
	Delta struct {
		Usd   *float64 `json:"usd"`
		Desde *string  `json:"desde"`
		Em    *string  `json:"em"`
		Ref   string   `json:"ref"`
	} `json:"delta"`
	Cc struct {
		Sessoes   int      `json:"sessoes"`
		Modelos   []string `json:"modelos"`
		Efforts   []string `json:"efforts"`
		ApiMs     float64  `json:"apiMs"`
		DuracaoMs float64  `json:"duracaoMs"`
		Usd       float64  `json:"usd"`
	} `json:"cc"`
	Hx struct {
		Runs        int            `json:"runs"`
		PorDesfecho map[string]int `json:"porDesfecho"`
		Usd         float64        `json:"usd"`
		Tokens      int            `json:"tokens"`
	} `json:"hx"`
	PorModelo   []GastosModelo `json:"porModelo"`
	MaisCaros   []RunCaro      `json:"maisCaros"`
	Desperdicio struct {
		Usd   float64 `json:"usd"`
		Runs  int     `json:"runs"`
		PctHx float64 `json:"pctHx"`
	} `json:"desperdicio"`
}

type Sugestao struct {
	Texto  string `json:"texto"`
	Porque string `json:"porque"`
}

type ResumoTotais struct {
	Usd            float64 `json:"usd"`
	DesperdicioUsd float64 `json:"desperdicioUsd"`
}

type ResumoEntry struct {
	ID        int          `json:"id"`
	At        string       `json:"at"`
	Periodo   string       `json:"periodo"`
	Totais    ResumoTotais `json:"totais"`
	Resumo    string       `json:"resumo"`
	Sugestoes []Sugestao   `json:"sugestoes"`
	Modelo    string       `json:"modelo"`
	Cortes    []string     `json:"cortes"`
}

type MemoriaEntry struct {
	ID    int    `json:"id"`
	At    string `json:"at"`
	Cobre [2]int `json:"cobre"`
	Texto string `json:"texto"`
}

type ResumoResp struct {
	Dados   GastosReport  `json:"dados"`
	Modelo  *string       `json:"modelo"`
	Resumo  *ResumoEntry  `json:"resumo"`
	Motivo  *string       `json:"motivo"`
	Cache   bool          `json:"cache"`
	Memoria *MemoriaEntry `json:"memoria"`
}

type ResumosHist struct {
	Memoria *MemoriaEntry `json:"memoria"`
	Resumos []ResumoEntry `json:"resumos"`
}

// --- sessões do Claude Code ---------------------------------------------------------------

type CcPoint struct {
	At         string  `json:"at"`
	CostUsd    float64 `json:"costUsd"`
	DurationMs float64 `json:"durationMs"`
}

// CcSessionBlock: o bloco `ccSession` do detalhe do run.
type CcSessionBlock struct {
	SessionID       string   `json:"sessionId"`
	SessionName     *string  `json:"sessionName"`
	Model           *string  `json:"model"`
	Effort          *string  `json:"effort"`
	Version         *string  `json:"version"`
	PermissionMode  *string  `json:"permissionMode"`
	SessionCostUsd  *float64 `json:"sessionCostUsd"`
	AtLink          *CcPoint `json:"atLink"`
	AtEnd           *CcPoint `json:"atEnd"`
	Live            bool     `json:"live"`
	DeltaUsd        *float64 `json:"deltaUsd"`
	DeltaDurationMs *float64 `json:"deltaDurationMs"`
}

type CcLinkedRun struct {
	RunID      string   `json:"runId"`
	Projeto    *string  `json:"projeto"`
	LinkedAt   string   `json:"linkedAt"`
	Outcome    string   `json:"outcome"`
	Usd        float64  `json:"usd"`
	CcDeltaUsd *float64 `json:"ccDeltaUsd"`
}

// CcModeloUso: uso de um modelo numa sessão do Claude Code (OTel: real; statusline: totais da sessão).
type CcModeloUso struct {
	Modelo string  `json:"modelo"`
	Fonte  string  `json:"fonte"`
	Usd    float64 `json:"usd"`
	Tokens struct {
		Entrada      int `json:"entrada"`
		Saida        int `json:"saida"`
		CacheLeitura int `json:"cacheLeitura"`
		CacheCriacao int `json:"cacheCriacao"`
	} `json:"tokens"`
	CacheHitRate *float64   `json:"cacheHitRate"`
	PorOrigem    *PorOrigem `json:"porOrigem"`
}

type CcSession struct {
	ID          string  `json:"id"`
	Nome        *string `json:"nome"`
	ProjectDir  *string `json:"projectDir"`
	Modelo      *string `json:"modelo"`
	ModeloNome  *string `json:"modeloNome"`
	Effort      *string `json:"effort"`
	Version     *string `json:"version"`
	CustoUsd    float64 `json:"custoUsd"`
	DuracaoMs   float64 `json:"duracaoMs"`
	DuracaoApiM float64 `json:"duracaoApiMs"`
	Tokens      struct {
		Entrada      int      `json:"entrada"`
		Saida        int      `json:"saida"`
		CacheLeitura int      `json:"cacheLeitura"`
		ContextoPct  *float64 `json:"contextoPct"`
	} `json:"tokens"`
	Linhas struct {
		Adicionadas int `json:"adicionadas"`
		Removidas   int `json:"removidas"`
	} `json:"linhas"`
	Fonte        string        `json:"fonte"`
	Modelos      []CcModeloUso `json:"modelos"`
	Fim          *string       `json:"fim"`
	AtualizadoEm string        `json:"atualizadoEm"`
	Runs         []CcLinkedRun `json:"runs"`
	HxUsd        float64       `json:"hxUsd"`
	TotalUsd     float64       `json:"totalUsd"`
}

// --- cliente ---------------------------------------------------------------------------------

// resumoTimeout: gerar o resumo chama um modelo (com reservas e uma segunda tentativa).
const resumoTimeout = 150 * time.Second

func (c *Client) Gastos(periodo, since string) (GastosReport, error) {
	var out GastosReport
	err := c.get("/api/gastos?period="+url.QueryEscape(periodo)+"&since="+url.QueryEscape(since), &out)
	return out, err
}

// SaveVisita grava o total de cada período na saída da TUI (a "última vez que abri" da próxima).
func (c *Client) SaveVisita(totais map[string]float64) error {
	body, err := json.Marshal(map[string]any{"totais": totais})
	if err != nil {
		return err
	}
	req, err := http.NewRequest(http.MethodPost, c.BaseURL+"/api/gastos/visita", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("x-observatorio-acao", "1")
	req.Header.Set("content-type", "application/json")
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	io.Copy(io.Discard, resp.Body)
	if resp.StatusCode != 200 {
		return fmt.Errorf("visita: status %d", resp.StatusCode)
	}
	return nil
}

// Resumo: GET (automático: o servidor só chama o modelo quando o total andou mais que o limiar)
// ou POST (`r`; `force` = `R`, ignora o cache por hash).
func (c *Client) Resumo(periodo, since string, gerar, force bool) (ResumoResp, error) {
	path := "/api/gastos/resumo?period=" + url.QueryEscape(periodo) + "&since=" + url.QueryEscape(since)
	if !gerar {
		var out ResumoResp
		slow := &http.Client{Timeout: resumoTimeout, Transport: c.HTTP.Transport}
		err := (&Client{BaseURL: c.BaseURL, HTTP: slow}).get(path, &out)
		return out, err
	}
	if force {
		path += "&force=1"
	}
	req, err := http.NewRequest(http.MethodPost, c.BaseURL+path, nil)
	if err != nil {
		return ResumoResp{}, err
	}
	req.Header.Set("x-observatorio-acao", "1")
	slow := &http.Client{Timeout: resumoTimeout, Transport: c.HTTP.Transport}
	resp, err := slow.Do(req)
	if err != nil {
		return ResumoResp{}, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return ResumoResp{}, err
	}
	if resp.StatusCode != 200 {
		return ResumoResp{}, fmt.Errorf("%s: status %d: %s", path, resp.StatusCode, string(body))
	}
	var out ResumoResp
	if err := json.Unmarshal(body, &out); err != nil {
		return ResumoResp{}, fmt.Errorf("%s: resposta inválida: %w", path, err)
	}
	return out, nil
}

func (c *Client) Resumos(periodo string) (ResumosHist, error) {
	var out ResumosHist
	err := c.get("/api/gastos/resumos?period="+url.QueryEscape(periodo), &out)
	return out, err
}

func (c *Client) CcSessions() ([]CcSession, error) {
	var out []CcSession
	err := c.get("/api/cc-sessions", &out)
	return out, err
}
