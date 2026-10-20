// Card de uma chamada de ferramenta (aba "tools" do detalhe e aba "ferramentas" da tela de
// payload): cabeçalho "✓/✗/⊘ <ferramenta> · <duração> · <agente>", argumentos em chave/valor
// (valores longos recolhidos), diff colorido para edit_file/write_file e o resultado, em
// vermelho quando começa com ERROR: e em amarelo com BLOCKED:. Só renderização pura; o estado
// da busca do payload do card está em tui/tool_card_model.go.
package main

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/charmbracelet/lipgloss"
)

var (
	styleBlocked = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("3"))
	styleDiffDel = lipgloss.NewStyle().Foreground(lipgloss.Color("1"))
	styleDiffAdd = lipgloss.NewStyle().Foreground(lipgloss.Color("2"))
	styleDiffAt  = lipgloss.NewStyle().Foreground(lipgloss.Color("6"))
)

// toolDiffContext: linhas de contexto em volta de cada mudança no diff do card.
const toolDiffContext = 3

// toolDiffKeys: as ferramentas de edição do hx (src/tools/fs.ts) e os argumentos que viram
// diff — edit_file troca `old` por `new`; write_file grava `content` inteiro.
var toolDiffKeys = map[string][2]string{
	"edit_file":  {"old", "new"},
	"write_file": {"", "content"},
}

// toolCard: o que o card mostra de uma chamada. Sem payload (ainda carregando ou com erro),
// Result é o começo do resultado que a linha do tempo já traz.
type toolCard struct {
	Tool, Agent string
	// DurationMs: duração da chamada; nil = desconhecida.
	DurationMs *float64
	Args       string
	// ArgsTruncated: só os argumentos cortados do log (sem a llm_call com os completos).
	ArgsTruncated bool
	Result        string
	// Pending/ResultTruncated: avisos de resultado cortado (ver payloadToolBody).
	Pending, ResultTruncated bool
	// Loading: o payload ainda não chegou; Err: falhou.
	Loading bool
	Err     error
}

// toolResultTone: "erro" (ERROR:), "bloqueio" (BLOCKED:) ou "" — a cor do resultado e o
// símbolo do cabeçalho.
func toolResultTone(result string) string {
	r := strings.TrimLeft(result, " \n")
	switch {
	case strings.HasPrefix(r, "ERROR:"):
		return "erro"
	case strings.HasPrefix(r, "BLOCKED:"):
		return "bloqueio"
	}
	return ""
}

func toolToneSymbol(tone string) string {
	switch tone {
	case "erro":
		return "✗"
	case "bloqueio":
		return "⊘"
	}
	return "✓"
}

func toolToneStyle(tone string) (lipgloss.Style, bool) {
	switch tone {
	case "erro":
		return styleFailed, true
	case "bloqueio":
		return styleBlocked, true
	}
	return lipgloss.Style{}, false
}

// formatToolDuration: "320ms", "1,2s", "2m5s"; "—" sem duração.
func formatToolDuration(ms *float64) string {
	if ms == nil || *ms < 0 {
		return "—"
	}
	switch {
	case *ms < 1000:
		return fmt.Sprintf("%dms", int(*ms+0.5))
	case *ms < 60_000:
		return strings.Replace(fmt.Sprintf("%.1fs", *ms/1000), ".", ",", 1)
	}
	return formatDuration(*ms / 1000)
}

// toolCallDurationMs: a duração do tool_call `e` da linha do tempo. O hx não grava a duração
// da ferramenta; o evento sai quando ela termina, então a duração é o intervalo desde o evento
// anterior do mesmo agente que marca o início dela (a llm_call que a pediu ou a ferramenta
// anterior da mesma resposta). Com `durationMs` no evento, vale ele.
func toolCallDurationMs(timeline []TimelineEvent, e TimelineEvent) *float64 {
	if e.DurationMs != nil {
		return e.DurationMs
	}
	end, ok := parseTs(e.Ts)
	if !ok {
		return nil
	}
	idx := indexOfSeq(timeline, e.Seq)
	for i := idx - 1; i >= 0; i-- {
		p := timeline[i]
		if p.Agent != e.Agent || (p.Kind != "llm_call" && p.Kind != "tool_call") {
			continue
		}
		start, ok := parseTs(p.Ts)
		if !ok {
			return nil
		}
		ms := float64(end.Sub(start)) / float64(time.Millisecond)
		if ms < 0 {
			return nil
		}
		return &ms
	}
	return nil
}

