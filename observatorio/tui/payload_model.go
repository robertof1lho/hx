// Estado e teclas da tela de entrada/saída de um evento llm_call/tool_call (F3d-3, etapa 1).
// Aberta do detalhe do run com Enter ou `i`; fecha com Esc e devolve ao detalhe com a mesma
// seleção (m.detailSelectedSeq não é tocado). A tela vive "dentro" do detalhe: m.screen segue
// screenDetail e m.payload.open diz que ela está aberta — assim View(), recarga automática e
// ajuda do detalhe continuam como estão. Render em tui/payload_view.go.
//
// Etapa 2 (já com campos reservados em payloadState): `[`/`]` (chamada anterior/próxima),
// `/` `n`/`N` (busca), `w` (quebra), `y` (copiar por OSC 52). O ponto de entrada das teclas é
// onPayloadKey; o corpo renderizado (linhas já quebradas) sai de payloadBody.
package main

import (
	"encoding/base64"
	"io"
	"os"
	"strings"

	tea "github.com/charmbracelet/bubbletea"
)

// payloadTabs: abas da tela, selecionadas por Tab/Shift+Tab ou 1–3.
var payloadTabs = []string{"entrada", "saída", "ferramentas"}

const (
	payloadTabInput = iota
	payloadTabOutput
	payloadTabTools
)

// payloadCollapsedLines: linhas mostradas de uma mensagem longa antes de recolher.
const payloadCollapsedLines = 6

// payloadState é todo o estado da tela de payload; o valor zero = fechada.
type payloadState struct {
	open  bool
	seq   int    // seq do evento aberto
	kind  string // "llm_call" ou "tool_call"
	agent string
	// priorCalls: llm_call anteriores do mesmo agente na linha do tempo do detalhe.
	priorCalls int

	loading bool
	err     error
	data    *EventPayload

	tab         int
	sysExpanded bool // `s`: texto do system aberto
	allExpanded bool // Enter: todas as mensagens expandidas
	full        bool // `a`: conversa inteira (?full=1)
	fullLoading bool
	scroll      int // primeira linha visível do corpo
	notice      string

	// Etapa 2. noWrap: quebra de linha ligada por padrão (valor zero), `w` desliga.
	noWrap      bool
	searching   bool   // `/` em edição
	searchDraft string // texto em edição
	search      string // busca confirmada (Enter)
	matchIdx    int    // ocorrência atual (0-based) entre as ocorrências de payloadMatches
	flash       string // aviso curto no rodapé ("copiado"); some na próxima tecla
}

// wrapOn: quebra de linha ativa.
func (p payloadState) wrapOn() bool { return !p.noWrap }

// payloadMsg: resposta de GET .../events/:seq[?full=1].
type payloadMsg struct {
	project string
	runID   string
	seq     int
	full    bool
	payload EventPayload
	err     error
}

func payloadCmd(c *Client, project, runID string, seq int, full bool) tea.Cmd {
	return func() tea.Msg {
		p, err := c.EventPayload(project, runID, seq, full)
		return payloadMsg{project: project, runID: runID, seq: seq, full: full, payload: p, err: err}
	}
}

// priorLLMCalls conta os llm_call anteriores (seq menor) do mesmo agente na linha do tempo
// do detalhe.
func (m model) priorLLMCalls(e TimelineEvent) int {
	if m.detail == nil {
		return 0
	}
	n := 0
	for _, t := range m.detail.Timeline {
		if t.Kind == "llm_call" && t.Agent == e.Agent && t.Seq < e.Seq {
			n++
		}
	}
	return n
}

// openPayload abre a tela para o evento selecionado do detalhe (só llm_call/tool_call) e
// dispara a busca do payload.
func (m model) openPayload() (model, tea.Cmd) {
	e, ok := m.currentDetailEvent()
	if !ok || (e.Kind != "llm_call" && e.Kind != "tool_call") {
		return m, nil
	}
	return m.openPayloadEvent(e, payloadState{})
}

