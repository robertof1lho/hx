// Aba "conversa" do detalhe do run (tecla `c`): o run contado como diálogo por agente, em ordem
// cronológica — um bloco por vez de agente com a tarefa (uma vez por conversa), cada resposta do
// modelo renderizada como markdown e cada ferramenta numa linha "→ <ferramenta> <argumento> ✓/✗".
// Dados de GET …/runs/<id>/conversation (src/sources/conversation.ts), buscados ao abrir a aba e,
// com o run em andamento, junto da recarga do detalhe. A aba rola por linha (j/k, ctrl+d/u, g/G).
// decisão: ADR-0047
package main

import (
	"fmt"
	"strings"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
)

// conversaTab é o índice da aba "conversa" em detailTabs (logo depois de "agentes"; tecla `c`).
var conversaTab = detailTabIndex("conversa")

// conversaTaskLines: linhas da tarefa mostradas antes de recolher (Enter expande todas).
const conversaTaskLines = 8

// convState: o estado da aba; runID diz de qual run são os dados (outro run = buscar de novo).
type convState struct {
	runID    string
	loading  bool
	err      error
	data     *Conversation
	scroll   int
	expanded bool // Enter: tarefas inteiras
}

// conversationMsg: resposta de GET …/runs/<id>/conversation.
type conversationMsg struct {
	runID string
	conv  Conversation
	err   error
}

func conversationCmd(c *Client, project, runID string) tea.Cmd {
	return func() tea.Msg {
		conv, err := c.Conversation(project, runID)
		return conversationMsg{runID: runID, conv: conv, err: err}
	}
}

// fetchConversation dispara a busca da conversa do run selecionado (mantém os dados atuais na
// tela enquanto a resposta não chega, se forem do mesmo run).
func (m model) fetchConversation() (model, tea.Cmd) {
	p, okP := m.currentProject()
	r, okR := m.currentRun()
	if !okP || !okR {
		return m, nil
	}
	if m.conv.runID != r.RunID {
		m.conv = convState{runID: r.RunID}
	}
	m.conv.loading = true
	return m, conversationCmd(m.client, p.Name, r.RunID)
}

// ensureConversation: na aba "conversa", busca a conversa se ainda não há dados deste run.
func (m model) ensureConversation() (model, tea.Cmd) {
	if m.screen != screenDetail || m.detailTab != conversaTab || m.payload.open {
		return m, nil
	}
	if m.conv.runID == m.currentRunID() && (m.conv.loading || m.conv.data != nil || m.conv.err != nil) {
		return m, nil
	}
	return m.fetchConversation()
}

func (m model) onConversation(msg conversationMsg) (tea.Model, tea.Cmd) {
	if msg.runID != m.conv.runID {
		return m, nil // trocou de run antes da resposta: descarta
	}
	m.conv.loading = false
	m.conv.err = msg.err
	if msg.err == nil {
		d := msg.conv
		m.conv.data = &d
	}
	return m, nil
}

// conversaMark: ✓ ok, ✗ falhou, … ainda sem resultado (cor sempre com símbolo).
func conversaMark(ok *bool) string {
	switch {
	case ok == nil:
		return dimS("…")
	case *ok:
		return colorS(colOk, "✓")
	default:
		return colorS(colBad, "✗")
	}
}

// conversaToolLine: "→ <ferramenta> <argumento principal> ✓/✗" numa linha de `w` colunas.
func conversaToolLine(e ConversationEntry, w int) string {
	mark := conversaMark(e.Ok)
	head := "   " + dimS("→") + " " + lipgloss.NewStyle().Bold(true).Render(sanitizePayloadText(e.Name))
	room := w - lipgloss.Width(head) - 1 - lipgloss.Width(mark) - 1
	arg := ""
	if a := strings.TrimSpace(sanitizePayloadText(e.Arg)); a != "" && room >= 4 {
		arg = " " + dimS(truncate(a, room))
	}
	return head + arg + " " + mark
}

// conversaTurnHeader: "◆ <agente> · <modelo> · #<seq>–#<seq>".
func conversaTurnHeader(t ConversationTurn, w int) string {
	agent := t.Agent
	if agent == "" {
		agent = "agente"
	}
	line := "◆ " + sanitizePayloadText(agent)
	if t.Model != nil && *t.Model != "" {
		line += " · " + sanitizePayloadText(*t.Model)
	}
	seqs := fmt.Sprintf("#%d", t.FirstSeq)
	if t.LastSeq != t.FirstSeq {
		seqs += fmt.Sprintf("–#%d", t.LastSeq)
	}
	return lipgloss.NewStyle().Bold(true).Foreground(colFocus).Render(truncate(line, w-lipgloss.Width(seqs)-3)) + "  " + dimS(seqs)
}

func indentLines(prefix string, lines []string) []string {
	out := make([]string, len(lines))
	for i, l := range lines {
		out[i] = prefix + l
	}
	return out
}

