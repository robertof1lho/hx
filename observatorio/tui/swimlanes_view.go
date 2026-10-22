// Aba "agentes" do detalhe do run: uma faixa horizontal por agente (na ordem da primeira
// atividade) sobre o eixo de tempo do run, mostrando quando cada agente estava trabalhando
// (chamada de modelo, ferramenta, delegação) e quando ficou ocioso — gargalos e paralelismo à
// vista. Pura lógica sobre a `timeline` do detalhe (sem mudança na API); cor sempre acompanhada
// de símbolo (NO_COLOR continua legível).
//
// Atribuição do tempo: o laço de um agente é sequencial, então o intervalo entre um evento do
// agente e o seguinte é atribuído ao tipo do seguinte — llm_call (modelo), tool_call
// (ferramenta) ou delegate_done (delegação, sem detalhe do subagente). Um llm_call com
// `durationMs` usa a duração real ([ts−duração, ts]) e o resto da espera não conta como ocupado.
// Os demais eventos (agent_start, agent_done…) só marcam o tempo; o que vem depois deles até a
// próxima atividade é espera: ociosa quando passa do limiar (laneIdleThreshold).
package main

import (
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/charmbracelet/lipgloss"
)

// lanesTab é o índice da aba "agentes" em detailTabs.
const lanesTab = 8

// laneKind: o que o agente fazia num trecho ocupado.
type laneKind int

const (
	laneModel laneKind = iota
	laneTool
	laneDelegate
)

type laneSeg struct {
	start, end time.Time
	kind       laneKind
	isErr      bool
}

type laneGap struct{ start, end time.Time }

// agentLane: a faixa de um agente.
type agentLane struct {
	name        string
	first, last time.Time
	segs        []laneSeg
	busy        time.Duration // união dos trechos ocupados
	idle        time.Duration // soma das pausas acima do limiar
	idleGaps    []laneGap
	llm, tools  int
	errs        int
}

// laneIdleThreshold: espera a partir da qual uma pausa conta como ociosa — 10 s ou 1/40 do run.
func laneIdleThreshold(total time.Duration) time.Duration {
	return max(10*time.Second, total/40)
}

// laneAgentOf: o agente de um evento (delegate_done pode vir só com `target`).
func laneAgentOf(e TimelineEvent) string {
	if e.Agent != "" {
		return e.Agent
	}
	if e.Kind == "delegate_done" {
		return e.Target
	}
	return ""
}

// buildAgentLanes monta as faixas e o intervalo do run [t0, t1] a partir da linha do tempo.
func buildAgentLanes(events []TimelineEvent) ([]agentLane, time.Time, time.Time) {
	var t0, t1 time.Time
	widen := func(t time.Time) {
		if t0.IsZero() || t.Before(t0) {
			t0 = t
		}
		if t1.IsZero() || t.After(t1) {
			t1 = t
		}
	}
	idx := map[string]int{}
	var lanes []agentLane
	prev := map[string]time.Time{}
	for _, e := range events {
		ts, ok := parseTs(e.Ts)
		if !ok {
			continue
		}
		widen(ts)
		agent := laneAgentOf(e)
		if agent == "" {
			continue
		}
		i, found := idx[agent]
		if !found {
			i = len(lanes)
			idx[agent] = i
			lanes = append(lanes, agentLane{name: agent, first: ts, last: ts})
		}
		l := &lanes[i]
		start, hadPrev := prev[agent]
		if !hadPrev || start.After(ts) {
			start = ts
		}
		switch e.Kind {
		case "llm_call":
			if e.DurationMs != nil && *e.DurationMs > 0 {
				start = ts.Add(-time.Duration(*e.DurationMs * float64(time.Millisecond)))
				widen(start)
			}
			l.segs = append(l.segs, laneSeg{start: start, end: ts, kind: laneModel})
			l.llm++
		case "tool_call":
			isErr := (e.IsError != nil && *e.IsError) || isErrorEvent(e)
			l.segs = append(l.segs, laneSeg{start: start, end: ts, kind: laneTool, isErr: isErr})
			l.tools++
			if isErr {
				l.errs++
			}
		case "delegate_done":
			l.segs = append(l.segs, laneSeg{start: start, end: ts, kind: laneDelegate})
		}
		if start.Before(l.first) {
			l.first = start
		}
		if ts.After(l.last) {
			l.last = ts
		}
		prev[agent] = ts
	}
	thr := laneIdleThreshold(t1.Sub(t0))
	for i := range lanes {
		l := &lanes[i]
		merged := mergeSegs(l.segs)
		for _, s := range merged {
			l.busy += s.end.Sub(s.start)
		}
		// pausas: o que não é ocupado dentro de [first, last], acima do limiar
		cur := l.first
		for _, s := range append(merged, laneGap{l.last, l.last}) {
			if g := s.start.Sub(cur); g > thr {
				l.idleGaps = append(l.idleGaps, laneGap{cur, s.start})
				l.idle += g
			}
			if s.end.After(cur) {
				cur = s.end
			}
		}
	}
	sort.SliceStable(lanes, func(a, b int) bool { return lanes[a].first.Before(lanes[b].first) })
	return lanes, t0, t1
}

