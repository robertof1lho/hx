package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// Decodifica cada testdata/painel-*.json (gerado do servidor real, ver testdata/gen/gen-painel.ts)
// rejeitando campos desconhecidos: os tipos Go cobrem o JSON exato.
func decodeEstrito(t *testing.T, nome string, out interface{}) {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", nome))
	if err != nil {
		t.Fatalf("lendo %s: %v", nome, err)
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(out); err != nil {
		t.Fatalf("%s: %v", nome, err)
	}
}

func TestPainelFixturesDecodificam(t *testing.T) {
	var vms []VmSummary
	decodeEstrito(t, "painel-vms.json", &vms)
	estados := map[string]bool{}
	for _, v := range vms {
		estados[v.Estado] = true
	}
	for _, e := range []string{"ok", "degradada", "inacessível", "erro de autenticação"} {
		if !estados[e] {
			t.Errorf("painel-vms.json sem estado %q", e)
		}
	}
	for _, n := range []string{"planner", "vm-degradada", "vm-inacessivel", "vm-auth"} {
		var d VmDetail
		decodeEstrito(t, "painel-vm-"+n+".json", &d)
		if d.Name != n {
			t.Errorf("%s: name %q", n, d.Name)
		}
		var s VmSeries
		decodeEstrito(t, "painel-vm-"+n+"-series.json", &s)
		if len(s.T) != len(s.CPU) || len(s.T) != len(s.Mem) {
			t.Errorf("%s: séries com tamanhos diferentes", n)
		}
	}
	var planner VmDetail
	decodeEstrito(t, "painel-vm-planner.json", &planner)
	if planner.Snapshot == nil || len(planner.Snapshot.Containers) != 6 || planner.Snapshot.Mem == nil {
		t.Fatalf("snapshot do planner incompleto: %+v", planner.Snapshot)
	}
	var auth VmDetail
	decodeEstrito(t, "painel-vm-vm-auth.json", &auth)
	if auth.Snapshot != nil {
		t.Error("vm-auth deveria ter snapshot null")
	}
	var ps VmSeries
	decodeEstrito(t, "painel-vm-planner-series.json", &ps)
	if len(ps.T) < 10 || ps.CPU[0] != nil || ps.CPU[len(ps.CPU)-1] == nil || len(ps.Containers) != 6 {
		t.Errorf("série do planner inesperada: n=%d containers=%d", len(ps.T), len(ps.Containers))
	}

	var px []ProxySummary
	decodeEstrito(t, "painel-proxies.json", &px)
	if len(px) != 2 || px[0].Name != "local" || px[1].Estado != "sem chave" {
		t.Fatalf("proxies inesperados: %+v", px)
	}
	var local ProxyDetail
	decodeEstrito(t, "painel-proxy-local.json", &local)
	if len(local.Janelas) != 3 || len(local.Contas) != 2 || len(local.Modelos) != 3 || len(local.FalhasUpstream) != 2 {
		t.Errorf("proxy local inesperado: %d janelas %d contas %d modelos", len(local.Janelas), len(local.Contas), len(local.Modelos))
	}
	var pl ProxyDetail
	decodeEstrito(t, "painel-proxy-planner.json", &pl)
	if pl.Estado != "sem chave" {
		t.Errorf("proxy planner: %q", pl.Estado)
	}
	for _, n := range []string{"local", "planner"} {
		var s ProxySeries
		decodeEstrito(t, "painel-proxy-"+n+"-series.json", &s)
		if len(s.T) != 60 || len(s.ReqPorMin) != 60 || len(s.P95Ms) != 60 || len(s.Erros) != 60 {
			t.Errorf("série proxy %s: %d pontos", n, len(s.T))
		}
	}

	var ss SessionsResponse
	decodeEstrito(t, "painel-sessions.json", &ss)
	if ss.Total.Ativas != 3 || len(ss.Sessoes) != 3 || ss.Maquina.Nucleos == nil {
		t.Errorf("sessões inesperadas: %+v", ss.Total)
	}
	tipos := map[string]int{}
	for _, s := range ss.Sessoes {
		tipos[s.Tipo]++
	}
	if tipos["hx"] != 1 || tipos["claude"] != 2 {
		t.Errorf("tipos de sessão: %v", tipos)
	}
	var sr SessionsSeries
	decodeEstrito(t, "painel-sessions-series.json", &sr)
	if len(sr.Pontos) < 10 || len(sr.Pontos[0].PorSessao) != 3 {
		t.Errorf("série de sessões inesperada: %d pontos", len(sr.Pontos))
	}
}

func TestClientPainel(t *testing.T) {
	srv := serveTestdata(t, map[string]string{
		"/api/vms":                  "testdata/painel-vms.json",
		"/api/vms/planner":          "testdata/painel-vm-planner.json",
		"/api/vms/planner/series":   "testdata/painel-vm-planner-series.json",
		"/api/proxies":              "testdata/painel-proxies.json",
		"/api/proxies/local":        "testdata/painel-proxy-local.json",
		"/api/proxies/local/series": "testdata/painel-proxy-local-series.json",
		"/api/sessions":             "testdata/painel-sessions.json",
		"/api/sessions/series":      "testdata/painel-sessions-series.json",
	})
	defer srv.Close()
	c := NewClient(srv.URL)

	if v, err := c.Vms(); err != nil || len(v) != 4 {
		t.Fatalf("Vms: %v %d", err, len(v))
	}
	if d, err := c.Vm("planner"); err != nil || d.Snapshot == nil || d.Estado != "ok" {
		t.Fatalf("Vm: %v %+v", err, d.Estado)
	}
	if s, err := c.VmSeries("planner"); err != nil || len(s.T) == 0 {
		t.Fatalf("VmSeries: %v", err)
	}
	if p, err := c.Proxies(); err != nil || len(p) != 2 {
		t.Fatalf("Proxies: %v", err)
	}
	if d, err := c.Proxy("local"); err != nil || len(d.Janelas) != 3 {
		t.Fatalf("Proxy: %v", err)
	}
	if s, err := c.ProxySeries("local"); err != nil || len(s.T) != 60 {
		t.Fatalf("ProxySeries: %v", err)
	}
	if s, err := c.Sessions(); err != nil || len(s.Sessoes) != 3 {
		t.Fatalf("Sessions: %v", err)
	}
	if s, err := c.SessionsSeries(); err != nil || len(s.Pontos) == 0 {
		t.Fatalf("SessionsSeries: %v", err)
	}
	if _, err := c.Vm("nao-existe"); err == nil {
		t.Fatal("rota ausente deveria dar erro")
	}
}
