package main

import (
	"testing"
	"time"

	tea "github.com/charmbracelet/bubbletea"
)

func TestQuitKey(t *testing.T) {
	m := newModel(NewClient(DefaultAPIURL), time.Now)
	_, cmd := m.Update(tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune("q")})
	if cmd == nil {
		t.Fatal("q deveria encerrar")
	}
}