// mergeSegs: a união dos trechos (ordenada, sem sobreposição).
func mergeSegs(segs []laneSeg) []laneGap {
	iv := make([]laneGap, 0, len(segs))
	for _, s := range segs {
		iv = append(iv, laneGap{s.start, s.end})
	}
	sort.Slice(iv, func(a, b int) bool { return iv[a].start.Before(iv[b].start) })
	var out []laneGap
	for _, s := range iv {
		if n := len(out); n > 0 && !s.start.After(out[n-1].end) {
			if s.end.After(out[n-1].end) {
				out[n-1].end = s.end
			}
			continue
		}
		out = append(out, s)
	}
	return out
}

// lanesParallelism: o pico de agentes ocupados ao mesmo tempo e quanto tempo houve ≥ 2 ocupados.
func lanesParallelism(lanes []agentLane) (peak int, overlap time.Duration) {
	type edge struct {
		t     time.Time
		delta int
	}
	var edges []edge
	for _, l := range lanes {
		for _, s := range mergeSegs(l.segs) {
			if s.end.After(s.start) {
				edges = append(edges, edge{s.start, 1}, edge{s.end, -1})
			}
		}
	}
	sort.Slice(edges, func(a, b int) bool {
		if edges[a].t.Equal(edges[b].t) {
			return edges[a].delta < edges[b].delta // fecha antes de abrir no mesmo instante
		}
		return edges[a].t.Before(edges[b].t)
	})
	cur := 0
	var last time.Time
	for _, e := range edges {
		if cur >= 2 {
			overlap += e.t.Sub(last)
		}
		cur += e.delta
		peak = max(peak, cur)
		last = e.t
	}
	return peak, overlap
}

// Símbolos das faixas: cada tipo tem o seu, a cor só reforça.
const (
	laneSymModel = "█"
	laneSymTool  = "▪"
	laneSymDeleg = "▒"
	laneSymErr   = "✗"
	laneSymWait  = "─"
	laneSymIdle  = "·"
)

func overlapDur(a0, a1, b0, b1 time.Time) time.Duration {
	lo, hi := a0, a1
	if b0.After(lo) {
		lo = b0
	}
	if b1.Before(hi) {
		hi = b1
	}
	if hi.After(lo) {
		return hi.Sub(lo)
	}
	return 0
}

// laneCell escolhe o símbolo da célula [c0, c1): erro > ferramenta num trecho que o modelo não
// cobre quase todo > modelo > ferramenta > delegação > ocioso > espera curta > fora da faixa.
func laneCell(l agentLane, c0, c1 time.Time, last bool) string {
	var cover [3]time.Duration
	var present [3]bool
	isErr := false
	for _, s := range l.segs {
		in := !s.start.Before(c0) && (s.start.Before(c1) || (last && s.start.Equal(c1)))
		ov := overlapDur(s.start, s.end, c0, c1)
		pointIn := !s.end.Before(c0) && (s.end.Before(c1) || (last && s.end.Equal(c1)))
		if ov > 0 || in || pointIn {
			present[s.kind] = true
			cover[s.kind] += ov
			if s.isErr {
				isErr = true
			}
		}
	}
	cell := c1.Sub(c0)
	switch {
	case isErr:
		return colorS(colBad, laneSymErr)
	case present[laneTool] && cover[laneModel]*4 < cell*3:
		return colorS(colWarn, laneSymTool)
	case present[laneModel]:
		return colorS(colRunning, laneSymModel)
	case present[laneTool]:
		return colorS(colWarn, laneSymTool)
	case present[laneDelegate]:
		return colorS(colOk, laneSymDeleg)
	}
	mid := c0.Add(cell / 2)
	for _, g := range l.idleGaps {
		if !mid.Before(g.start) && mid.Before(g.end) {
			return dimS(laneSymIdle)
		}
	}
	if !c1.Before(l.first) && !c0.After(l.last) {
		return dimS(laneSymWait)
	}
	return " "
}

// laneBar: a faixa do agente em `width` células sobre [t0, t1].
func laneBar(l agentLane, t0, t1 time.Time, width int) string {
	if width <= 0 {
		return ""
	}
	total := t1.Sub(t0)
	var b strings.Builder
	for i := 0; i < width; i++ {
		c0 := t0.Add(total * time.Duration(i) / time.Duration(width))
		c1 := t0.Add(total * time.Duration(i+1) / time.Duration(width))
		if total <= 0 { // run instantâneo: tudo na mesma célula
			c0, c1 = t0, t1
		}
		b.WriteString(laneCell(l, c0, c1, i == width-1))
	}
	return b.String()
}

