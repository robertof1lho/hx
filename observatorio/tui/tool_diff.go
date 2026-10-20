// Diff de linhas do card de ferramenta (edit_file/write_file): LCS sobre as linhas, sem
// dependência nova, e o recorte em blocos unificados com algumas linhas de contexto.
package main

import "fmt"

// diffLine é uma linha do diff: Op ' ' (contexto), '-' (removida), '+' (adicionada) ou '@'
// (cabeçalho de bloco "@@ -a,b +c,d @@" em Text, só na saída de unifiedDiff).
type diffLine struct {
	Op   byte
	Text string
}

// maxDiffCells: teto da tabela do LCS (linhas de a × linhas de b, já sem prefixo e sufixo
// comuns); acima dele o miolo vira "tudo removido, tudo adicionado", sem travar a TUI.
const maxDiffCells = 4_000_000

// lineDiff devolve o diff linha a linha que leva `a` a `b` (maior subsequência comum): as
// linhas comuns com ' ', as de `a` fora dela com '-' e as de `b` com '+'; no trecho trocado,
// as remoções vêm antes das adições.
func lineDiff(a, b []string) []diffLine {
	pre := 0
	for pre < len(a) && pre < len(b) && a[pre] == b[pre] {
		pre++
	}
	suf := 0
	for suf < len(a)-pre && suf < len(b)-pre && a[len(a)-1-suf] == b[len(b)-1-suf] {
		suf++
	}
	out := make([]diffLine, 0, len(a)+len(b))
	for _, l := range a[:pre] {
		out = append(out, diffLine{' ', l})
	}
	out = append(out, lcsDiff(a[pre:len(a)-suf], b[pre:len(b)-suf])...)
	for _, l := range a[len(a)-suf:] {
		out = append(out, diffLine{' ', l})
	}
	return out
}

// lcsDiff: o miolo de lineDiff, por programação dinâmica sobre os sufixos.
func lcsDiff(a, b []string) []diffLine {
	n, m := len(a), len(b)
	var out []diffLine
	if n*m > maxDiffCells || n == 0 || m == 0 {
		for _, l := range a {
			out = append(out, diffLine{'-', l})
		}
		for _, l := range b {
			out = append(out, diffLine{'+', l})
		}
		return out
	}
	// lcs[i*(m+1)+j]: tamanho da maior subsequência comum de a[i:] e b[j:].
	lcs := make([]int32, (n+1)*(m+1))
	for i := n - 1; i >= 0; i-- {
		for j := m - 1; j >= 0; j-- {
			if a[i] == b[j] {
				lcs[i*(m+1)+j] = lcs[(i+1)*(m+1)+j+1] + 1
			} else {
				lcs[i*(m+1)+j] = max(lcs[(i+1)*(m+1)+j], lcs[i*(m+1)+j+1])
			}
		}
	}
	var dels, adds []diffLine
	flush := func() {
		out = append(out, dels...)
		out = append(out, adds...)
		dels, adds = dels[:0], adds[:0]
	}
	i, j := 0, 0
	for i < n && j < m {
		switch {
		case a[i] == b[j]:
			flush()
			out = append(out, diffLine{' ', a[i]})
			i++
			j++
		case lcs[(i+1)*(m+1)+j] >= lcs[i*(m+1)+j+1]:
			dels = append(dels, diffLine{'-', a[i]})
			i++
		default:
			adds = append(adds, diffLine{'+', b[j]})
			j++
		}
	}
	for ; i < n; i++ {
		dels = append(dels, diffLine{'-', a[i]})
	}
	for ; j < m; j++ {
		adds = append(adds, diffLine{'+', b[j]})
	}
	flush()
	return out
}

// unifiedDiff recorta `ops` em blocos com até `ctx` linhas de contexto em volta de cada
// mudança, cada bloco aberto por uma linha '@' "@@ -a,b +c,d @@" (numeração de 1, como no
// diff unificado). Sem mudança nenhuma devolve nil.
func unifiedDiff(ops []diffLine, ctx int) []diffLine {
	var changed []int
	for i, o := range ops {
		if o.Op != ' ' {
			changed = append(changed, i)
		}
	}
	if len(changed) == 0 {
		return nil
	}
	// posição (1-based) em a e em b antes de cada op
	oldAt := make([]int, len(ops)+1)
	newAt := make([]int, len(ops)+1)
	oldAt[0], newAt[0] = 1, 1
	for i, o := range ops {
		oldAt[i+1], newAt[i+1] = oldAt[i], newAt[i]
		if o.Op != '+' {
			oldAt[i+1]++
		}
		if o.Op != '-' {
			newAt[i+1]++
		}
	}
	var out []diffLine
	k := 0
	for k < len(changed) {
		start := max(0, changed[k]-ctx)
		end := min(len(ops), changed[k]+ctx+1)
		k++
		for k < len(changed) && changed[k]-ctx <= end {
			end = min(len(ops), changed[k]+ctx+1)
			k++
		}
		oldN, newN := 0, 0
		for _, o := range ops[start:end] {
			if o.Op != '+' {
				oldN++
			}
			if o.Op != '-' {
				newN++
			}
		}
		out = append(out, diffLine{'@', fmt.Sprintf("@@ -%s +%s @@", hunkRange(oldAt[start], oldN), hunkRange(newAt[start], newN))})
		out = append(out, ops[start:end]...)
	}
	return out
}

// hunkRange: "l,n" do cabeçalho; com n = 0 o diff unificado aponta a linha anterior.
func hunkRange(line, n int) string {
	if n == 0 {
		return fmt.Sprintf("%d,0", line-1)
	}
	return fmt.Sprintf("%d,%d", line, n)
}
