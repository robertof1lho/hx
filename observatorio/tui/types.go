// Tipos que espelham os formatos JSON reais da API do observatório (src/server.ts,
// src/sources/runs.ts, src/sources/timeline.ts). Não inventa campos.
package main

// --- evals (GET /api/evals, /api/evals/:id, /api/evals/compare) ---------------------------

// EvalSummary: números agregados de um baseline. Campos ausentes viram nil ("—" na tela).
type EvalSummary struct {
	Attempts          int            `json:"attempts"`
	Valid             int            `json:"valid"`
	Pass1             *float64       `json:"pass1"`
	PassK             *float64       `json:"passK"`
	Passes            *int           `json:"passes"`
	UsdPerResolved    *float64       `json:"usdPerResolved"`
	TokensPerResolved *float64       `json:"tokensPerResolved"`
	TokensTotal       *float64       `json:"tokensTotal"`
	CacheHitRate      *float64       `json:"cacheHitRate"`
	IterationsMean    *float64       `json:"iterationsMean"`
	FailureClasses    map[string]int `json:"failureClasses"`
	Cases             []struct {
		Case string `json:"case"`
	} `json:"cases"`
}

// EvalListItem: um item de GET /api/evals (mais novo primeiro).
type EvalListItem struct {
	ID      string      `json:"id"`
	Hx      string      `json:"hx"`
	Suite   string      `json:"suite"`
	Repeat  int         `json:"repeat"`
	Ts      string      `json:"ts"`
	Summary EvalSummary `json:"summary"`
}

type EvalAttempt struct {
	Attempt      int      `json:"attempt"`
	Pass         bool     `json:"pass"`
	Outcome      string   `json:"outcome"`
	FailureClass *string  `json:"failureClass"`
	OracleExit   *int     `json:"oracleExit"`
	Usd          *float64 `json:"usd"`
	Iterations   *float64 `json:"iterations"`
	Tokens       *float64 `json:"tokens"`
}

type EvalCase struct {
	Case               string         `json:"case"`
	Tentativas         int            `json:"tentativas"`
	Passes             int            `json:"passes"`
	Pass1              *float64       `json:"pass1"`
	CustoMedio         *float64       `json:"custoMedio"`
	IteracoesMedia     *float64       `json:"iteracoesMedia"`
	Falhas             map[string]int `json:"falhas"`
	FerramentasComErro int            `json:"ferramentasComErro"`
	TentativasDetalhe  []EvalAttempt  `json:"tentativasDetalhe"`
}

// EvalDetail: GET /api/evals/:id.
type EvalDetail struct {
	EvalListItem
	Casos []EvalCase `json:"casos"`
}

// EvalDelta: valores A e B de uma métrica e a diferença B−A (qualquer um pode ser null).
type EvalDelta struct {
	A     *float64 `json:"a"`
	B     *float64 `json:"b"`
	Delta *float64 `json:"delta"`
}

type EvalRef struct {
	ID string `json:"id"`
	Hx string `json:"hx"`
	Ts string `json:"ts"`
}

type EvalCompareCase struct {
	Case               string    `json:"case"`
	Piorou             bool      `json:"piorou"`
	Pass1              EvalDelta `json:"pass1"`
	CustoMedio         EvalDelta `json:"custoMedio"`
	CustoPorResolvido  EvalDelta `json:"custoPorResolvido"`
	TokensPorResolvido EvalDelta `json:"tokensPorResolvido"`
	CacheHitRate       EvalDelta `json:"cacheHitRate"`
	IteracoesMedia     EvalDelta `json:"iteracoesMedia"`
}

type EvalCompareSummary struct {
	Pass1             EvalDelta `json:"pass1"`
	PassK             EvalDelta `json:"passK"`
	UsdPerResolved    EvalDelta `json:"usdPerResolved"`
	TokensPerResolved EvalDelta `json:"tokensPerResolved"`
	CacheHitRate      EvalDelta `json:"cacheHitRate"`
	IterationsMean    EvalDelta `json:"iterationsMean"`
}

// EvalCompare: GET /api/evals/compare?a=&b=.
type EvalCompare struct {
	A      EvalRef            `json:"a"`
	B      EvalRef            `json:"b"`
	Resumo EvalCompareSummary `json:"resumo"`
	Casos  []EvalCompareCase  `json:"casos"`
}

