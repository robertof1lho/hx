// Desenho das telas de gastos e alertas (F6): caixas arredondadas (frameBox, do painel), uma por
// assunto, empilhadas na largura do painel. Todo texto variável é truncado à largura da coluna.
package main

import (
	"fmt"
	"sort"
	"strings"

	"github.com/charmbracelet/lipgloss"
)

func padLeftW(s string, w int) string {
	if n := lipgloss.Width(s); n < w {
		return strings.Repeat(" ", w-n) + s
	}
	return s
}

// cell corta `s` em `w` colunas e preenche à direita (right=false) ou à esquerda (right=true).
func cell(s string, w int, right bool) string {
	s = truncate(s, w)
	if right {
		return padLeftW(s, w)
	}
	return padRight(s, w)
}

// tableRow junta células com dois espaços; a última coluna flexível é truncada à largura que sobra.
func tableRow(cw int, flexW int, flex string, fixed []string) string {
	return cell(flex, flexW, false) + "  " + strings.Join(fixed, "  ")
}

// flexWidth: largura da coluna flexível dado o total `cw` e as larguras fixas (com 2 de separador).
func flexWidth(cw int, fixed []int) int {
	used := 0
	for _, f := range fixed {
		used += f + 2
	}
	w := cw - used
	if w < 8 {
		w = 8
	}
	return w
}

func (m model) agregadosBox(title, right string, body []string, w int) []string {
	top := borderLabels{left: lipgloss.NewStyle().Bold(true).Foreground(colFocus).Render(title)}
	if right != "" {
		top.right = colorS(colLabel, right)
	}
	padded := make([]string, len(body))
	for i, l := range body {
		padded[i] = " " + l
	}
	return frameBox(w, len(padded)+2, top, borderLabels{}, padded, false)
}

func sortedKeys(mp map[string]int) []string {
	keys := make([]string, 0, len(mp))
	for k := range mp {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool {
		if mp[keys[i]] != mp[keys[j]] {
			return mp[keys[i]] > mp[keys[j]]
		}
		return keys[i] < keys[j]
	})
	return keys
}

// kvLine: "chave n · chave n …", cortada à largura.
func kvLine(label string, mp map[string]int, cw int) string {
	if len(mp) == 0 {
		return dimS(label + " —")
	}
	parts := []string{}
	for _, k := range sortedKeys(mp) {
		parts = append(parts, fmt.Sprintf("%s %d", k, mp[k]))
	}
	return fit(colorS(colLabel, label+" ")+strings.Join(parts, " · "), cw)
}

func (m model) gastosBoxes(w int) [][]string {
	cw := w - 3
	a := m.gastos.agg
	var boxes [][]string

	// US$ por dia
	var usd []float64
	total, maxUsd := 0.0, 0.0
	for _, d := range a.PorDia {
		usd = append(usd, d.Usd)
		total += d.Usd
		if d.Usd > maxUsd {
			maxUsd = d.Usd
		}
	}
	body := []string{colorS(colLabel, "US$/dia ") + Sparkline(usd, gastosDias) + "  total " + formatUSD(total)}
	barW := cw - 40
	if barW > 40 {
		barW = 40
	}
	if barW < 4 {
		barW = 4
	}
	for _, d := range a.PorDia {
		frac := 0.0
		if maxUsd > 0 {
			frac = d.Usd / maxUsd
		}
		dia := d.Dia
		if len(dia) >= 10 {
			dia = dia[5:10]
		}
		body = append(body, fmt.Sprintf("%s %s %s  %d runs ✓%d ✗%d", dia, GaugeColored(frac, barW),
			padLeftW(formatUSD(d.Usd), 9), d.Runs, d.Concluidos, d.Falhos))
	}
	if len(a.PorDia) == 0 {
		body = append(body, dimS("sem dados no período"))
	}
	boxes = append(boxes, m.agregadosBox(fmt.Sprintf("gastos — últimos %d dias · %s", gastosDias, m.gastos.escopoAgregados()), formatUSD(total), body, w))
	if m.gastos.projeto == "" {
		boxes = append(boxes, m.porProjetoBox(a, cw, w))
	}
	boxes = append(boxes, m.agentesBox(a, cw, w))
	boxes = append(boxes, m.metricasBoxes(w)...)

	// por modelo
	fixed := []int{8, 9, 8, 6, 8, 9}
	fw := flexWidth(cw, fixed)
	head := dimS(tableRow(cw, fw, "modelo", []string{padLeftW("chamadas", 8), padLeftW("US$", 9),
		padLeftW("tokens", 8), padLeftW("cache", 6), padLeftW("duração", 8), padLeftW("fallbacks", 9)}))
	body = []string{head}
	for _, mo := range a.PorModelo {
		dur := "—"
		if mo.DuracaoMediaMs != nil {
			dur = formatDuration(*mo.DuracaoMediaMs / 1000)
		}
		body = append(body, tableRow(cw, fw, mo.Modelo, []string{
			cell(fmt.Sprint(mo.Chamadas), 8, true), cell(formatUSD(mo.Usd), 9, true),
			cell(formatTokens(mo.Tokens), 8, true), cell(formatCachePct(mo.CacheHitRate), 6, true),
			cell(dur, 8, true), cell(fmt.Sprint(mo.Fallbacks), 9, true)}))
	}
	boxes = append(boxes, m.agregadosBox("por modelo", "", body, w))

	// por papel
	fixed = []int{8, 9}
	fw = flexWidth(cw, fixed)
	body = []string{dimS(tableRow(cw, fw, "papel", []string{padLeftW("chamadas", 8), padLeftW("US$", 9)}))}
	for _, p := range a.PorPapel {
		body = append(body, tableRow(cw, fw, p.Agente,
			[]string{cell(fmt.Sprint(p.Chamadas), 8, true), cell(formatUSD(p.Usd), 9, true)}))
	}
	boxes = append(boxes, m.agregadosBox("por papel", "", body, w))

	// desfechos e classes de falha
	boxes = append(boxes, m.agregadosBox("desfechos", "",
		[]string{kvLine("desfechos", a.Desfechos, cw), kvLine("falhas", a.ClassesDeFalha, cw)}, w))

	// erros mais frequentes
	body = nil
	for _, e := range a.ErrosFrequentes {
		n := fmt.Sprintf("%dx", e.N)
		line := padLeftW(n, 5) + "  " + truncate(e.Chave, cw/3)
		if e.Exemplo != "" {
			line += dimS("  " + truncate(e.Exemplo, max(cw-lipgloss.Width(line)-2, 0)))
		}
		body = append(body, fit(line, cw))
	}
	if len(body) == 0 {
		body = []string{dimS("nenhum erro no período")}
	}
	boxes = append(boxes, m.agregadosBox("erros mais frequentes", "", body, w))
	return boxes
}