func laneShare(busy, total time.Duration) int {
	if total <= 0 {
		if busy > 0 {
			return 100
		}
		return 0
	}
	return int(float64(busy)*100/float64(total) + 0.5)
}

// laneStats: ocupado e fatia do run; com `withIdle`, também o tempo ocioso e as pausas.
func laneStats(l agentLane, total time.Duration, withIdle bool) string {
	s := fmt.Sprintf("%s %3d%%", formatDuration(l.busy.Seconds()), laneShare(l.busy, total))
	if withIdle && l.idle > 0 {
		s += " · ocioso " + formatDuration(l.idle.Seconds())
	}
	return s
}

// laneAxis: as horas de início, meio e fim do run sob a faixa, no relógio local.
func laneAxis(t0, t1 time.Time, width int) string {
	from := t0.Local().Format("15:04:05")
	to := t1.Local().Format("15:04:05")
	if width < len(from)+len(to)+2 {
		return padRight(from, width)
	}
	line := []rune(strings.Repeat(" ", width))
	copy(line, []rune(from))
	copy(line[width-len(to):], []rune(to))
	mid := t0.Add(t1.Sub(t0) / 2).Local().Format("15:04:05")
	if width >= 3*len(mid)+4 && mid != from && mid != to {
		at := (width - len(mid)) / 2
		copy(line[at:], []rune(mid))
	}
	return string(line)
}

// agentLanesLines: o conteúdo da aba em até `rows` linhas de `width` colunas.
func agentLanesLines(events []TimelineEvent, width, rows int) []string {
	lanes, t0, t1 := buildAgentLanes(events)
	if len(lanes) == 0 {
		return []string{dimS("nenhum agente com atividade na linha do tempo deste run")}
	}
	total := t1.Sub(t0)
	withIdle := width >= narrowWidth
	labelW := 4
	statsW := 0
	stats := make([]string, len(lanes))
	for i, l := range lanes {
		labelW = max(labelW, len([]rune(l.name)))
		stats[i] = laneStats(l, total, withIdle)
		statsW = max(statsW, len([]rune(stats[i])))
	}
	labelW = min(labelW, 14)
	barW := max(8, width-labelW-statsW-2)
	peak, overlap := lanesParallelism(lanes)
	summary := "run " + formatDuration(total.Seconds()) + " · " + plural(len(lanes), "agente", "agentes")
	if peak >= 2 {
		summary += fmt.Sprintf(" · pico de %d em paralelo · %s com ≥ 2 ocupados", peak, formatDuration(overlap.Seconds()))
	} else {
		summary += " · nenhum trecho em paralelo"
	}
	legend := colorS(colRunning, laneSymModel) + " modelo · " + colorS(colWarn, laneSymTool) + " ferramenta · " +
		colorS(colOk, laneSymDeleg) + " delegação · " + colorS(colBad, laneSymErr) + " erro · " +
		dimS(laneSymWait) + " espera · " + dimS(laneSymIdle) + " ocioso > " + formatDuration(laneIdleThreshold(total).Seconds())

	out := []string{dimS(padRight("", labelW) + " " + laneAxis(t0, t1, barW) + " " + padRight("ocupado", statsW))}
	room := rows - 1 - 3 // eixo; linha em branco, resumo, legenda
	shown := lanes
	if room < len(lanes) {
		shown = lanes[:max(0, room-1)]
	}
	for i, l := range shown {
		line := padRight(truncate(l.name, labelW), labelW) + " " + laneBar(l, t0, t1, barW) + " " + dimS(stats[i])
		out = append(out, fit(line, width))
	}
	if len(shown) < len(lanes) {
		out = append(out, dimS(fmt.Sprintf("+%s fora da tela", plural(len(lanes)-len(shown), "agente", "agentes"))))
	}
	out = append(out, "", fit(dimS(summary), width), fit(legend, width))
	return out
}

// renderLanesBody: o corpo da aba "agentes", com a mesma altura dos outros corpos do detalhe.
func (m model) renderLanesBody() string {
	contentW := m.width
	if contentW > maxContentWidth {
		contentW = maxContentWidth
	}
	height := m.detailRows() + 3
	var events []TimelineEvent
	if m.detail != nil && m.detailFor == m.currentRunID() {
		events = m.detail.Timeline
	}
	body := agentLanesLines(events, contentW-2, height-2)
	top := borderLabels{left: " agentes ", right: dimS(" quem trabalhou quando ")}
	out := strings.Join(frameBox(contentW, height, top, borderLabels{}, body, true), "\n")
	if m.width > contentW {
		out = lipgloss.PlaceHorizontal(m.width, lipgloss.Center, out)
	}
	return out
}
