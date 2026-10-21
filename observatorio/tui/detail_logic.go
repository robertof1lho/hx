// Lógica pura (sem Bubble Tea) do detalhe de um run: símbolos da linha do tempo, abas,
// filtro, navegação entre erros e agrupamento de erros. Nada aqui lê o terminal nem a rede;
// tudo trabalha sobre []TimelineEvent já carregado (ver tui/types.go e tui/client.go).
package main

import (
	"fmt"
	"regexp"
	"strings"
	"time"
)

// toolResultMarker reconhece o formato real de `detail` de tool_call montado por
// src/sources/timeline.ts: "<ferramenta>: <início do resultado>", onde o resultado pode
// começar com "ERROR:" ou "BLOCKED:" (ver docs/PRODUTO.md e public/format.js:isAlertEvent).
var toolResultMarker = regexp.MustCompile(`^(?:[^:]*: )?(ERROR|BLOCKED):`)

// reviewVerdictSymbol: ✓/✗ do ledger por critério e do painel de juízes (hx ADR-0043), pelo
// `ok` que src/sources/timeline.ts copia do `approved` do evento; sem ele, ✗ (não aprovado).
func reviewVerdictSymbol(e TimelineEvent) string {
	if e.Ok != nil && *e.Ok {
		return "✓"
	}
	return "✗"
}

// detailEventSymbol devolve o símbolo pt-BR de um evento da linha do tempo do detalhe do
// run (contrato da tarefa F3d-2, item 3): ◆ llm_call, ⚙ tool_call, ⊘ resultado BLOCKED:,
// ✗ resultado ERROR: / phase_done ok=false / review reprovado / validation reprovada,
// ▣ phase_done ok, ✓ review (e validation) aprovados, ■ run_end, • demais.
//
// Nome diferente de `eventSymbol` (tui/format.go) de propósito: aquele é o símbolo usado
// hoje na tela principal (só ✓/✗ para fases/review/validation, ▶/■/→/·/•); este cobre o
// conjunto completo exigido pelo detalhe (⊘/⚙/◆/▣). Quem integrar a tela de detalhe decide
// se substitui o uso de `eventSymbol` em view.go por este.
func detailEventSymbol(e TimelineEvent) string {
	switch e.Kind {
	case "llm_call":
		return "◆"
	case "tool_call":
		if m := toolResultMarker.FindStringSubmatch(e.Detail); m != nil {
			if m[1] == "BLOCKED" {
				return "⊘"
			}
			return "✗"
		}
		return "⚙"
	case "phase_done":
		if strings.Contains(e.Detail, "ok=false") {
			return "✗"
		}
		return "▣"
	case "review":
		if strings.Contains(e.Detail, "approved=false") {
			return "✗"
		}
		return "✓"
	case "review_ledger", "review_panel":
		return reviewVerdictSymbol(e)
	case "validation":
		if strings.Contains(e.Detail, "passed=false") {
			return "✗"
		}
		// Suposição: o contrato não lista símbolo para validation aprovada; usamos o mesmo
		// de review aprovado (✓) por consistência — nenhum critério cobre esse caso.
		return "✓"
	case "run_end":
		return "■"
	default:
		return "•"
	}
}

// isErrorEvent é true para os eventos destacados como erro/bloqueio (símbolos ⊘ e ✗).
func isErrorEvent(e TimelineEvent) bool {
	switch detailEventSymbol(e) {
	case "⊘", "✗":
		return true
	default:
		return false
	}
}

// eventLocalTime converte o `ts` ISO (UTC) de um evento para "HH:MM:SS" em hora local;
// devolve "--:--:--" para texto inválido.
func eventLocalTime(ts string) string {
	t, err := time.Parse(time.RFC3339, ts)
	if err != nil {
		return "--:--:--"
	}
	return t.Local().Format("15:04:05")
}

// detailTabs: abas do detalhe do run, na ordem em que aparecem na interface e são
// selecionadas por índice (`[`/`]`, `1`-`9`, `c`, `a`, `0`). "etapas" (stepsTab) é a dos cards por etapa;
// "agentes" (lanesTab, tecla `9`), a das faixas por agente; "conversa" (conversaTab, tecla `c`), o
// run como diálogo por agente; "acessos" (acessosTab, tecla `a`), a das fontes web e das
// autorizações e bloqueios, sempre logo antes de "critérios" (criteriaTab, tecla `0`), a dos
// critérios da revisão — as teclas `c`, `a` e `0` as acham pelo nome, não pela posição.
var detailTabs = []string{"tudo", "llm", "tools", "fases", "review", "erros", "modelos", "etapas", "agentes", "conversa", "acessos", "critérios"}