// openPayloadEvent abre a tela para `e`, herdando de `prev` só as preferências de leitura
// (quebra, busca e aba — a aba apenas entre llm_call).
func (m model) openPayloadEvent(e TimelineEvent, prev payloadState) (model, tea.Cmd) {
	p, okP := m.currentProject()
	r, okR := m.currentRun()
	if !okP || !okR {
		return m, nil
	}
	st := payloadState{open: true, seq: e.Seq, kind: e.Kind, agent: e.Agent, loading: true,
		priorCalls: m.priorLLMCalls(e), noWrap: prev.noWrap, search: prev.search}
	switch {
	case e.Kind == "tool_call":
		st.tab = payloadTabTools
	case prev.kind == "llm_call" && prev.tab != payloadTabTools:
		st.tab = prev.tab
	}
	m.detailSelectedSeq = e.Seq
	m.payload = st
	return m, payloadCmd(m.client, p.Name, r.RunID, e.Seq, false)
}

// openAdjacentCall: `[` (dir<0) / `]` (dir>0) abrem a llm_call anterior/próxima do mesmo
// agente na linha do tempo do detalhe (inteira, sem o filtro da aba). A seleção do detalhe
// acompanha o evento aberto (Esc volta nela); se o filtro/aba do detalhe a esconderiam, volta
// para a aba "tudo" sem filtro, como o salto de erros. Sem vizinha: nada acontece.
func (m model) openAdjacentCall(dir int) (model, tea.Cmd) {
	if m.detail == nil {
		return m, nil
	}
	var best *TimelineEvent
	for i := range m.detail.Timeline {
		t := &m.detail.Timeline[i]
		if t.Kind != "llm_call" || t.Agent != m.payload.agent {
			continue
		}
		if dir < 0 && t.Seq < m.payload.seq && (best == nil || t.Seq > best.Seq) {
			best = t
		}
		if dir > 0 && t.Seq > m.payload.seq && (best == nil || t.Seq < best.Seq) {
			best = t
		}
	}
	if best == nil {
		return m, nil
	}
	if indexOfSeq(m.currentDetailEvents(), best.Seq) < 0 {
		m.detailTab = 0
		m.detailFilter = ""
		m.detailFiltering = false
		m.detailFilterDraft = ""
	}
	return m.openPayloadEvent(*best, m.payload)
}

// payloadRefreshCmd: com a tela aberta num tool_call `pending` (run vivo, resultado ainda
// cortado), rebusca o payload — o texto completo aparece quando a próxima llm_call é gravada.
func (m model) payloadRefreshCmd() tea.Cmd {
	p := m.payload
	if !p.open || p.loading || p.fullLoading || p.data == nil || !p.data.Pending {
		return nil
	}
	pj, okP := m.currentProject()
	r, okR := m.currentRun()
	if !okP || !okR {
		return nil
	}
	return payloadCmd(m.client, pj.Name, r.RunID, p.seq, false)
}

func (m model) onPayload(msg payloadMsg) (tea.Model, tea.Cmd) {
	if !m.payload.open || msg.seq != m.payload.seq || msg.runID != m.currentRunID() {
		return m, nil // fechou ou trocou de evento antes da resposta: descarta
	}
	if msg.full {
		m.payload.fullLoading = false
		if msg.err != nil {
			m.payload.full = false
			m.payload.notice = "erro ao carregar a conversa inteira: " + msg.err.Error()
			return m, nil
		}
		d := msg.payload
		m.payload.data = &d
		m.payload.notice = ""
		return m, nil
	}
	m.payload.loading = false
	m.payload.err = msg.err
	if msg.err == nil {
		d := msg.payload
		m.payload.data = &d
	}
	return m, nil
}

// --- rolagem -----------------------------------------------------------------------------

// payloadWidth: largura total da caixa (limitada a maxContentWidth, mínimo 40).
func (m model) payloadWidth() int {
	w := m.width
	if w > maxContentWidth {
		w = maxContentWidth
	}
	if w < 40 {
		w = 40
	}
	return w
}

// payloadInnerWidth: colunas disponíveis para o conteúdo dentro das bordas.
func (m model) payloadInnerWidth() int { return m.payloadWidth() - 4 }

