// Aba "critérios" do detalhe do run (tecla `0`): um item por critério da revisão (hx ADR-0043), com
// o status final (✓/✗/–), a rodada em que passou ou há quantas rodadas falha, o trilho por rodada e
// onde os juízes do painel discordaram ("claude-opus-5 ✗ · gemini-3-flash ✓"). Dados de `criteria`
// (src/sources/criteria.ts); cor sempre acompanhada de símbolo (NO_COLOR continua legível).
package main

import (
	"fmt"
	"strings"

	"github.com/charmbracelet/lipgloss"
)

// criteriaTab é o índice da aba "critérios" em detailTabs (achado pelo nome; tecla `0`).
var criteriaTab = detailTabIndex("critérios")

// ordinal: 1ª, 2ª… (rodada é feminino).
func ordinal(n int) string { return fmt.Sprintf("%dª", n) }

// criterionMark: ✓ atendido, ✗ não atendido ou parcial, – fora da rodada ou desconhecido.
func criterionMark(status string) string {
	switch status {
	case "met":
		return colorS(colOk, "✓")
	case "unmet", "partial":
		return colorS(colBad, "✗")
	default:
		return dimS("–")
	}
}

func judgeMark(status *string) string {
	if status == nil {
		return dimS("?")
	}
	return criterionMark(*status)
}

// criterionOutcome: "passou na 2ª rodada", "falha há 2 rodadas (parcial)".
func criterionOutcome(c RunCriterion) string {
	switch c.FinalStatus {
	case "met":
		if c.PassedRound != nil {
			return colorS(colOk, "passou na "+ordinal(*c.PassedRound)+" rodada")
		}
		return colorS(colOk, "passou")
	case "unmet", "partial":
		streak := 0
		for i := len(c.Rounds) - 1; i >= 0; i-- {
			s := c.Rounds[i].Status
			if s == "absent" {
				continue
			}
			if s != "unmet" && s != "partial" {
				break
			}
			streak++
		}
		text := "falha há " + plural(streak, "rodada", "rodadas")
		if c.FinalStatus == "partial" {
			text += " (parcial)"
		}
		return colorS(colBad, text)
	}
	return dimS("fora da revisão")
}

// criterionTrail: o status em cada rodada ("1ª ✗ · 2ª ✓"); vazio com uma rodada só ou quando todas
// as rodadas deram o mesmo (o ✓/✗ da linha já diz tudo).
func criterionTrail(c RunCriterion) string {
	same := true
	for _, r := range c.Rounds {
		if r.Status != c.Rounds[0].Status {
			same = false
		}
	}
	if len(c.Rounds) < 2 || same {
		return ""
	}
	parts := make([]string, 0, len(c.Rounds))
	for _, r := range c.Rounds {
		parts = append(parts, ordinal(r.Round)+" "+criterionMark(r.Status))
	}
	return "rodadas " + strings.Join(parts, " · ")
}

// criterionDisagreements: uma linha por rodada em que os juízes votaram diferente.
func criterionDisagreements(c RunCriterion) []string {
	var out []string
	for _, r := range c.Rounds {
		met, notMet := false, false
		for _, j := range r.Judges {
			if j.Status == nil {
				continue
			}
			if *j.Status == "met" {
				met = true
			} else {
				notMet = true
			}
		}
		if !met || !notMet {
			continue
		}
		parts := make([]string, 0, len(r.Judges))
		for _, j := range r.Judges {
			parts = append(parts, j.Judge+" "+judgeMark(j.Status))
		}
		out = append(out, colorS(colWarn, "≠")+" juízes na "+ordinal(r.Round)+": "+strings.Join(parts, " · "))
	}
	return out
}

// criterionLines: as linhas de um critério com largura `w` (a primeira com id, título e desfecho).
func criterionLines(c RunCriterion, w int, selected bool) []string {
	lead := "  "
	if selected {
		lead = colorS(colFocus, "▸") + " "
	}
	idW := 6
	if lipgloss.Width(c.ID) > idW {
		idW = min(lipgloss.Width(c.ID), 12)
	}
	head := lead + criterionMark(c.FinalStatus) + " " + padRight(fit(c.ID, idW), idW)
	outcome := criterionOutcome(c)
	titleW := w - lipgloss.Width(head) - 1 - lipgloss.Width(outcome) - 2
	line := head
	if c.Title != nil && titleW >= 8 {
		line += " " + padRight(fit(*c.Title, titleW), titleW)
	} else {
		line += strings.Repeat(" ", max(1, titleW+1))
	}
	line += "  " + outcome
	lines := []string{fit(line, w)}
	indent := strings.Repeat(" ", 4)
	if t := criterionTrail(c); t != "" {
		lines = append(lines, fit(indent+dimS(t), w))
	}
	for _, d := range criterionDisagreements(c) {
		lines = append(lines, fit(indent+d, w))
	}
	return lines
}

