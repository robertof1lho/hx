package main

import (
	"strings"
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
)

// C7: a linha de cima usa a altura do conteúdo (mín. 6, máx. metade da tela).
func TestPainelLinhaDeCimaUsaAlturaDoConteudo(t *testing.T) {
	m := painelModel(t, 186, 42)
	lines := strings.Split(m.View(), "\n")
	if len(lines) != 42 {
		t.Fatalf("view tem %d linhas, esperado 42", len(lines))
	}
	// A 2ª borda superior (╭ da ³ ou ⁴) marca onde a linha de cima termina.
	topH := -1
	for i, l := range lines {
		if i > 0 && strings.Contains(l, "╭³") {
			topH = i
			break
		}
	}
	if topH < 6 || topH >= 21 {
		t.Fatalf("altura das caixas de cima = %d, esperado 6 ≤ h < 21:\n%s", topH, m.View())
	}
	if !strings.Contains(lines[topH+1], "│") || !strings.Contains(lines[len(lines)-1], "╰") {
		t.Fatalf("³/⁴ deveriam ocupar o resto da altura:\n%s", m.View())
	}
	assertFits(t, m.View(), 186, 42)
}

// C8: a mensagem de status some após 4 s (relógio injetável) ou na próxima tecla.
func TestPainelRodapeDeStatusExpiraEAsTeclasVoltam(t *testing.T) {
	m := painelModel(t, 160, 40)
	now := time.Date(2026, 10, 5, 16, 50, 47, 0, time.UTC)
	m.now = func() time.Time { return now }
	m.painel.focus = boxSessoes
	const dica = "cc: sem detalhe (Enter só abre runs hx)" // rodapé da ⁴ com uma sessão cc selecionada
	const aviso = "Sessão do Claude Code não tem detalhe"

	tm, cmd := m.Update(tea.KeyMsg{Type: tea.KeyEnter})
	m = tm.(model)
	if cmd == nil {
		t.Fatalf("o aviso deveria agendar o tick de expiração")
	}
	if v := m.View(); !strings.Contains(v, aviso) || strings.Contains(v, dica) {
		t.Fatalf("aviso deveria ocupar o rodapé no lugar das teclas:\n%s", v)
	}

	now = now.Add(3900 * time.Millisecond)
	if !strings.Contains(m.View(), aviso) {
		t.Fatalf("aviso deveria seguir visível antes de 4 s")
	}

	now = now.Add(200 * time.Millisecond)
	tm, _ = m.Update(footerExpireMsg{seq: m.painel.footerSeq})
	m = tm.(model)
	if v := m.View(); strings.Contains(v, aviso) || !strings.Contains(v, dica) {
		t.Fatalf("após 4 s as teclas deveriam voltar:\n%s", v)
	}

	// próxima tecla também limpa
	m = painelModel(t, 160, 40)
	m.painel.focus = boxSessoes
	m = press(m, "enter")
	if !strings.Contains(m.View(), aviso) {
		t.Fatalf("aviso deveria aparecer")
	}
	m = press(m, "down")
	if v := m.View(); strings.Contains(v, aviso) || !strings.Contains(v, dica) {
		t.Fatalf("próxima tecla deveria devolver as teclas:\n%s", v)
	}
}
