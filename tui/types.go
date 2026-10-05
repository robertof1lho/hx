// Tipos que espelham os formatos JSON reais da API do observatório (src/server.ts,
// src/sources/runs.ts, src/sources/timeline.ts). Não inventa campos.
package main

// Project é um item de `GET /api/projects`.
type Project struct {
	Name string `json:"name"`
	Runs int    `json:"runs"`
}

// RunSummary é um item de `GET /api/projects/:name/runs` (e o campo `summary` de
// `GET /api/projects/:name/runs/:runId`).
type RunSummary struct {
	RunID         string   `json:"runId"`
	Task          string   `json:"task"`
	Outcome       string   `json:"outcome"`
	Phases        []string `json:"phases"`
	UsdEquivalent float64  `json:"usdEquivalent"`
	Tokens        int      `json:"tokens"`
	CacheHitRate  float64  `json:"cacheHitRate"`
	ElapsedS      float64  `json:"elapsedS"`
	StartedAt     *string  `json:"startedAt"`
	EndedAt       *string  `json:"endedAt"`
	// LastEventAt: horário (ISO) do último evento do run; base do estado "parado".
	LastEventAt  *string  `json:"lastEventAt"`
	FailureClass *string  `json:"failureClass"`
	Warnings     []string `json:"warnings"`
}

// TimelineEvent é um item de `timeline` em `GET /api/projects/:name/runs/:runId`.
type TimelineEvent struct {
	Seq    int    `json:"seq"`
	Ts     string `json:"ts"`
	Kind   string `json:"kind"`
	Agent  string `json:"agent,omitempty"`
	Detail string `json:"detail"`
}

// RunDetail é o corpo de `GET /api/projects/:name/runs/:runId`.
type RunDetail struct {
	Summary  RunSummary      `json:"summary"`
	Timeline []TimelineEvent `json:"timeline"`
}
