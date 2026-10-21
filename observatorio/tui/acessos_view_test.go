package main

import (
	"os"
	"strings"
	"testing"

	"github.com/charmbracelet/lipgloss"
)

// withAcessos: o detalhe aberto com a linha do tempo de tui/testdata/run-acessos.json (gerada de
// test/fixtures/acessos pelo readTimeline real): dois web_fetch em docs.example.org, uma busca de
// worker, um bloqueio do modo auto, uma autorização, o comando autorizado e um bloqueio de caminho.
func withAcessos(t *testing.T, m model) model {
	t.Helper()
	d := *m.detail
	d.Timeline = loadDetailFixture(t, "run-acessos.json").Timeline
	return withSteps(m, d)
}

func TestAcessosFixtureDecodes(t *testing.T) {
	tl := loadDetailFixture(t, "run-acessos.json").Timeline
	var web, grant *TimelineEvent
	for i := range tl {
		switch tl[i].Kind {
		case "web_access":
			if web == nil {
				web = &tl[i]
			}
		case "authorization_granted":
			grant = &tl[i]
		}
	}
	if web == nil || web.Access == nil || web.Access.URL != "https://docs.example.org/api/search" ||
		web.Access.Status == nil || *web.Access.Status != 200 || web.Access.Bytes == nil || *web.Access.Bytes != 18432 {
		t.Fatalf("web_access decodificado errado: %+v", web)
	}
	if grant == nil || grant.Access == nil || grant.Access.Pattern != "rm -rf build" || grant.Access.By != "manager" || grant.Agent != "implementer" {
		t.Fatalf("authorization_granted decodificado errado: %+v", grant)
	}
}

func TestAcessosTabBeforeCriteriaWithKeyA(t *testing.T) {
	if acessosTab < 0 || acessosTab+1 != criteriaTab || detailTabs[acessosTab] != "acessos" {
		t.Fatalf("a aba acessos deveria vir logo antes de critérios: %v", detailTabs)
	}
	if detailTabKey(acessosTab) != "a" {
		t.Fatalf("a tecla da aba acessos deveria ser a, veio %q", detailTabKey(acessosTab))
	}
	m := withAcessos(t, openDetail(t, 160, 50, runApproved))
	if m2 := pressAll(m, "a"); m2.detailTab != acessosTab {
		t.Fatalf("a tecla a deveria abrir a aba acessos (tab=%d)", m2.detailTab)
	}
	if m2 := pressAll(m, "0", "["); m2.detailTab != acessosTab {
		t.Fatalf("[ a partir de critérios deveria cair em acessos (tab=%d)", m2.detailTab)
	}
}

func TestAcessosTabRendersBothSections(t *testing.T) {
	m := withAcessos(t, openDetail(t, 160, 50, runApproved))
	view := pressAll(m, "a").View()
	lineWith(t, view, " acessos ", "fontes web e permissões")
	// contagem por domínio no título: dois acessos em docs.example.org, a busca no buscador
	lineWith(t, view, "fontes web (3)", "docs.example.org 2", "html.duckduckgo.com 1")
	// o web_access do run não traz agente (o hx não o grava): "—"
	lineWith(t, view, "—", "web_fetch", "200 · 18.0 KB", "https://docs.example.org/api/search")
	lineWith(t, view, "web_fetch", "✗ 404", "https://docs.example.org/api/old")
	lineWith(t, view, "researcher·w1", "web_search", "200 · 29.5 KB", "busca: bun spawn timeout")
	lineWith(t, view, "autorizações e bloqueios (4)")
	lineWith(t, view, "implementer", "⊘ bloqueio auto", "rm -rf build", "→ needs authorization from the manager")
	lineWith(t, view, "implementer", "✓ autorização", "rm -rf build", "→ concedida por manager: clean build output")
	lineWith(t, view, "implementer", "✓ auto", "rm -rf build", "→ autorizado por manager (destructive)")
	lineWith(t, view, "implementer", "⊘ bloqueio", "write_file docs/adr/ADR-0029.md", "→ write_file on 'docs/adr/ADR-0029.md'")
	lineWith(t, view, eventLocalTime(loadDetailFixture(t, "run-acessos.json").Timeline[2].Ts), "web_fetch")
	if strings.Contains(view, "nenhum acesso web") || strings.Contains(view, "nenhuma autorização ou bloqueio") {
		t.Fatalf("com eventos, as linhas de vazio não deveriam aparecer:\n%s", view)
	}
	if os.Getenv("ACESSOS_DUMP") == "1" {
		t.Log("\n" + view)
	}
}

func TestAcessosTabEmptyRunShowsDimLines(t *testing.T) {
	m := openDetail(t, 120, 40, runApproved)
	m.detail.Timeline = loadDetailFixture(t, "run-agentico.json").Timeline
	view := pressAll(m, "a").View()
	lineWith(t, view, "fontes web (0)")
	lineWith(t, view, "nenhum acesso web")
	lineWith(t, view, "autorizações e bloqueios (0)")
	lineWith(t, view, "nenhuma autorização ou bloqueio")
	lines := acessosLines(nil, 80)
	if want := dimS("nenhum acesso web"); lines[1] != want {
		t.Fatalf("linha de vazio da web deveria ser dim: %q", lines[1])
	}
	if want := dimS("nenhuma autorização ou bloqueio"); lines[len(lines)-1] != want {
		t.Fatalf("linha de vazio das permissões deveria ser dim: %q", lines[len(lines)-1])
	}
}

func TestAcessosTabFitsWidthAndScrolls(t *testing.T) {
	for _, w := range []int{80, 120, 200} {
		m := pressAll(withAcessos(t, openDetail(t, w, 40, runApproved)), "a")
		for _, mm := range []model{m, pressAll(m, "G"), pressAll(m, "j", "j", "k")} {
			for i, line := range strings.Split(mm.View(), "\n") {
				if lipgloss.Width(line) > w {
					t.Fatalf("largura %d: linha %d com %d colunas: %q", w, i, lipgloss.Width(line), line)
				}
			}
		}
	}
	// tela baixa: o conteúdo (13 linhas) não cabe e a aba rola
	m := pressAll(withAcessos(t, openDetail(t, 120, 12, runApproved)), "a")
	if strings.Contains(m.View(), "write_file docs/adr") {
		t.Fatalf("em tela baixa a última linha não deveria caber de início:\n%s", m.View())
	}
	m = pressAll(m, "G")
	if m.acessosOff == 0 || !strings.Contains(m.View(), "write_file docs/adr") || strings.Contains(m.View(), "fontes web (3)") {
		t.Fatalf("G deveria rolar até o fim (off=%d):\n%s", m.acessosOff, m.View())
	}
	if m = pressAll(m, "g"); m.acessosOff != 0 || !strings.Contains(m.View(), "fontes web (3)") {
		t.Fatalf("g deveria voltar ao topo (off=%d)", m.acessosOff)
	}
	if m = pressAll(m, "j"); m.acessosOff != 1 {
		t.Fatalf("j deveria rolar uma linha (off=%d)", m.acessosOff)
	}
}