// conversaLines: todas as linhas da conversa em `w` colunas (sem moldura); a rolagem recorta.
func conversaLines(c *Conversation, w int, expanded bool) []string {
	var out []string
	for i, t := range c.Turns {
		if i > 0 {
			out = append(out, "")
		}
		out = append(out, conversaTurnHeader(t, w))
		for _, e := range t.Entries {
			switch e.Kind {
			case "task":
				out = append(out, "   "+styleHeader.Render("▷ tarefa"))
				lines := renderMarkdownLines(e.Text, w-5)
				if !expanded && len(lines) > conversaTaskLines {
					hidden := len(lines) - conversaTaskLines
					lines = append(lines[:conversaTaskLines:conversaTaskLines], dimS(fmt.Sprintf("… +%d linhas (enter expande)", hidden)))
				}
				out = append(out, indentLines("     ", lines)...)
			case "user":
				text := strings.Join(strings.Fields(sanitizePayloadText(e.Text)), " ")
				out = append(out, "   "+dimS(truncate("▷ "+text, w-3)))
			case "assistant":
				out = append(out, "   "+styleHeader.Render("◁ resposta"))
				out = append(out, indentLines("     ", renderMarkdownLines(e.Text, w-5))...)
			case "tool":
				out = append(out, conversaToolLine(e, w))
			}
		}
	}
	return out
}

// conversaBodyLines: o conteúdo da aba (ou o estado: carregando, erro, sem payload).
func (m model) conversaBodyLines(w int) []string {
	c := m.conv
	switch {
	case c.runID != m.currentRunID() || (c.data == nil && c.err == nil):
		return []string{" " + dimS("carregando a conversa…")}
	case c.err != nil && c.data == nil:
		return []string{" " + styleFailed.Render(truncate("erro ao carregar a conversa: "+c.err.Error(), w-1))}
	case !c.data.Payload:
		why := "nenhuma chamada ao modelo no log ainda"
		if c.data.LlmCalls > 0 {
			why = fmt.Sprintf("as %d chamadas ao modelo foram gravadas sem entrada/saída (log_payloads desligado)", c.data.LlmCalls)
		}
		return []string{" " + styleHeader.Render("sem payload gravado"), " " + dimS(truncate(why, w-1))}
	}
	lines := indentLines(" ", conversaLines(c.data, w-1, c.expanded))
	if len(c.data.Turns) == 0 {
		lines = []string{" " + dimS("(nenhuma mensagem)")}
	}
	return lines
}

func (m model) conversaInnerWidth() int {
	w := m.width
	if w > maxContentWidth {
		w = maxContentWidth
	}
	return max(20, w) - 2
}

func (m model) conversaHeight() int { return m.detailRows() + 3 }

// conversaMaxScroll: a primeira linha visível máxima (a última página cheia).
func (m model) conversaMaxScroll() int {
	return max(0, len(m.conversaBodyLines(m.conversaInnerWidth()))-(m.conversaHeight()-2))
}

// renderConversaBody: o corpo da aba "conversa", com a mesma altura dos outros corpos do detalhe.
func (m model) renderConversaBody() string {
	contentW := m.conversaInnerWidth() + 2
	height := m.conversaHeight()
	lines := m.conversaBodyLines(contentW - 2)
	rows := max(1, height-2)
	off := clamp(m.conv.scroll, 0, max(0, len(lines)-rows))
	end := min(len(lines), off+rows)
	top := borderLabels{left: " conversa "}
	if d := m.conv.data; d != nil && d.Payload {
		top.right = dimS(fmt.Sprintf(" %s · %s ", plural(len(d.Agents), "agente", "agentes"), plural(len(d.Turns), "bloco", "blocos")))
	}
	pos := ""
	if len(lines) > rows {
		pos = fmt.Sprintf("%d-%d/%d ", off+1, end, len(lines))
	}
	bottom := borderLabels{left: dimS(" j/k rolar · ctrl+d/u · g/G · enter tarefas "), right: dimS(pos)}
	return m.centerBody(frameBox(contentW, height, top, bottom, lines[off:end], true))
}

// onConversaKey: teclas da aba "conversa" (as demais caem no tratamento comum do detalhe).
func (m model) onConversaKey(key string) (model, bool) {
	half := max(1, (m.conversaHeight()-2)/2)
	switch key {
	case "j", "down":
		m.conv.scroll = clamp(m.conv.scroll+1, 0, m.conversaMaxScroll())
	case "k", "up":
		m.conv.scroll = clamp(m.conv.scroll-1, 0, m.conversaMaxScroll())
	case "ctrl+d":
		m.conv.scroll = clamp(m.conv.scroll+half, 0, m.conversaMaxScroll())
	case "ctrl+u":
		m.conv.scroll = clamp(m.conv.scroll-half, 0, m.conversaMaxScroll())
	case "g":
		m.conv.scroll = 0
	case "G":
		m.conv.scroll = m.conversaMaxScroll()
	case "enter":
		m.conv.expanded = !m.conv.expanded
		m.conv.scroll = clamp(m.conv.scroll, 0, m.conversaMaxScroll())
	default:
		return m, false
	}
	return m, true
}