// payloadRows: linhas do corpo (altura cheia menos borda superior, cabeçalho, linha em
// branco e borda inferior).
func (m model) payloadRows() int {
	rows := m.height - 4
	if rows < 3 {
		rows = 3
	}
	return rows
}

func (m model) payloadMaxScroll() int {
	max := len(m.payloadBody()) - m.payloadRows()
	if max < 0 {
		return 0
	}
	return max
}

func (m model) scrollPayloadTo(n int) model {
	if max := m.payloadMaxScroll(); n > max {
		n = max
	}
	if n < 0 {
		n = 0
	}
	m.payload.scroll = n
	return m
}

func (m model) payloadHalfPage() int {
	h := m.payloadRows() / 2
	if h < 1 {
		h = 1
	}
	return h
}

// --- teclas ------------------------------------------------------------------------------

func (m model) onPayloadKey(key string) (tea.Model, tea.Cmd) {
	p := &m.payload
	if p.searching {
		return m.onPayloadSearchKey(key), nil
	}
	p.flash = ""
	switch key {
	case "q":
		return m, tea.Quit
	case "esc", "backspace":
		m.payload = payloadState{}
		return m, nil
	case "[":
		return m.openAdjacentCall(-1)
	case "]":
		return m.openAdjacentCall(1)
	case "/":
		p.searching = true
		p.searchDraft = ""
	case "n":
		return m.stepPayloadMatch(1), nil
	case "N":
		return m.stepPayloadMatch(-1), nil
	case "w":
		p.noWrap = !p.noWrap
		p.matchIdx = 0
		return m.scrollPayloadTo(p.scroll), nil
	case "y":
		return m.copyPayloadTab()
	case "tab":
		p.tab = (p.tab + 1) % len(payloadTabs)
		p.scroll, p.matchIdx = 0, 0
	case "shift+tab":
		p.tab = (p.tab - 1 + len(payloadTabs)) % len(payloadTabs)
		p.scroll, p.matchIdx = 0, 0
	case "1", "2", "3":
		p.tab = int(key[0] - '1')
		p.scroll, p.matchIdx = 0, 0
	case "s":
		p.sysExpanded = !p.sysExpanded
		return m.scrollPayloadTo(p.scroll), nil
	case "enter":
		p.allExpanded = !p.allExpanded
		return m.scrollPayloadTo(p.scroll), nil
	case "a":
		return m.togglePayloadFull()
	case "j", "down":
		return m.scrollPayloadTo(p.scroll + 1), nil
	case "k", "up":
		return m.scrollPayloadTo(p.scroll - 1), nil
	case "ctrl+d":
		return m.scrollPayloadTo(p.scroll + m.payloadHalfPage()), nil
	case "ctrl+u":
		return m.scrollPayloadTo(p.scroll - m.payloadHalfPage()), nil
	case "g":
		return m.scrollPayloadTo(0), nil
	case "G":
		return m.scrollPayloadTo(m.payloadMaxScroll()), nil
	}
	return m, nil
}

// --- busca e cópia -----------------------------------------------------------------------

// onPayloadSearchKey: teclas no modo `/` — texto entra no rascunho, Enter confirma (vai para a
// primeira ocorrência a partir da linha visível), Esc cancela (a busca confirmada anterior
// continua).
func (m model) onPayloadSearchKey(key string) model {
	p := &m.payload
	switch key {
	case "esc":
		p.searching, p.searchDraft = false, ""
	case "enter":
		p.search, p.searching, p.searchDraft = p.searchDraft, false, ""
		p.matchIdx = 0
		ms := m.payloadMatchList()
		for i, mt := range ms {
			if mt.line >= p.scroll {
				p.matchIdx = i
				break
			}
		}
		if len(ms) > 0 {
			return m.showPayloadMatch(ms[p.matchIdx])
		}
	case "backspace":
		if r := []rune(p.searchDraft); len(r) > 0 {
			p.searchDraft = string(r[:len(r)-1])
		}
		p.matchIdx = 0
	default:
		if len([]rune(key)) == 1 {
			p.searchDraft += key
			p.matchIdx = 0
		}
	}
	return m
}

