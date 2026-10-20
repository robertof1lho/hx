package main

import (
	"bytes"
	"strings"
	"testing"

	tea "github.com/charmbracelet/bubbletea"
	"github.com/charmbracelet/lipgloss"
)

func captureClipboard(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	old := clipboardOut
	clipboardOut = &buf
	t.Cleanup(func() { clipboardOut = old })
	return &buf
}

func pressCmd(m model, key string) (model, tea.Cmd) {
	var msg tea.KeyMsg
	switch key {
	case "enter":
		msg = tea.KeyMsg{Type: tea.KeyEnter}
	case "down":
		msg = tea.KeyMsg{Type: tea.KeyDown}
	default:
		msg = tea.KeyMsg{Type: tea.KeyRunes, Runes: []rune(key)}
	}
	tm, cmd := m.Update(msg)
	return tm.(model), cmd
}

func typeFilter(m model, s string) model {
	for _, r := range s {
		m = press(m, string(r))
	}
	return m
}

// C5: tabela, cabeçalho, ordenação por CPU, filtro e `c` sem executar nada.
func TestPainelServicosTabelaFiltroOrdenacaoELog(t *testing.T) {
	buf := captureClipboard(t)
	m := painelModel(t, 200, 50)
	m = press(m, "tab", "tab")
	if m.painel.focus != boxServicos {
		t.Fatalf("foco deveria ser ³")
	}
	v := m.View()
	for _, s := range []string{"VM", "nome", "tipo", "estado", "saúde", "CPU%", "mem", "portas", "● ativo", "serviço", "contêiner",
		"168M", "filter: —", "sort: cpu", "↑ select ↓ ─ info ↵ ─ copy c", "1/"} {
		if !strings.Contains(v, s) {
			t.Fatalf("faltou %q:\n%s", s, v)
		}
	}
	// ordenação inicial por CPU: o worker (138,9%) vem antes do web (105%). A coluna `nome` é
	// truncada na caixa ³ (meia largura), então a ordem é verificada pelos itens visíveis.
	first := func(items []svcItem, sub string) int {
		for i, it := range items {
			if strings.Contains(it.name, sub) {
				return i
			}
		}
		return -1
	}
	vis := m.svcVisible()
	if iw, ib := first(vis, "langfuse-worker"), first(vis, "langfuse-web"); iw < 0 || ib < 0 || iw > ib {
		t.Fatalf("CPU desc esperado (worker antes de web): worker=%d web=%d", iw, ib)
	}
	for i := 1; i < len(vis); i++ {
		a, aok := fv(vis[i-1].cpu)
		b, bok := fv(vis[i].cpu)
		if bok && (!aok || a < b) {
			t.Fatalf("CPU deveria ser decrescente em %d: %v < %v", i, a, b)
		}
	}
	m2 := press(m, "s")
	if !strings.Contains(m2.View(), "sort: mem") {
		t.Fatalf("s deveria ir para memória")
	}
	vm := m2.svcVisible()
	for i := 1; i < len(vm); i++ {
		a, aok := fv(vm[i-1].mem)
		b, bok := fv(vm[i].mem)
		if bok && (!aok || a < b) {
			t.Fatalf("mem deveria ser decrescente em %d: %v < %v", i, a, b)
		}
	}
	m2 = press(m2, "s")
	if !strings.Contains(m2.View(), "sort: nome") {
		t.Fatalf("s deveria ir para nome")
	}
	vn := m2.svcVisible()
	for i := 1; i < len(vn); i++ {
		a, b := vn[i-1], vn[i]
		if a.vm > b.vm || (a.vm == b.vm && a.name > b.name) {
			t.Fatalf("nome deveria ser crescente (VM, nome) em %d: %s/%s > %s/%s", i, a.vm, a.name, b.vm, b.name)
		}
	}
	// cursor
	m2 = press(m, "down")
	if m2.painel.svcIdx != 1 {
		t.Fatalf("↓ deveria mover o cursor, idx=%d", m2.painel.svcIdx)
	}

	// filtro: f, digitar, Enter. Daqui em diante só os serviços das VMs (o `cliproxy` local tem
	// teste próprio em painel_local_test.go).
	m.painel.local = nil
	m = press(m, "f")
	if !m.painel.svcFiltering {
		t.Fatalf("f deveria entrar em modo filtro")
	}
	m = typeFilter(m, "cliproxy")
	m = press(m, "enter")
	if m.painel.svcFiltering {
		t.Fatalf("Enter deveria sair do modo filtro")
	}
	items := m.svcVisible()
	if len(items) == 0 {
		t.Fatalf("filtro cliproxy sem resultado")
	}
	for _, it := range items {
		if !strings.Contains(it.name, "cliproxy") {
			t.Fatalf("item fora do filtro: %+v", it.name)
		}
	}
	if !strings.Contains(m.View(), "filter: cliproxy") {
		t.Fatalf("borda deveria mostrar o filtro")
	}
	// Esc também sai do modo filtro
	if m3 := press(m, "f", "esc"); m3.painel.svcFiltering {
		t.Fatalf("Esc deveria sair do modo filtro")
	}

	// Enter: detalhe com log; Esc volta
	m = press(m, "enter")
	if m.painel.svcDetail == nil {
		t.Fatalf("Enter deveria abrir o detalhe")
	}
	dv := m.View()
	if !strings.Contains(dv, "cliproxy") || !strings.Contains(dv, "/v1/messages") || !strings.Contains(dv, "últimas") {
		t.Fatalf("detalhe deveria mostrar o log:\n%s", dv)
	}
	assertFits(t, dv, 200, 50)
	m = press(m, "esc")
	if m.painel.svcDetail != nil {
		t.Fatalf("Esc deveria voltar")
	}

	// c: copia o comando do serviço, mostra no rodapé, não executa nada além de escrever OSC 52
	m2, cmd := pressCmd(m, "c")
	if cmd == nil {
		t.Fatalf("c deveria devolver o comando de escrita")
	}
	cmd()
	want := "ssh planner journalctl -u cliproxy -f"
	if got := buf.String(); got != osc52(want) {
		t.Fatalf("OSC 52 = %q, quer %q", got, osc52(want))
	}
	if !strings.Contains(m2.View(), want) {
		t.Fatalf("rodapé deveria mostrar o comando:\n%s", m2.View())
	}

	// contêiner sem log: aviso e comando docker
	buf.Reset()
	m = press(m, "f", "esc") // no-op, mantém o filtro
	m.painel.svcFilter = "redis"
	m, cmd = pressCmd(m, "c")
	cmd()
	if got, w := buf.String(), osc52("ssh planner docker logs -f langfuse-local-redis-1"); got != w {
		t.Fatalf("OSC 52 = %q, quer %q", got, w)
	}
	m = press(m, "enter")
	if v := m.View(); !strings.Contains(v, "sem log") {
		t.Fatalf("contêiner sem log deveria avisar:\n%s", v)
	}
}

