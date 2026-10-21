// Linha do tempo do detalhe dividida por fase: um separador onde a fase muda
// (`── IMPLEMENT · 2 de 5 · 3m12s · ✓ ──`), com `── início ──` antes da 1ª fase e `── fim ──` a
// partir do workflow_end. Num run agêntico os grupos são os turnos do gerente e as delegações de
// 1º nível (`── implementer (delegado) ──`), as mesmas etapas da aba "etapas". Lógica pura: o
// agrupamento roda sobre a linha do tempo inteira (as ordinais não mudam com aba ou filtro) e as
// linhas da lista (separadores + eventos) saem do recorte filtrado, sem os grupos vazios.
package main

import (
	"fmt"
	"strings"
	"time"
)

// Tipos de grupo da linha do tempo.
const (
	groupInicio    = "inicio"
	groupFase      = "fase"
	groupGerente   = "gerente"
	groupDelegacao = "delegacao"
	groupFim       = "fim"
)

// timelineGroup: um trecho contíguo da linha do tempo (fase, turno do gerente, delegação,
// início ou fim).
type timelineGroup struct {
	Kind string
	// Name: o rótulo já numerado nas repetições ("CORRECT #2", "implementer #2").
	Name string
	// Ordinal: posição entre as fases (ou delegações), 1…; 0 em início, fim e turno do gerente.
	Ordinal int
	// Status: "ok", "failed", "running" ou "" (sem status: início, fim, gerente).
	Status string
	// Dur: duração em segundos; HasDur false quando não dá para calcular.
	Dur    float64
	HasDur bool
	// First/Last: índices (na linha do tempo inteira) do primeiro e do último evento do grupo.
	First, Last int
}

// timelineGrouping: os grupos e, para cada evento da linha do tempo (pelo índice), o seu grupo.
type timelineGrouping struct {
	Groups []timelineGroup
	Of     []int
	// Total: quantas fases (ou delegações) têm ordinal — o N de "2 de N".
	Total int
}

// groupOfSeq: o grupo do evento de seq `seq` (-1 se não está na linha do tempo).
func (g timelineGrouping) groupOfSeq(events []TimelineEvent, seq int) int {
	if i := indexOfSeq(events, seq); i >= 0 && i < len(g.Of) {
		return g.Of[i]
	}
	return -1
}

func hasAnyKind(events []TimelineEvent, kinds ...string) bool {
	for _, e := range events {
		for _, k := range kinds {
			if e.Kind == k {
				return true
			}
		}
	}
	return false
}

// groupTimeline agrupa a linha do tempo por fase (workflow) ou por turno/delegação (agêntico);
// sem nenhum dos dois, devolve zero grupos (a lista fica sem separadores). `steps` são as etapas
// da API (aba "etapas"): dão o nome da fase em andamento e a duração/status de cada fase ou
// delegação quando o nome casa; `running` e `now` cuidam da fase aberta.
func groupTimeline(events []TimelineEvent, steps []RunStep, running bool, now time.Time) timelineGrouping {
	switch {
	case hasAnyKind(events, "workflow_start", "phase_done", "phase_start") || hasPhaseSteps(steps):
		return groupWorkflow(events, steps, running, now)
	case hasAnyKind(events, "agentic_run_start", "delegate", "delegate_done", "child_start") || isDelegationTree(steps):
		return groupAgentic(events, steps, running, now)
	}
	return timelineGrouping{}
}

// groupBuilder: estado comum aos dois agrupamentos.
type groupBuilder struct {
	events []TimelineEvent
	out    timelineGrouping
	cur    int // grupo aberto (-1 = nenhum)
	seen   map[string]int
}

func newGroupBuilder(events []TimelineEvent) *groupBuilder {
	of := make([]int, len(events))
	for i := range of {
		of[i] = -1
	}
	return &groupBuilder{events: events, out: timelineGrouping{Of: of}, cur: -1, seen: map[string]int{}}
}

func (b *groupBuilder) open(kind, name string, first int) {
	b.out.Groups = append(b.out.Groups, timelineGroup{Kind: kind, Name: name, First: first, Last: first})
	b.cur = len(b.out.Groups) - 1
}