// DiaAgg é um item de `porDia` em `GET /api/aggregates`.
type DiaAgg struct {
	Dia        string  `json:"dia"`
	Usd        float64 `json:"usd"`
	Tokens     int     `json:"tokens"`
	Runs       int     `json:"runs"`
	Concluidos int     `json:"concluidos"`
	Falhos     int     `json:"falhos"`
}

// ModeloAgg é um item de `porModelo`; DuracaoMediaMs é nil quando o servidor manda null.
type ModeloAgg struct {
	Modelo         string   `json:"modelo"`
	Chamadas       int      `json:"chamadas"`
	Usd            float64  `json:"usd"`
	Tokens         int      `json:"tokens"`
	InTokens       int      `json:"inTokens"`
	CachedTokens   int      `json:"cachedTokens"`
	OutTokens      int      `json:"outTokens"`
	CacheHitRate   float64  `json:"cacheHitRate"`
	DuracaoMediaMs *float64 `json:"duracaoMediaMs"`
	Fallbacks      int      `json:"fallbacks"`
}

// PapelAgg é um item de `porPapel`.
type PapelAgg struct {
	Agente   string  `json:"agente"`
	Chamadas int     `json:"chamadas"`
	Usd      float64 `json:"usd"`
}

// ProjetoAgg é um item de `porProjeto`; TaxaFalha é nil sem run encerrado.
type ProjetoAgg struct {
	Projeto        string   `json:"projeto"`
	Runs           int      `json:"runs"`
	Usd            float64  `json:"usd"`
	RunsEncerrados int      `json:"runsEncerrados"`
	RunsFalhos     int      `json:"runsFalhos"`
	TaxaFalha      *float64 `json:"taxaFalha"`
}

// ErroFrequente é um item de `errosFrequentes`.
type ErroFrequente struct {
	Chave   string `json:"chave"`
	N       int    `json:"n"`
	Exemplo string `json:"exemplo"`
}

// Aggregates é a resposta de `GET /api/aggregates?dias=N[&projeto=<nome>]`. Os tipos das métricas de ferramentas,
// skills, agentes, erros, revisão, custo, bloqueios e portões estão em agregados_model.go.
type Aggregates struct {
	JanelaDias      int             `json:"janelaDias"`
	PorDia          []DiaAgg        `json:"porDia"`
	PorModelo       []ModeloAgg     `json:"porModelo"`
	PorPapel        []PapelAgg      `json:"porPapel"`
	PorProjeto      []ProjetoAgg    `json:"porProjeto"`
	Desfechos       map[string]int  `json:"desfechos"`
	ClassesDeFalha  map[string]int  `json:"classesDeFalha"`
	ErrosFrequentes []ErroFrequente `json:"errosFrequentes"`

	Ferramentas        []FerramentaAgg     `json:"ferramentas"`
	Skills             []SkillAgg          `json:"skills"`
	Agentes            []AgenteAgg         `json:"agentes"`
	TaxasErro          TaxasErroAgg        `json:"taxasErro"`
	AprovacaoPrimeira  AprovacaoAgg        `json:"aprovacaoPrimeira"`
	CustoPorConcluido  CustoConcluidoAgg   `json:"custoPorConcluido"`
	BloqueiosPorMotivo []BloqueioMotivoAgg `json:"bloqueiosPorMotivo"`
	Portoes            []PortaoAgg         `json:"portoes"`
}

// Alert é um item de `GET /api/alerts` (nivel: "critico" | "atencao"; desde: ISO).
type Alert struct {
	Nivel  string `json:"nivel"`
	Tipo   string `json:"tipo"`
	Alvo   string `json:"alvo"`
	Motivo string `json:"motivo"`
	Desde  string `json:"desde"`
}

// Project é um item de `GET /api/projects`.
type Project struct {
	Name string `json:"name"`
	Runs int    `json:"runs"`
	// Root: só na lista de ocultos (`GET /api/projects?hidden=1`).
	Root string `json:"root,omitempty"`
}