// C6: sessões — borda, sparklines, linhas, saída/min, cache/min, US$/assinatura, memória.
func TestPainelSessoesTotalSparklinesELinhas(t *testing.T) {
	m := painelModel(t, 200, 50)
	rows, _, _ := m.sessView(170)
	v := m.View() + "\n" + strings.Join(rows, "\n")
	for _, s := range []string{
		"3 ativas · ", " tok/min · US$ 0.75 + assinatura ≈US$ 12.72 · CPU 121% · mem 420M/15G",
		"ativas", "tok/min", "CPU", "mem",
		"hx", "cc", "obs · painel btop curto", "llm19", "assinatura", "$0.75", "14m", "13m",
		"saída/m", "cache/m", "3.0k/300/0",
	} {
		if !strings.Contains(v, s) {
			t.Fatalf("faltou %q:\n%s", s, v)
		}
	}
	// saída/min da sessão hx = 300 / 13,5 min ≈ 22; cache/min = 0. O tokensPorMin da API (415 k)
	// somando cache não pode ser o número principal.
	if strings.Contains(v, "415k") || strings.Contains(v, "390k") {
		t.Fatalf("tokensPorMin da API (com cache) não deveria aparecer:\n%s", v)
	}
	if got := saidaPorMin(m.painel.sessions.Sessoes[2]); got < 21 || got > 23 {
		t.Fatalf("saída/min hx = %v", got)
	}
	// v concatena as linhas de sessView; só a View real precisa caber na tela.
	assertFits(t, m.View(), 200, 50)
	assertFits(t, painelModel(t, 90, 60).View(), 90, 60)
}

