// Estatísticas puras (sem Bubble Tea) do detalhe de um run: faixa "agora" de run em andamento,
// fases em Gantt, tabela por ferramenta e tabela por modelo. Tudo trabalha sobre
// []TimelineEvent já carregado e recebe o relógio (`now`) como argumento.
//
// Os eventos novos da API trazem campos estruturados (tool, isError, phase, ok, model, inTokens…);
// fixtures antigas só têm `detail`. Cada acessor (evTool, evIsErr, evOk, evLLM…) usa o campo
// estruturado e, na falta dele, faz o parse do `detail` no formato de src/sources/timeline.ts;
// sem nenhum dos dois, o dado é "ausente" (a tela mostra "—").
package main

import (
	"fmt"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/charmbracelet/lipgloss"
)

var (
	phaseDetailRe = regexp.MustCompile(`(?:^|\s)phase=(\S+)`)
	llmDetailRe   = regexp.MustCompile(`^(\S+) in=(\d+|\?) out=(\d+|\?) usd=([0-9.]+|\?)`)
)

func parseTs(ts string) (time.Time, bool) {
	t, err := time.Parse(time.RFC3339, ts)
	return t, err == nil
}

func evTool(e TimelineEvent) string {
	if e.Tool != "" {
		return e.Tool
	}
	if e.Kind == "tool_call" {
		return eventTool(e)
	}
	return ""
}

// evIsErr: tool_call cujo resultado começa com ERROR:/BLOCKED: (campo isError ou detail).
func evIsErr(e TimelineEvent) bool {
	if e.IsError != nil {
		return *e.IsError
	}
	return e.Kind == "tool_call" && toolResultMarker.MatchString(e.Detail)
}

// evOk devolve o `ok` de phase_done/delegate_done (campo ou "ok=…" do detail).
func evOk(e TimelineEvent) (bool, bool) {
	if e.Ok != nil {
		return *e.Ok, true
	}
	if strings.Contains(e.Detail, "ok=true") {
		return true, true
	}
	if strings.Contains(e.Detail, "ok=false") {
		return false, true
	}
	return false, false
}

func evPhase(e TimelineEvent) string {
	if e.Phase != "" {
		return e.Phase
	}
	switch e.Kind {
	case "phase_done":
		if f := strings.Fields(e.Detail); len(f) > 0 && f[0] != "?" {
			return f[0]
		}
	case "phase_start":
		if m := phaseDetailRe.FindStringSubmatch(e.Detail); m != nil {
			return m[1]
		}
	}
	return ""
}

// llmFields: modelo, tokens in/out, cache e US$ de um llm_call; nil/"" = ausente.
func evLLM(e TimelineEvent) (model string, in, out, cached *int, usd *float64) {
	model, in, out, cached, usd = e.Model, e.InTokens, e.OutTokens, e.CachedTokens, e.Usd
	if m := llmDetailRe.FindStringSubmatch(e.Detail); m != nil {
		if model == "" && m[1] != "?" {
			model = m[1]
		}
		if in == nil {
			if v, err := strconv.Atoi(m[2]); err == nil {
				in = &v
			}
		}
		if out == nil {
			if v, err := strconv.Atoi(m[3]); err == nil {
				out = &v
			}
		}
		if usd == nil {
			if v, err := strconv.ParseFloat(m[4], 64); err == nil {
				usd = &v
			}
		}
	}
	return
}

func medianFloat(vs []float64) (float64, bool) {
	if len(vs) == 0 {
		return 0, false
	}
	s := append([]float64(nil), vs...)
	sort.Float64s(s)
	n := len(s)
	if n%2 == 1 {
		return s[n/2], true
	}
	return (s[n/2-1] + s[n/2]) / 2, true
}

// formatSecs: duração curta; abaixo de 10 s mantém uma casa decimal.
func formatSecs(s float64) string {
	if s < 10 {
		return fmt.Sprintf("%.1fs", s)
	}
	return formatDuration(s)
}

// --- faixa "agora" ----------------------------------------------------------------------

