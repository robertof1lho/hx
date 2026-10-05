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

// PayloadEventInfo é o campo `event` de `GET /api/projects/:name/runs/:runId/events/:seq`.
type PayloadEventInfo struct {
	Seq       int     `json:"seq"`
	Ts        string  `json:"ts"`
	Agent     string  `json:"agent"`
	Model     string  `json:"model"`
	Iteration int     `json:"iteration"`
	InTokens  int     `json:"inTokens"`
	OutTokens int     `json:"outTokens"`
	Usd       float64 `json:"usd"`
}

// PayloadSystem é o prompt de sistema de uma llm_call.
type PayloadSystem struct {
	Chars int    `json:"chars"`
	Text  string `json:"text"`
}

// PayloadMessage é uma mensagem da conversa enviada ao modelo.
type PayloadMessage struct {
	Role       string `json:"role"`
	Content    string `json:"content"`
	Name       string `json:"name,omitempty"`
	ToolCallID string `json:"tool_call_id,omitempty"`
}

// PayloadToolCall é uma ferramenta pedida pelo modelo (arguments já vem formatado).
type PayloadToolCall struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Arguments string `json:"arguments"`
}

// EventPayload é o corpo de `GET /api/projects/:name/runs/:runId/events/:seq[?full=1]`:
// llm_call (system, newMessages, output, toolCalls, messages com full=1), tool_call (tool,
// args, result, truncated) ou só `event`. `payload: false` = run gravado sem payloads.
type EventPayload struct {
	Payload            *bool             `json:"payload,omitempty"`
	Event              PayloadEventInfo  `json:"event"`
	System             *PayloadSystem    `json:"system,omitempty"`
	NewMessages        []PayloadMessage  `json:"newMessages,omitempty"`
	PreviousSeq        *int              `json:"previousSeq"`
	ConversationLength int               `json:"conversationLength"`
	Output             string            `json:"output"`
	ToolCalls          []PayloadToolCall `json:"toolCalls,omitempty"`
	Messages           []PayloadMessage  `json:"messages,omitempty"`
	Tool               string            `json:"tool,omitempty"`
	Args               string            `json:"args,omitempty"`
	Result             string            `json:"result,omitempty"`
	Truncated          bool              `json:"truncated,omitempty"`
	ToolCallID         string            `json:"toolCallId,omitempty"`
}

// RunDetail é o corpo de `GET /api/projects/:name/runs/:runId`.
type RunDetail struct {
	Summary  RunSummary      `json:"summary"`
	Timeline []TimelineEvent `json:"timeline"`
}