// detailTabIndex: o índice da aba de nome `name` em detailTabs (-1 se não existe).
func detailTabIndex(name string) int {
	for i, t := range detailTabs {
		if t == name {
			return i
		}
	}
	return -1
}

// detailTabKey: a tecla que abre a aba `i` — `1`…`9` pela posição; "conversa" é sempre `c`,
// "acessos" sempre `a` e "critérios" sempre `0`.
func detailTabKey(i int) string {
	switch i {
	case criteriaTab:
		return "0"
	case conversaTab:
		return "c"
	case acessosTab:
		return "a"
	}
	return string(rune('1' + i))
}

// eventInTab diz se o evento `e` pertence à aba `tab` (índice em detailTabs).
func eventInTab(e TimelineEvent, tab int) bool {
	switch tab {
	case 0: // tudo
		return true
	case 1: // llm
		return e.Kind == "llm_call"
	case 2: // tools
		return e.Kind == "tool_call" || e.Kind == "tool_result"
	case 3: // fases
		switch e.Kind {
		case "phase_start", "phase_done", "validation", "workflow_start", "workflow_end", "correction_loop":
			return true
		}
		return false
	case 4: // review (hx ADR-0043: ledger por critério e painel de juízes junto)
		return e.Kind == "review" || e.Kind == "review_ledger" || e.Kind == "review_panel"
	case 5: // erros
		return isErrorEvent(e)
	case 6: // modelos
		return e.Kind == "llm_call" || e.Kind == "model_fallback"
	default:
		return true
	}
}

// filterEvents devolve, na ordem original, os eventos de `events` que pertencem à aba `tab`
// e cujo kind, agent ou detail contém `text` (comparação sem diferenciar maiúsculas).
func filterEvents(events []TimelineEvent, tab int, text string) []TimelineEvent {
	needle := strings.ToLower(strings.TrimSpace(text))
	out := make([]TimelineEvent, 0, len(events))
	for _, e := range events {
		if !eventInTab(e, tab) {
			continue
		}
		if needle != "" {
			hay := strings.ToLower(e.Kind + " " + e.Agent + " " + e.Detail)
			if !strings.Contains(hay, needle) {
				continue
			}
		}
		out = append(out, e)
	}
	return out
}

// indexOfSeq devolve o índice de `seq` em `events`, ou -1 se não estiver presente (usado
// para manter a seleção pelo seq ao trocar de aba ou filtrar).
func indexOfSeq(events []TimelineEvent, seq int) int {
	for i, e := range events {
		if e.Seq == seq {
			return i
		}
	}
	return -1
}

// nextErrorIndex procura, a partir de (mas sem incluir) `from`, o próximo índice (dir=+1)
// ou anterior (dir=-1) de um evento de erro/bloqueio em `events`; -1 se não achar.
func nextErrorIndex(events []TimelineEvent, from int, dir int) int {
	if dir == 0 {
		return -1
	}
	for i := from + dir; i >= 0 && i < len(events); i += dir {
		if isErrorEvent(events[i]) {
			return i
		}
	}
	return -1
}

// errorGroup é um grupo de eventos de erro/bloqueio com a mesma chave estável (tipo +
// ferramenta + começo do detalhe normalizado).
type errorGroup struct {
	Symbol string
	Kind   string
	Tool   string
	Label  string
	Count  int
	First  string // ts ISO da primeira ocorrência
	Last   string // ts ISO da última ocorrência
	// Sample: o detalhe completo (sem normalizar nem truncar) da 1ª ocorrência, para copiar.
	Sample string
	// Occurrences: cada ocorrência (seq, hora, mensagem completa), no máximo maxGroupOccurrences;
	// Extra conta as que passaram do limite e não foram guardadas.
	Occurrences []errOccurrence
	Extra       int
}

// maxGroupOccurrences limita as ocorrências guardadas por grupo de erro.
const maxGroupOccurrences = 50

// errOccurrence é uma ocorrência de um grupo de erro.
type errOccurrence struct {
	Seq     int
	Ts      string
	Message string
}

// String devolve o rótulo do grupo, ex.: "✗×3 run_command bun test" ou
// "⊘×2 run_command FORCE_COLOR=…".
func (g errorGroup) String() string {
	rest := strings.TrimSpace(g.Tool + " " + g.Label)
	return strings.TrimSpace(fmt.Sprintf("%s×%d %s", g.Symbol, g.Count, rest))
}

var (
	hashLikeRe = regexp.MustCompile(`\b[0-9a-fA-F]{7,}\b`)
	digitRe    = regexp.MustCompile(`[0-9]+`)
)