// nowStripLines monta a faixa "agora" (2 linhas) de um run em andamento. Projeção: mediana de
// UsdEquivalent (e de ElapsedS) dos runs CONCLUÍDOS de `history` — Outcome != "running" e
// EndedAt != nil; sem nenhum, "—". US$/min: soma de `usd` dos llm_call com ts em
// [now-10min, now] dividida por 10.
func nowStripLines(events []TimelineEvent, summary RunSummary, history []RunSummary, now time.Time) []string {
	openPhase, lastAgent := "", ""
	var lastTool string
	var lastToolTs time.Time
	hasTool := false
	var usdWindow float64
	from := now.Add(-10 * time.Minute)
	for _, e := range events {
		if e.Agent != "" {
			lastAgent = e.Agent
		}
		switch e.Kind {
		case "phase_start":
			openPhase = evPhase(e)
		case "phase_done":
			if p := evPhase(e); p == openPhase {
				openPhase = ""
			}
		case "tool_call":
			if t, ok := parseTs(e.Ts); ok {
				lastTool, lastToolTs, hasTool = evTool(e), t, true
			}
		case "llm_call":
			if t, ok := parseTs(e.Ts); ok && !t.Before(from) && !t.After(now) {
				if _, _, _, _, usd := evLLM(e); usd != nil {
					usdWindow += *usd
				}
			}
		}
	}
	phase := openPhase
	if phase == "" {
		phase = lastAgent
	}
	if phase == "" {
		phase = "—"
	}
	agent := lastAgent
	if agent == "" {
		agent = "—"
	}
	tool := "—"
	if hasTool {
		ago := now.Sub(lastToolTs).Seconds()
		if ago < 0 {
			ago = 0
		}
		tool = fmt.Sprintf("%s há %s", lastTool, formatDuration(ago))
	}
	line1 := fmt.Sprintf("agora: fase %s · agente %s · última ferramenta %s", phase, agent, tool)

	var usds, elapsed []float64
	for _, r := range history {
		if r.Outcome != "running" && r.EndedAt != nil {
			usds = append(usds, r.UsdEquivalent)
			elapsed = append(elapsed, r.ElapsedS)
		}
	}
	projection := "—"
	if medUsd, ok := medianFloat(usds); ok {
		projection = fmt.Sprintf("US$ %.2f total previsto", medUsd)
		medEl, _ := medianFloat(elapsed)
		cur := summary.ElapsedS
		if summary.StartedAt != nil {
			if st, ok := parseTs(*summary.StartedAt); ok {
				cur = now.Sub(st).Seconds()
			}
		}
		if left := medEl - cur; left > 0 {
			projection += " · fim em ~" + formatDuration(left)
		} else {
			projection += " · fim em —"
		}
	}
	line2 := fmt.Sprintf("       US$/min (10 min) US$%.3f · projeção %s", usdWindow/10, projection)
	return []string{line1, line2}
}

// --- fases (Gantt) ----------------------------------------------------------------------

type ganttSpan struct {
	Name   string
	Agent  string
	Start  time.Time
	End    time.Time
	Failed bool
	Calls  int     // llm_call atribuídos ao trecho; 0 = custo "—"
	Usd    float64 // soma de `usd` desses llm_call
}

// llmUsd: (true, usd) para um llm_call; usd ausente conta como 0.
func llmUsd(e TimelineEvent) (bool, float64) {
	if e.Kind != "llm_call" {
		return false, 0
	}
	if _, _, _, _, usd := evLLM(e); usd != nil {
		return true, *usd
	}
	return true, 0
}

