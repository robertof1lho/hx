// Cópia para a área de transferência (teclas y/Y no detalhe do run e nos alertas). Dois
// caminhos em paralelo: a sequência OSC 52 escrita no terminal (funciona no foot via SSH) e,
// quando há no PATH, `wl-copy` ou `xclip -selection clipboard`, recebendo o texto pelo stdin
// (só argv, sem shell). O executor de comandos, o PATH e o terminal são injetáveis nos testes.
package main

import (
	"io"
	"os/exec"
	"strconv"
	"strings"
	"unicode/utf8"

	tea "github.com/charmbracelet/bubbletea"
)

// osc52Max: teto do texto mandado pelo OSC 52 (muitos terminais recusam payload maior).
const osc52Max = 100 * 1024

// clipRunner executa `name args...` com `stdin` na entrada padrão (sem shell).
type clipRunner func(name string, args []string, stdin string) error

// clipboard: o executor, a busca no PATH e o terminal onde vai o OSC 52 — todos injetáveis.
type clipboard struct {
	run  clipRunner
	look func(string) (string, error)
	term io.Writer
}

func defaultClipboard() *clipboard {
	return &clipboard{
		run: func(name string, args []string, stdin string) error {
			c := exec.Command(name, args...)
			c.Stdin = strings.NewReader(stdin)
			return c.Run()
		},
		look: exec.LookPath,
		term: clipboardOut,
	}
}

// osc52Capped devolve a sequência OSC 52 (osc52, payload_model.go) para `text` cortado em
// osc52Max bytes (sem partir uma runa UTF-8), e se houve corte.
func osc52Capped(text string) (string, bool) {
	truncated := false
	if len(text) > osc52Max {
		cut := osc52Max
		for cut > 0 && !utf8.RuneStart(text[cut]) {
			cut--
		}
		text = text[:cut]
		truncated = true
	}
	return osc52(text), truncated
}

// clipTools: as ferramentas tentadas, na ordem; recebem o texto inteiro pelo stdin.
var clipTools = [][]string{{"wl-copy"}, {"xclip", "-selection", "clipboard"}}

// copy escreve o OSC 52 e tenta as ferramentas; devolve o aviso para a linha de status.
func (c *clipboard) copy(text string) string {
	seq, truncated := osc52Capped(text)
	if c.term != nil {
		_, _ = io.WriteString(c.term, seq)
	}
	if c.look != nil && c.run != nil {
		for _, tool := range clipTools {
			if _, err := c.look(tool[0]); err != nil {
				continue
			}
			if err := c.run(tool[0], tool[1:], text); err == nil {
				return copiedNote(text)
			}
		}
	}
	if truncated {
		return "copiado via terminal (OSC 52, truncado a 100 KB)"
	}
	return "copiado via terminal (OSC 52)"
}

func copiedNote(text string) string {
	n := strings.Count(strings.TrimRight(text, "\n"), "\n") + 1
	if n == 1 {
		return "copiado (1 linha)"
	}
	return "copiado (" + strconv.Itoa(n) + " linhas)"
}

// copyDoneMsg: resultado de uma cópia, mostrado como aviso na linha de status (actionNote).
type copyDoneMsg struct{ note string }

// clipCopyCmd copia `text` fora do Update (wl-copy/xclip podem demorar).
func (m model) clipCopyCmd(text string) tea.Cmd {
	c := m.clip
	if c == nil {
		c = defaultClipboard()
	}
	return func() tea.Msg { return copyDoneMsg{note: c.copy(text)} }
}

func (m model) onCopyDone(msg copyDoneMsg) (tea.Model, tea.Cmd) {
	m.actionNote = msg.note
	return m, nil
}
