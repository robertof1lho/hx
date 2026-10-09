package main

import (
	"bytes"
	"encoding/base64"
	"errors"
	"strconv"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
)

// fakeClip: área de transferência com executor, PATH e terminal falsos.
type fakeClip struct {
	term  bytes.Buffer
	calls []string // "nome args" de cada execução
	stdin []string
	path  map[string]bool
	fail  bool
}

func (f *fakeClip) clipboard() *clipboard {
	return &clipboard{
		run: func(name string, args []string, stdin string) error {
			f.calls = append(f.calls, strings.TrimSpace(name+" "+strings.Join(args, " ")))
			f.stdin = append(f.stdin, stdin)
			if f.fail {
				return errors.New("falhou")
			}
			return nil
		},
		look: func(name string) (string, error) {
			if f.path[name] {
				return "/usr/bin/" + name, nil
			}
			return "", errors.New("não achado")
		},
		term: &f.term,
	}
}

func decodeOSC52(t *testing.T, s string) string {
	t.Helper()
	if !strings.HasPrefix(s, "\x1b]52;c;") || !strings.HasSuffix(s, "\x07") {
		t.Fatalf("sequência OSC 52 malformada: %q", s)
	}
	raw, err := base64.StdEncoding.DecodeString(strings.TrimSuffix(strings.TrimPrefix(s, "\x1b]52;c;"), "\x07"))
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func TestOSC52EncodingAndCap(t *testing.T) {
	seq, tr := osc52Capped("olá")
	if seq != "\x1b]52;c;b2zDoQ==\x07" || tr {
		t.Fatalf("osc52Capped = %q, %v", seq, tr)
	}
	big := strings.Repeat("é", osc52Max) // 2 bytes por runa
	seq, tr = osc52Capped(big)
	got := decodeOSC52(t, seq)
	if !tr || len(got) > osc52Max || !strings.HasPrefix(big, got) {
		t.Fatalf("corte errado: truncado=%v len=%d", tr, len(got))
	}
}

func TestClipboardRunnerGetsFullTextAndToasts(t *testing.T) {
	text := strings.Repeat("linha longa\n", 20000) // > 100 KB
	f := &fakeClip{path: map[string]bool{"wl-copy": true, "xclip": true}}
	note := f.clipboard().copy(text)
	if len(f.calls) != 1 || f.calls[0] != "wl-copy" || f.stdin[0] != text {
		t.Fatalf("wl-copy deveria receber o texto inteiro pelo stdin: %v", f.calls)
	}
	if note != "copiado (20000 linhas)" {
		t.Fatalf("aviso = %q", note)
	}
	if got := decodeOSC52(t, f.term.String()); len(got) > osc52Max {
		t.Fatalf("OSC 52 deveria ser cortado em 100 KB")
	}

	f = &fakeClip{path: map[string]bool{"xclip": true}}
	f.clipboard().copy("a")
	if len(f.calls) != 1 || f.calls[0] != "xclip -selection clipboard" {
		t.Fatalf("sem wl-copy deveria usar xclip: %v", f.calls)
	}

	f = &fakeClip{path: map[string]bool{"wl-copy": true}, fail: true}
	if note := f.clipboard().copy("a"); note != "copiado via terminal (OSC 52)" {
		t.Fatalf("aviso sem ferramenta = %q", note)
	}
	f = &fakeClip{}
	if note := f.clipboard().copy(text); note != "copiado via terminal (OSC 52, truncado a 100 KB)" {
		t.Fatalf("aviso com corte = %q", note)
	}
	if decodeOSC52(t, f.term.String()) == "" {
		t.Fatalf("OSC 52 deveria ser escrito sempre")
	}
}

// copyAndApply executa o comando da cópia e entrega o aviso ao model.
func copyAndApply(t *testing.T, m model, cmd tea.Cmd) model {
	t.Helper()
	if cmd == nil {
		t.Fatalf("a tecla deveria disparar a cópia")
	}
	msg := cmd()
	if _, ok := msg.(copyDoneMsg); !ok {
		t.Fatalf("esperava copyDoneMsg, veio %T", msg)
	}
	tm, _ := m.Update(msg)
	return tm.(model)
}

func withFakeClip(m model) (model, *fakeClip) {
	f := &fakeClip{path: map[string]bool{"wl-copy": true}}
	m.clip = f.clipboard()
	return m, f
}

func TestDetailYCopiesFullTimelineEvent(t *testing.T) {
	m := openDetail(t, 120, 40, runFailedBlocked)
	m, f := withFakeClip(m)
	// Um evento com detalhe longo (truncado na tela) para provar a cópia completa.
	long := strings.Repeat("ERROR: unknown tool mcp__economy_read_file ", 20)
	m.detail.Timeline = append(m.detail.Timeline, TimelineEvent{Seq: 9999, Ts: "2026-10-05T01:30:00Z", Kind: "tool_call", Agent: "implementer", Model: "gpt-x", Tool: "mcp__economy_read_file", Detail: long})
	m.detailSelectedSeq = 9999
	if strings.Contains(m.View(), long) {
		t.Fatalf("a premissa é que a tela trunca o detalhe")
	}
	m, cmd := pressKey(m, "y")
	m = copyAndApply(t, m, cmd)
	got := f.stdin[0]
	for _, want := range []string{long, "tipo: tool_call", "agente: implementer", "modelo: gpt-x", "run: " + runFailedBlocked, "hora: "} {
		if !strings.Contains(got, want) {
			t.Fatalf("cópia sem %q:\n%s", want, got)
		}
	}
	if !strings.Contains(m.View(), "copiado (") {
		t.Fatalf("aviso de cópia ausente:\n%s", m.View())
	}
}

func TestDetailTabFocusErrorsYAndBigY(t *testing.T) {
	m := openDetail(t, 200, 40, runFailedBlocked)
	m, f := withFakeClip(m)
	groups := groupErrors(m.detail.Timeline)
	if len(groups) < 2 {
		t.Fatalf("a fixture deveria ter ≥2 grupos")
	}
	tm, _ := m.Update(tea.KeyMsg{Type: tea.KeyTab})
	m = tm.(model)
	if !m.detailFocusErrors || !strings.Contains(m.View(), "▶ Erros agrupados") {
		t.Fatalf("Tab deveria focar os erros agrupados")
	}
	seq := m.detailSelectedSeq
	m = pressAll(m, "j")
	if m.detailErrIdx != 1 || m.detailSelectedSeq != seq {
		t.Fatalf("j com foco nos erros deveria mover só o grupo: idx=%d", m.detailErrIdx)
	}
	m, cmd := pressKey(m, "y")
	m = copyAndApply(t, m, cmd)
	g := groups[1]
	got := f.stdin[0]
	for _, want := range []string{g.Sample, "run: " + runFailedBlocked, "×" + strconv.Itoa(g.Count), eventLocalTime(g.First), eventLocalTime(g.Last)} {
		if !strings.Contains(got, want) {
			t.Fatalf("cópia do grupo sem %q:\n%s", want, got)
		}
	}

	m, cmd = pressKey(m, "Y")
	_ = copyAndApply(t, m, cmd)
	all := f.stdin[1]
	for _, want := range []string{"run: " + runFailedBlocked, "projeto: observatorio", "tarefa: ", "desfecho: " + m.detail.Summary.Outcome} {
		if !strings.Contains(all, want) {
			t.Fatalf("relatório sem %q:\n%s", want, all)
		}
	}
	for _, g := range groups {
		if !strings.Contains(all, g.Sample) {
			t.Fatalf("relatório sem o grupo %q", g.Sample)
		}
	}
	tm, _ = m.Update(tea.KeyMsg{Type: tea.KeyTab})
	if tm.(model).detailFocusErrors {
		t.Fatalf("Tab de novo deveria voltar à linha do tempo")
	}
}

func TestDetailClickSelectsErrorLine(t *testing.T) {
	for _, w := range []int{200, 80} {
		m := openDetail(t, w, 40, runFailedBlocked)
		groups := groupErrors(m.detail.Timeline)
		target := groups[len(groups)-1]
		lines := viewLines(m.View())
		y, x := -1, -1
		for i, l := range lines {
			plain := stripANSI(l)
			if idx := strings.Index(plain, target.String()); idx >= 0 {
				y, x = i, lipgloss.Width(plain[:idx])
			}
		}
		if y < 0 {
			t.Fatalf("w=%d: grupo %q fora da tela", w, target.String())
		}
		tm, _ := m.Update(tea.MouseMsg{X: x + 1, Y: y, Action: tea.MouseActionPress, Button: tea.MouseButtonLeft})
		m = tm.(model)
		if !m.detailFocusErrors || m.detailErrIdx != len(groups)-1 {
			t.Fatalf("w=%d: clique deveria selecionar o grupo %d (foco=%v idx=%d)", w, len(groups)-1, m.detailFocusErrors, m.detailErrIdx)
		}
		m, f := withFakeClip(m)
		m, cmd := pressKey(m, "y")
		copyAndApply(t, m, cmd)
		if !strings.Contains(f.stdin[0], target.Sample) {
			t.Fatalf("y após o clique deveria copiar o grupo clicado")
		}
	}
}

func TestDetailFooterAndHelpMentionCopy(t *testing.T) {
	for _, w := range []int{120, 220} {
		m := openDetail(t, w, 40, runFailedBlocked)
		footer := viewLines(m.View())[39]
		if !strings.Contains(footer, "y copiar · Y copiar tudo") || !strings.Contains(footer, "q sair") {
			t.Fatalf("w=%d: rodapé sem as teclas de cópia: %q", w, footer)
		}
	}
	m := pressAll(openDetail(t, 120, 40, runFailedBlocked), "?")
	for _, want := range []string{"Tab", "y             copia", "Y             copia"} {
		if !strings.Contains(m.View(), want) {
			t.Fatalf("ajuda sem %q", want)
		}
	}
}

func TestAlertasYCopiesSelectedAndBigYCopiesAll(t *testing.T) {
	m := agModel(t, "testdata/alerts.json", 120, 40)
	m, cmd := press1(m, "a")
	m = apply1(m, runCmd(cmd))
	m, f := withFakeClip(m)
	m, _ = press1(m, "j")
	m, cmd = press1(m, "y")
	m = copyAndApply(t, m, cmd)
	got := f.stdin[0]
	for _, want := range []string{"tipo: run_falhou", "projeto: observatorio", "run: run-20261005-1342", "mensagem: fase IMPLEMENT falhou: validação vermelha após 3 tentativas", "2026-10-05T13:58:40.000Z"} {
		if !strings.Contains(got, want) {
			t.Fatalf("cópia do alerta sem %q:\n%s", want, got)
		}
	}
	v := m.View()
	if !strings.Contains(v, "copiado (") || !strings.Contains(v, "y copiar ─ Y copiar tudo") {
		t.Fatalf("alertas sem aviso ou rodapé de cópia:\n%s", v)
	}
	agAssertWidths(t, "alertas", v, 120)
	m, cmd = press1(m, "Y")
	m = copyAndApply(t, m, cmd)
	for _, want := range []string{"vm_inacessivel", "run_falhou", "custo_diario", "cache_baixo"} {
		if !strings.Contains(f.stdin[1], want) {
			t.Fatalf("Y sem %q", want)
		}
	}
	m, _ = press1(m, "?")
	if !strings.Contains(m.View(), "Ajuda — alertas") || !strings.Contains(m.View(), "copia todos os alertas") {
		t.Fatalf("? deveria mostrar a ajuda dos alertas")
	}
}
