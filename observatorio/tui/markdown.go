// Markdown do texto dos modelos (relatórios, revisões, respostas) renderizado no terminal com
// glamour, na tela de payload e na aba "conversa" do detalhe.
// decisão: ADR-0047
//
// Estilo próprio só com as 16 cores ANSI e sem cor de fundo/texto do documento, como o resto da
// TUI: o terminal claro ou escuro dá o tom pela paleta dele, sem consultar o fundo (WithAutoStyle
// pergunta ao terminal e travaria os testes). O perfil de cor é o mesmo do lipgloss (NO_COLOR e
// saída sem TTY viram texto puro). O texto passa por sanitizePayloadText antes: o log não injeta
// sequências de terminal; quem as escreve é só o glamour.
package main

import (
	"strconv"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/charmbracelet/glamour"
	"github.com/charmbracelet/glamour/ansi"
	"github.com/charmbracelet/lipgloss"
	"github.com/muesli/termenv"
)

func mdStr(s string) *string { return &s }
func mdBool(b bool) *bool    { return &b }
func mdUint(n uint) *uint    { return &n }

// markdownStyle: títulos em negrito e cor (sem os `#`), listas com `•`, código em cor própria.
func markdownStyle() ansi.StyleConfig {
	heading := func(color string) ansi.StyleBlock {
		return ansi.StyleBlock{StylePrimitive: ansi.StylePrimitive{Color: mdStr(color), Bold: mdBool(true)}}
	}
	return ansi.StyleConfig{
		Document:              ansi.StyleBlock{Margin: mdUint(0)},
		BlockQuote:            ansi.StyleBlock{Indent: mdUint(1), IndentToken: mdStr("│ "), StylePrimitive: ansi.StylePrimitive{Italic: mdBool(true)}},
		Paragraph:             ansi.StyleBlock{},
		List:                  ansi.StyleList{LevelIndent: 2},
		Heading:               ansi.StyleBlock{StylePrimitive: ansi.StylePrimitive{BlockSuffix: "\n", Bold: mdBool(true)}},
		H1:                    heading("5"),
		H2:                    heading("4"),
		H3:                    heading("6"),
		H4:                    heading("6"),
		H5:                    heading("6"),
		H6:                    heading("8"),
		Strikethrough:         ansi.StylePrimitive{CrossedOut: mdBool(true)},
		Emph:                  ansi.StylePrimitive{Italic: mdBool(true)},
		Strong:                ansi.StylePrimitive{Bold: mdBool(true)},
		HorizontalRule:        ansi.StylePrimitive{Color: mdStr("8"), Format: "\n────────\n"},
		Item:                  ansi.StylePrimitive{BlockPrefix: "• "},
		Enumeration:           ansi.StylePrimitive{BlockPrefix: ". "},
		Task:                  ansi.StyleTask{Ticked: "[✓] ", Unticked: "[ ] "},
		Link:                  ansi.StylePrimitive{Color: mdStr("4"), Underline: mdBool(true)},
		LinkText:              ansi.StylePrimitive{Color: mdStr("6"), Bold: mdBool(true)},
		Image:                 ansi.StylePrimitive{Color: mdStr("4"), Underline: mdBool(true)},
		ImageText:             ansi.StylePrimitive{Color: mdStr("8"), Format: "imagem: {{.text}} →"},
		Code:                  ansi.StyleBlock{StylePrimitive: ansi.StylePrimitive{Color: mdStr("3")}},
		CodeBlock:             ansi.StyleCodeBlock{StyleBlock: ansi.StyleBlock{StylePrimitive: ansi.StylePrimitive{Color: mdStr("3")}, Margin: mdUint(2)}},
		Table:                 ansi.StyleTable{CenterSeparator: mdStr("┼"), ColumnSeparator: mdStr("│"), RowSeparator: mdStr("─")},
		DefinitionDescription: ansi.StylePrimitive{BlockPrefix: "\n→ "},
	}
}

// markdownCache: o texto renderizado por (perfil, largura, texto); a tela redesenha a cada tecla e
// o glamour é caro. Limitado: passando de markdownCacheMax entradas, recomeça do zero.
var (
	markdownMu    sync.Mutex
	markdownCache = map[string][]string{}
)

const markdownCacheMax = 512

// renderMarkdownLines: `text` (markdown) renderizado em linhas de até `width` colunas, no perfil de
// cor do lipgloss; sem linhas em branco nas pontas. Erro do glamour cai no texto quebrado cru.
func renderMarkdownLines(text string, width int) []string {
	return renderMarkdownLinesProfile(text, width, lipgloss.ColorProfile())
}

func renderMarkdownLinesProfile(text string, width int, profile termenv.Profile) []string {
	if width < 10 {
		width = 10
	}
	text = sanitizePayloadText(text)
	key := strconv.Itoa(int(profile)) + "\x00" + strconv.Itoa(width) + "\x00" + text
	markdownMu.Lock()
	if lines, ok := markdownCache[key]; ok {
		markdownMu.Unlock()
		return lines
	}
	markdownMu.Unlock()

	lines := glamourLines(text, width, profile)
	markdownMu.Lock()
	if len(markdownCache) >= markdownCacheMax {
		markdownCache = map[string][]string{}
	}
	markdownCache[key] = lines
	markdownMu.Unlock()
	return lines
}

func glamourLines(text string, width int, profile termenv.Profile) []string {
	r, err := glamour.NewTermRenderer(
		glamour.WithStyles(markdownStyle()),
		glamour.WithWordWrap(width),
		glamour.WithColorProfile(profile),
	)
	if err != nil {
		return wrapPayloadText(text, width)
	}
	out, err := r.Render(text)
	if err != nil {
		return wrapPayloadText(text, width)
	}
	lines := strings.Split(out, "\n")
	for i, l := range lines {
		// O glamour completa cada linha com espaços até a largura; sem eles, cabe em qualquer moldura.
		lines[i] = trimRightVisible(l)
	}
	for len(lines) > 0 && strings.TrimSpace(stripANSI(lines[0])) == "" {
		lines = lines[1:]
	}
	for len(lines) > 0 && strings.TrimSpace(stripANSI(lines[len(lines)-1])) == "" {
		lines = lines[:len(lines)-1]
	}
	if len(lines) == 0 {
		return []string{""}
	}
	return lines
}

// trimRightVisible tira os espaços do fim da linha mesmo quando vêm entre sequências SGR
// ("texto   \x1b[0m"): corta o texto visível e mantém um reset no fim se havia estilo.
func trimRightVisible(l string) string {
	plain := stripANSI(l)
	if plain == l {
		return strings.TrimRight(l, " ")
	}
	keep := len([]rune(strings.TrimRight(plain, " ")))
	var b strings.Builder
	n := 0
	for i := 0; i < len(l); {
		if loc := ansiSGR.FindStringIndex(l[i:]); loc != nil && loc[0] == 0 {
			b.WriteString(l[i : i+loc[1]])
			i += loc[1]
			continue
		}
		r, size := utf8.DecodeRuneInString(l[i:])
		if n < keep {
			b.WriteRune(r)
		}
		n++
		i += size
	}
	return b.String()
}