// --- argumentos --------------------------------------------------------------------------

// argField: um argumento na ordem em que veio. Str: valor string já decodificado; senão o
// JSON cru. Partial: o texto acabou no meio do valor (argumentos cortados).
type argField struct {
	Key, Value string
	Str        bool
	Partial    bool
}

// scanArgs lê o objeto JSON de argumentos na ordem das chaves (o map do encoding/json
// perderia a ordem) e tolera o texto cortado pelo `trim` do loop do hx ("…" no fim): devolve
// os campos lidos até ali, o último possivelmente parcial. `complete` é true só para um objeto
// lido inteiro.
func scanArgs(s string) (fields []argField, complete bool) {
	i := skipJSONSpace(s, 0)
	if i >= len(s) || s[i] != '{' {
		return nil, false
	}
	i++
	for {
		i = skipJSONSpace(s, i)
		if i >= len(s) {
			return fields, false
		}
		switch s[i] {
		case '}':
			return fields, true
		case ',':
			i++
			continue
		case '"':
		default:
			return fields, false
		}
		key, j, closed := readJSONString(s, i)
		if !closed {
			return fields, false
		}
		i = skipJSONSpace(s, j)
		if i >= len(s) || s[i] != ':' {
			return fields, false
		}
		i = skipJSONSpace(s, i+1)
		if i >= len(s) {
			return fields, false
		}
		if s[i] == '"' {
			val, j, closed := readJSONString(s, i)
			fields = append(fields, argField{Key: key, Value: val, Str: true, Partial: !closed})
			if !closed {
				return fields, false
			}
			i = j
			continue
		}
		j, closed = skipJSONValue(s, i)
		raw := strings.TrimSuffix(strings.TrimSpace(s[i:j]), "…")
		fields = append(fields, argField{Key: key, Value: raw, Partial: !closed})
		if !closed {
			return fields, false
		}
		i = j
	}
}

func skipJSONSpace(s string, i int) int {
	for i < len(s) && (s[i] == ' ' || s[i] == '\n' || s[i] == '\t' || s[i] == '\r') {
		i++
	}
	return i
}

// readJSONString lê a string JSON que abre em s[i] ('"'): o valor decodificado, a posição
// depois das aspas de fechamento e se ela fechou. Sem fechamento (texto cortado), decodifica
// o que veio, sem o "…" do corte e sem um escape pela metade.
func readJSONString(s string, i int) (string, int, bool) {
	for j := i + 1; j < len(s); j++ {
		switch s[j] {
		case '\\':
			j++
		case '"':
			var v string
			if json.Unmarshal([]byte(s[i:j+1]), &v) != nil {
				return s[i+1 : j], j + 1, true
			}
			return v, j + 1, true
		}
	}
	part := strings.TrimSuffix(s[i:], "…")
	for cut := 0; cut <= 6 && cut < len(part); cut++ {
		var v string
		if json.Unmarshal([]byte(part[:len(part)-cut]+`"`), &v) == nil {
			return v, len(s), false
		}
	}
	return part[1:], len(s), false
}

// skipJSONValue pula um valor que não é string (número, literal, objeto, lista) a partir de
// s[i]: devolve onde ele acaba (a vírgula ou a chave de fechamento do objeto de fora) e se
// acabou antes do fim do texto.
func skipJSONValue(s string, i int) (int, bool) {
	depth := 0
	for j := i; j < len(s); j++ {
		switch s[j] {
		case '"':
			_, k, closed := readJSONString(s, j)
			if !closed {
				return len(s), false
			}
			j = k - 1
		case '{', '[':
			depth++
		case ']':
			depth--
		case '}':
			if depth == 0 {
				return j, true
			}
			depth--
		case ',':
			if depth == 0 {
				return j, true
			}
		}
	}
	return len(s), false
}

// foldArgValue: o valor numa linha — a primeira linha dele e "… (+N linhas)" quando tem mais.
func foldArgValue(v string) string {
	v = sanitizePayloadText(v)
	lines := strings.Split(v, "\n")
	if len(lines) <= 1 {
		return v
	}
	return fmt.Sprintf("%s … (+%d linhas)", lines[0], len(lines)-1)
}

// --- card --------------------------------------------------------------------------------

