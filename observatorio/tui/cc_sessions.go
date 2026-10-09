// Sessões do Claude Code ligadas aos runs do hx (ADR-0040 do hx): a tela `C` do painel (lista com
// modelo, effort, custo, duração, tokens, runs e total com o hx; os runs da sessão selecionada
// embaixo) e a caixa "Sessão do Claude Code" no detalhe do run.
package main

import (
	"fmt"

	tea "github.com/charmbracelet/bubbletea"
)

type ccSessionsMsg struct {
	list []CcSession
	err  error
}

type ccState struct {
	list   []CcSession
	err    error
	loaded bool
	idx    int
	runIdx int
	// focoRuns: j/k e Enter agem nos runs da sessão (Tab alterna).
	focoRuns bool
}

func fetchCcSessionsCmd(c *Client) tea.Cmd {
	return func() tea.Msg {
		l, err := c.CcSessions()
		return ccSessionsMsg{list: l, err: err}
	}
}

func (m model) openCC() (tea.Model, tea.Cmd) {
	m.screen = screenCC
	m.showHelp = false
	return m, fetchCcSessionsCmd(m.client)
}

func (m model) onCcSessions(msg ccSessionsMsg) (tea.Model, tea.Cmd) {
	m.cc.err = msg.err
	if msg.err != nil {
		return m, nil
	}
	m.cc.list = msg.list
	m.cc.loaded = true
	m.cc.idx = clampIdx(m.cc.idx, len(msg.list))
	return m, nil
}

func (m model) ccSelected() (CcSession, bool) {
	if len(m.cc.list) == 0 {
		return CcSession{}, false
	}
	return m.cc.list[clampIdx(m.cc.idx, len(m.cc.list))], true
}

func (m model) onCcKey(key string) (tea.Model, tea.Cmd) {
	c := &m.cc
	switch key {
	case "q", "ctrl+c":
		return m, tea.Quit
	case "esc", "backspace":
		m.screen = screenPainel
	case "r":
		return m, fetchCcSessionsCmd(m.client)
	case "tab":
		c.focoRuns = !c.focoRuns
	case "up", "k":
		if c.focoRuns {
			s, _ := m.ccSelected()
			c.runIdx = clampIdx(c.runIdx-1, len(s.Runs))
		} else {
			c.idx = clampIdx(c.idx-1, len(c.list))
			c.runIdx = 0
		}
	case "down", "j":
		if c.focoRuns {
			s, _ := m.ccSelected()
			c.runIdx = clampIdx(c.runIdx+1, len(s.Runs))
		} else {
			c.idx = clampIdx(c.idx+1, len(c.list))
			c.runIdx = 0
		}
	case "enter":
		s, ok := m.ccSelected()
		if !ok || len(s.Runs) == 0 {
			return m, nil
		}
		r := s.Runs[clampIdx(c.runIdx, len(s.Runs))]
		if r.Projeto == nil {
			return m.warn("run " + r.RunID + " sem projeto conhecido")
		}
		return m.openRunDetailFor(*r.Projeto, r.RunID)
	}
	return m, nil
}

func strOr(p *string, def string) string {
	if p == nil || *p == "" {
		return def
	}
	return *p
}

func (m model) renderCC() string {
	w, h := m.painelSize()
	cw := w - 3
	var lines []string
	switch {
	case m.cc.err != nil && !m.cc.loaded:
		lines = m.gastosBox("sessões do Claude Code", "", []string{colorS(colBad, "erro: "+truncate(m.cc.err.Error(), cw-6))}, w)
	case !m.cc.loaded:
		lines = m.gastosBox("sessões do Claude Code", "", []string{"carregando…"}, w)
	case len(m.cc.list) == 0:
		lines = m.gastosBox("sessões do Claude Code", "", []string{
			dimS("nenhuma sessão registrada: rode `hx cc install` no projeto (ou `hx onboard --handoff`)"),
			dimS("para a statusline e os hooks do hx gravarem custo, modelo e effort de cada sessão"),
		}, w)
	default:
		fixed := []int{16, 6, 9, 7, 8, 4, 9, 9}
		fw := flexWidth(cw, fixed)
		head := dimS(tableRow(cw, fw, "sessão", []string{padRight("modelo", 16), padRight("effort", 6), padLeftW("CC US$", 9),
			padLeftW("duração", 7), padLeftW("tokens", 8), padLeftW("runs", 4), padLeftW("hx US$", 9), padLeftW("total", 9)}))
		body := []string{head}
		total := 0.0
		for i, s := range m.cc.list {
			total += s.TotalUsd
			nome := strOr(s.Nome, s.ID)
			if i == m.cc.idx {
				nome = "› " + nome
			} else {
				nome = "  " + nome
			}
			modelo := strOr(s.ModeloNome, strOr(s.Modelo, "—"))
			row := tableRow(cw, fw, nome, []string{cell(modelo, 16, false), cell(strOr(s.Effort, "—"), 6, false),
				cell(formatUSD(s.CustoUsd), 9, true), cell(formatDuration(s.DuracaoMs/1000), 7, true),
				cell(formatTokens(s.Tokens.Entrada+s.Tokens.Saida), 8, true), cell(fmt.Sprint(len(s.Runs)), 4, true),
				cell(formatUSD(s.HxUsd), 9, true), cell(formatUSD(s.TotalUsd), 9, true)})
			if i == m.cc.idx && !m.cc.focoRuns {
				row = colorS(colFocus, row)
			}
			body = append(body, row)
		}
		lines = m.gastosBox("sessões do Claude Code", fmt.Sprintf("total com o hx %s", formatUSD(total)), body, w)
		if s, ok := m.ccSelected(); ok {
			lines = append(lines, m.ccRunsBox(s, w)...)
		}
	}
	if len(lines) > h-1 && h > 2 {
		lines = lines[:h-1]
	}
	lines = append(lines, dimS(" Esc volta ─ j/k sessão ─ Tab runs ─ ↵ abre o run ─ r atualiza ─ q sai"))
	for i := range lines {
		lines[i] = fit(lines[i], w)
	}
	return m.centered(lines)
}

