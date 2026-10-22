package main

import (
	"strings"
	"testing"

	"github.com/charmbracelet/lipgloss"
)

func TestPainelLocalFixtureDecodifica(t *testing.T) {
	var l LocalSnapshot
	decodeEstrito(t, "painel-local.json", &l)
	if len(l.Units) != 5 || l.Memoria == nil || !l.Memoria.Alerta {
		t.Fatalf("painel-local.json inesperado: %+v", l)
	}
}

func localItem(t *testing.T, m model, name string) svcItem {
	t.Helper()
	for _, it := range m.svcItems() {
		if it.vm == localVM && it.name == name {
			return it
		}
	}
	t.Fatalf("item local %q ausente", name)
	return svcItem{}
}

// Unidades locais na caixa ³: estado, saúde, legado e não instalado; `c` copia o journalctl local.
func TestPainelServicosLocais(t *testing.T) {
	m := painelModel(t, 120, 40)
	if it := localItem(t, m, "cliproxy"); it.estado != "● ativo" || it.saude != "HTTP 401" || it.saudeBad ||
		it.cmd != "journalctl --user -u cliproxy.service -f" {
		t.Fatalf("cliproxy local: %+v", it)
	}
	if it := localItem(t, m, "shim"); it.estado != "⚠ legado" || it.estadoCol != colWarn {
		t.Fatalf("shim antigo deveria ser legado: %+v", it)
	}
	if it := localItem(t, m, "hx-shim"); it.estado != "● ativo" {
		t.Fatalf("hx-shim: %+v", it)
	}
	if it := localItem(t, m, "hx-memoria.timer"); it.estado != "○ não instalado" || it.saude != "—" {
		t.Fatalf("timer ausente: %+v", it)
	}
	if it := localItem(t, m, "ai-memory"); it.saude != "sem resposta" || !it.saudeBad || len(it.extra) == 0 {
		t.Fatalf("ai-memory: %+v", it)
	}

	m = press(m, "tab", "tab")
	v := m.View()
	for _, s := range []string{"○ não instalado", "⚠ legado", "⚠ ai-memory · banco 179 MB + WAL 71 MB"} {
		if !strings.Contains(v, s) {
			t.Fatalf("faltou %q:\n%s", s, v)
		}
	}

	// detalhe do ai-memory: saúde do banco e motivos do ADR-0022
	m.painel.svcFilter = "ai-memory"
	m = press(m, "enter")
	dv := m.View()
	for _, s := range []string{"journalctl --user -u ai-memory.service -f", "112 mil obs", "⚠ WAL acima de 50 MB", "últimas 2 linhas"} {
		if !strings.Contains(dv, s) {
			t.Fatalf("detalhe sem %q:\n%s", s, dv)
		}
	}
	assertFits(t, dv, 120, 40)
}

// Nenhuma linha passa da largura com os itens locais e a linha do banco (80/120/200 colunas).
func TestPainelServicosLocaisLargura(t *testing.T) {
	for _, w := range []int{80, 120, 200} {
		m := painelModel(t, w, 40)
		m = press(m, "tab", "tab")
		assertFits(t, m.View(), w, 40)
		lines, pinned, _ := m.svcView(w / 2)
		if pinned != 2 || !strings.Contains(lines[0], "ai-memory") {
			t.Fatalf("%d cols: linha do banco deveria ficar fixa no topo (pinned=%d): %q", w, pinned, lines[0])
		}
		for i, l := range lines {
			if width := lipgloss.Width(l); width > w/2 {
				t.Fatalf("%d cols: linha %d com %d > %d: %q", w, i, width, w/2, l)
			}
		}
	}
}