// toolCardLines monta as linhas do card em `w` colunas. `wrap` quebra as linhas longas do
// diff e do resultado (tela de payload); sem ele, elas são cortadas (painel lateral).
func toolCardLines(c toolCard, w int, wrap bool) []string {
	tool := c.Tool
	if tool == "" {
		tool = "tool"
	}
	agent := c.Agent
	if agent == "" {
		agent = "—"
	}
	tone := toolResultTone(c.Result)
	head := fmt.Sprintf("%s %s · %s · %s", toolToneSymbol(tone), tool, formatToolDuration(c.DurationMs), agent)
	headStyle := styleHeader
	if st, ok := toolToneStyle(tone); ok {
		headStyle = st
	}
	out := []string{headStyle.Render(truncate(sanitizePayloadText(head), w))}

	out = append(out, styleDim.Render(payloadRule("argumentos", w)))
	switch {
	case c.Loading:
		out = append(out, styleDim.Render("carregando…"))
	case c.Err != nil:
		out = append(out, styleFailed.Render(truncate("erro ao carregar os argumentos: "+c.Err.Error(), w)))
	}
	fields, complete := scanArgs(c.Args)
	truncated := c.ArgsTruncated || (!complete && strings.HasSuffix(c.Args, "…"))
	diffKeys, isDiff := toolDiffKeys[tool]
	byKey := map[string]argField{}
	for _, f := range fields {
		byKey[f.Key] = f
		if isDiff && (f.Key == diffKeys[0] || f.Key == diffKeys[1]) {
			continue
		}
		val := foldArgValue(f.Value)
		if f.Partial {
			val += "…"
		}
		out = append(out, truncate(f.Key+": "+val, w))
	}
	if len(fields) == 0 && strings.TrimSpace(c.Args) != "" && !complete {
		// não é um objeto JSON legível: o texto cru
		out = append(out, wrapPayloadTextMode(c.Args, w, wrap)...)
	}
	if isDiff && !c.Loading && len(fields) > 0 {
		out = append(out, toolDiffLines(byKey, diffKeys, truncated, w, wrap)...)
	} else if truncated {
		out = append(out, styleDim.Render("argumentos truncados"))
	}

	out = append(out, styleDim.Render(payloadRule(fmt.Sprintf("resultado · %d chars", len([]rune(c.Result))), w)))
	switch {
	case c.Pending:
		out = append(out, styleDim.Render(truncate("⏳ resultado cortado no log: o texto completo chega com a próxima chamada do agente ao modelo", w)))
	case c.ResultTruncated:
		out = append(out, styleFailed.Render(truncate("⚠ resultado truncado no log: o texto completo não pôde ser recuperado", w)))
	}
	st, colored := toolToneStyle(tone)
	for _, l := range wrapPayloadTextMode(c.Result, w, wrap) {
		if colored {
			l = st.Render(l)
		}
		out = append(out, l)
	}
	return out
}

// toolDiffLines: régua "diff <caminho>", a nota de argumentos cortados e o diff unificado do
// que a ferramenta mudou (write_file: tudo adição, o conteúdo anterior não está no log).
func toolDiffLines(byKey map[string]argField, keys [2]string, truncated bool, w int, wrap bool) []string {
	label := "diff"
	if p, ok := byKey["path"]; ok && p.Value != "" {
		label += " " + sanitizePayloadText(p.Value)
	}
	out := []string{styleDim.Render(payloadRule(label, w))}
	if truncated {
		out = append(out, styleDim.Render("argumentos truncados"))
	}
	var before, after []string
	if keys[0] != "" {
		if f, ok := byKey[keys[0]]; ok {
			before = strings.Split(f.Value, "\n")
		}
	}
	if f, ok := byKey[keys[1]]; ok {
		after = strings.Split(f.Value, "\n")
	}
	hunks := unifiedDiff(lineDiff(before, after), toolDiffContext)
	if len(hunks) == 0 {
		return append(out, styleDim.Render("(sem mudanças)"))
	}
	for _, d := range hunks {
		if d.Op == '@' {
			out = append(out, styleDiffAt.Render(truncate(d.Text, w)))
			continue
		}
		// cada pedaço da linha quebrada leva o marcador, para não se confundir com contexto
		marker, st := "  ", lipgloss.Style{}
		switch d.Op {
		case '-':
			marker, st = "- ", styleDiffDel
		case '+':
			marker, st = "+ ", styleDiffAdd
		}
		for _, l := range wrapPayloadTextMode(d.Text, w-2, wrap) {
			l = marker + l
			if d.Op != ' ' {
				l = st.Render(l)
			}
			out = append(out, l)
		}
	}
	return out
}