// ganttSpans: workflow (há phase_done) → uma barra por fase, do fim da anterior (ou do 1º
// evento) até o phase_done; agêntico (há delegate_done) → uma barra por delegação, de
// delegate/agent_start do agente alvo até o delegate_done; senão, uma barra por trecho de
// eventos consecutivos do mesmo `agent`.
//
// Custo (Calls/Usd): na fase, todos os llm_call entre o phase_done anterior e o seu, pela
// ordem da timeline (um llm_call com o mesmo ts do phase_done conta só uma vez); na delegação,
// os llm_call do agente alvo com ts em [início, fim]; no trecho por agente, os do trecho.
func ganttSpans(events []TimelineEvent) []ganttSpan {
	hasKind := func(k string) bool {
		for _, e := range events {
			if e.Kind == k {
				return true
			}
		}
		return false
	}
	var spans []ganttSpan
	switch {
	case hasKind("phase_done"):
		var prevEnd time.Time
		agent := ""
		calls, usd := 0, 0.0
		for _, e := range events {
			if isLLM, v := llmUsd(e); isLLM {
				calls, usd = calls+1, usd+v
			}
			t, ok := parseTs(e.Ts)
			if !ok {
				continue
			}
			if prevEnd.IsZero() {
				prevEnd = t
			}
			if e.Kind != "phase_done" {
				if e.Agent != "" {
					agent = e.Agent
				}
				continue
			}
			if e.Agent != "" {
				agent = e.Agent
			}
			name := evPhase(e)
			if name == "" {
				name = "fase"
			}
			ok2, known := evOk(e)
			a := agent
			if a == "" {
				a = "—"
			}
			spans = append(spans, ganttSpan{Name: name, Agent: a, Start: prevEnd, End: t, Failed: known && !ok2, Calls: calls, Usd: usd})
			prevEnd = t
			agent = ""
			calls, usd = 0, 0
		}
	case hasKind("delegate_done"):
		pending := map[string]time.Time{}
		var prev time.Time
		n := 0
		for _, e := range events {
			t, ok := parseTs(e.Ts)
			if !ok {
				continue
			}
			target := e.Target
			if target == "" {
				target = e.Agent
			}
			switch e.Kind {
			case "delegate", "agent_start":
				if target != "" {
					pending[target] = t
				}
			case "delegate_done":
				start, found := pending[target]
				if !found {
					start = prev
					if start.IsZero() {
						start = t
					}
				}
				delete(pending, target)
				n++
				ok2, known := evOk(e)
				if target == "" {
					target = "—"
				}
				spans = append(spans, ganttSpan{Name: fmt.Sprintf("#%d", n), Agent: target, Start: start, End: t, Failed: known && !ok2})
			}
			prev = t
		}
		for i := range spans {
			s := &spans[i]
			for _, e := range events {
				isLLM, v := llmUsd(e)
				if !isLLM || e.Agent != s.Agent {
					continue
				}
				if t, ok := parseTs(e.Ts); ok && !t.Before(s.Start) && !t.After(s.End) {
					s.Calls, s.Usd = s.Calls+1, s.Usd+v
				}
			}
		}
	default:
		var cur *ganttSpan
		for _, e := range events {
			t, ok := parseTs(e.Ts)
			if !ok || e.Agent == "" {
				continue
			}
			if cur == nil || cur.Agent != e.Agent {
				if cur != nil {
					spans = append(spans, *cur)
				}
				cur = &ganttSpan{Name: fmt.Sprintf("#%d", len(spans)+1), Agent: e.Agent, Start: t, End: t}
			}
			cur.End = t
			if isLLM, v := llmUsd(e); isLLM {
				cur.Calls, cur.Usd = cur.Calls+1, cur.Usd+v
			}
		}
		if cur != nil {
			spans = append(spans, *cur)
		}
	}
	return spans
}

