package main

import (
	"strings"
	"testing"

	"github.com/charmbracelet/lipgloss"
)

// linhaCom: a primeira linha de `rows` que contém `sub` ("" se nenhuma).
func linhaCom(rows []string, sub string) string {
	for _, l := range rows {
		if strings.Contains(l, sub) {
			return l
		}
	}
	return ""
}

func sessoesCom(t *testing.T, m model, f func(s *Sessao)) model {
	t.Helper()
	r := *m.painel.sessions
	r.Sessoes = append([]Sessao(nil), r.Sessoes...)
	for i := range r.Sessoes {
		f(&r.Sessoes[i])
	}
	m.painel.sessions = &r
	return m
}

// Sessão hx: nome curto do run (não a tarefa), mini-trilho e `▶ etapa (agente)`.
func TestSessaoHxNomeTrilhoEEtapa(t *testing.T) {
	m := painelModel(t, 200, 50)
	rows, _, _ := m.sessView(170)
	hx := linhaCom(rows, "hx ")
	for _, s := range []string{"obs · painel btop curto", "I✓V✗C✓V▶", "▶ validate (valid"} {
		if !strings.Contains(hx, s) {
			t.Fatalf("faltou %q na linha hx: %q", s, hx)
		}
	}
	if strings.Contains(hx, "Painel btop") {
		t.Fatalf("a linha hx deveria mostrar o nome, não a tarefa: %q", hx)
	}
	if hdr := strings.Join(rows, "\n"); !strings.Contains(hdr, "trilho") || !strings.Contains(hdr, "etapa") {
		t.Fatalf("cabeçalho sem trilho/etapa:\n%s", hdr)
	}
	// sem nome na API: cai na tarefa
	m2 := sessoesCom(t, m, func(s *Sessao) { s.Name = "" })
	rows, _, _ = m2.sessView(170)
	if l := linhaCom(rows, "hx "); !strings.Contains(l, "obs · Painel btop") {
		t.Fatalf("sem nome deveria cair na tarefa: %q", l)
	}
}

// Run pausado: `‖ pausado` no lugar da etapa e trilho sem ▶.
func TestSessaoHxPausadaSemSeta(t *testing.T) {
	m := sessoesCom(t, painelModel(t, 200, 50), func(s *Sessao) {
		if s.Tipo == "hx" {
			s.Paused, s.Stage = true, nil
		}
	})
	rows, _, _ := m.sessView(170)
	hx := linhaCom(rows, "hx ")
	if !strings.Contains(hx, "‖ pausado") || !strings.Contains(hx, "I✓V✗C✓") {
		t.Fatalf("pausado deveria mostrar ‖ e o trilho: %q", hx)
	}
	if strings.Contains(hx, "▶") {
		t.Fatalf("pausado não tem ▶: %q", hx)
	}
}

// Sessões do Claude Code: sem trilho nem etapa; só cc, as colunas de sempre.
func TestSessaoCCSemTrilho(t *testing.T) {
	m := painelModel(t, 200, 50)
	rows, _, _ := m.sessView(170)
	for _, l := range rows {
		if strings.Contains(l, "cc ") && (strings.ContainsAny(l, "✓✗▶‖")) {
			t.Fatalf("linha cc com trilho/etapa: %q", l)
		}
	}
	r := *m.painel.sessions
	var cc []Sessao
	for _, s := range r.Sessoes {
		if s.Tipo == "claude" {
			cc = append(cc, s)
		}
	}
	r.Sessoes = cc
	m.painel.sessions = &r
	rows, _, _ = m.sessView(170)
	v := strings.Join(rows, "\n")
	if strings.Contains(v, "trilho") || strings.Contains(v, "etapa") {
		t.Fatalf("só cc não deveria ter as colunas trilho/etapa:\n%s", v)
	}
	for _, s := range []string{"sessão", "saída/m", "cache/m", "tok e/s/c", "custo", "assinatura", "llm19"} {
		if !strings.Contains(v, s) {
			t.Fatalf("faltou %q:\n%s", s, v)
		}
	}
}

// Modo `!`: trilho final de cada run concluído, com ✓/✗ e sem ▶; nome curto do run.
func TestRunsConcluidosTrilhoFinal(t *testing.T) {
	m := painelModel(t, 200, 50)
	m.projectsLoaded = true
	m.projects = []Project{{Name: "obs"}}
	started := "2026-10-05T10:00:00Z"
	m.runsByProject["obs"] = []RunSummary{{
		RunID: "R7", Name: "nome curto", Task: "Tarefa longa X", Outcome: "completed", StartedAt: &started, ElapsedS: 120,
		Phases: []string{"implement", "validate", "correct", "validate"}, PhaseOk: []bool{true, false, true, true},
	}}
	m.painel.sessRuns = true
	rows, _, _ := m.sessView(170)
	l := linhaCom(rows, "nome curto")
	if !strings.Contains(l, "I✓V✗C✓V✓") || strings.Contains(l, "▶") {
		t.Fatalf("trilho final esperado I✓V✗C✓V✓ sem ▶: %q", l)
	}
	if !strings.Contains(strings.Join(rows, "\n"), "trilho") {
		t.Fatalf("cabeçalho sem trilho")
	}
	// estreito: o trilho sai antes de projeto/início
	rows, _, _ = m.sessView(60)
	for _, r := range rows {
		if w := lipgloss.Width(r); w > 60 {
			t.Fatalf("linha com %d colunas em 60: %q", w, r)
		}
	}
	if strings.Contains(strings.Join(rows, "\n"), "V✓") {
		t.Fatalf("em 60 colunas o trilho deveria ter saído:\n%s", strings.Join(rows, "\n"))
	}
}

// Larguras: nenhuma linha estoura; o trilho é a primeira coluna a sair e a etapa fica visível na
// caixa do painel de 200 colunas.
func TestSessoesTrilhoLarguras(t *testing.T) {
	for _, w := range []int{80, 120, 200} {
		m := painelModel(t, w, 50)
		assertFits(t, m.View(), w, 50)
		assertFits(t, press(m, "tab", "tab", "tab", "!").View(), w, 50)
	}
	if v := painelModel(t, 200, 50).View(); !strings.Contains(v, "▶ validate") {
		t.Fatalf("em 200 colunas a etapa deveria aparecer:\n%s", v)
	}
	m := painelModel(t, 200, 50)
	for cw := 40; cw <= 200; cw++ { // abaixo de ~31 as colunas fixas já estouravam antes do trilho
		rows, _, _ := m.sessView(cw)
		for _, r := range rows {
			if lw := lipgloss.Width(r); lw > cw {
				t.Fatalf("cw %d: linha com %d colunas: %q", cw, lw, r)
			}
		}
		v := strings.Join(rows, "\n")
		trilho := strings.Contains(v, "I✓V✗C✓")
		if trilho && !(strings.Contains(v, "tok e/s/c") && strings.Contains(v, "▶ validate") && strings.Contains(v, "cache/m")) {
			t.Fatalf("cw %d: trilho visível com outra coluna já descartada:\n%s", cw, v)
		}
		if !strings.Contains(v, "▶ validate") && strings.Contains(v, "cache/m") {
			t.Fatalf("cw %d: etapa saiu antes do cache:\n%s", cw, v)
		}
	}
	if rows, _, _ := m.sessView(130); !strings.Contains(strings.Join(rows, "\n"), "I✓V✗C✓V▶") {
		t.Fatalf("caixa larga deveria mostrar o trilho")
	}
}
