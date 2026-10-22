package main

import (
	"strings"
	"testing"
	"time"
)

func runsDashAgg() Aggregates {
	return Aggregates{
		Ferramentas: []FerramentaAgg{{Ferramenta: "read_file", Chamadas: 1200, TaxaErro: 0.003}, {Ferramenta: "run_command", Chamadas: 800}},
		Agentes:     []AgenteAgg{{Agente: "implementer", Runs: 40, TaxaFalha: f64p(0.05)}},
		Skills:      []SkillAgg{{Skill: "tdd", Runs: 12, TaxaFalha: f64p(0)}},
		TaxasErro:   TaxasErroAgg{Total: TaxasErro{TaxaFalhaRuns: f64p(0.12), TaxaErroFerramenta: f64p(0.021), TaxaErroLlm: f64p(0)}},
	}
}

// RD1: foco em Projetos = geral; foco na lista de runs = o projeto selecionado.
func TestRunsDashEscopoSegueOFoco(t *testing.T) {
	m := loadedModel(t, 160, fixedClock(time.Now()))
	m.focus = focusProjects
	if got := m.runsDashEscopo(); got != "" {
		t.Fatalf("foco em Projetos: escopo %q, esperava geral", got)
	}
	m.focus = focusRuns
	p, _ := m.currentProject()
	if got := m.runsDashEscopo(); got != p.Name {
		t.Fatalf("foco nos runs: escopo %q, esperava %q", got, p.Name)
	}
}

// RD2: o tick da tela de runs busca o dashboard; Tab (outro escopo) busca de novo; a resposta do
// escopo antigo é descartada.
func TestRunsDashBuscaPorEscopoEDescartaRespostaVelha(t *testing.T) {
	m := loadedModel(t, 160, fixedClock(time.Now()))
	m.focus = focusProjects
	tm, cmd := m.Update(tickMsg{})
	m = tm.(model)
	if cmd == nil || !m.runsDash.noAr || m.runsDash.pedido != "" {
		t.Fatalf("o tick deveria pedir o dashboard geral: noAr=%v pedido=%q", m.runsDash.noAr, m.runsDash.pedido)
	}
	tm, _ = m.Update(keyMsg("tab"))
	m = tm.(model)
	p, _ := m.currentProject()
	if m.focus != focusRuns || m.runsDash.pedido != p.Name {
		t.Fatalf("Tab deveria pedir o dashboard do projeto %q: foco=%v pedido=%q", p.Name, m.focus, m.runsDash.pedido)
	}
	tm, _ = m.Update(runsDashMsg{projeto: "", agg: runsDashAgg()})
	m = tm.(model)
	if m.runsDash.agg != nil {
		t.Fatal("a resposta do escopo geral chegou depois do Tab e deveria ser descartada")
	}
	tm, _ = m.Update(runsDashMsg{projeto: p.Name, agg: runsDashAgg()})
	m = tm.(model)
	if m.runsDash.agg == nil || m.runsDash.noAr {
		t.Fatal("a resposta do projeto deveria ficar no dashboard")
	}
	// Dentro do TTL o tick não busca de novo.
	if tm, _ := m.Update(tickMsg{}); tm.(model).runsDash.noAr {
		t.Fatal("dentro do TTL o tick não deveria pedir o dashboard de novo")
	}
}

// RD3: a coluna da direita mostra o dashboard do escopo em cima e o Resumo embaixo.
func TestRunsDashDividesColunaComResumo(t *testing.T) {
	m := loadedModel(t, 160, fixedClock(time.Now()))
	m.height = 40
	m.focus = focusRuns
	p, _ := m.currentProject()
	m.runsDash = runsDashState{agg: func() *Aggregates { a := runsDashAgg(); return &a }(), projeto: p.Name}
	view := m.View()
	for _, want := range []string{"Dashboard · " + p.Name, "ferramentas", "read_file", "agentes", "implementer", "skills", "tdd", "falhas: runs", "Resumo"} {
		if !strings.Contains(view, want) {
			t.Fatalf("esperava %q na tela de runs:\n%s", want, view)
		}
	}
	if strings.Index(view, "Dashboard ·") > strings.Index(view, "Resumo") {
		t.Fatalf("o dashboard deveria vir acima do Resumo:\n%s", view)
	}
	if got, want := strings.Count(view, "\n")+1, 40; got != want {
		t.Fatalf("a tela deveria ter %d linhas, tem %d:\n%s", want, got, view)
	}
}

// RD4: sem resposta do escopo atual, "carregando…"; com erro, a mensagem.
func TestRunsDashCarregandoEErro(t *testing.T) {
	m := loadedModel(t, 160, fixedClock(time.Now()))
	m.focus = focusProjects
	if out := m.renderRunsDash(60, 0); !strings.Contains(out, "carregando…") || !strings.Contains(out, "geral") {
		t.Fatalf("sem dados: %q", out)
	}
	m.runsDash.err = errTest("conexão recusada")
	if out := m.renderRunsDash(60, 0); !strings.Contains(out, "erro ao carregar: conexão recusada") {
		t.Fatalf("com erro: %q", out)
	}
}

type errTest string

func (e errTest) Error() string { return string(e) }