// RunSummary é um item de `GET /api/projects/:name/runs` (e o campo `summary` de
// `GET /api/projects/:name/runs/:runId`).
type RunSummary struct {
	RunID string `json:"runId"`
	// Name: nome curto do run (o gravado pelo hx, ou derivado da tarefa em run antigo); vazio em
	// API antiga — runName cai na tarefa.
	Name        string   `json:"name"`
	NameSource  string   `json:"nameSource"`
	NameDerived bool     `json:"nameDerived"`
	Task        string   `json:"task"`
	Outcome     string   `json:"outcome"`
	Phases      []string `json:"phases"`
	// PhaseOk: `phase_done.ok` de cada fase de Phases (mini-trilho da lista de runs).
	PhaseOk       []bool  `json:"phaseOk"`
	UsdEquivalent float64 `json:"usdEquivalent"`
	Tokens        int     `json:"tokens"`
	CacheHitRate  float64 `json:"cacheHitRate"`
	ElapsedS      float64 `json:"elapsedS"`
	StartedAt     *string `json:"startedAt"`
	EndedAt       *string `json:"endedAt"`
	// LastEventAt: horário (ISO) do último evento do run; base do estado "parado".
	LastEventAt  *string  `json:"lastEventAt"`
	FailureClass *string  `json:"failureClass"`
	Warnings     []string `json:"warnings"`
	// Paused: congelado por `hx pause` (o run segue vivo; `p` continua).
	Paused bool `json:"paused"`
	// Stage: etapa atual (`▶ etapa (agente)` da statusline); nil fora de run em andamento.
	Stage *RunStage `json:"stage"`
	// Worktree: nome da pasta do checkout onde o run está (o principal ou um worktree);
	// Branch: a branch dele (sem `refs/heads/`), nil com HEAD destacado.
	Worktree string  `json:"worktree,omitempty"`
	Branch   *string `json:"branch,omitempty"`
	// MainCheckout: o run está no checkout principal (a raiz do projeto); só na lista.
	MainCheckout bool `json:"mainCheckout,omitempty"`
	// BranchMerged: a branch do worktree já está integrada na do checkout principal; nil no
	// principal, com HEAD destacado ou sem resposta do git. Só na lista.
	BranchMerged *bool `json:"branchMerged,omitempty"`
}

// TimelineEvent é um item de `timeline` em `GET /api/projects/:name/runs/:runId`.
type TimelineEvent struct {
	Seq    int    `json:"seq"`
	Ts     string `json:"ts"`
	Kind   string `json:"kind"`
	Agent  string `json:"agent,omitempty"`
	Detail string `json:"detail"`
	// Campos estruturados opcionais (src/sources/timeline.ts); ponteiro/"" = ausente.
	Tool           string `json:"tool,omitempty"`
	IsError        *bool  `json:"isError,omitempty"`
	Phase          string `json:"phase,omitempty"`
	Ok             *bool  `json:"ok,omitempty"`
	Model          string `json:"model,omitempty"`
	RequestedModel string `json:"requestedModel,omitempty"`
	InTokens       *int   `json:"inTokens,omitempty"`
	OutTokens      *int   `json:"outTokens,omitempty"`
	CachedTokens   *int   `json:"cachedTokens,omitempty"`
	// CompactAtTokens: teto da compactação do loop (só com ela ligada); ContextWindow: janela do
	// modelo (só quando o projeto a declara no catálogo). Ambos ausentes em runs antigos.
	CompactAtTokens *int     `json:"compactAtTokens,omitempty"`
	ContextWindow   *int     `json:"contextWindow,omitempty"`
	Usd             *float64 `json:"usd,omitempty"`
	DurationMs      *float64 `json:"durationMs,omitempty"`
	Target          string   `json:"target,omitempty"`
	Reason          string   `json:"reason,omitempty"`
	FromModel       string   `json:"fromModel,omitempty"`
	ToModel         string   `json:"toModel,omitempty"`
	// Slow: llm_call acima do p95 do run (só com ≥ 10 chamadas); false = normal ou ausente.
	Slow bool `json:"slow,omitempty"`
	// Access: campos de web_access, authorization_granted, auto_command, auto_blocked e
	// tool_call_blocked (aba "acessos"); nil nos demais eventos.
	Access *AccessInfo `json:"access,omitempty"`
}

// AccessInfo é o campo `access` de um evento da linha do tempo (src/sources/timeline.ts).
type AccessInfo struct {
	URL            string   `json:"url,omitempty"`
	Query          string   `json:"query,omitempty"`
	FinalURL       string   `json:"finalUrl,omitempty"`
	Status         *int     `json:"status,omitempty"`
	Bytes          *int     `json:"bytes,omitempty"`
	Ms             *float64 `json:"ms,omitempty"`
	Outcome        string   `json:"outcome,omitempty"`
	WorkerID       string   `json:"workerId,omitempty"`
	Profile        string   `json:"profile,omitempty"`
	Command        string   `json:"command,omitempty"`
	Path           string   `json:"path,omitempty"`
	Classification string   `json:"classification,omitempty"`
	Floor          bool     `json:"floor,omitempty"`
	Undone         []string `json:"undone,omitempty"`
	AuthorizedBy   string   `json:"authorizedBy,omitempty"`
	Pattern        string   `json:"pattern,omitempty"`
	By             string   `json:"by,omitempty"`
	GrantID        string   `json:"grantId,omitempty"`
	Target         string   `json:"target,omitempty"`
}

