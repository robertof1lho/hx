// Aba "acessos" do detalhe do run (tecla `a`): o que o run consultou na internet e as decisões
// de permissão que atingiu, para auditar pesquisa e autorizações. Duas seções sobre a `timeline`
// do detalhe: "fontes web" (eventos `web_access`, com a contagem por domínio no título) e
// "autorizações e bloqueios" (`authorization_granted`, `auto_command`, `auto_blocked`,
// `tool_call_blocked`). Os campos vêm em `access` (src/sources/timeline.ts). Cor sempre com
// símbolo ou texto (NO_COLOR continua legível). A aba rola com j/k, ctrl+d/u e g/G.
package main

import (
	"fmt"
	"net/url"
	"sort"
	"strings"
)

// acessosTab é o índice da aba "acessos" em detailTabs (achado pelo nome; tecla `a`).
var acessosTab = detailTabIndex("acessos")

// accessAgent: quem fez o acesso — o agente do evento; no worker, perfil·id; "—" sem nenhum.
// O web_access do run não traz `agent` (src/orchestrator/tool-wiring.ts não o injeta).
func accessAgent(e TimelineEvent) string {
	if e.Agent != "" {
		return e.Agent
	}
	if a := e.Access; a != nil && (a.Profile != "" || a.WorkerID != "") {
		return strings.Trim(a.Profile+"·"+a.WorkerID, "·")
	}
	return "—"
}

// webDomain: o domínio consultado — host da URL pedida; na busca, o host da URL final ou "busca".
func webDomain(a *AccessInfo) string {
	for _, raw := range []string{a.URL, a.FinalURL} {
		if raw == "" {
			continue
		}
		if u, err := url.Parse(raw); err == nil && u.Hostname() != "" {
			return strings.ToLower(u.Hostname())
		}
	}
	if a.Query != "" {
		return "busca"
	}
	return "?"
}

// formatBytes: tamanho da resposta em B, KB ou MB (base 1024).
func formatBytes(n int) string {
	switch {
	case n >= 1<<20:
		return fmt.Sprintf("%.1f MB", float64(n)/(1<<20))
	case n >= 1<<10:
		return fmt.Sprintf("%.1f KB", float64(n)/(1<<10))
	default:
		return fmt.Sprintf("%d B", n)
	}
}

// webStatus: o desfecho do acesso — `200 · 18.0 KB` no sucesso, `✗ 404`/`✗ erro` na falha,
// `⊘ bloqueado` quando a política de rede recusou o endereço.
func webStatus(a *AccessInfo) string {
	switch a.Outcome {
	case "", "ok":
		parts := []string{}
		if a.Status != nil {
			parts = append(parts, fmt.Sprintf("%d", *a.Status))
		}
		if a.Bytes != nil && *a.Bytes > 0 {
			parts = append(parts, formatBytes(*a.Bytes))
		}
		return strings.Join(parts, " · ")
	case "blocked":
		return styleFailed.Render("⊘ bloqueado")
	default:
		if a.Status != nil {
			return styleFailed.Render(fmt.Sprintf("✗ %d", *a.Status))
		}
		return styleFailed.Render("✗ erro")
	}
}

// webTarget: a URL pedida, ou `busca: <termos>`; na falha sem status, o motivo depois de "—".
func webTarget(e TimelineEvent) string {
	a := e.Access
	t := a.URL
	if t == "" && a.Query != "" {
		t = "busca: " + a.Query
	}
	if t == "" {
		t = a.FinalURL
	}
	if a.Outcome != "" && a.Outcome != "ok" && a.Status == nil && e.Reason != "" {
		t += " — " + e.Reason
	}
	return t
}

// domainCounts: "docs.example.org 2 · busca 1", do domínio mais consultado para o menos.
func domainCounts(web []TimelineEvent) string {
	counts := map[string]int{}
	for _, e := range web {
		counts[webDomain(e.Access)]++
	}
	names := make([]string, 0, len(counts))
	for d := range counts {
		names = append(names, d)
	}
	sort.Slice(names, func(i, j int) bool {
		if counts[names[i]] != counts[names[j]] {
			return counts[names[i]] > counts[names[j]]
		}
		return names[i] < names[j]
	})
	parts := make([]string, len(names))
	for i, d := range names {
		parts[i] = fmt.Sprintf("%s %d", d, counts[d])
	}
	return strings.Join(parts, " · ")
}

