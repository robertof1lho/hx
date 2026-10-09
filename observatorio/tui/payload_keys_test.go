package main

import (
	"bytes"
	"encoding/base64"
	"strconv"
	"strings"
	"testing"
)

// Testes da etapa 2 da tela de entrada/saída: `[`/`]`, `/` n/N, `w` e `y` (OSC 52).

func TestPayloadBracketsNavigateCallsOfSameAgent(t *testing.T) {
	ps, _ := newPayloadServer(t, false)
	m := openPayloadScreen(t, ps, 120, 40, 107, "enter")

	m2, cmd := pressKey(m, "]")
	if cmd != nil || m2.payload.seq != 107 {
		t.Fatalf("] no último llm_call do agente não deveria fazer nada (seq %d)", m2.payload.seq)
	}
	m, cmd = pressKey(m, "[")
	if cmd == nil || m.payload.seq != 103 || !m.payload.loading {
		t.Fatalf("[ deveria abrir o #103 e buscar o payload (seq %d)", m.payload.seq)
	}
	if m.detailSelectedSeq != 103 {
		t.Fatalf("a seleção do detalhe deveria acompanhar: %d", m.detailSelectedSeq)
	}
	tm, _ := m.Update(cmd())
	m = tm.(model)
	if !strings.Contains(m.View(), "llm_call #103") || !strings.Contains(m.View(), "primeira chamada deste agente") {
		t.Fatalf("view deveria mostrar o #103:\n%s", m.View())
	}
	if m2, cmd = pressKey(m, "["); cmd != nil || m2.payload.seq != 103 {
		t.Fatalf("[ no primeiro llm_call não deveria fazer nada")
	}
	m, cmd = pressKey(m, "]")
	if cmd == nil || m.payload.seq != 107 || m.detailSelectedSeq != 107 {
		t.Fatalf("] deveria voltar ao #107 (seq %d)", m.payload.seq)
	}
	m, _ = pressKey(m, "esc")
	if m.payload.open || m.detailSelectedSeq != 107 {
		t.Fatalf("Esc deveria voltar ao detalhe selecionando #107")
	}
}

func TestPayloadBracketFromToolCallOpensPreviousLLMCallOfAgent(t *testing.T) {
	ps, _ := newPayloadServer(t, false)
	m := openPayloadScreen(t, ps, 120, 40, 105, "i")
	m, cmd := pressKey(m, "[")
	if cmd == nil || m.payload.seq != 103 || m.payload.kind != "llm_call" {
		t.Fatalf("[ de um tool_call abre a llm_call anterior do agente (seq %d kind %s)", m.payload.seq, m.payload.kind)
	}
}

func TestPayloadSearchNextPrevAndFooterCount(t *testing.T) {
	ps, _ := newPayloadServer(t, false)
	m := openPayloadScreen(t, ps, 120, 40, 107, "enter")
	m = pressAll(m, "/")
	if !m.payload.searching || !strings.Contains(m.View(), "/") {
		t.Fatalf("/ deveria entrar no modo de busca")
	}
	m = typeText(m, "RUN_COMMAND")
	if !strings.Contains(m.View(), "/RUN_COMMAND") {
		t.Fatalf("o rascunho deveria aparecer no rodapé:\n%s", m.View())
	}
	m, _ = pressKey(m, "enter")
	if m.payload.searching || m.payload.search != "RUN_COMMAND" {
		t.Fatalf("Enter deveria confirmar a busca")
	}
	// os 3 resultados de ferramenta do #107 têm "run_command" no cabeçalho (case-insensitive)
	n := len(m.payloadMatchList())
	if n < 3 {
		t.Fatalf("esperava ao menos 3 ocorrências de run_command, achei %d", n)
	}
	if !strings.Contains(m.View(), "1/"+itoa(n)+" ocorrências") {
		t.Fatalf("rodapé deveria indicar 1/%d ocorrências:\n%s", n, m.View())
	}
	m, _ = pressKey(m, "n")
	if m.payload.matchIdx != 1 || !strings.Contains(m.View(), "2/"+itoa(n)+" ocorrências") {
		t.Fatalf("n deveria ir à 2ª ocorrência (idx %d)", m.payload.matchIdx)
	}
	m, _ = pressKey(m, "N")
	m, _ = pressKey(m, "N")
	if m.payload.matchIdx != n-1 {
		t.Fatalf("N em cima da 1ª deveria dar a volta para a última (idx %d, n %d)", m.payload.matchIdx, n)
	}
	// a ocorrência atual fica visível
	cur := m.payloadMatchList()[m.payload.matchIdx].line
	if cur < m.payload.scroll || cur >= m.payload.scroll+m.payloadRows() {
		t.Fatalf("a ocorrência atual (linha %d) deveria estar na janela [%d,+%d)", cur, m.payload.scroll, m.payloadRows())
	}
	// Esc cancela só a edição
	m = pressAll(m, "/", "x")
	m, _ = pressKey(m, "esc")
	if m.payload.searching || m.payload.search != "RUN_COMMAND" || !m.payload.open {
		t.Fatalf("Esc no modo de busca só cancela a edição")
	}
	// sem ocorrência
	m = pressAll(m, "/")
	m = typeText(m, "zzzinexistente")
	m, _ = pressKey(m, "enter")
	if !strings.Contains(m.View(), "0 ocorrências") {
		t.Fatalf("deveria indicar 0 ocorrências:\n%s", m.View())
	}
}

func itoa(n int) string { return strconv.Itoa(n) }