// ganttLines: uma linha por fase: nome, agente, barra proporcional ao deslocamento e à duração
// dentro da largura, com bordas em oitavo de célula (hSpan), a duração formatada e o custo
// alinhado à direita (formatUSD; "—" sem llm_call). Nenhuma linha passa de `width`: falta de
// espaço encolhe a barra e depois nome/agente, nunca duração e custo.
func ganttLines(spans []ganttSpan, width int) []string {
	if len(spans) == 0 {
		return nil
	}
	t0, t1 := spans[0].Start, spans[0].End
	nameW, agentW, durW, costW := 4, 6, 4, 1
	durs := make([]string, len(spans))
	costs := make([]string, len(spans))
	for i, s := range spans {
		if s.Start.Before(t0) {
			t0 = s.Start
		}
		if s.End.After(t1) {
			t1 = s.End
		}
		durs[i] = formatDuration(s.End.Sub(s.Start).Seconds())
		if s.Failed {
			durs[i] += " ✗"
		}
		nameW = max(nameW, lipgloss.Width(s.Name))
		agentW = max(agentW, lipgloss.Width(s.Agent))
		durW = max(durW, lipgloss.Width(durs[i]))
		costs[i] = "—"
		if s.Calls > 0 {
			costs[i] = formatUSD(s.Usd)
		}
		costW = max(costW, lipgloss.Width(costs[i]))
	}
	nameW = min(nameW, 16)
	agentW = min(agentW, 14)
	barW := width - nameW - agentW - durW - costW - 4
	if barW < 4 {
		cut := min(4-barW, max(0, agentW-4))
		agentW, barW = agentW-cut, barW+cut
		cut = min(4-barW, max(0, nameW-4))
		nameW, barW = nameW-cut, barW+cut
		// ainda curta demais: barra mínima e a linha é truncada ao final
		barW = max(barW, 1)
	}
	total := t1.Sub(t0).Seconds()
	out := make([]string, 0, len(spans))
	for i, s := range spans {
		a, b := 0.0, 1.0
		if total > 0 {
			a = s.Start.Sub(t0).Seconds() / total
			b = s.End.Sub(t0).Seconds() / total
		}
		bar := hSpan(a, b, barW)
		line := padRight(truncate(s.Name, nameW), nameW) + " " + padRight(truncate(s.Agent, agentW), agentW) + " " + bar + " " +
			padRight(durs[i], durW) + " " + padLeftW(costs[i], costW)
		out = append(out, truncate(line, width))
	}
	return out
}

func isReviewAgent(a string) bool {
	return a == "reviewer" || strings.HasSuffix(a, "judge")
}

func isImplementAgent(a string) bool { return a == "main" || a == "implementer" }

// ganttRatioLine: custo de revisão (reviewer e agentes terminados em "judge", o que cobre
// "-judge") sobre o de implementação (main e implementer), somando os llm_call do run inteiro;
// "" quando um dos lados é 0.
func ganttRatioLine(events []TimelineEvent, width int) string {
	var rev, impl float64
	for _, e := range events {
		isLLM, v := llmUsd(e)
		switch {
		case !isLLM:
		case isReviewAgent(e.Agent):
			rev += v
		case isImplementAgent(e.Agent):
			impl += v
		}
	}
	if rev <= 0 || impl <= 0 {
		return ""
	}
	return truncate(fmt.Sprintf("revisão/implementação: %s / %s (%.0f%%)", formatUSD(rev), formatUSD(impl), rev*100/impl), width)
}

// --- tabelas ----------------------------------------------------------------------------

// renderTable alinha colunas (1ª à esquerda, demais à direita); encolhe a 1ª coluna e, por
// último, trunca a linha para nunca passar de `width`.
func renderTable(headers []string, rows [][]string, width int) []string {
	n := len(headers)
	w := make([]int, n)
	for i, h := range headers {
		w[i] = lipgloss.Width(h)
	}
	for _, r := range rows {
		for i, c := range r {
			w[i] = max(w[i], lipgloss.Width(c))
		}
	}
	sum := 2 * (n - 1)
	for _, v := range w {
		sum += v
	}
	if excess := sum - width; excess > 0 {
		w[0] = max(4, w[0]-excess)
	}
	format := func(cells []string) string {
		parts := make([]string, n)
		for i, c := range cells {
			if i == 0 {
				parts[i] = padRight(truncate(c, w[0]), w[0])
			} else {
				parts[i] = strings.Repeat(" ", max(0, w[i]-lipgloss.Width(c))) + c
			}
		}
		return truncate(strings.Join(parts, "  "), width)
	}
	out := []string{format(headers)}
	for _, r := range rows {
		out = append(out, format(r))
	}
	return out
}

type toolStat struct {
	Tool   string
	Calls  int
	Errors int
	P50    float64 // segundos até o próximo evento; -1 = sem amostra
}