// criteriaRoundsLine: o resumo das rodadas ("1ª ✗ 5/10 falhando (opus ✗ · gemini ✓) · 2ª ✓ 10/10").
func criteriaRoundsLine(cr RunCriteria) string {
	parts := make([]string, 0, len(cr.Rounds))
	for _, r := range cr.Rounds {
		var p string
		if r.Failing == 0 {
			p = ordinal(r.Round) + " " + colorS(colOk, "✓") + fmt.Sprintf(" %d/%d", r.Total, r.Total)
		} else {
			p = ordinal(r.Round) + " " + colorS(colBad, "✗") + fmt.Sprintf(" %d/%d falhando", r.Failing, r.Total)
		}
		if len(r.Judges) > 1 {
			js := make([]string, 0, len(r.Judges))
			for _, j := range r.Judges {
				mark := colorS(colOk, "✓")
				if !j.Ok {
					mark = colorS(colBad, "✗")
				}
				js = append(js, j.Name+" "+mark)
			}
			p += " (" + strings.Join(js, " · ") + ")"
		}
		parts = append(parts, p)
	}
	return plural(len(cr.Rounds), "rodada", "rodadas") + ": " + strings.Join(parts, " · ")
}

func (m model) detailCriteria() *RunCriteria {
	if m.detail == nil || m.detailFor != m.currentRunID() {
		return nil
	}
	return m.detail.Criteria
}

// renderCriteriaBody: o corpo da aba "critérios", com a mesma altura dos outros corpos do detalhe.
func (m model) renderCriteriaBody() string {
	contentW := m.width
	if contentW > maxContentWidth {
		contentW = maxContentWidth
	}
	height := m.detailRows() + 3
	inner := contentW - 4 // bordas e um espaço de cada lado
	top := borderLabels{left: " critérios "}
	cr := m.detailCriteria()
	if cr == nil || len(cr.Items) == 0 {
		msg := []string{
			" " + dimS("este run não tem ledger de critérios da revisão:"),
			" " + dimS("só a revisão por critério do hx (ADR-0043) grava um, no workflow implement;"),
			" " + dimS("o veredito e as notas da revisão estão na aba 5 review"),
		}
		return m.centerBody(frameBox(contentW, height, top, borderLabels{}, msg, true))
	}
	approved := 0
	for _, c := range cr.Items {
		if c.FinalStatus == "met" {
			approved++
		}
	}
	top.right = dimS(fmt.Sprintf(" %d/%d atendidos ", approved, len(cr.Items)))
	header := []string{" " + fit(criteriaRoundsLine(*cr), inner), ""}

	sel := clampIdx(m.critSel, len(cr.Items))
	var lines []string
	selStart, selEnd := 0, 0
	for i, c := range cr.Items {
		if i == sel {
			selStart = len(lines)
		}
		for _, l := range criterionLines(c, inner, i == sel) {
			lines = append(lines, " "+l)
		}
		if i == sel {
			selEnd = len(lines)
		}
	}
	rows := max(1, height-2-len(header))
	off := 0
	if selEnd > rows {
		off = selEnd - rows
	}
	if selStart < off {
		off = selStart
	}
	body := append([]string{}, header...)
	for i := off; i < len(lines) && len(body) < height-2; i++ {
		body = append(body, lines[i])
	}
	bottom := borderLabels{left: dimS(" j/k escolhe · g/G início/fim ")}
	return m.centerBody(frameBox(contentW, height, top, bottom, body, true))
}

// centerBody junta as linhas e centraliza na tela mais larga que maxContentWidth.
func (m model) centerBody(lines []string) string {
	out := strings.Join(lines, "\n")
	if m.width > maxContentWidth {
		out = lipgloss.PlaceHorizontal(m.width, lipgloss.Center, out)
	}
	return out
}

// onCriteriaKey: teclas da aba "critérios" (as demais caem no tratamento comum do detalhe).
func (m model) onCriteriaKey(key string) (model, bool) {
	n := 0
	if cr := m.detailCriteria(); cr != nil {
		n = len(cr.Items)
	}
	switch key {
	case "j", "down":
		if n > 0 {
			m.critSel = clampIdx(m.critSel+1, n)
		}
		return m, true
	case "k", "up":
		if n > 0 {
			m.critSel = clampIdx(m.critSel-1, n)
		}
		return m, true
	case "g":
		m.critSel = 0
		return m, true
	case "G":
		m.critSel = max(0, n-1)
		return m, true
	}
	return m, false
}