func (b *groupBuilder) assign(i int) {
	b.out.Of[i] = b.cur
	b.out.Groups[b.cur].Last = i
}

// numbered: o nome com "#n" a partir da 2ª ocorrência (a 1ª fica sem número, estável enquanto o
// run anda).
func (b *groupBuilder) numbered(name string) string {
	b.seen[name]++
	if n := b.seen[name]; n > 1 {
		return fmt.Sprintf("%s #%d", name, n)
	}
	return name
}

// spanSecs: de onde o grupo começa até o último evento dele (ou `now`, com a etapa em andamento).
// A fase e o turno do gerente começam na fronteira — o evento anterior (phase_done anterior,
// workflow_start, delegate_done); a delegação, no seu 1º evento (o delegate).
func (b *groupBuilder) spanSecs(g timelineGroup, toNow bool, now time.Time) (float64, bool) {
	from := g.First
	if from > 0 && g.Kind != groupDelegacao {
		from--
	}
	start, ok := parseTs(b.events[from].Ts)
	if !ok {
		return 0, false
	}
	end, ok := parseTs(b.events[g.Last].Ts)
	if toNow {
		end, ok = now, true
	}
	if !ok || end.Before(start) {
		return 0, false
	}
	return end.Sub(start).Seconds(), true
}

// fromStep: duração e status vindos da etapa da API (mesmos números da aba "etapas").
func fromStep(g *timelineGroup, s RunStep, now time.Time) {
	switch s.Status {
	case "ok", "failed", "running":
		g.Status = s.Status
	}
	if s.DurationMs != nil {
		g.Dur, g.HasDur = *s.DurationMs/1000, true
		return
	}
	if s.Status == "running" {
		if st, err := time.Parse(time.RFC3339Nano, s.Start); err == nil && !now.Before(st) {
			g.Dur, g.HasDur = now.Sub(st).Seconds(), true
		}
	}
}

// finish: ordinais, total e, para as fases/delegações sem etapa correspondente, a duração pelos
// eventos. `stepsOf` são as etapas na mesma ordem dos grupos com ordinal.
func (b *groupBuilder) finish(stepsOf []RunStep, baseNames []string, now time.Time) timelineGrouping {
	n := 0
	for i := range b.out.Groups {
		g := &b.out.Groups[i]
		switch g.Kind {
		case groupFase, groupDelegacao:
			n++
			g.Ordinal = n
			if n-1 < len(stepsOf) && n-1 < len(baseNames) && stepsOf[n-1].Name == baseNames[n-1] {
				fromStep(g, stepsOf[n-1], now)
			}
			if !g.HasDur {
				g.Dur, g.HasDur = b.spanSecs(*g, g.Status == "running", now)
			}
		case groupGerente:
			g.Dur, g.HasDur = b.spanSecs(*g, false, now)
		}
	}
	b.out.Total = n
	return b.out
}

// groupWorkflow: o início vai até o workflow_start (inclusive); cada fase vai do evento seguinte ao
// phase_done anterior até o seu phase_done (inclusive); do workflow_end em diante, o fim. Eventos
// depois do último phase_done formam a fase aberta: com o run em andamento, o nome vem do
// phase_start ou da etapa em andamento; com o run parado, é uma fase interrompida (✗).
func groupWorkflow(events []TimelineEvent, steps []RunStep, running bool, now time.Time) timelineGrouping {
	b := newGroupBuilder(events)
	started := !hasAnyKind(events, "workflow_start")
	ended := false
	pending := "" // nome do phase_start da fase aberta
	var baseNames []string
	for i, e := range events {
		switch {
		case ended || e.Kind == "workflow_end":
			if !ended {
				ended = true
				b.closeOpenPhase(&baseNames, pending, steps, running)
				b.open(groupFim, "fim", i)
			}
			b.assign(i)
			continue
		case !started:
			if b.cur < 0 {
				b.open(groupInicio, "início", i)
			}
			b.assign(i)
			started = e.Kind == "workflow_start"
			if started {
				b.cur = -1
			}
			continue
		}
		if b.cur < 0 || b.out.Groups[b.cur].Kind != groupFase {
			b.open(groupFase, "", i)
		}
		b.assign(i)
		switch e.Kind {
		case "phase_start":
			pending = evPhase(e)
		case "phase_done":
			name := evPhase(e)
			if name == "" {
				name = pending
			}
			if name == "" {
				name = "fase"
			}
			g := &b.out.Groups[b.cur]
			baseNames = append(baseNames, name)
			g.Name = b.numbered(name)
			g.Status = "ok"
			if ok, known := evOk(e); known && !ok {
				g.Status = "failed"
			}
			b.cur, pending = -1, ""
		}
	}
	if !ended {
		b.closeOpenPhase(&baseNames, pending, steps, running)
	}
	var phases []RunStep
	for _, s := range steps {
		if s.Kind == "phase" {
			phases = append(phases, s)
		}
	}
	return b.finish(phases, baseNames, now)
}