// toolStats: por ferramenta (tool_call), chamadas, erros (isError ou ERROR:/BLOCKED:) e p50 do
// intervalo até o próximo evento da timeline (a última chamada da timeline não tem amostra);
// ordenado por chamadas (desc) e nome.
func toolStats(events []TimelineEvent) []toolStat {
	calls := map[string]int{}
	errs := map[string]int{}
	gaps := map[string][]float64{}
	for i, e := range events {
		if e.Kind != "tool_call" {
			continue
		}
		name := evTool(e)
		if name == "" {
			name = "?"
		}
		calls[name]++
		if evIsErr(e) {
			errs[name]++
		}
		if i+1 < len(events) {
			t0, ok0 := parseTs(e.Ts)
			t1, ok1 := parseTs(events[i+1].Ts)
			if ok0 && ok1 {
				gaps[name] = append(gaps[name], max(0, t1.Sub(t0).Seconds()))
			}
		}
	}
	out := make([]toolStat, 0, len(calls))
	for name, c := range calls {
		p50 := -1.0
		if v, ok := medianFloat(gaps[name]); ok {
			p50 = v
		}
		out = append(out, toolStat{Tool: name, Calls: c, Errors: errs[name], P50: p50})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Calls != out[j].Calls {
			return out[i].Calls > out[j].Calls
		}
		return out[i].Tool < out[j].Tool
	})
	return out
}

func toolTableLines(events []TimelineEvent, width int) []string {
	stats := toolStats(events)
	if len(stats) == 0 {
		return nil
	}
	rows := make([][]string, len(stats))
	for i, s := range stats {
		p50 := "—"
		if s.P50 >= 0 {
			p50 = formatSecs(s.P50)
		}
		rows[i] = []string{s.Tool, strconv.Itoa(s.Calls), fmt.Sprintf("%.0f%%", float64(s.Errors)*100/float64(s.Calls)), p50}
	}
	return renderTable([]string{"ferramenta", "chamadas", "%erro", "p50"}, rows, width)
}

type modelStat struct {
	Model                  string
	Calls                  int
	In, Out, Cached        int
	HasIn, HasOut, HasCach bool
	Usd                    float64
	HasUsd                 bool
	Fallbacks              int
}

// modelStats: por modelo (llm_call), chamadas, tokens in/out/cache, US$ e fallbacks
// (model_fallback com fromModel = o modelo). Campos que nenhum evento do modelo traz ficam
// marcados como ausentes (Has* = false). Ordenado por chamadas (desc) e nome.
func modelStats(events []TimelineEvent) []modelStat {
	by := map[string]*modelStat{}
	get := func(name string) *modelStat {
		s, ok := by[name]
		if !ok {
			s = &modelStat{Model: name}
			by[name] = s
		}
		return s
	}
	for _, e := range events {
		switch e.Kind {
		case "llm_call":
			model, in, out, cached, usd := evLLM(e)
			if model == "" {
				model = "?"
			}
			s := get(model)
			s.Calls++
			if in != nil {
				s.In, s.HasIn = s.In+*in, true
			}
			if out != nil {
				s.Out, s.HasOut = s.Out+*out, true
			}
			if cached != nil {
				s.Cached, s.HasCach = s.Cached+*cached, true
			}
			if usd != nil {
				s.Usd, s.HasUsd = s.Usd+*usd, true
			}
		case "model_fallback":
			if e.FromModel != "" {
				get(e.FromModel).Fallbacks++
			}
		}
	}
	out := make([]modelStat, 0, len(by))
	for _, s := range by {
		out = append(out, *s)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Calls != out[j].Calls {
			return out[i].Calls > out[j].Calls
		}
		return out[i].Model < out[j].Model
	})
	return out
}

func modelTableLines(events []TimelineEvent, width int) []string {
	stats := modelStats(events)
	if len(stats) == 0 {
		return nil
	}
	tok := func(has bool, v int) string {
		if !has {
			return "—"
		}
		return formatTokens(v)
	}
	rows := make([][]string, len(stats))
	for i, s := range stats {
		usd := "—"
		if s.HasUsd {
			usd = fmt.Sprintf("US$%.4f", s.Usd)
		}
		rows[i] = []string{s.Model, strconv.Itoa(s.Calls), tok(s.HasIn, s.In), tok(s.HasOut, s.Out), tok(s.HasCach, s.Cached), usd, strconv.Itoa(s.Fallbacks)}
	}
	return renderTable([]string{"modelo", "chamadas", "in", "out", "cache", "US$", "fallbacks"}, rows, width)
}