// InFlight é o campo `inFlight` do detalhe: chamada ao modelo em curso (`llm_start` sem resposta).
type InFlight struct {
	Agent string `json:"agent"`
	// Model: modelo pedido; "" quando a API manda null (run sem modelo fixado).
	Model string `json:"model"`
	// Since: horário ISO do `llm_start`.
	Since string `json:"since"`
}

// PayloadEventInfo é o campo `event` de `GET /api/projects/:name/runs/:runId/events/:seq`.
type PayloadEventInfo struct {
	Seq   int    `json:"seq"`
	Ts    string `json:"ts"`
	Agent string `json:"agent"`
	Model string `json:"model"`
	// Effort: reasoning_effort enviado (hx ADR-0042); nil = padrão do provedor.
	Effort    *string `json:"effort"`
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
	// ArgsTruncated: só os argumentos cortados do log (sem a llm_call com os completos).
	ArgsTruncated bool   `json:"argsTruncated,omitempty"`
	Result        string `json:"result,omitempty"`
	Truncated     bool   `json:"truncated,omitempty"`
	// Pending: cortado, mas o run ainda pode trazer o texto completo (próxima llm_call do agente).
	Pending    bool   `json:"pending,omitempty"`
	ToolCallID string `json:"toolCallId,omitempty"`
}

// RunDetail é o corpo de `GET /api/projects/:name/runs/:runId`.
type RunDetail struct {
	Summary  RunSummary      `json:"summary"`
	Timeline []TimelineEvent `json:"timeline"`
	// InFlight: chamada ao modelo em curso num run em andamento; nil sem chamada aberta.
	InFlight *InFlight `json:"inFlight"`
	// CcSession: a sessão do Claude Code que começou o run (ADR-0040 do hx); nil sem ligação.
	CcSession *CcSessionBlock `json:"ccSession"`
	// Steps: uma etapa por fase do workflow (ou por delegação, num run agêntico); aba "etapas".
	Steps []RunStep `json:"steps"`
	// Criteria: os critérios da revisão por rodada (hx ADR-0043); nil sem ledger. Aba "critérios".
	Criteria *RunCriteria `json:"criteria"`
}

// CriterionJudge: o voto de um juiz do painel num critério ("met", "unmet", "partial"); Status nil
// = o voto não está nos eventos (notas cortadas).
type CriterionJudge struct {
	Judge  string  `json:"judge"`
	Status *string `json:"status"`
}

// CriterionRound: o status do critério numa rodada ("met", "unmet", "partial" ou "absent").
type CriterionRound struct {
	Round  int              `json:"round"`
	Status string           `json:"status"`
	Judges []CriterionJudge `json:"judges"`
}

// RunCriterion é um item de `criteria.items` (src/sources/criteria.ts).
type RunCriterion struct {
	ID          string           `json:"id"`
	Title       *string          `json:"title"`
	Rounds      []CriterionRound `json:"rounds"`
	FinalStatus string           `json:"finalStatus"`
	// PassedRound: rodada em que passou e seguiu passando; nil se termina falhando.
	PassedRound     *int `json:"passedRound"`
	FailingRounds   int  `json:"failingRounds"`
	JudgesDisagreed bool `json:"judgesDisagreed"`
}

// CriteriaRound: uma rodada de revisão com ledger.
type CriteriaRound struct {
	Round    int         `json:"round"`
	Approved bool        `json:"approved"`
	Total    int         `json:"total"`
	Failing  int         `json:"failing"`
	Judges   []StepJudge `json:"judges"`
}

// RunCriteria é o campo `criteria` do detalhe do run.
type RunCriteria struct {
	Rounds []CriteriaRound `json:"rounds"`
	Items  []RunCriterion  `json:"items"`
}

// StepGate é um portão da validação da etapa (`status`: ok, failed, skip).
type StepGate struct {
	Name   string `json:"name"`
	Status string `json:"status"`
}

// StepFailure: o que falhou na validação da etapa.
type StepFailure struct {
	Gate    string `json:"gate"`
	Excerpt string `json:"excerpt"`
}

