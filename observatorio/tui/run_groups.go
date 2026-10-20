// Agrupamento da lista de runs por branch/worktree (tecla `B`): todos os runs de uma feature
// juntos, com a situação da branch em relação ao checkout principal. Os cabeçalhos só existem na
// renderização; a seleção (`runIdx`) continua andando só sobre os runs.
package main

import (
	"fmt"
	"strings"

	"github.com/charmbracelet/lipgloss"
)

// runGroup: os runs (já filtrados) de um mesmo checkout, na ordem da lista (mais novo primeiro).
type runGroup struct {
	worktree     string
	branch       *string
	mainCheckout bool
	merged       *bool
	runs         []RunSummary
}

func runGroupKey(r RunSummary) string {
	b := ""
	if r.Branch != nil {
		b = *r.Branch
	}
	return r.Worktree + "\x00" + b
}

// groupRuns agrupa preservando a ordem: o grupo do run mais novo vem primeiro e, dentro de cada
// grupo, os runs ficam na ordem em que chegaram (a API manda do mais novo para o mais antigo).
func groupRuns(rs []RunSummary) []runGroup {
	var groups []runGroup
	pos := map[string]int{}
	for _, r := range rs {
		k := runGroupKey(r)
		i, ok := pos[k]
		if !ok {
			i = len(groups)
			pos[k] = i
			groups = append(groups, runGroup{worktree: r.Worktree, branch: r.Branch, mainCheckout: r.MainCheckout, merged: r.BranchMerged})
		}
		groups[i].runs = append(groups[i].runs, r)
	}
	return groups
}

// flattenGroups: a ordem dos runs na lista agrupada (a mesma que `visibleRuns` devolve).
func flattenGroups(groups []runGroup) []RunSummary {
	var out []RunSummary
	for _, g := range groups {
		out = append(out, g.runs...)
	}
	return out
}

// groupStatus: símbolo e texto da situação da branch (cor sempre com símbolo).
func groupStatus(g runGroup) (string, lipgloss.Color) {
	switch {
	case g.mainCheckout:
		return "● principal", colRunning
	case g.merged == nil:
		return "? sem status", colDim
	case *g.merged:
		return "✓ integrada", colOk
	default:
		return "○ em aberto", colWarn
	}
}

// groupHeader: "⎇ branch · worktree · N runs · US$ · situação", cortado na largura.
func groupHeader(g runGroup, width int) string {
	branch := "(destacado)"
	if g.branch != nil && *g.branch != "" {
		branch = *g.branch
	}
	usd := 0.0
	for _, r := range g.runs {
		usd += r.UsdEquivalent
	}
	n := fmt.Sprintf("%d runs", len(g.runs))
	if len(g.runs) == 1 {
		n = "1 run"
	}
	parts := []string{"⎇ " + branch}
	if g.worktree != "" {
		parts = append(parts, g.worktree)
	}
	status, col := groupStatus(g)
	tail := " · " + n + " · " + formatUSD(usd) + " · " + status
	head := strings.Join(parts, " · ")
	// A situação é o que importa: a branch/worktree encolhem antes dela.
	room := width - lipgloss.Width(tail)
	if room < 4 {
		return truncate(head+tail, width)
	}
	return styleHeader.Render(truncate(head, room)) + strings.Replace(tail, status, colorS(col, status), 1)
}