// eventTool extrai um nome de "ferramenta" do evento: para tool_call, o que vem antes do
// primeiro ":" do detail (nome da ferramenta, conforme src/sources/timeline.ts); para os
// demais, a primeira palavra do detail.
func eventTool(e TimelineEvent) string {
	if e.Kind == "tool_call" {
		if idx := strings.Index(e.Detail, ":"); idx >= 0 {
			return strings.TrimSpace(e.Detail[:idx])
		}
	}
	fields := strings.Fields(e.Detail)
	if len(fields) > 0 {
		return fields[0]
	}
	return ""
}

// normalizeDetailSnippet tira o prefixo "ferramenta:" (se houver), descarta palavras com "/"
// (caminhos) e dígitos/hashes, e corta o resultado em ~30 caracteres — a base da chave
// estável de agrupamento de erros.
func normalizeDetailSnippet(detail, tool string) string {
	s := detail
	if tool != "" {
		prefix := tool + ":"
		if strings.HasPrefix(s, prefix) {
			s = strings.TrimSpace(s[len(prefix):])
		}
	}
	// Aspas simples e o prefixo "env " (comando precedido de variáveis de ambiente, ex.:
	// BLOCKED: 'env FORCE_COLOR=3 ...' vs BLOCKED: 'FORCE_COLOR=3 ...') não distinguem
	// comandos de fato diferentes; removê-los colapsa esses casos no mesmo grupo.
	s = strings.ReplaceAll(s, "'", "")
	fields := strings.Fields(s)
	kept := make([]string, 0, len(fields))
	for _, f := range fields {
		if strings.Contains(f, "/") {
			continue
		}
		if f == "env" {
			continue
		}
		kept = append(kept, f)
	}
	s = strings.Join(kept, " ")
	s = hashLikeRe.ReplaceAllString(s, "")
	s = digitRe.ReplaceAllString(s, "")
	s = strings.Join(strings.Fields(s), " ")
	runes := []rune(s)
	if len(runes) > 30 {
		runes = runes[:30]
	}
	return strings.TrimSpace(string(runes))
}

// groupErrors agrupa os eventos de erro/bloqueio de `events` por chave estável (símbolo +
// kind + ferramenta + começo do detalhe normalizado), na ordem da primeira ocorrência de
// cada grupo, com contagem e timestamp da 1ª e última ocorrência.
func groupErrors(events []TimelineEvent) []errorGroup {
	order := make([]string, 0)
	byKey := make(map[string]*errorGroup)
	for _, e := range events {
		if !isErrorEvent(e) {
			continue
		}
		sym := detailEventSymbol(e)
		tool := eventTool(e)
		snippet := normalizeDetailSnippet(e.Detail, tool)
		key := sym + "|" + e.Kind + "|" + tool + "|" + snippet
		g, ok := byKey[key]
		if !ok {
			g = &errorGroup{Symbol: sym, Kind: e.Kind, Tool: tool, Label: snippet, First: e.Ts, Last: e.Ts, Sample: e.Detail}
			byKey[key] = g
			order = append(order, key)
		}
		g.Count++
		g.Last = e.Ts
		if len(g.Occurrences) < maxGroupOccurrences {
			g.Occurrences = append(g.Occurrences, errOccurrence{Seq: e.Seq, Ts: e.Ts, Message: e.Detail})
		} else {
			g.Extra++
		}
	}
	out := make([]errorGroup, 0, len(order))
	for _, k := range order {
		out = append(out, *byKey[k])
	}
	return out
}

// wrapText quebra `s` em linhas de até `width` runas visíveis, por palavra; uma palavra
// maior que `width` é quebrada no meio. `width` <= 0 devolve `s` como uma única linha.
func wrapText(s string, width int) []string {
	if width <= 0 {
		return []string{s}
	}
	words := strings.Fields(s)
	if len(words) == 0 {
		return []string{""}
	}
	lines := make([]string, 0)
	cur := []rune{}
	for _, w := range words {
		word := []rune(w)
		for len(word) > width {
			if len(cur) > 0 {
				lines = append(lines, string(cur))
				cur = []rune{}
			}
			lines = append(lines, string(word[:width]))
			word = word[width:]
		}
		switch {
		case len(cur) == 0:
			cur = word
		case len(cur)+1+len(word) <= width:
			cur = append(append(cur, ' '), word...)
		default:
			lines = append(lines, string(cur))
			cur = word
		}
	}
	if len(cur) > 0 {
		lines = append(lines, string(cur))
	}
	return lines
}