// StepJudge é o voto de um juiz do painel da revisão.
type StepJudge struct {
	Name string `json:"name"`
	Ok   bool   `json:"ok"`
}

// StepCriteria: critérios do ledger da revisão.
type StepCriteria struct {
	Total   int `json:"total"`
	Failing int `json:"failing"`
}

// StepReview: o veredito da revisão feita na etapa.
type StepReview struct {
	Approved bool          `json:"approved"`
	Judges   []StepJudge   `json:"judges"`
	Criteria *StepCriteria `json:"criteria"`
}

// RunStep é um item de `steps` (src/sources/steps.ts): o que a etapa fez e decidiu.
type RunStep struct {
	Index int    `json:"index"`
	Name  string `json:"name"`
	// Kind: "phase" (fase de workflow) ou "delegate" (delegação num run agêntico).
	Kind string `json:"kind"`
	// Status: "ok", "failed" ou "running".
	Status           string     `json:"status"`
	Start            string     `json:"start"`
	End              *string    `json:"end"`
	DurationMs       *float64   `json:"durationMs"`
	Next             *string    `json:"next"`
	LoopBack         bool       `json:"loopBack"`
	Agents           []string   `json:"agents"`
	Models           []string   `json:"models"`
	LlmCalls         int        `json:"llmCalls"`
	ToolCalls        int        `json:"toolCalls"`
	Errors           int        `json:"errors"`
	FirstError       *string    `json:"firstError"`
	InTokens         int        `json:"inTokens"`
	OutTokens        int        `json:"outTokens"`
	Usd              float64    `json:"usd"`
	Gates            []StepGate `json:"gates"`
	ValidationPassed *bool      `json:"validationPassed"`
	// Failure: a primeira falha da validação (portão e trecho curto); nil sem falha ou hx antigo.
	Failure *StepFailure `json:"failure"`
	// FixedGates: portões que falharam na validação anterior e passaram nesta.
	FixedGates []string    `json:"fixedGates"`
	Review     *StepReview `json:"review"`
	Correction *int        `json:"correction"`
	// Depth: profundidade da delegação (1 = filho do gerente); 0 numa fase.
	Depth int `json:"depth"`
	// Parent: Index da delegação-mãe; nil numa fase ou num filho direto do gerente.
	Parent *int `json:"parent"`
	// Parallel: Index do primeiro irmão do grupo que rodou em paralelo (janelas sobrepostas); nil
	// quando a etapa rodou sozinha.
	Parallel *int `json:"parallel"`
	// Baseline: a mediana desta etapa nos runs terminados recentes do projeto; nil sem amostra.
	Baseline *StepBaseline `json:"baseline"`
}

// StepBaseline: mediana da duração e do custo da etapa (mesmo nome) nos runs terminados recentes do
// projeto, sem o run aberto (src/sources/step-baseline.ts); N = ocorrências na amostra.
type StepBaseline struct {
	DurationMs *float64 `json:"durationMs"`
	Usd        *float64 `json:"usd"`
	N          int      `json:"n"`
}

// ConversationEntry é um item de um bloco da aba "conversa": `task` (a tarefa, uma vez por
// conversa), `user` (mensagem do usuário no meio), `assistant` (resposta do modelo, markdown) ou
// `tool` (ferramenta pedida: nome, argumento principal e ok — nil enquanto sem resultado).
type ConversationEntry struct {
	Kind string `json:"kind"`
	Seq  int    `json:"seq"`
	Text string `json:"text"`
	ID   string `json:"id"`
	Name string `json:"name"`
	Arg  string `json:"arg"`
	Ok   *bool  `json:"ok"`
}

// ConversationTurn é um bloco contínuo de um agente na conversa.
type ConversationTurn struct {
	Agent    string              `json:"agent"`
	Model    *string             `json:"model"`
	FirstSeq int                 `json:"firstSeq"`
	LastSeq  int                 `json:"lastSeq"`
	Entries  []ConversationEntry `json:"entries"`
}

// Conversation é o corpo de `GET /api/projects/:name/runs/:runId/conversation`
// (src/sources/conversation.ts); Payload false = nenhuma llm_call gravou entrada/saída.
type Conversation struct {
	Payload        bool               `json:"payload"`
	LlmCalls       int                `json:"llmCalls"`
	WithoutPayload int                `json:"withoutPayload"`
	Agents         []string           `json:"agents"`
	Turns          []ConversationTurn `json:"turns"`
}
