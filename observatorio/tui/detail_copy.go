// Foco no painel "Erros agrupados", clique numa linha de erro e cópia (y/Y) na tela de detalhe
// do run. O texto copiado é sempre o completo, como guardado no evento — o que a tela mostra
// vem truncado com "…". A cópia em si está em clipboard.go.
package main

import (
	"fmt"
	"strings"

	tea "github.com/charmbracelet/bubbletea"
)

func (m model) detailErrorGroups() []errorGroup {
	if m.detail == nil {
		return nil
	}
	return groupErrors(m.detail.Timeline)
}

// errSelIndex: o grupo selecionado, preso ao intervalo [0, n).
func (m model) errSelIndex(n int) int {
	if n == 0 {
		return -1
	}
	return clampIdx(m.detailErrIdx, n)
}

func (m model) moveErrSelection(delta int) model {
	n := len(m.detailErrorGroups())
	if n == 0 {
		return m
	}
	m.detailErrIdx = clampIdx(m.errSelIndex(n)+delta, n)
	m.detailErrExpanded = false
	return m
}

// errWindow: grupos [start, end) que cabem no painel de `rows` linhas (título + 2 linhas por
// grupo), mantendo `sel` visível.
func errWindow(n, sel, rows int) (int, int) {
	visible := (rows - 1) / 2
	if visible < 1 {
		visible = 1
	}
	if n <= visible {
		return 0, n
	}
	start := 0
	if sel >= visible {
		start = sel - visible + 1
	}
	return start, start + visible
}

// eventCopyText: hora, tipo, agente, modelo, ferramenta e o detalhe completo do evento.
func (m model) eventCopyText(e TimelineEvent) string {
	var b strings.Builder
	fmt.Fprintf(&b, "run: %s\n", m.currentRunID())
	fmt.Fprintf(&b, "seq: %d\n", e.Seq)
	fmt.Fprintf(&b, "hora: %s (%s)\n", eventLocalTime(e.Ts), e.Ts)
	fmt.Fprintf(&b, "tipo: %s\n", e.Kind)
	if e.Agent != "" {
		fmt.Fprintf(&b, "agente: %s\n", e.Agent)
	}
	if e.Model != "" {
		fmt.Fprintf(&b, "modelo: %s\n", e.Model)
	}
	if e.Tool != "" {
		fmt.Fprintf(&b, "ferramenta: %s\n", e.Tool)
	}
	if e.Reason != "" {
		fmt.Fprintf(&b, "motivo: %s\n", e.Reason)
	}
	b.WriteString("detalhe:\n" + e.Detail + "\n")
	return b.String()
}

// groupCopyText: mensagem completa (1ª ocorrência), contagem e 1ª/última ocorrência do grupo.
func groupCopyText(runID string, g errorGroup) string {
	var b strings.Builder
	fmt.Fprintf(&b, "run: %s\n", runID)
	fmt.Fprintf(&b, "erro: %s ×%d (%s)\n", g.Symbol, g.Count, g.Kind)
	if g.Tool != "" {
		fmt.Fprintf(&b, "ferramenta: %s\n", g.Tool)
	}
	fmt.Fprintf(&b, "1ª: %s (%s) · última: %s (%s)\n", eventLocalTime(g.First), g.First, eventLocalTime(g.Last), g.Last)
	b.WriteString("mensagem:\n" + g.Sample + "\n")
	fmt.Fprintf(&b, "ocorrências: %d\n", g.Count)
	for i, o := range g.Occurrences {
		fmt.Fprintf(&b, "\n[%d] seq %d · %s (%s)\n%s\n", i+1, o.Seq, eventLocalTime(o.Ts), o.Ts, o.Message)
	}
	if g.Extra > 0 {
		fmt.Fprintf(&b, "\n+%d ocorrências omitidas (limite de %d por grupo)\n", g.Extra, maxGroupOccurrences)
	}
	return b.String()
}

// occurrenceCopyText: só a ocorrência selecionada de um grupo aberto.
func occurrenceCopyText(runID string, g errorGroup, o errOccurrence) string {
	var b strings.Builder
	fmt.Fprintf(&b, "run: %s\n", runID)
	fmt.Fprintf(&b, "erro: %s (%s)\n", g.Symbol, g.Kind)
	if g.Tool != "" {
		fmt.Fprintf(&b, "ferramenta: %s\n", g.Tool)
	}
	fmt.Fprintf(&b, "seq: %d\nhora: %s (%s)\n", o.Seq, eventLocalTime(o.Ts), o.Ts)
	b.WriteString("mensagem:\n" + o.Message + "\n")
	return b.String()
}