func (m model) ccRunsBox(s CcSession, w int) []string {
	cw := w - 3
	info := fmt.Sprintf("%s · %s · effort %s · CC %s · %s · linhas +%d −%d", s.ID, strOr(s.Modelo, "—"), strOr(s.Effort, "—"),
		strOr(s.Version, "?"), "API "+formatDuration(s.DuracaoApiM/1000), s.Linhas.Adicionadas, s.Linhas.Removidas)
	body := []string{dimS(truncate(info, cw))}
	body = append(body, ccModelosLines(s, cw)...)
	for i, r := range s.Runs {
		mark := "  "
		if m.cc.focoRuns && i == m.cc.runIdx {
			mark = colorS(colFocus, "› ")
		}
		delta := "—"
		if r.CcDeltaUsd != nil {
			delta = formatUSD(*r.CcDeltaUsd)
		}
		line := fmt.Sprintf("%s%s %s  hx %s  CC no run %s  %s", mark, outcomeSymbol(r.Outcome, false), padRight(truncate(r.Outcome, 20), 20),
			padLeftW(formatUSD(r.Usd), 9), padLeftW(delta, 9), dimS(strOr(r.Projeto, "?")+"/"+r.RunID))
		body = append(body, fit(line, cw))
	}
	if len(s.Runs) == 0 {
		body = append(body, dimS("nenhum run do hx começado por esta sessão"))
	}
	return m.gastosBox("runs da sessão", "", body, w)
}

// ccStrip: a caixa "Sessão do Claude Code" do detalhe do run (vazia sem ligação).
func (m model) ccStrip() []string {
	r, ok := m.currentRun()
	if !ok || m.detail == nil || m.detailFor != r.RunID || m.detail.CcSession == nil {
		return nil
	}
	b := m.detail.CcSession
	w := m.width
	if w > maxContentWidth {
		w = maxContentWidth
	}
	cw := w - 3
	l1 := fmt.Sprintf("%s · %s · effort %s · %s · CC %s", strOr(b.SessionName, b.SessionID), strOr(b.Model, "—"),
		strOr(b.Effort, "—"), strOr(b.PermissionMode, "—"), strOr(b.Version, "?"))
	delta := "—"
	if b.DeltaUsd != nil {
		delta = formatUSD(*b.DeltaUsd)
	}
	l2 := "custo do CC durante o run " + delta
	if b.AtLink != nil && b.AtEnd != nil {
		l2 += dimS(fmt.Sprintf(" (%s → %s)", formatUSD(b.AtLink.CostUsd), formatUSD(b.AtEnd.CostUsd)))
	}
	if b.DeltaDurationMs != nil {
		l2 += " · " + formatDuration(*b.DeltaDurationMs/1000) + " de sessão"
	}
	if b.SessionCostUsd != nil {
		l2 += " · sessão " + formatUSD(*b.SessionCostUsd)
	}
	if b.Live {
		l2 += colorS(colWarn, " · ao vivo")
	}
	box := m.gastosBox("Sessão do Claude Code", "", []string{fit(l1, cw), fit(l2, cw)}, w)
	if m.width > w {
		pad := (m.width - w) / 2
		for i := range box {
			box[i] = fmt.Sprintf("%*s%s", pad, "", box[i])
		}
	}
	return box
}

// ccModelosLines: o uso por modelo da sessão, com a divisão principal × subagentes × auxiliares
// quando vem do OpenTelemetry; sem ele, uma linha da statusline avisando de onde veio.
func ccModelosLines(s CcSession, cw int) []string {
	var out []string
	for _, mo := range s.Modelos {
		if mo.Fonte != "otel" {
			out = append(out, fit(dimS(fmt.Sprintf("modelo %s · %s · fonte statusline (sem tokens por modelo: hx cc install --otel)",
				mo.Modelo, formatUSD(mo.Usd))), cw))
			continue
		}
		cache := "—"
		if mo.CacheHitRate != nil {
			cache = formatCachePct(*mo.CacheHitRate)
		}
		tok := mo.Tokens.Entrada + mo.Tokens.Saida
		line := fmt.Sprintf("%s %s · %s tok · cache %s · fonte otel", padRight(truncate(mo.Modelo, 28), 28), padLeftW(formatUSD(mo.Usd), 9), formatTokens(tok), cache)
		if mo.PorOrigem != nil {
			po := mo.PorOrigem
			line += dimS(fmt.Sprintf(" · principal %s · subagentes %s · aux. %s", formatUSD(po.Main.Usd), formatUSD(po.Subagent.Usd), formatUSD(po.Auxiliary.Usd)))
		}
		out = append(out, fit(line, cw))
	}
	return out
}