func TestPainelSessoesSemRecursosEMemoriaComTeto(t *testing.T) {
	m := painelModel(t, 200, 50)
	r := *m.painel.sessions
	r.Sessoes = append([]Sessao(nil), r.Sessoes...)
	r.Sessoes[0].Recursos = nil
	r.Sessoes[0].RecursosMotivo = "sem processo"
	mx, mem := 4096.0, 1228.8
	rc := *r.Sessoes[2].Recursos
	rc.MemMaxMb, rc.MemMb = &mx, &mem
	r.Sessoes[2].Recursos = &rc
	m.painel.sessions = &r
	rows, _, _ := m.sessView(150)
	var llm, hx string
	for _, l := range rows {
		if strings.Contains(l, "llm19") {
			llm = l
		}
		if strings.Contains(l, "painel btop curto") {
			hx = l
		}
	}
	if !strings.Contains(llm, "—") {
		t.Fatalf("sessão sem recursos deveria mostrar —: %q", llm)
	}
	if !strings.Contains(hx, "1.2G/4G") {
		t.Fatalf("memória com teto do cgroup: %q", hx)
	}
}

func TestPainelSessoesEnterHxAbreDetalheDoRunEEscVolta(t *testing.T) {
	m := painelModel(t, 160, 40)
	m.projectsLoaded = true
	m.projects = []Project{{Name: "obs"}}
	m.runsByProject["obs"] = []RunSummary{{RunID: "R0", Task: "outro"}, {RunID: "R1", Task: "Painel btop"}}
	m = press(m, "tab", "tab", "tab")

	// cc (cursor na 1ª sessão): só aviso
	m2 := press(m, "enter")
	if m2.screen != screenPainel || !strings.Contains(m2.painel.footer, "Claude Code") {
		t.Fatalf("Enter em sessão cc deveria só avisar: tela=%d footer=%q", m2.screen, m2.painel.footer)
	}

	// hx é a 3ª sessão
	m = press(m, "down", "down")
	m, cmd := pressCmd(m, "enter")
	if m.screen != screenDetail || cmd == nil {
		t.Fatalf("Enter em sessão hx deveria abrir o detalhe do run: tela=%d footer=%q", m.screen, m.painel.footer)
	}
	if r, ok := m.currentRun(); !ok || r.RunID != "R1" {
		t.Fatalf("run selecionado = %+v", r)
	}
	if p, _ := m.currentProject(); p.Name != "obs" {
		t.Fatalf("projeto selecionado = %q", p.Name)
	}
	m = press(m, "esc")
	if m.screen != screenPainel {
		t.Fatalf("Esc deveria voltar ao painel, tela=%d", m.screen)
	}
	// r continua abrindo a tela de runs
	if press(m, "r").screen != screenMain {
		t.Fatalf("r deveria abrir a tela de runs")
	}
}