func nivelLabel(nivel string) (string, lipgloss.Color) {
	if nivel == "critico" {
		return "✗ crítico", colBad
	}
	return "▲ atenção", colWarn
}

// alertTipoLabel: rótulo curto (cabe nas 15 colunas do tipo) para os tipos de nome longo;
// os demais passam como vieram. A cópia (y/Y) continua com o tipo cru.
func alertTipoLabel(tipo string) string {
	switch tipo {
	case "revisao_degradada":
		return "revisão degrad."
	case "correcao_sem_progresso":
		return "sem progresso"
	}
	return tipo
}

// alertMotivoLinha: o motivo como cabe na linha. Num run parado por falta de autoridade
// (emenda ADR-0024 do hx) o desfecho cru vira o símbolo ⊘, para os caminhos bloqueados
// aparecerem antes do corte; a cópia (`y`) leva o motivo inteiro.
func alertMotivoLinha(a Alert) string {
	const pre = "halted_needs_authority"
	if a.Tipo != "run_falhou" || !strings.HasPrefix(a.Motivo, pre) {
		return a.Motivo
	}
	if i := strings.Index(a.Motivo, "): "); i >= 0 {
		return outcomeSymbol(pre, false) + " " + a.Motivo[i+3:]
	}
	if i := strings.Index(a.Motivo, ": "); i >= 0 {
		return outcomeSymbol(pre, false) + " " + a.Motivo[i+2:]
	}
	return a.Motivo
}

func (m model) renderAlertas() string {
	w, h := m.painelSize()
	cw := w - 3
	alerts := m.painel.alerts
	var body []string
	switch {
	case m.painel.alertsErr != nil && !m.painel.alertsLoaded:
		body = []string{colorS(colBad, "erro: "+truncate(m.painel.alertsErr.Error(), cw-6))}
	case !m.painel.alertsLoaded:
		body = []string{"carregando…"}
	case len(alerts) == 0:
		body = []string{dimS("nenhum alerta")}
	default:
		// O alvo de run é "projeto/<runId>" (~35 colunas): com 20 fixas saía "observatorio/202610…"
		// e o run não dava para identificar (visto em 2026-10-05). Agora cresce com a tela até caber.
		aw := 20
		for _, a := range alerts {
			if w := len([]rune(a.Alvo)); w > aw {
				aw = w
			}
		}
		if max := cw / 3; aw > max {
			aw = max
		}
		fixed := []int{9, 15, aw, 11}
		fw := flexWidth(cw, fixed)
		// colunas: nível, tipo, alvo, motivo (flexível), desde
		sel := clampIdx(m.alertIdx, len(alerts))
		for i, a := range alerts {
			label, col := nivelLabel(a.Nivel)
			iso := a.Desde
			desde := formatLocal(&iso)
			rest := cell(alertTipoLabel(a.Tipo), 15, false) + "  " + cell(a.Alvo, aw, false) + "  " + cell(alertMotivoLinha(a), fw, false) + "  " + cell(desde, 11, false)
			if i == sel {
				body = append(body, styleSelected.Render(cell(label, 9, false)+"  "+rest))
				continue
			}
			body = append(body, colorS(col, cell(label, 9, false))+"  "+rest)
		}
	}
	right := ""
	if len(alerts) > 0 {
		right = fmt.Sprintf("%d", len(alerts))
	}
	lines := m.agregadosBox("alertas", right, body, w)
	if len(lines) > h-1 && h > 2 {
		lines = lines[:h-1]
	}
	if m.actionNote != "" {
		lines = append(lines, " "+m.actionNote)
	}
	lines = append(lines, dimS(" Esc volta ─ j/k ─ r atualiza ─ g gastos ─ y copiar ─ Y copiar tudo ─ ? ajuda ─ q sai"))
	if m.showHelp {
		lines = append(lines,
			" Ajuda — alertas",
			" j/k, ↑/↓  move a seleção",
			" y         copia o alerta selecionado completo (tipo, projeto, run, mensagem, hora)",
			" Y         copia todos os alertas visíveis",
			" r         recarrega · g gastos · Esc volta ao painel · q sai")
	}
	for i := range lines {
		lines[i] = fit(lines[i], w)
	}
	return m.centered(lines)
}