// occSelIndex: a ocorrência selecionada do grupo `g`, presa a [0, len).
func (m model) occSelIndex(g errorGroup) int {
	if len(g.Occurrences) == 0 {
		return -1
	}
	return clampIdx(m.detailOccIdx, len(g.Occurrences))
}

// moveOccSelection move a seleção dentro das ocorrências do grupo aberto.
func (m model) moveOccSelection(delta int) model {
	groups := m.detailErrorGroups()
	i := m.errSelIndex(len(groups))
	if i < 0 {
		return m
	}
	if n := len(groups[i].Occurrences); n > 0 {
		m.detailOccIdx = clampIdx(m.occSelIndex(groups[i])+delta, n)
	}
	return m
}

// copyDetailSelection (y): o grupo selecionado com foco em "Erros agrupados", senão o evento
// selecionado na linha do tempo.
func (m model) copyDetailSelection() tea.Cmd {
	if m.detailFocusErrors {
		groups := m.detailErrorGroups()
		if i := m.errSelIndex(len(groups)); i >= 0 {
			if m.detailErrExpanded {
				if j := m.occSelIndex(groups[i]); j >= 0 {
					return m.clipCopyCmd(occurrenceCopyText(m.currentRunID(), groups[i], groups[i].Occurrences[j]))
				}
			}
			return m.clipCopyCmd(groupCopyText(m.currentRunID(), groups[i]))
		}
		return nil
	}
	if e, ok := m.currentDetailEvent(); ok {
		return m.clipCopyCmd(m.eventCopyText(e))
	}
	return nil
}

// copyDetailAllErrors (Y): relatório em texto com o run e todos os grupos de erro, completos.
func (m model) copyDetailAllErrors() tea.Cmd {
	if m.detail == nil {
		return nil
	}
	s := m.detail.Summary
	p, _ := m.currentProject()
	var b strings.Builder
	fmt.Fprintf(&b, "run: %s\nprojeto: %s\ntarefa: %s\ndesfecho: %s\n", s.RunID, p.Name, s.Task, s.Outcome)
	groups := m.detailErrorGroups()
	fmt.Fprintf(&b, "erros agrupados: %d\n", len(groups))
	for i, g := range groups {
		fmt.Fprintf(&b, "\n--- %d/%d ---\n", i+1, len(groups))
		b.WriteString(groupCopyText(s.RunID, g))
	}
	return m.clipCopyCmd(b.String())
}

// onDetailMouse: clique esquerdo numa linha do painel "Erros agrupados" foca o painel e
// seleciona o grupo (rótulo ou linha dos horários).
func (m model) onDetailMouse(msg tea.MouseMsg) (tea.Model, tea.Cmd) {
	if msg.Action != tea.MouseActionPress || msg.Button != tea.MouseButtonLeft {
		return m, nil
	}
	if m.payload.open || m.showHelp || m.detail == nil || m.detailFor != m.currentRunID() {
		return m, nil
	}
	if detailTabs[m.detailTab] == "tools" && !m.detailFocusErrors {
		return m, nil // a caixa de baixo mostra "Ferramentas"
	}
	top := strings.Count(m.detailHeaderBlock(), "\n") + 1
	rows := m.detailRows()
	var errTop, errRows, x0, x1 int
	if m.width < narrowWidth {
		parts := splitRows(rows-6, 3)
		errTop = top + parts[0] + 3 + parts[1] + 3
		errRows = parts[2]
		x0, x1 = 0, m.width
	} else {
		contentW := min(m.width, maxContentWidth)
		leftW := clamp(contentW*60/100, 30, contentW-30)
		off := 0
		if m.width > contentW {
			off = (m.width - contentW) / 2
		}
		parts := splitRows(rows-3, 2)
		errTop = top + parts[0] + 3
		errRows = parts[1]
		x0, x1 = off+leftW, off+contentW
	}
	if msg.X < x0 || msg.X >= x1 {
		return m, nil
	}
	groups := m.detailErrorGroups()
	start, end := errWindow(len(groups), m.errSelIndex(len(groups)), errRows)
	line := msg.Y - (errTop + 2) // borda + título
	if line < 0 {
		return m, nil
	}
	i := start + line/2
	if i >= end {
		return m, nil
	}
	m.detailFocusErrors = true
	m.detailErrIdx = i
	return m, nil
}
