package main

import (
	"strings"
	"testing"
)

// C6: durações curtas, sem truncar (cabem nas 5 colunas da coluna `dur`).
func TestDurCompactFormatosCurtos(t *testing.T) {
	for _, c := range []struct {
		sec  float64
		want string
	}{
		{45, "45s"},
		{45 * 60, "45m"},
		{3*3600 + 12*60, "3h12m"},
		{4*86400 + 10*3600 + 59*60, "4d10h"},
		{86400, "1d0h"},
	} {
		got := durCompact(c.sec)
		if got != c.want {
			t.Errorf("durCompact(%v) = %q, quer %q", c.sec, got, c.want)
		}
		if len([]rune(got)) > 5 {
			t.Errorf("durCompact(%v) = %q excede 5 colunas", c.sec, got)
		}
	}
}

// C6: o estado da ³ aparece inteiro (`▲ degradado`), em 120 e 186 colunas.
func TestPainelEstadoServicoSemTruncar(t *testing.T) {
	for _, w := range []int{120, 186} {
		m := painelModel(t, w, 50)
		d := m.painel.vmDetail["planner"]
		d.Snapshot.Projects = append(d.Snapshot.Projects, VmProject{Name: "zz-degr", Estado: "degradado"})
		m.painel.vmDetail["planner"] = d
		m.painel.svcFilter = "zz-degr"
		v := m.View()
		if !strings.Contains(v, "▲ degradado") {
			t.Fatalf("w=%d: faltou `▲ degradado`:\n%s", w, v)
		}
		if strings.Contains(v, "…") && strings.Contains(v, "degrad…") {
			t.Fatalf("w=%d: estado truncado:\n%s", w, v)
		}
		assertFits(t, v, w, 50)
	}
}

// C3: sem geração na janela de 5 min, a ² avisa e mostra o p95 de 60 min com o rótulo `p95 1h`.
func TestPainelProxySemGeracaoEm5Min(t *testing.T) {
	for _, w := range []int{120, 186} {
		m := painelModel(t, w, 50)
		d := m.painel.proxyDetail["local"]
		js := append([]ProxyJanela(nil), d.Janelas...)
		var p95h float64 = 12345
		for i := range js {
			switch js[i].JanelaMin {
			case 5:
				js[i].Geracao = ProxyLatencia{N: 0}
			case 60:
				js[i].Geracao = ProxyLatencia{N: 9, P95: &p95h}
			}
		}
		d.Janelas = js
		m.painel.proxyDetail["local"] = d
		v := m.View()
		for _, s := range []string{"sem gerações em 5 min", "p95 1h", "12.3s"} {
			if !strings.Contains(v, s) {
				t.Fatalf("w=%d: faltou %q:\n%s", w, s, v)
			}
		}
		assertFits(t, v, w, 50)
	}
	// com geração na janela de 5 min não aparece o aviso
	m := painelModel(t, 140, 50)
	d := m.painel.proxyDetail["local"]
	for _, j := range d.Janelas {
		if j.JanelaMin == 5 && j.Geracao.N == 0 {
			t.Skip("fixture local sem geração em 5 min")
		}
	}
	if v := m.View(); strings.Contains(v, "sem gerações em 5 min") || strings.Contains(v, "p95 1h") {
		t.Fatalf("aviso indevido com geração na janela:\n%s", v)
	}
}
