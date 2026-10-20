package main

import (
	"strings"
	"testing"

	"github.com/charmbracelet/lipgloss"
)

// As linhas novas da ² (shim, login vencido, contas por arquivo) cabem na largura útil pedida,
// sem depender do corte da caixa.
func assertProxyLinesFit(t *testing.T, m model, cw int) {
	t.Helper()
	for i, l := range m.proxyLines(cw) {
		nova := false
		for _, k := range []string{"shim", "login", "auth-dir", " conta"} {
			nova = nova || strings.Contains(l, k)
		}
		if nova && lipgloss.Width(l) > cw {
			t.Fatalf("cw=%d: linha %d da ² tem largura %d: %q", cw, i, lipgloss.Width(l), l)
		}
	}
}

// Shim do hx: aparece no proxy local (fixture: de pé na 8788) e some no proxy de VM.
func TestPainelProxyShim(t *testing.T) {
	for _, w := range []int{80, 120, 200} {
		m := painelModel(t, w, 60)
		v := m.View()
		if !strings.Contains(v, "shim ● 8788 de pé") {
			t.Fatalf("w=%d: faltou a linha do shim:\n%s", w, v)
		}
		assertFits(t, v, w, 60)
		m = press(m, "right")
		// A caixa de serviços lista as units locais "shim"/"hx-shim": procura a linha do proxy.
		if v := m.View(); strings.Contains(v, "shim ● 8788") || strings.Contains(v, "shim ✗ 8788") {
			t.Fatalf("w=%d: proxy de VM não deveria mostrar shim:\n%s", w, v)
		}
	}
	m := painelModel(t, 200, 60)
	m.painel.proxies[0].Shim = &ProxyShim{Estado: "fora", Porta: 8788, Motivo: "outro serviço na porta (404 em /openai/v1/models)"}
	v := m.View()
	if !strings.Contains(v, "shim ✗ 8788 fora · outro serviço") {
		t.Fatalf("faltou shim fora com motivo:\n%s", v)
	}
	for _, cw := range []int{20, 40, 77, 117, 197} {
		assertProxyLinesFit(t, m, cw)
	}
}

// Login vencido: na conta (gerência) e só no log, sempre com o comando que resolve.
func TestPainelProxyLoginVencido(t *testing.T) {
	for _, w := range []int{80, 120, 200} {
		m := painelModel(t, w, 60)
		d := m.painel.proxyDetail["local"]
		cs := append([]ProxyConta(nil), d.Contas...)
		cs[0].LoginVencido, cs[0].LoginProvedor, cs[0].Indisponivel = true, "claude", true
		d.Contas = cs
		d.LoginsVencidos = []ProxyLoginVencido{
			{Provedor: "claude", Comando: "hx proxy login claude", Origem: "conta"},
			{Provedor: "gemini", Comando: "hx proxy login gemini", Origem: "log"},
		}
		m.painel.proxyDetail["local"] = d
		v := m.View()
		assertFits(t, v, w, 60)
		for _, cw := range []int{w/2 - 3, w - 3} {
			assertProxyLinesFit(t, m, cw)
		}
		lines := strings.Join(m.proxyLines(117), "\n")
		for _, s := range []string{"✗ Claude", "login vencido · hx proxy login claude", "✗ login vencido · hx proxy login gemini (visto no log)"} {
			if !strings.Contains(lines, s) {
				t.Fatalf("w=%d: faltou %q:\n%s", w, s, lines)
			}
		}
		if w >= 120 && !strings.Contains(v, "✗ Claude   login vencido · hx proxy login claude") {
			t.Fatalf("faltou login vencido na tela:\n%s", v)
		}
	}
}

// Sem chave de gerência: contas por provedor pelos nomes do auth-dir, rotuladas como tal.
func TestPainelProxyContasPelosArquivos(t *testing.T) {
	for _, w := range []int{80, 120, 200} {
		m := painelModel(t, w, 60)
		d := m.painel.proxyDetail["planner"]
		d.ContasArquivos = []ProxyContasArquivo{
			{Provedor: "openai", Prefixo: "codex", Contas: 0},
			{Provedor: "claude", Prefixo: "claude", Contas: 1},
			{Provedor: "gemini", Prefixo: "antigravity", Contas: 2},
		}
		m.painel.proxyDetail["planner"] = d
		m = press(m, "right")
		assertFits(t, m.View(), w, 60)
		for _, cw := range []int{w/2 - 3, w - 3} {
			assertProxyLinesFit(t, m, cw)
		}
		lines := strings.Join(m.proxyLines(117), "\n")
		for _, s := range []string{"contas (arquivos do auth-dir, sem estado nem uso)", "✓ Claude   1 conta", "✓ Gemini   2 contas", "— OpenAI   sem login · hx proxy login openai"} {
			if !strings.Contains(lines, s) {
				t.Fatalf("w=%d: faltou %q:\n%s", w, s, lines)
			}
		}
		if strings.Contains(lines, "só o log é lido (sem contas") {
			t.Fatalf("com contas por arquivo, não diz que só o log é lido:\n%s", lines)
		}
	}
}