// permissionRow: tipo, o que foi pedido e quem concedeu ou por que foi bloqueado.
func permissionRow(e TimelineEvent) (kind, what, why string) {
	a := e.Access
	if a == nil {
		a = &AccessInfo{}
	}
	what = a.Command
	if what == "" {
		what = a.Path
	}
	switch e.Kind {
	case "authorization_granted":
		why = "concedida por " + orDash(a.By)
		if e.Reason != "" {
			why += ": " + e.Reason
		}
		return "✓ autorização", a.Pattern, why
	case "auto_command":
		why = "autorizado por " + orDash(a.AuthorizedBy)
		if a.Classification != "" {
			why += " (" + a.Classification + ")"
		}
		return "✓ auto", what, why
	case "auto_blocked":
		kind = styleFailed.Render("⊘ bloqueio auto")
		if a.Floor {
			kind = styleFailed.Render("⊘ piso do auto")
		}
		if what == "" {
			what = e.Tool
		}
		why = e.Reason
		if len(a.Undone) > 0 {
			why += " (restaurado: " + strings.Join(a.Undone, ", ") + ")"
		}
		return kind, what, why
	default: // tool_call_blocked
		what = a.Target
		if what == "" {
			what = e.Tool
		} else if e.Tool != "" {
			what = e.Tool + " " + what
		}
		return styleFailed.Render("⊘ bloqueio"), what, strings.TrimPrefix(e.Reason, "BLOCKED: ")
	}
}

// isPermissionEvent: os quatro eventos da seção "autorizações e bloqueios".
func isPermissionEvent(kind string) bool {
	switch kind {
	case "authorization_granted", "auto_command", "auto_blocked", "tool_call_blocked":
		return true
	}
	return false
}

// acessosLines: as duas seções da aba, cada linha com no máximo `width` colunas.
func acessosLines(events []TimelineEvent, width int) []string {
	var web, perms []TimelineEvent
	for _, e := range events {
		switch {
		case e.Kind == "web_access" && e.Access != nil:
			web = append(web, e)
		case isPermissionEvent(e.Kind):
			perms = append(perms, e)
		}
	}
	col := func(s string, w int) string { return padRight(fit(s, w), w) }

	title := fmt.Sprintf("fontes web (%d)", len(web))
	if len(web) > 0 {
		title += " · " + domainCounts(web)
	}
	out := []string{fit(styleTitle.Render(title), width)}
	if len(web) == 0 {
		out = append(out, dimS("nenhum acesso web"))
	}
	for _, e := range web {
		line := eventLocalTime(e.Ts) + "  " + col(accessAgent(e), 14) + "  " + col(e.Tool, 10) + "  " +
			col(webStatus(e.Access), 16) + "  " + webTarget(e)
		out = append(out, fit(line, width))
	}

	out = append(out, "", fit(styleTitle.Render(fmt.Sprintf("autorizações e bloqueios (%d)", len(perms))), width))
	if len(perms) == 0 {
		out = append(out, dimS("nenhuma autorização ou bloqueio"))
	}
	for _, e := range perms {
		kind, what, why := permissionRow(e)
		line := eventLocalTime(e.Ts) + "  " + col(accessAgent(e), 14) + "  " + col(kind, 16) + "  " + orDash(what)
		if why != "" {
			line += "  → " + why
		}
		out = append(out, fit(line, width))
	}
	return out
}

// renderAcessosBody: o corpo da aba "acessos", com a mesma altura dos outros corpos do detalhe;
// rola a partir de `acessosOff`.
func (m model) renderAcessosBody() string {
	contentW := m.width
	if contentW > maxContentWidth {
		contentW = maxContentWidth
	}
	height := m.detailRows() + 3
	var events []TimelineEvent
	if m.detail != nil && m.detailFor == m.currentRunID() {
		events = m.detail.Timeline
	}
	lines := acessosLines(events, contentW-4)
	rows := max(1, height-2)
	off := clamp(m.acessosOff, 0, max(0, len(lines)-rows))
	body := make([]string, 0, rows)
	for i := off; i < len(lines) && len(body) < rows; i++ {
		body = append(body, " "+lines[i])
	}
	top := borderLabels{left: " acessos ", right: dimS(" fontes web e permissões ")}
	bottom := borderLabels{}
	if len(lines) > rows {
		bottom.left = dimS(fmt.Sprintf(" j/k rola · g/G início/fim · %d–%d de %d ", off+1, off+len(body), len(lines)))
	}
	return m.centerBody(frameBox(contentW, height, top, bottom, body, true))
}

// onAcessosKey: rolagem da aba "acessos" (as demais teclas caem no tratamento comum do detalhe).
// O deslocamento é limitado na renderização; aqui só não fica negativo nem passa do conteúdo.
func (m model) onAcessosKey(key string) (model, bool) {
	total := 0
	if m.detail != nil {
		total = len(acessosLines(m.detail.Timeline, maxContentWidth))
	}
	rows := max(1, m.detailRows()+1)
	last := max(0, total-rows)
	switch key {
	case "j", "down":
		m.acessosOff = clamp(m.acessosOff+1, 0, last)
	case "k", "up":
		m.acessosOff = clamp(m.acessosOff-1, 0, last)
	case "ctrl+d":
		m.acessosOff = clamp(m.acessosOff+m.detailHalfPage(), 0, last)
	case "ctrl+u":
		m.acessosOff = clamp(m.acessosOff-m.detailHalfPage(), 0, last)
	case "g":
		m.acessosOff = 0
	case "G":
		m.acessosOff = last
	default:
		return m, false
	}
	return m, true
}
