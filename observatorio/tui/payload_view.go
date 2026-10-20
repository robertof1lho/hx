// Renderização da tela de entrada/saída de um evento (F3d-3, etapa 1): caixa de altura cheia
// com abas no título, cabeçalho do evento, corpo rolável e teclas na borda inferior. O corpo
// é uma lista de linhas já quebradas na largura interna (payloadBody); a rolagem só recorta
// essa lista. Todo texto vindo do log passa por sanitizePayloadText (sem ESC/controles).
package main

import (
	"fmt"
	"regexp"
	"strings"
	"unicode"

	"github.com/charmbracelet/lipgloss"
	"github.com/mattn/go-runewidth"
)

// sanitizePayloadText neutraliza caracteres de controle: mantém \n, troca \t por 4 espaços e
// descarta ESC, \r, DEL, C0/C1 restantes (evita que o log injete sequências de terminal).
func sanitizePayloadText(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		switch {
		case r == '\n':
			b.WriteRune(r)
		case r == '\t':
			b.WriteString("    ")
		case unicode.IsControl(r):
			// descartado
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// wrapPayloadLine quebra uma linha (sem \n) em pedaços de no máximo `width` colunas,
// medidas com runewidth.
func wrapPayloadLine(s string, width int) []string {
	if width < 1 {
		width = 1
	}
	if s == "" {
		return []string{""}
	}
	var out []string
	var cur strings.Builder
	w := 0
	for _, r := range s {
		rw := runewidth.RuneWidth(r)
		if w+rw > width && w > 0 {
			out = append(out, cur.String())
			cur.Reset()
			w = 0
		}
		cur.WriteRune(r)
		w += rw
	}
	out = append(out, cur.String())
	return out
}

// wrapPayloadText sanitiza `text` e o quebra em linhas de até `width` colunas.
func wrapPayloadText(text string, width int) []string {
	return wrapPayloadTextMode(text, width, true)
}

// wrapPayloadTextMode: com wrap, quebra em `width` colunas; sem wrap, cada linha lógica vira
// uma linha só, cortada em `width` colunas com "…" no fim quando passa.
func wrapPayloadTextMode(text string, width int, wrap bool) []string {
	text = sanitizePayloadText(text)
	var out []string
	for _, l := range strings.Split(text, "\n") {
		if wrap {
			out = append(out, wrapPayloadLine(l, width)...)
		} else {
			if width < 1 {
				width = 1
			}
			out = append(out, runewidth.Truncate(l, width, "…"))
		}
	}
	return out
}

func payloadRule(label string, width int) string {
	label = "─ " + sanitizePayloadText(label) + " "
	fill := width - lipgloss.Width(label)
	if fill < 0 {
		return truncate(label, width)
	}
	return label + strings.Repeat("─", fill)
}

func payloadRoleIcon(role string) string {
	switch role {
	case "assistant":
		return "◁"
	case "tool":
		return "⚙"
	default:
		return "▷"
	}
}

// payloadToolName: nome da ferramenta de uma mensagem `tool` — `name` ou casado por
// tool_call_id com as tool calls do payload; vazio se nenhum.
func payloadToolName(msg PayloadMessage, calls []PayloadToolCall) string {
	if msg.Name != "" {
		return msg.Name
	}
	if msg.ToolCallID != "" {
		for _, c := range calls {
			if c.ID == msg.ToolCallID {
				return c.Name
			}
		}
	}
	return ""
}

func payloadMessageHeader(msg PayloadMessage, calls []PayloadToolCall) string {
	if msg.Role == "tool" {
		name := payloadToolName(msg, calls)
		if name == "" {
			return fmt.Sprintf("⚙ tool · %d chars", len([]rune(msg.Content)))
		}
		return fmt.Sprintf("⚙ tool · %s · %d chars", name, len([]rune(msg.Content)))
	}
	return payloadRoleIcon(msg.Role) + " " + msg.Role
}

// payloadNoPayload: o servidor respondeu `payload: false`.
func (p payloadState) noPayload() bool {
	return p.data != nil && p.data.Payload != nil && !*p.data.Payload
}

// payloadBody monta as linhas do corpo da aba ativa, já quebradas em payloadInnerWidth.
func (m model) payloadBody() []string {
	p := m.payload
	w := m.payloadInnerWidth()
	switch {
	case p.loading:
		return []string{"carregando…"}
	case p.err != nil:
		return wrapPayloadText("erro ao carregar o payload: "+p.err.Error(), w)
	case p.data == nil:
		return nil
	case p.noPayload():
		return []string{"run gravado sem payloads (log_payloads desligado)"}
	}
	d := p.data
	if p.kind == "tool_call" {
		return m.payloadToolBody(d, w)
	}
	if d.System == nil {
		return []string{"este evento não tem entrada/saída gravadas"}
	}
	switch p.tab {
	case payloadTabOutput:
		return payloadOutputBody(d, w, p.wrapOn())
	case payloadTabTools:
		return []string{styleDim.Render("a aba ferramentas mostra argumentos e resultado de um tool_call;"),
			styleDim.Render("para as ferramentas pedidas por esta chamada veja a aba saída (2).")}
	}
	return m.payloadInputBody(d, w)
}

func (m model) payloadInputBody(d *EventPayload, w int) []string {
	p := m.payload
	var out []string
	if p.sysExpanded {
		out = append(out, fmt.Sprintf("▾ system  %s chars", formatTokens(d.System.Chars)))
		for _, l := range wrapPayloadTextMode(d.System.Text, w-3, p.wrapOn()) {
			out = append(out, "   "+l)
		}
	} else {
		out = append(out, fmt.Sprintf("▸ system  %s chars · s expande", formatTokens(d.System.Chars)))
	}
	conv := fmt.Sprintf("▸ %d chamadas anteriores deste agente", p.priorCalls)
	if p.full {
		conv += fmt.Sprintf(" · conversa inteira (%d msgs) · a volta às novas", d.ConversationLength)
	} else {
		conv += fmt.Sprintf(" · a conversa inteira (%d msgs)", d.ConversationLength)
	}
	out = append(out, truncate(conv, w))

	msgs := d.NewMessages
	switch {
	case p.full && p.fullLoading && d.Messages == nil:
		return append(out, "carregando a conversa inteira…")
	case p.full && d.Messages != nil:
		msgs = d.Messages
		out = append(out, styleDim.Render(payloadRule("conversa inteira", w)))
	case d.PreviousSeq != nil:
		out = append(out, styleDim.Render(payloadRule(fmt.Sprintf("novas desde a chamada #%d", *d.PreviousSeq), w)))
	default:
		out = append(out, styleDim.Render(payloadRule("primeira chamada deste agente", w)))
	}
	if p.notice != "" {
		out = append(out, styleFailed.Render(truncate(sanitizePayloadText(p.notice), w)))
	}
	if len(msgs) == 0 {
		out = append(out, styleDim.Render("(nenhuma mensagem nova)"))
	}
	for _, msg := range msgs {
		out = append(out, styleHeader.Render(truncate(sanitizePayloadText(payloadMessageHeader(msg, d.ToolCalls)), w)))
		if msg.Role == "assistant" {
			out = append(out, foldLines(indentLines("   ", renderMarkdownLines(msg.Content, w-3)), !p.allExpanded)...)
			continue
		}
		out = append(out, payloadFolded(msg.Content, w, !p.allExpanded, p.wrapOn())...)
	}
	return out
}

// payloadFolded: conteúdo recuado em 3 colunas; com `fold`, mais de 6 linhas viram 6 +
// "… +N linhas (enter expande)".
func payloadFolded(content string, w int, fold, wrap bool) []string {
	return foldLines(indentLines("   ", wrapPayloadTextMode(content, w-3, wrap)), fold)
}

// foldLines: com `fold`, mais de 6 linhas viram 6 + "… +N linhas (enter expande)".
func foldLines(lines []string, fold bool) []string {
	if !fold || len(lines) <= payloadCollapsedLines {
		return lines
	}
	hidden := len(lines) - payloadCollapsedLines
	out := append([]string{}, lines[:payloadCollapsedLines]...)
	return append(out, styleDim.Render(fmt.Sprintf("   … +%d linhas (enter expande)", hidden)))
}

func indentPayload(text string, w int, wrap bool) []string {
	var out []string
	for _, l := range wrapPayloadTextMode(text, w-3, wrap) {
		out = append(out, "   "+l)
	}
	return out
}

func payloadOutputBody(d *EventPayload, w int, wrap bool) []string {
	out := []string{styleHeader.Render("◁ assistant")}
	if strings.TrimSpace(d.Output) == "" {
		out = append(out, styleDim.Render("   (sem texto)"))
	} else {
		// O texto do modelo é markdown (ADR-0047): títulos, listas e código saem estilizados.
		out = append(out, indentLines("   ", renderMarkdownLines(d.Output, w-3))...)
	}
	if len(d.ToolCalls) == 0 {
		return out
	}
	out = append(out, styleDim.Render(payloadRule(fmt.Sprintf("%d ferramentas pedidas", len(d.ToolCalls)), w)))
	for _, c := range d.ToolCalls {
		out = append(out, styleHeader.Render(truncate(sanitizePayloadText("⚙ "+c.Name+" · "+c.ID), w)))
		out = append(out, indentPayload(c.Arguments, w, wrap)...)
	}
	return out
}

func (m model) payloadToolBody(d *EventPayload, w int) []string {
	name := d.Tool
	if name == "" {
		name = "tool"
	}
	head := styleHeader.Render(truncate(sanitizePayloadText("⚙ "+name+idSuffix(d.ToolCallID)), w))
	args := append([]string{styleDim.Render(payloadRule("argumentos", w))}, indentPayload(d.Args, w, m.payload.wrapOn())...)
	result := []string{styleDim.Render(payloadRule(fmt.Sprintf("resultado · %d chars", len([]rune(d.Result))), w))}
	switch {
	case d.Pending:
		result = append(result, styleDim.Render(truncate("⏳ resultado cortado no log: o texto completo chega com a próxima chamada do agente ao modelo", w)))
	case d.Truncated:
		result = append(result, styleFailed.Render(truncate("⚠ resultado truncado no log: o texto completo não pôde ser recuperado", w)))
	}
	result = append(result, indentPayload(d.Result, w, m.payload.wrapOn())...)
	switch m.payload.tab {
	case payloadTabInput:
		return append([]string{head}, args...)
	case payloadTabOutput:
		return append([]string{head}, result...)
	}
	// aba ferramentas: o card (status, duração, argumentos em chave/valor, diff, resultado)
	card := toolCard{Tool: d.Tool, Agent: d.Event.Agent, Args: d.Args, ArgsTruncated: d.ArgsTruncated,
		Result: d.Result, Pending: d.Pending, ResultTruncated: d.Truncated}
	if card.Agent == "" {
		card.Agent = m.payload.agent
	}
	if m.detail != nil {
		if i := indexOfSeq(m.detail.Timeline, m.payload.seq); i >= 0 {
			card.DurationMs = toolCallDurationMs(m.detail.Timeline, m.detail.Timeline[i])
		}
	}
	return append([]string{head}, toolCardLines(card, w, m.payload.wrapOn())...)
}

func idSuffix(id string) string {
	if id == "" {
		return ""
	}
	return " · " + id
}

// --- moldura -------------------------------------------------------------------------------

func (m model) payloadHeaderLine() string {
	p := m.payload
	if p.data == nil {
		return fmt.Sprintf("◆ %s #%d · %s", p.kind, p.seq, p.agent)
	}
	ev := p.data.Event
	agent := ev.Agent
	if agent == "" {
		agent = p.agent
	}
	parts := []string{fmt.Sprintf("◆ %s #%d", p.kind, p.seq)}
	if agent != "" {
		parts = append(parts, agent)
	}
	if p.kind == "tool_call" {
		if p.data.Tool != "" {
			parts = append(parts, p.data.Tool)
		}
	} else if ev.Model != "" {
		parts = append(parts, ev.Model)
	}
	parts = append(parts, eventLocalTime(ev.Ts))
	line := strings.Join(parts, " · ")
	if p.kind == "llm_call" && !p.noPayload() {
		// hx ADR-0042: esforço enviado; sem ele (nil), o modelo rodou no padrão do provedor.
		effort := "padrão"
		if ev.Effort != nil && *ev.Effort != "" {
			effort = *ev.Effort
		}
		line += fmt.Sprintf("   entrada %s tok · saída %s tok · US$ %.3f · esforço %s",
			formatTokens(ev.InTokens), formatTokens(ev.OutTokens), ev.Usd, effort)
	}
	return line
}

func payloadTabsLine(active int) string {
	parts := make([]string, len(payloadTabs))
	for i, t := range payloadTabs {
		if i == active {
			parts[i] = "[" + t + "]"
		} else {
			parts[i] = t
		}
	}
	return strings.Join(parts, "  ")
}

// --- busca (ocorrências e destaque) --------------------------------------------------------

// payloadMatch: uma ocorrência da busca — linha do corpo e posição/tamanho em runes.
type payloadMatch struct{ line, col, n int }

var ansiSGR = regexp.MustCompile("\x1b\\[[0-9;]*m")

func stripANSI(s string) string { return ansiSGR.ReplaceAllString(s, "") }

func lowerRunes(s string) []rune {
	r := []rune(s)
	for i, c := range r {
		r[i] = unicode.ToLower(c)
	}
	return r
}

// findRuneMatches: ocorrências (sem sobreposição, sem diferenciar maiúsculas) de q em line,
// como posições em runes. A busca é por linha renderizada: um trecho quebrado entre duas
// linhas não é achado.
func findRuneMatches(line string, q []rune) [][2]int {
	if len(q) == 0 {
		return nil
	}
	l := lowerRunes(line)
	var out [][2]int
	for i := 0; i+len(q) <= len(l); {
		if string(l[i:i+len(q)]) == string(q) {
			out = append(out, [2]int{i, len(q)})
			i += len(q)
		} else {
			i++
		}
	}
	return out
}

// payloadMatchList: ocorrências da busca confirmada (ou, em edição, do rascunho) no corpo da
// aba atual, na ordem de leitura.
func (m model) payloadMatchList() []payloadMatch {
	term := m.payload.search
	if m.payload.searching {
		term = m.payload.searchDraft
	}
	q := lowerRunes(term)
	if len(q) == 0 {
		return nil
	}
	var out []payloadMatch
	for i, l := range m.payloadBody() {
		for _, f := range findRuneMatches(stripANSI(l), q) {
			out = append(out, payloadMatch{line: i, col: f[0], n: f[1]})
		}
	}
	return out
}

// highlightPayloadLine: `plain` (sem ANSI) com as ocorrências em destaque; a atual em vvídeo
// reverso, as outras em negrito sublinhado.
func highlightPayloadLine(plain string, found [][2]int, curCol int) string {
	r := []rune(plain)
	var b strings.Builder
	pos := 0
	for _, f := range found {
		b.WriteString(string(r[pos:f[0]]))
		seg := string(r[f[0] : f[0]+f[1]])
		if f[0] == curCol {
			b.WriteString(styleSelected.Render(seg))
		} else {
			b.WriteString(styleTitle.Render(seg))
		}
		pos = f[0] + f[1]
	}
	b.WriteString(string(r[pos:]))
	return b.String()
}

// --- rodapé ----------------------------------------------------------------------------------

type footerKey struct {
	text string
	drop int // 0 = essencial; maior = sai primeiro quando falta largura
}

// payloadFooterKeys: teclas do rodapé; abaixo de 100 colunas usa rótulos curtos, e em ambas as
// larguras tira as teclas menos importantes até caber em `avail` colunas.
func (m model) payloadFooterKeys(avail int) string {
	narrow := m.width < 100
	pick := func(long, short string) string {
		if narrow {
			return short
		}
		return long
	}
	keys := []footerKey{
		{pick("j/k rolar", "j/k"), 0},
		{pick("g/G", "g/G"), 4},
		{pick("Tab 1-3 abas", "Tab"), 1},
		{pick("[/] chamada", "[/]"), 2},
		{pick("/ n/N busca", "/ n/N"), 1},
		{pick("w quebra", "w"), 3},
		{pick("y copiar", "y"), 2},
	}
	if m.payload.kind == "llm_call" {
		keys = append(keys, footerKey{pick("s system", "s"), 5}, footerKey{pick("a conversa", "a"), 5})
	}
	keys = append(keys, footerKey{pick("enter expande", "enter"), 6}, footerKey{"esc voltar", 0})
	for {
		parts := make([]string, len(keys))
		for i, k := range keys {
			parts[i] = k.text
		}
		line := strings.Join(parts, " · ")
		if lipgloss.Width(line) <= avail {
			return line
		}
		worst := -1
		for i, k := range keys {
			if k.drop > 0 && (worst < 0 || k.drop >= keys[worst].drop) {
				worst = i
			}
		}
		if worst < 0 {
			return truncate(line, avail)
		}
		keys = append(keys[:worst], keys[worst+1:]...)
	}
}

// payloadStatus: prompt de busca em edição, ou o aviso (copiado) e o indicador "k/N
// ocorrências" da busca confirmada.
func (m model) payloadStatus() string {
	p := m.payload
	if p.searching {
		return "/" + sanitizePayloadText(p.searchDraft) + "▏ enter confirma · esc cancela"
	}
	var parts []string
	if p.flash != "" {
		parts = append(parts, p.flash)
	}
	if p.search != "" {
		n := len(m.payloadMatchList())
		label := "ocorrências"
		if m.width < 100 {
			label = "ocorr."
		}
		term := truncate(sanitizePayloadText(p.search), 16)
		if n == 0 {
			parts = append(parts, fmt.Sprintf("“%s” 0 %s", term, label))
		} else {
			parts = append(parts, fmt.Sprintf("“%s” %d/%d %s", term, minInt(p.matchIdx, n-1)+1, n, label))
		}
	}
	return strings.Join(parts, " · ")
}

// payloadFooter: status (se houver) + teclas, em até `avail` colunas.
func (m model) payloadFooter(avail int) string {
	status := m.payloadStatus()
	if status == "" {
		return m.payloadFooterKeys(avail)
	}
	if m.payload.searching {
		return truncate(status, avail)
	}
	status = truncate(status, avail)
	rest := avail - lipgloss.Width(status) - 3
	if rest < 10 {
		return status
	}
	return status + " · " + m.payloadFooterKeys(rest)
}

func (m model) renderPayloadScreen() string {
	W := m.payloadWidth()
	inner := m.payloadInnerWidth()
	rows := m.payloadRows()

	// borda superior: "╭─ <trilha> ── <abas> ─╮"
	proj, _ := m.currentProject()
	tabs := payloadTabsLine(m.payload.tab)
	title := fmt.Sprintf("observatório › %s › #%d %s", proj.Name, m.payload.seq, m.payload.kind)
	titleMax := W - lipgloss.Width(tabs) - 10
	if titleMax < 8 {
		titleMax = 8
	}
	title = truncate(title, titleMax)
	fill := W - 7 - lipgloss.Width(title) - lipgloss.Width(tabs) // "╭─ "+" "+fill+" "+" ─╮"
	if fill < 1 {
		fill = 1
	}
	top := "╭─ " + title + " " + strings.Repeat("─", fill) + " " + tabs + " ─╮"
	top = truncate(top, W)

	body := m.payloadBody()
	start := m.payload.scroll
	if max := len(body) - rows; start > max {
		start = max
	}
	if start < 0 {
		start = 0
	}
	row := func(s string) string {
		s = truncate(s, inner)
		return "│ " + padRight(s, inner) + " │"
	}
	lines := []string{top, row(styleHeader.Render(truncate(sanitizePayloadText(m.payloadHeaderLine()), inner))), row("")}
	byLine := map[int][][2]int{}
	curLine, curCol := -1, -1
	matches := m.payloadMatchList()
	for k, mt := range matches {
		byLine[mt.line] = append(byLine[mt.line], [2]int{mt.col, mt.n})
		if k == m.payload.matchIdx && !m.payload.searching {
			curLine, curCol = mt.line, mt.col
		}
	}
	for i := 0; i < rows; i++ {
		if start+i < len(body) {
			l := body[start+i]
			if f, ok := byLine[start+i]; ok {
				cc := -1
				if start+i == curLine {
					cc = curCol
				}
				l = highlightPayloadLine(stripANSI(l), f, cc)
			}
			lines = append(lines, row(l))
		} else {
			lines = append(lines, row(""))
		}
	}

	pos := ""
	if len(body) > rows {
		pos = fmt.Sprintf(" %d-%d/%d", start+1, minInt(start+rows, len(body)), len(body))
	}
	keys := truncate(m.payloadFooter(W-lipgloss.Width(pos)-6), W-lipgloss.Width(pos)-6)
	bfill := W - 6 - lipgloss.Width(keys) - lipgloss.Width(pos)
	if bfill < 0 {
		bfill = 0
	}
	bottom := "╰─ " + keys + " " + strings.Repeat("─", bfill) + pos + " ─╯"
	lines = append(lines, truncate(bottom, W))

	out := strings.Join(lines, "\n")
	if m.width > W {
		out = lipgloss.PlaceHorizontal(m.width, lipgloss.Center, out)
	}
	return out
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