// stepPayloadMatch: n (dir>0) / N (dir<0) — próxima/anterior ocorrência, circular, rolando
// até a linha dela.
func (m model) stepPayloadMatch(dir int) model {
	ms := m.payloadMatchList()
	if len(ms) == 0 {
		return m
	}
	m.payload.matchIdx = ((m.payload.matchIdx+dir)%len(ms) + len(ms)) % len(ms)
	return m.showPayloadMatch(ms[m.payload.matchIdx])
}

// showPayloadMatch rola só se a linha da ocorrência estiver fora da janela visível.
func (m model) showPayloadMatch(mt payloadMatch) model {
	if mt.line < m.payload.scroll || mt.line >= m.payload.scroll+m.payloadRows() {
		return m.scrollPayloadTo(mt.line - m.payloadRows()/3)
	}
	return m
}

// clipboardOut: para onde vai a sequência OSC 52 (o terminal); trocado nos testes.
var clipboardOut io.Writer = os.Stdout

// osc52 devolve a sequência que pede ao terminal para copiar `text` para a área de
// transferência (c): ESC ] 52 ; c ; <base64 std> BEL.
func osc52(text string) string {
	return "\x1b]52;c;" + base64.StdEncoding.EncodeToString([]byte(text)) + "\x07"
}

func writeClipboardCmd(seq string) tea.Cmd {
	return func() tea.Msg {
		_, _ = io.WriteString(clipboardOut, seq)
		return nil
	}
}

// copyPayloadTab: `y` copia o texto lógico da aba atual (sem sanitizar, sem recolher).
func (m model) copyPayloadTab() (tea.Model, tea.Cmd) {
	text := m.payloadTabText()
	if text == "" {
		m.payload.flash = "nada para copiar"
		return m, nil
	}
	m.payload.flash = "copiado"
	return m, writeClipboardCmd(osc52(text))
}

// payloadTabText: texto original da aba atual — entrada (system + mensagens da visão atual),
// saída (texto + ferramentas pedidas) ou, num tool_call, argumentos e/ou resultado.
func (m model) payloadTabText() string {
	p := m.payload
	d := p.data
	if d == nil || p.loading || p.noPayload() {
		return ""
	}
	if p.kind == "tool_call" {
		switch p.tab {
		case payloadTabInput:
			return d.Args
		case payloadTabOutput:
			return d.Result
		}
		return d.Args + "\n" + d.Result
	}
	if d.System == nil {
		return ""
	}
	var parts []string
	switch p.tab {
	case payloadTabInput:
		parts = append(parts, "[system]\n"+d.System.Text)
		msgs := d.NewMessages
		if p.full && d.Messages != nil {
			msgs = d.Messages
		}
		for _, msg := range msgs {
			parts = append(parts, "["+msg.Role+"]\n"+msg.Content)
		}
	case payloadTabOutput:
		parts = append(parts, d.Output)
		for _, c := range d.ToolCalls {
			parts = append(parts, "["+c.Name+" "+c.ID+"]\n"+c.Arguments)
		}
	default:
		return ""
	}
	return strings.Join(parts, "\n\n")
}

// togglePayloadFull: `a` alterna entre as mensagens novas e a conversa inteira; a 1ª vez
// refaz o pedido com ?full=1 (o `messages` só vem assim).
func (m model) togglePayloadFull() (tea.Model, tea.Cmd) {
	p := &m.payload
	if p.kind != "llm_call" || p.data == nil || p.data.System == nil {
		return m, nil
	}
	p.full = !p.full
	p.scroll = 0
	if !p.full || p.data.Messages != nil {
		return m, nil
	}
	proj, okP := m.currentProject()
	run, okR := m.currentRun()
	if !okP || !okR {
		p.full = false
		return m, nil
	}
	p.fullLoading = true
	return m, payloadCmd(m.client, proj.Name, run.RunID, p.seq, true)
}