// closeOpenPhase dá nome e status à fase aberta (sem phase_done), se houver.
func (b *groupBuilder) closeOpenPhase(baseNames *[]string, pending string, steps []RunStep, running bool) {
	if b.cur < 0 || b.out.Groups[b.cur].Kind != groupFase || b.out.Groups[b.cur].Name != "" {
		return
	}
	name := pending
	if name == "" && len(steps) > 0 && steps[len(steps)-1].Status == "running" {
		name = steps[len(steps)-1].Name
	}
	if name == "" {
		name = "em andamento"
		if !running {
			name = "interrompida"
		}
	}
	g := &b.out.Groups[b.cur]
	*baseNames = append(*baseNames, name)
	g.Name = b.numbered(name)
	g.Status = "running"
	if !running {
		g.Status = "failed"
	}
	b.cur = -1
}

// groupAgentic: o início vai até o agent_start do gerente (exclusive); dali, cada delegação de
// 1º nível (delegate/child_start, ou agent_start de outro agente fora de delegação, até o
// delegate_done/child_done que a fecha) é um grupo, e os eventos entre elas são turnos do gerente;
// do agentic_run_end em diante, o fim.
func groupAgentic(events []TimelineEvent, steps []RunStep, running bool, now time.Time) timelineGrouping {
	b := newGroupBuilder(events)
	root := ""
	for _, e := range events {
		if e.Kind == "agent_start" && e.Agent != "" {
			root = e.Agent
			break
		}
	}
	started := root == ""
	if root == "" {
		root = "gerente"
	}
	ended := false
	var stack []string
	var baseNames []string
	target := func(e TimelineEvent) string {
		if e.Target != "" {
			return e.Target
		}
		return e.Agent
	}
	for i, e := range events {
		switch {
		case ended || e.Kind == "agentic_run_end":
			if !ended {
				ended = true
				b.closeOpenDelegation(running)
				b.open(groupFim, "fim", i)
			}
			b.assign(i)
			continue
		case !started && !(e.Kind == "agent_start" && e.Agent == root):
			if b.cur < 0 {
				b.open(groupInicio, "início", i)
			}
			b.assign(i)
			continue
		}
		started = true
		if len(stack) == 0 {
			opening := e.Kind == "delegate" || e.Kind == "child_start" || (e.Kind == "agent_start" && e.Agent != "" && e.Agent != root)
			if opening {
				t := target(e)
				if t == "" {
					t = "delegado"
				}
				stack = append(stack, t)
				baseNames = append(baseNames, t)
				b.open(groupDelegacao, b.numbered(t)+" (delegado)", i)
				b.out.Groups[b.cur].Status = "running"
				b.assign(i)
				continue
			}
			if b.cur < 0 || b.out.Groups[b.cur].Kind != groupGerente {
				b.open(groupGerente, root, i)
			}
			b.assign(i)
			continue
		}
		b.assign(i)
		switch e.Kind {
		case "delegate", "child_start":
			stack = append(stack, target(e))
		case "delegate_done", "child_done":
			t := target(e)
			for k := len(stack) - 1; k >= 0; k-- {
				if stack[k] == t {
					stack = append(stack[:k], stack[k+1:]...)
					break
				}
			}
			if len(stack) == 0 {
				g := &b.out.Groups[b.cur]
				g.Status = "ok"
				if ok, known := evOk(e); known && !ok {
					g.Status = "failed"
				}
				b.cur = -1
			}
		}
	}
	if !ended {
		b.closeOpenDelegation(running)
	}
	var top []RunStep
	for _, s := range steps {
		if s.Kind == "delegate" && s.Parent == nil {
			top = append(top, s)
		}
	}
	return b.finish(top, baseNames, now)
}

