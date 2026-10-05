package main

import (
	"testing"

	tea "github.com/charmbracelet/bubbletea"
)

func TestQuitKey(t *testing.T) {
	_, cmd := model{}.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("q")})
	if cmd == nil {
		t.Fatal("q deveria encerrar")
	}
}