func TestPayloadWrapToggle(t *testing.T) {
	ps, _ := newPayloadServer(t, false)
	m := openPayloadScreen(t, ps, 90, 40, 107, "enter")
	wrapped := len(m.payloadBody())
	m, _ = pressKey(m, "w")
	if !m.payload.noWrap {
		t.Fatalf("w deveria desligar a quebra")
	}
	if cut := len(m.payloadBody()); cut >= wrapped {
		t.Fatalf("sem quebra o corpo deveria ter menos linhas (%d >= %d)", cut, wrapped)
	}
	for _, l := range m.payloadBody() {
		if lipglossWidth(l) > m.payloadInnerWidth() {
			t.Fatalf("linha estourada sem quebra: %q", l)
		}
	}
	m, _ = pressKey(m, "w")
	if m.payload.noWrap || len(m.payloadBody()) != wrapped {
		t.Fatalf("w de novo deveria religar a quebra")
	}
}

func TestPayloadYCopiesTabTextViaOSC52(t *testing.T) {
	ps, events := newPayloadServer(t, false)
	var buf bytes.Buffer
	old := clipboardOut
	clipboardOut = &buf
	t.Cleanup(func() { clipboardOut = old })

	// tool_call #105 (abre na aba ferramentas); aba "saída" = resultado cru
	var want string
	for _, e := range events {
		if e.Seq == 105 {
			want = e.Result
		}
	}
	m := openPayloadScreen(t, ps, 120, 40, 105, "i")
	m, _ = pressKey(m, "2")
	m, cmd := pressKey(m, "y")
	if cmd == nil {
		t.Fatalf("y deveria devolver um comando")
	}
	cmd()
	exp := "\x1b]52;c;" + base64.StdEncoding.EncodeToString([]byte(want)) + "\x07"
	if buf.String() != exp {
		t.Fatalf("sequência OSC 52 inesperada: %q", buf.String())
	}
	if !strings.Contains(m.View(), "copiado") {
		t.Fatalf("rodapé deveria dizer copiado:\n%s", m.View())
	}
	if _, cmd = pressKey(m, "j"); cmd != nil {
		t.Fatalf("outra tecla não deveria copiar")
	}
	if strings.Contains(func() string { m2, _ := pressKey(m, "j"); return m2.View() }(), "copiado") {
		t.Fatalf("o aviso deveria sumir na próxima tecla")
	}

	// llm_call #107, aba saída: o texto do modelo vai inteiro, sem neutralizar
	buf.Reset()
	var out string
	for _, e := range events {
		if e.Seq == 107 {
			out = e.Output
		}
	}
	m = openPayloadScreen(t, ps, 120, 40, 107, "enter")
	m, _ = pressKey(m, "2")
	_, cmd = pressKey(m, "y")
	cmd()
	s := buf.String()
	if !strings.HasPrefix(s, "\x1b]52;c;") || !strings.HasSuffix(s, "\x07") {
		t.Fatalf("moldura OSC 52 inválida: %q", s)
	}
	raw, err := base64.StdEncoding.DecodeString(s[len("\x1b]52;c;") : len(s)-1])
	if err != nil || !strings.HasPrefix(string(raw), out) {
		t.Fatalf("o texto copiado deveria começar pela saída do modelo (err %v)", err)
	}
}

func TestOSC52Pure(t *testing.T) {
	if got := osc52("olá"); got != "\x1b]52;c;b2zDoQ==\x07" {
		t.Fatalf("osc52 = %q", got)
	}
}

func TestPayloadViewNeverOverflowsWithWrapOffAndSearch(t *testing.T) {
	ps, _ := newPayloadServer(t, false)
	for _, width := range []int{90, 200} {
		m := openPayloadScreen(t, ps, width, 40, 107, "enter")
		m = pressAll(m, "w", "/")
		m = typeText(m, "run")
		for _, steps := range [][]string{{}, {"enter", "n"}, {"1"}, {"2"}, {"3"}} {
			m = pressAll(m, steps...)
			assertWidths(t, m.View(), width, "largura "+itoa(width%10)+" busca")
			if n := len(viewLines(m.View())); n != 40 {
				t.Fatalf("largura %d: altura %d != 40", width, n)
			}
		}
		// rascunho em edição e rodapé com aviso de cópia também cabem
		m = pressAll(m, "/", "a")
		assertWidths(t, m.View(), width, "edição")
		m, _ = pressKey(m, "esc")
		m, _ = pressKey(m, "y")
		assertWidths(t, m.View(), width, "copiado")
		// uma chamada anterior também
		m, _ = pressKey(m, "[")
		assertWidths(t, m.View(), width, "carregando #103")
	}
}

func TestPayloadFooterListsNewKeysNarrowAndWide(t *testing.T) {
	ps, _ := newPayloadServer(t, false)
	wide := openPayloadScreen(t, ps, 200, 40, 107, "enter").View()
	for _, want := range []string{"[/] chamada", "/ n/N busca", "w quebra", "y copiar", "esc voltar"} {
		if !strings.Contains(wide, want) {
			t.Fatalf("rodapé largo sem %q:\n%s", want, wide)
		}
	}
	narrow := openPayloadScreen(t, ps, 90, 40, 107, "enter").View()
	for _, want := range []string{"[/]", "n/N", "esc voltar"} {
		if !strings.Contains(narrow, want) {
			t.Fatalf("rodapé estreito sem %q:\n%s", want, narrow)
		}
	}
}