// closeOpenDelegation: a delegação sem delegate_done fica em andamento (run vivo) ou falha.
func (b *groupBuilder) closeOpenDelegation(running bool) {
	if b.cur < 0 || b.out.Groups[b.cur].Kind != groupDelegacao {
		return
	}
	if !running {
		b.out.Groups[b.cur].Status = "failed"
	}
	b.cur = -1
}

// groupStatusMark: ✓ concluída, ✗ falhou, ● em andamento; "" sem status.
func groupStatusMark(status string) string {
	switch status {
	case "ok":
		return "✓"
	case "failed":
		return "✗"
	case "running":
		return "●"
	}
	return ""
}

// groupLabel: "IMPLEMENT · 2 de 5 · 3m12s · ✓" (início/fim só com o nome; gerente com a duração).
func groupLabel(g timelineGroup, total int) string {
	parts := []string{g.Name}
	if g.Ordinal > 0 {
		parts = append(parts, fmt.Sprintf("%d de %d", g.Ordinal, total))
	}
	if g.HasDur && g.Kind != groupInicio && g.Kind != groupFim {
		parts = append(parts, formatDuration(g.Dur))
	}
	if s := groupStatusMark(g.Status); s != "" {
		parts = append(parts, s)
	}
	return strings.Join(parts, " · ")
}

// separatorText: a linha do separador, preenchida com ─ até `width`; recolhido leva ▸ e a contagem
// de eventos do grupo nesta aba/filtro.
func separatorText(g timelineGroup, total, count int, collapsed bool, width int) string {
	label := groupLabel(g, total)
	if collapsed {
		label = "▸ " + label + " · " + plural(count, "evento", "eventos")
	}
	s := "── " + label + " ──"
	if fill := width - len([]rune(s)); fill > 0 {
		s += strings.Repeat("─", fill)
	}
	return truncate(s, width)
}

// timelineRow: uma linha da lista da linha do tempo — separador de grupo ou evento.
type timelineRow struct {
	Sep   bool
	Group int // índice do grupo (-1 sem agrupamento)
	Count int // no separador: eventos do grupo nesta aba/filtro
	Event TimelineEvent
}

// selectable: eventos sempre; separador só de grupo recolhido (é a única linha dele).
func (r timelineRow) selectable(collapsed map[int]bool) bool {
	return !r.Sep || collapsed[r.Group]
}

// buildTimelineRows: `filtered` (subconjunto em ordem de `all`) com um separador antes de cada
// grupo que ainda tem eventos; grupo recolhido mostra só o separador. Sem grupos, só os eventos.
func buildTimelineRows(all, filtered []TimelineEvent, g timelineGrouping, collapsed map[int]bool) []timelineRow {
	rows := make([]timelineRow, 0, len(filtered)+len(g.Groups))
	if len(g.Groups) == 0 {
		for _, e := range filtered {
			rows = append(rows, timelineRow{Group: -1, Event: e})
		}
		return rows
	}
	pos := make(map[int]int, len(all))
	for i, e := range all {
		pos[e.Seq] = i
	}
	groupOf := func(e TimelineEvent) int {
		if i, ok := pos[e.Seq]; ok && i < len(g.Of) {
			return g.Of[i]
		}
		return -1
	}
	counts := map[int]int{}
	for _, e := range filtered {
		counts[groupOf(e)]++
	}
	last := -2
	for _, e := range filtered {
		gi := groupOf(e)
		if gi != last {
			last = gi
			if gi >= 0 {
				rows = append(rows, timelineRow{Sep: true, Group: gi, Count: counts[gi]})
			}
		}
		if gi >= 0 && collapsed[gi] {
			continue
		}
		rows = append(rows, timelineRow{Group: gi, Event: e})
	}
	return rows
}
