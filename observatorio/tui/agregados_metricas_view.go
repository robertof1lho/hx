// Desenho das métricas da janela (últimos 10 dias) na tela de agregados (`t` em gastos):
// ferramentas, skills, taxas de erro, tokens por modelo, aprovação de primeira, custo por run
// concluído, bloqueios por motivo e portões. Mesmo estilo das caixas de agregados_view.go.
package main

import (
	"fmt"
	"strings"

	"github.com/charmbracelet/lipgloss"
)

// pctOf: taxa como "12.3%"; nil (denominador 0) vira "—".
func pctOf(v *float64) string {
	if v == nil {
		return "—"
	}
	return pct(*v)
}

func pct(v float64) string { return fmt.Sprintf("%.1f%%", v*100) }

// diaCurto: "2026-10-05" → "10-05".
func diaCurto(dia string) string {
	if len(dia) >= 10 {
		return dia[5:10]
	}
	return dia
}

func (m model) metricasBoxes(w int) [][]string {
	cw := w - 3
	a := m.gastos.agg
	return [][]string{
		m.ferramentasBox(a, cw, w),
		m.skillsBox(a, cw, w),
		m.taxasErroBox(a, cw, w),
		m.tokensModeloBox(a, cw, w),
		m.aprovacaoBox(a, cw, w),
		m.custoConcluidoBox(a, cw, w),
		m.bloqueiosBox(a, cw, w),
		m.portoesBox(a, cw, w),
	}
}

func (m model) ferramentasBox(a *Aggregates, cw, w int) []string {
	fw := flexWidth(cw, []int{10, 8, 7, 6, 6, 7})
	body := []string{dimS(tableRow(cw, fw, "ferramenta", []string{padRight("parcela", 10), padLeftW("chamadas", 8),
		padLeftW("%", 7), padLeftW("erros", 6), padLeftW("bloq.", 6), padLeftW("% erro", 7)}))}
	maxParc := 0.0
	for _, t := range a.Ferramentas {
		maxParc = max(maxParc, t.Parcela)
	}
	for _, t := range a.Ferramentas {
		frac := 0.0
		if maxParc > 0 {
			frac = t.Parcela / maxParc
		}
		body = append(body, tableRow(cw, fw, t.Ferramenta, []string{colorS(colFocus, HBar(frac, 10)),
			cell(fmt.Sprint(t.Chamadas), 8, true), cell(pct(t.Parcela), 7, true), cell(fmt.Sprint(t.Erros), 6, true),
			cell(fmt.Sprint(t.Bloqueados), 6, true), cell(pct(t.TaxaErro), 7, true)}))
	}
	if len(a.Ferramentas) == 0 {
		body = append(body, dimS("nenhuma chamada no período"))
	}
	return m.agregadosBox("ferramentas mais chamadas", "", body, w)
}

func (m model) skillsBox(a *Aggregates, cw, w int) []string {
	fw := flexWidth(cw, []int{9, 6, 5})
	body := []string{dimS(tableRow(cw, fw, "skill", []string{padLeftW("explícita", 9), padLeftW("eager", 6), padLeftW("runs", 5)}))}
	for _, s := range a.Skills {
		body = append(body, tableRow(cw, fw, s.Skill, []string{cell(fmt.Sprint(s.Explicitas), 9, true),
			cell(fmt.Sprint(s.Eager), 6, true), cell(fmt.Sprint(s.Runs), 5, true)}))
	}
	if len(a.Skills) == 0 {
		body = append(body, dimS("nenhuma skill carregada no período"))
	}
	return m.agregadosBox("skills mais usadas", "explícita = skill_open · eager = do perfil", body, w)
}

func (m model) taxasErroBox(a *Aggregates, cw, w int) []string {
	fw := flexWidth(cw, []int{8, 7, 7, 7, 7, 5, 7})
	row := func(label string, d TaxasErro) string {
		return tableRow(cw, fw, label, []string{cell(fmt.Sprint(d.ChamadasFerramenta), 8, true),
			cell(pctOf(d.TaxaErroFerramenta), 7, true), cell(pctOf(d.TaxaBloqueio), 7, true),
			cell(fmt.Sprint(d.ChamadasLlm), 7, true), cell(pctOf(d.TaxaErroLlm), 7, true),
			cell(fmt.Sprint(d.RunsEncerrados), 5, true), cell(pctOf(d.TaxaFalhaRuns), 7, true)})
	}
	body := []string{dimS(tableRow(cw, fw, "dia", []string{padLeftW("ferram.", 8), padLeftW("% erro", 7), padLeftW("% bloq", 7),
		padLeftW("llm", 7), padLeftW("% erro", 7), padLeftW("runs", 5), padLeftW("% falha", 7)}))}
	for _, d := range a.TaxasErro.PorDia {
		body = append(body, row(diaCurto(d.Dia), d))
	}
	body = append(body, lipgloss.NewStyle().Bold(true).Render(row("total", a.TaxasErro.Total)))
	return m.agregadosBox("taxas de erro", "falha = failed_*/halted_* menos halted_user", body, w)
}