func TestPainelSessoesBangAlternaParaRunsConcluidos(t *testing.T) {
	m := painelModel(t, 160, 40)
	m.projectsLoaded = true
	m.projects = []Project{{Name: "obs"}}
	started := "2026-10-05T10:00:00Z"
	m.runsByProject["obs"] = []RunSummary{
		{RunID: "R7", Task: "Tarefa concluída X", Outcome: "completed", StartedAt: &started, ElapsedS: 120},
		{RunID: "R8", Task: "falhou Y", Outcome: "failed"},
	}
	m = press(m, "tab", "tab", "tab", "!")
	v := m.View()
	if !strings.Contains(v, "concluída X") || strings.Contains(v, "falhou Y") || strings.Contains(v, "assinatura") {
		t.Fatalf("! deveria listar só runs concluídos:\n%s", v)
	}
	m = press(m, "!")
	if !strings.Contains(m.View(), "assinatura") {
		t.Fatalf("! de novo volta às sessões")
	}
}

func TestPainelEtapaCNuncaEstoura(t *testing.T) {
	for _, sz := range [][2]int{{200, 50}, {90, 60}, {100, 24}, {80, 20}, {60, 15}} {
		m := painelModel(t, sz[0], sz[1])
		assertFits(t, m.View(), sz[0], sz[1])
		for _, keys := range [][]string{{"tab", "tab", "down", "down"}, {"tab", "tab", "enter"}, {"tab", "tab", "tab", "down", "!"}} {
			assertFits(t, press(m, keys...).View(), sz[0], sz[1])
		}
	}
}

// Os 4 gráficos de ⁴sessões ficam SEMPRE numa linha (operador, 2026-10-05: o `mem` caía para a
// linha de baixo quando os valores cresciam, ex. "50k" e "1.5G"). Em tela estreita encolhem.
func TestSessoesGraficosNumaLinha(t *testing.T) {
	m := painelModel(t, 200, 50)
	for _, cw := range []int{40, 60, 80, 90, 120, 170} {
		rows := m.setSparkLines(cw)
		if len(rows) != 1 {
			t.Fatalf("largura %d: %d linhas, queria 1:\n%s", cw, len(rows), strings.Join(rows, "\n"))
		}
		for _, s := range []string{"ativas", "tok/min", "CPU", "mem"} {
			if !strings.Contains(rows[0], s) {
				t.Fatalf("largura %d: faltou %q em %q", cw, s, rows[0])
			}
		}
		if w := lipgloss.Width(rows[0]); w > cw {
			t.Fatalf("largura %d: linha com %d colunas", cw, w)
		}
	}
}

// Sessão do Claude Code não abre detalhe: o rodapé avisa ANTES do Enter, e o aviso do Enter é
// direto (operador, 2026-10-05: a mensagem antiga era longa e só aparecia depois).
func TestSessaoCCRodapeEAvisoClaros(t *testing.T) {
	m := painelModel(t, 200, 50)
	m.painel.focus = boxSessoes
	rows := m.sessRows()
	cc, hx := -1, -1
	for i, r := range rows {
		if r.s.Tipo == "claude" && cc < 0 {
			cc = i
		}
		if r.s.Tipo == "hx" && hx < 0 {
			hx = i
		}
	}
	if cc < 0 || hx < 0 {
		t.Fatalf("fixture sem sessão cc e hx")
	}
	m.painel.sessIdx = cc
	if v := m.View(); !strings.Contains(v, "cc: sem detalhe (Enter só abre runs hx)") {
		t.Fatalf("rodapé não avisa na sessão cc:\n%s", v)
	}
	m2 := press(m, "enter")
	if f := m2.footerText(); f != "Sessão do Claude Code não tem detalhe: Enter só abre runs do hx (r = tela de runs)" {
		t.Fatalf("aviso do Enter: %q", f)
	}
	m.painel.sessIdx = hx
	if v := m.View(); strings.Contains(v, "cc: sem detalhe") || !strings.Contains(v, "run ↵") {
		t.Fatalf("na sessão hx o rodapé deveria oferecer o detalhe do run:\n%s", v)
	}
}
