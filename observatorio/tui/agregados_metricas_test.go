package main

import (
	"strings"
	"testing"
	"time"
)

// agMetricasModel: dashboard de agregados (`g` e `A`) com testdata/aggregates-metricas.json carregado.
func agMetricasModel(t *testing.T, w, h int) model {
	t.Helper()
	srv := agregadosServer(t, "testdata/aggregates-metricas.json", "testdata/alerts.json")
	m := newPainelModel(NewClient(srv.URL), fixedClock(time.Date(2026, 10, 5, 16, 50, 47, 0, time.UTC)))
	m.width, m.height = w, h
	m, _ = press1(m, "g")
	m, _ = press1(m, "A")
	return apply1(m, runCmd(fetchAggregatesCmd(m.client)))
}

func TestAgregadosMetricasDesenhaOsBlocos(t *testing.T) {
	m := agMetricasModel(t, 120, 300)
	v := m.View()
	for _, want := range []string{
		"gastos — últimos 10 dias",
		// ferramentas
		"ferramentas mais chamadas", "edit_file", "1400", "28.4%", "66", "100.0%", "mcp__servidor_com_nome_muito_longo__",
		// skills
		"skills mais usadas", "implementacao", "diagnostico-de-bugs", "explícita",
		// taxas de erro por dia + total
		"taxas de erro", "10-04", "1354", "1.3%", "2.6%", "0.5%", "4.8%", "total", "2746",
		// tokens por modelo
		"tokens por modelo", "8.2M", "6.7M", "900.0k", "82%",
		// revisão e custo
		"aprovação de primeira na revisão", "30 de 50 runs revisados (60.0%)", "10-05 5/8",
		"custo por run concluído", "≥US$1.88 por concluído", "53 concluídos de 60 runs", "piso",
		// bloqueios e portões
		"bloqueios por motivo", "fora_da_allowlist", "3x grep -rn link-texto", "nao_verificavel",
		"portões que mais falham", "wiki-regressao", "4.8%",
	} {
		if !strings.Contains(v, want) {
			t.Errorf("agregados sem %q:\n%s", want, v)
		}
	}
	// nome longo cortado com reticências, não quebrando a largura
	if strings.Contains(v, "ferramenta_com_nome_ainda_mais_longo") {
		t.Errorf("nome longo de ferramenta deveria ser cortado:\n%s", v)
	}
	// dia sem dado: taxa "—", não 0%
	if !strings.Contains(v, "09-26") || !strings.Contains(v, "—") {
		t.Errorf("dia vazio deveria mostrar —:\n%s", v)
	}
	agAssertWidths(t, "metricas-120", v, 120)
}

func TestAgregadosMetricasLarguras(t *testing.T) {
	for _, w := range []int{90, 200} {
		agAssertWidths(t, "metricas", agMetricasModel(t, w, 300).View(), w)
	}
}

func TestAgregadosRolaComJK(t *testing.T) {
	m := agMetricasModel(t, 120, 30)
	first := strings.Split(m.View(), "\n")[0]
	if !strings.Contains(first, "gastos — últimos 10 dias") {
		t.Fatalf("sem rolar, a 1ª linha é a caixa de gastos: %q", first)
	}
	m, _ = press1(m, "j")
	if m.gastos.scroll != 1 || strings.Contains(strings.Split(m.View(), "\n")[0], "gastos —") {
		t.Fatalf("j deveria rolar uma linha (scroll=%d)", m.gastos.scroll)
	}
	for range 400 {
		m, _ = press1(m, "j")
	}
	v := m.View()
	if !strings.Contains(v, "erros mais frequentes") || !strings.Contains(v, "ECONNRESET") {
		t.Errorf("no fim da rolagem a última caixa aparece:\n%s", v)
	}
	if n := len(strings.Split(v, "\n")); n != 30 {
		t.Errorf("a tela rolada continua com a altura do terminal: %d linhas", n)
	}
	m, _ = press1(m, "esc") // volta ao relatório; A de novo reabre do topo
	m, _ = press1(m, "A")
	if m.gastos.scroll != 0 {
		t.Errorf("A deveria zerar a rolagem: %d", m.gastos.scroll)
	}
	m, _ = press1(m, "k")
	if m.gastos.scroll != 0 {
		t.Errorf("k no topo não fica negativo: %d", m.gastos.scroll)
	}
}