func (m model) tokensModeloBox(a *Aggregates, cw, w int) []string {
	fw := flexWidth(cw, []int{8, 8, 8, 6})
	body := []string{dimS(tableRow(cw, fw, "modelo", []string{padLeftW("entrada", 8), padLeftW("cache", 8),
		padLeftW("saída", 8), padLeftW("%cache", 6)}))}
	for _, mo := range a.PorModelo {
		body = append(body, tableRow(cw, fw, mo.Modelo, []string{cell(formatTokens(mo.InTokens), 8, true),
			cell(formatTokens(mo.CachedTokens), 8, true), cell(formatTokens(mo.OutTokens), 8, true),
			cell(formatCachePct(mo.CacheHitRate), 6, true)}))
	}
	if len(a.PorModelo) == 0 {
		body = append(body, dimS("nenhuma chamada no período"))
	}
	return m.agregadosBox("tokens por modelo", "a entrada inclui o cache", body, w)
}

func (m model) aprovacaoBox(a *Aggregates, cw, w int) []string {
	ap := a.AprovacaoPrimeira
	body := []string{fit(fmt.Sprintf("%s %d de %d runs revisados (%s)", colorS(colLabel, "de primeira"),
		ap.Total.DePrimeira, ap.Total.Revisados, pctOf(ap.Total.Taxa)), cw)}
	var dias []string
	for _, d := range ap.PorDia {
		if d.Revisados > 0 {
			dias = append(dias, fmt.Sprintf("%s %d/%d", diaCurto(d.Dia), d.DePrimeira, d.Revisados))
		}
	}
	if len(dias) > 0 {
		body = append(body, fit(dimS(strings.Join(dias, " · ")), cw))
	}
	return m.agregadosBox("aprovação de primeira na revisão", pctOf(ap.Total.Taxa), body, w)
}

func (m model) custoConcluidoBox(a *Aggregates, cw, w int) []string {
	c := a.CustoPorConcluido
	porRun := "—"
	if c.UsdPorConcluido != nil {
		porRun = formatUSD(*c.UsdPorConcluido)
		if !c.CustoConhecido {
			porRun = "≥" + porRun
		}
	}
	body := []string{fit(fmt.Sprintf("%s por concluído · %d concluídos de %d runs · total %s",
		porRun, c.Concluidos, c.Runs, formatUSD(c.UsdTotal)), cw)}
	if !c.CustoConhecido {
		body = append(body, fit(colorS(colWarn, "preço desconhecido em algum run: o valor é um piso"), cw))
	}
	return m.agregadosBox("custo por run concluído", porRun, body, w)
}

func (m model) bloqueiosBox(a *Aggregates, cw, w int) []string {
	fw := flexWidth(cw, []int{19, 5})
	body := []string{dimS(cell("motivo", 19, false) + "  " + padLeftW("n", 5) + "  exemplo")}
	for _, b := range a.BloqueiosPorMotivo {
		ex := b.Exemplo
		if b.ExemploN > 1 {
			ex = fmt.Sprintf("%dx %s", b.ExemploN, ex)
		}
		body = append(body, cell(b.Classe, 19, false)+"  "+cell(fmt.Sprint(b.N), 5, true)+"  "+dimS(cell(ex, fw, false)))
	}
	if len(a.BloqueiosPorMotivo) == 0 {
		body = append(body, dimS("nenhum bloqueio no período"))
	}
	return m.agregadosBox("bloqueios por motivo", "", body, w)
}

func (m model) portoesBox(a *Aggregates, cw, w int) []string {
	fw := flexWidth(cw, []int{6, 9, 7, 5})
	body := []string{dimS(tableRow(cw, fw, "portão", []string{padLeftW("falhas", 6), padLeftW("execuções", 9),
		padLeftW("% falha", 7), padLeftW("runs", 5)}))}
	for _, p := range a.Portoes {
		body = append(body, tableRow(cw, fw, p.Portao, []string{cell(fmt.Sprint(p.Falhas), 6, true),
			cell(fmt.Sprint(p.Execucoes), 9, true), cell(pct(p.TaxaFalha), 7, true), cell(fmt.Sprint(p.Runs), 5, true)}))
	}
	if len(a.Portoes) == 0 {
		body = append(body, dimS("nenhum portão rodou no período"))
	}
	return m.agregadosBox("portões que mais falham", "", body, w)
}
