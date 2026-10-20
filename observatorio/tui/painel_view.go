// Desenho do painel estilo btop (F5b): caixas arredondadas com título numerado embutido na borda,
// layout em duas colunas (≥ 100 colunas) ou empilhado (< 100), e o conteúdo de cada caixa.
package main

import (
	"fmt"
	"math"
	"strings"

	"github.com/charmbracelet/lipgloss"
	"github.com/charmbracelet/x/ansi"
)

var boxTitles = [nBoxes]string{"¹vms", "²proxy", "³serviços e contêineres", "⁴sessões"}

var (
	colBorder = lipgloss.Color("#5f6f8f")
	colFocus  = lipgloss.Color("6")
	colLabel  = lipgloss.Color("#8fa3c7")
	colDim    = lipgloss.Color("#6c7a96")
	colWarn   = lipgloss.Color("#ffd75f")
	colBad    = lipgloss.Color("#ff5f5f")
)

func fit(s string, w int) string {
	if w <= 0 {
		return ""
	}
	if lipgloss.Width(s) <= w {
		return s
	}
	return ansi.Truncate(s, w, "…")
}

// wrapLines quebra `s` em linhas de até `w` colunas, prefixadas por `indent`.
func wrapLines(indent, s string, w int, style func(string) string) []string {
	room := w - lipgloss.Width(indent)
	if room < 8 {
		room = 8
	}
	var out []string
	for _, l := range strings.Split(ansi.Wrap(s, room, ""), "\n") {
		out = append(out, indent+style(l))
	}
	return out
}

func dimS(s string) string { return lipgloss.NewStyle().Foreground(colDim).Render(s) }

func colorS(c lipgloss.Color, s string) string { return lipgloss.NewStyle().Foreground(c).Render(s) }

// --- caixa com borda arredondada ---------------------------------------------------------

// borderLabels: textos embutidos numa borda horizontal (já estilizados): esquerda, centro, direita.
type borderLabels struct{ left, mid, right string }

// borderRow monta uma linha de borda de exatamente `w` colunas: l + [left][─…][mid][─…][right]─ + r.
func borderRow(l, r string, w int, lb borderLabels, bs lipgloss.Style) string {
	inner := w - 2
	if inner < 0 {
		inner = 0
	}
	left, mid, right := lb.left, lb.mid, lb.right
	left = fit(left, inner)
	lw := lipgloss.Width(left)
	tail := 0
	if right != "" {
		tail = 1
	}
	if lw+tail >= inner {
		right = ""
		tail = 0
	}
	right = fit(right, inner-lw-tail)
	rw := lipgloss.Width(right)
	if rw == 0 {
		tail = 0
	}
	mw := lipgloss.Width(mid)
	avail := inner - lw - rw - tail
	fill1, fill2 := avail, 0
	if mw > 0 {
		fill1 = (inner-mw)/2 - lw
		if fill1 < 1 {
			fill1 = 1
		}
		fill2 = avail - fill1 - mw
		if fill2 < 1 {
			mid, mw = "", 0
			fill1, fill2 = avail, 0
		}
	}
	dash := func(n int) string {
		if n <= 0 {
			return ""
		}
		return bs.Render(strings.Repeat("─", n))
	}
	var b strings.Builder
	b.WriteString(bs.Render(l))
	b.WriteString(left)
	b.WriteString(dash(fill1))
	b.WriteString(mid)
	b.WriteString(dash(fill2))
	b.WriteString(right)
	b.WriteString(dash(tail))
	b.WriteString(bs.Render(r))
	return b.String()
}

// frameBox desenha a caixa com `width`×`height` células (bordas incluídas). `body` são as linhas
// já limitadas ou não; cada uma é cortada/preenchida à largura interna.
func frameBox(width, height int, top, bottom borderLabels, body []string, focused bool) []string {
	if width < 4 {
		width = 4
	}
	if height < 2 {
		height = 2
	}
	col := colBorder
	if focused {
		col = colFocus
	}
	bs := lipgloss.NewStyle().Foreground(col)
	inner := width - 2
	out := make([]string, 0, height)
	out = append(out, borderRow("╭", "╮", width, top, bs))
	for i := 0; i < height-2; i++ {
		line := ""
		if i < len(body) {
			line = body[i]
		}
		out = append(out, bs.Render("│")+padRight(fit(line, inner), inner)+bs.Render("│"))
	}
	out = append(out, borderRow("╰", "╯", width, bottom, bs))
	return out
}

func (m model) boxTitle(i int) string {
	st := lipgloss.NewStyle().Foreground(colLabel)
	if m.painel.focus == i {
		st = lipgloss.NewStyle().Bold(true).Foreground(colFocus)
	}
	return st.Render(boxTitles[i])
}

// --- layout ------------------------------------------------------------------------------

func (m model) painelSize() (w, h int) {
	w = m.width
	if w > maxContentWidth {
		w = maxContentWidth
	}
	if w < 20 {
		w = 20
	}
	h = m.height
	if h <= 0 {
		h = 40
	}
	if m.apiNotice != "" && m.painelScreen() {
		h-- // a linha do aviso no topo (View)
	}
	return w, h
}

func (m model) firstVisible() int {
	for i := 0; i < nBoxes; i++ {
		if m.painel.visible[i] {
			return i
		}
	}
	return -1
}

func (m model) lastVisible() int {
	for i := nBoxes - 1; i >= 0; i-- {
		if m.painel.visible[i] {
			return i
		}
	}
	return -1
}

// renderBox desenha a caixa i com o tamanho dado.
func (m model) renderBox(i, w, h int) []string {
	p := m.painel
	rows := h - 2
	cw := w - 3 // borda×2 + 1 de margem à esquerda
	var lines []string
	pinned, sel := 0, -1
	top := borderLabels{left: m.boxTitle(i)}
	var bottom borderLabels
	var bottomRight []string
	switch i {
	case boxVms:
		lines = m.vmsLines(cw)
		bottom.left = dimS("↑↓ rolar ─ tab foco ─ ? ajuda")
	case boxProxy:
		lines = m.proxyLines(cw)
		top.right = m.proxyBorderLabel()
		bottom.left = dimS("← → proxy ─ ↑↓ rolar")
		if n := len(p.proxies); n > 0 {
			bottomRight = append(bottomRight, dimS(fmt.Sprintf("%d/%d", p.proxyIdx+1, n)))
		}
	case boxServicos:
		lines, pinned, sel = m.svcView(cw)
		bottom.left = dimS("↑ select ↓ ─ info ↵ ─ copy c")
		if p.svcFiltering {
			bottom.left = dimS("digite para filtrar ─ ↵/esc sai")
		} else if f := m.footerText(); f != "" && p.focus == i {
			bottom.left = colorS(colWarn, f)
		}
		top.right = m.svcTopRight()
		bottomRight = append(bottomRight, m.svcCount())
	case boxSessoes:
		lines, pinned, sel = m.sessView(cw)
		bottom.left = dimS("↑ select ↓ ─ run ↵ ─ ! runs ─ r runs")
		if m.sessSelCC() {
			// avisa antes do Enter: sessão do Claude Code não tem run para abrir
			bottom.left = dimS("↑↓ ─ ") + colorS(colWarn, "cc: sem detalhe (Enter só abre runs hx)")
		}
		if p.sessRuns {
			bottom.left = dimS("↑ select ↓ ─ run ↵ ─ ! sessões ─ r runs")
		}
		if f := m.footerText(); f != "" && p.focus == i {
			bottom.left = colorS(colWarn, f)
		}
		top.right = m.sessoesCount()
		bottomRight = append(bottomRight, m.sessCursorLabel())
	}
	if i == m.firstVisible() {
		top.mid = colorS(colLabel, m.painelNow().Format("15:04:05"))
		if m.paused {
			top.right = colorS(colWarn, "pausa") + dimS("─") + top.right
			if top.right == colorS(colWarn, "pausa")+dimS("─") {
				top.right = colorS(colWarn, "pausa")
			}
		}
	}
	if i == m.firstVisible() {
		if n := m.alertCount(); n > 0 {
			selo := colorS(colBad, fmt.Sprintf("⚠ %d", n))
			if top.right == "" {
				top.right = selo
			} else {
				top.right = selo + dimS("─") + top.right
			}
		}
	}
	if i == m.lastVisible() {
		bottomRight = append(bottomRight, colorS(colLabel, "- "+fmt.Sprintf("%dms", p.interval.Milliseconds())+" +"))
	}
	bottom.right = strings.Join(bottomRight, dimS("─"))
	if i == m.firstVisible() {
		mid, comDica := taxasResumo(p.taxas, w-2, lipgloss.Width(fit(bottom.left, w-2)), lipgloss.Width(bottom.right))
		bottom.mid = mid
		if mid != "" && !comDica {
			bottom.left = "" // o resumo vale mais que a dica de teclas (que está na ajuda, `?`)
		}
	}

	if i == boxServicos || i == boxSessoes {
		lines = windowTable(lines, pinned, sel, rows)
		body := make([]string, len(lines))
		for k, l := range lines {
			body[k] = " " + fit(l, cw)
		}
		return frameBox(w, h, top, bottom, body, p.focus == i)
	}
	off := p.scroll[i]
	if max := len(lines) - rows; off > max {
		off = max
	}
	if off < 0 {
		off = 0
	}
	if off < len(lines) {
		lines = lines[off:]
	} else {
		lines = nil
	}
	if len(lines) > rows {
		lines = lines[:rows]
	}
	body := make([]string, len(lines))
	for k, l := range lines {
		body[k] = " " + fit(l, cw)
	}
	return frameBox(w, h, top, bottom, body, p.focus == i)
}

// topRowHeight: altura da linha de cima (¹ e ²) = maior conteúdo entre as duas + bordas, no mínimo
// 6 e no máximo metade da tela; o resto vai para ³ e ⁴. wVms/wProxy são as larguras das caixas.
// O proxy conta pelo maior de todos, não pelo atual: trocar de proxy (← →) não redimensiona.
func (m model) topRowHeight(h, wVms, wProxy int) int {
	need := 0
	if m.painel.visible[boxVms] {
		if n := len(m.vmsLines(wVms - 3)); n > need {
			need = n
		}
	}
	if m.painel.visible[boxProxy] {
		other := m
		for k := range m.painel.proxies {
			other.painel.proxyIdx = k
			if n := len(other.proxyLines(wProxy - 3)); n > need {
				need = n
			}
		}
		if n := len(m.proxyLines(wProxy - 3)); n > need { // sem proxies: "carregando…"/erro
			need = n
		}
	}
	top := need + 2
	if top < 6 {
		top = 6
	}
	if max := h / 2; top > max {
		top = max
	}
	return top
}

func (m model) renderColumn(idx []int, w, h, top int) []string {
	var vis []int
	for _, i := range idx {
		if m.painel.visible[i] {
			vis = append(vis, i)
		}
	}
	switch len(vis) {
	case 0:
		return nil
	case 1:
		return m.renderBox(vis[0], w, h)
	}
	if top < 4 {
		top = 4
	}
	bot := h - top
	if bot < 3 {
		bot = 3
	}
	return append(m.renderBox(vis[0], w, top), m.renderBox(vis[1], w, bot)...)
}

func (m model) renderPainel() string {
	w, h := m.painelSize()
	if m.showHelp {
		return m.centered(frameBox(w, h, borderLabels{left: lipgloss.NewStyle().Bold(true).Foreground(colFocus).Render("ajuda")},
			borderLabels{left: dimS("? ou Esc fecha")}, m.painelHelpLines(), true))
	}
	if m.painel.svcDetail != nil {
		return m.renderSvcDetail(w, h)
	}
	nv := 0
	for _, v := range m.painel.visible {
		if v {
			nv++
		}
	}
	if nv == 0 {
		return m.centered(frameBox(w, h, borderLabels{left: dimS("painel")}, borderLabels{},
			[]string{" nenhuma caixa visível — teclas 1-4 mostram as caixas, ? ajuda"}, false))
	}
	var lines []string
	if m.width >= narrowWidth {
		leftW := w / 2
		rightW := w - leftW
		top := m.topRowHeight(h, leftW, rightW)
		left := m.renderColumn([]int{boxVms, boxServicos}, leftW, h, top)
		right := m.renderColumn([]int{boxProxy, boxSessoes}, rightW, h, top)
		switch {
		case left == nil:
			lines = m.renderColumn([]int{boxProxy, boxSessoes}, w, h, m.topRowHeight(h, w, w))
		case right == nil:
			lines = m.renderColumn([]int{boxVms, boxServicos}, w, h, m.topRowHeight(h, w, w))
		default:
			for k := range left {
				lines = append(lines, left[k]+right[k])
			}
		}
	} else {
		var vis []int
		for i := 0; i < nBoxes; i++ {
			if m.painel.visible[i] {
				vis = append(vis, i)
			}
		}
		each := h / len(vis)
		rem := h - each*len(vis)
		for k, i := range vis {
			hh := each
			if k < rem {
				hh++
			}
			lines = append(lines, m.renderBox(i, w, hh)...)
		}
	}
	return m.centered(lines)
}

func (m model) centered(lines []string) string {
	if m.width > maxContentWidth {
		pad := strings.Repeat(" ", (m.width-maxContentWidth)/2)
		for i := range lines {
			lines[i] = pad + lines[i]
		}
	}
	return strings.Join(lines, "\n")
}

func (m model) painelHelpLines() []string {
	return []string{
		" ajuda — painel",
		"",
		" 1-4          mostra/esconde as caixas ¹vms ²proxy ³serviços ⁴sessões",
		" Tab          move o foco entre as caixas visíveis (Shift+Tab volta)",
		" ←/→, h/l     troca o proxy da caixa ² (vale com qualquer caixa focada)",
		" ↑/↓, j/k     rola o conteúdo da caixa focada",
		" +/-          intervalo de atualização: 1s · 2s · 5s · 10s (VMs e proxy: no mínimo 10s)",
		" p            pausa/retoma a atualização",
		" r            abre a tela de runs; Esc volta ao painel",
		" g / a        abre a tela de gastos (relatório, resumo do LLM) / a lista de alertas",
		" A            dashboard: ferramentas, skills, agentes e falhas (p troca o projeto)",
		" C            sessões do Claude Code com os runs do hx que começaram; Esc volta",
		" V            ao vivo: um card por run em andamento de todos os projetos; Enter abre o run",
		" ³ f / s      filtra por VM/nome (Enter/Esc sai) · ordena CPU → mem → nome",
		" ³ Enter / c  detalhe com log (Esc volta) · copia o comando ssh (OSC 52, não executa)",
		" ⁴ Enter / !  detalhe do run (sessão hx) · alterna sessões/runs concluídos",
		" ?            abre/fecha esta ajuda",
		" q            sai",
		"",
		" a TUI só observa: não executa ações.",
	}
}

// --- ¹vms --------------------------------------------------------------------------------

func vmSymbol(estado string) string {
	switch estado {
	case "ok":
		return "●"
	case "degradada":
		return "▲"
	case "inacessível":
		return "✗"
	case "erro de autenticação":
		return "⊘"
	}
	return "?"
}

func estadoColor(estado string) lipgloss.Color {
	switch estado {
	case "ok", "":
		return colLabel
	case "degradada", "degradado", "sem chave":
		return colWarn
	}
	return colBad
}

func fv(p *float64) (float64, bool) {
	if p == nil || math.IsNaN(*p) {
		return 0, false
	}
	return *p, true
}

func floatsOf(s []*float64) []float64 {
	out := make([]float64, len(s))
	for i, p := range s {
		if v, ok := fv(p); ok {
			out[i] = v
		} else {
			out[i] = math.NaN()
		}
	}
	return out
}

func lastOf(s []*float64) (float64, bool) {
	for i := len(s) - 1; i >= 0; i-- {
		if v, ok := fv(s[i]); ok {
			return v, true
		}
	}
	return 0, false
}

func pctText(frac float64) string { return fmt.Sprintf("%3.0f%%", frac*100) }

// gaugeItem: `rótulo ■■■□□ 50%` com a % à direita da barra.
func gaugeItem(label string, frac float64, ok bool, g int) string {
	if !ok {
		return dimS(label + " " + strings.Repeat("·", g) + "  — ")
	}
	return dimS(label) + " " + GaugeColored(frac, g) + " " + pctText(frac)
}

func formatKiBs(bps float64) string { return fmt.Sprintf("%7.1f KiB/s", bps/1024) }

func (m model) vmsLines(cw int) []string {
	p := m.painel
	if !p.vmsLoaded {
		if p.vmsErr != nil {
			return []string{colorS(colBad, "erro ao carregar VMs: "+p.vmsErr.Error())}
		}
		return []string{dimS("carregando…")}
	}
	if len(p.vms) == 0 {
		return []string{dimS("(nenhuma VM configurada)")}
	}
	var out []string
	for _, v := range p.vms {
		head := colorS(estadoColor(v.Estado), vmSymbol(v.Estado)) + " " + lipgloss.NewStyle().Bold(true).Render(v.Name) + "  " + dimS(v.Estado)
		out = append(out, head)
		d, has := p.vmDetail[v.Name]
		snap := d.Snapshot
		if !has || snap == nil {
			if v.Motivo != "" {
				ec := estadoColor(v.Estado)
				out = append(out, wrapLines("  ", v.Motivo, cw, func(s string) string { return colorS(ec, s) })...)
			}
			continue
		}
		if v.Estado != "ok" && v.Motivo != "" {
			ec := estadoColor(v.Estado)
			out = append(out, wrapLines("  ", "motivo: "+v.Motivo, cw, func(s string) string { return colorS(ec, s) })...)
		}
		ser := p.vmSeries[v.Name]
		// cpu: sparkline da última hora + % atual à direita
		sw := clamp(cw-12, 8, 40)
		cpuTxt := dimS("—")
		if c, ok := fv(v.Recursos.CPUPct); ok {
			cpuTxt = colorS(CargaColor(c/100), pctText(c/100))
		} else if c, ok := lastOf(ser.CPU); ok {
			cpuTxt = colorS(CargaColor(c/100), pctText(c/100))
		}
		// ↑máximo da janela: a escala do sparkline vai de zero a ele
		escala := sparkEscala(floatsOf(ser.CPU), func(v float64) string { return fmt.Sprintf("%.0f%%", v) })
		if escala != "" {
			sw = max(sw-lipgloss.Width(escala)-1, 4)
			escala = " " + escala
		}
		out = append(out, "  "+dimS("cpu")+" "+Sparkline(floatsOf(ser.CPU), sw)+" "+cpuTxt+escala)

		var memF, swapF, diskF float64
		var memOk, swapOk, diskOk bool
		if snap.Mem != nil && snap.Mem.Total > 0 {
			memF, memOk = (snap.Mem.Total-snap.Mem.Available)/snap.Mem.Total, true
		}
		if snap.Swap != nil {
			swapOk = true
			if snap.Swap.Total > 0 {
				swapF = (snap.Swap.Total - snap.Swap.Free) / snap.Swap.Total
			}
		}
		if snap.Disk != nil {
			diskF, diskOk = snap.Disk.Pct/100, true
		}
		if g := (cw-2-4)/3 - 9; g >= 3 {
			g = clamp(g, 3, 14)
			out = append(out, "  "+gaugeItem("mem", memF, memOk, g)+"  "+gaugeItem("swp", swapF, swapOk, g)+"  "+gaugeItem("dsk", diskF, diskOk, g))
		} else {
			g = clamp(cw-14, 3, 20)
			out = append(out, "  "+gaugeItem("mem", memF, memOk, g), "  "+gaugeItem("swp", swapF, swapOk, g), "  "+gaugeItem("dsk", diskF, diskOk, g))
		}
		loadTxt := dimS("load —")
		if snap.Load != nil {
			cores := "?"
			if snap.Cores != nil {
				cores = fmt.Sprint(*snap.Cores)
			}
			loadTxt = dimS("load") + fmt.Sprintf(" %.2f %.2f %.2f ", snap.Load.L1, snap.Load.L5, snap.Load.L15) + dimS("/"+cores)
		}
		rx, rok := lastOf(ser.Rx)
		tx, tok := lastOf(ser.Tx)
		net := dimS("↓ —  ↑ —")
		if rok || tok {
			net = "↓" + formatKiBs(rx) + " ↑" + formatKiBs(tx)
		}
		out = append(out, "  "+loadTxt+"   "+net)
	}
	return out
}

// --- ²proxy ------------------------------------------------------------------------------

func proxySymbol(estado string) string {
	switch estado {
	case "ok":
		return "●"
	case "degradado":
		return "▲"
	case "fora":
		return "✗"
	case "chave recusada":
		return "⊘"
	case "sem chave":
		return "○"
	}
	return "?"
}

func (m model) currentProxy() (ProxySummary, bool) {
	p := m.painel
	if p.proxyIdx < 0 || p.proxyIdx >= len(p.proxies) {
		return ProxySummary{}, false
	}
	return p.proxies[p.proxyIdx], true
}

// proxyBorderLabel: nome do proxy atual na borda (`local ▸`), `◂`/`▸` indicam vizinhos e
// `sem chave` aparece como aviso quando o proxy só lê o log.
func (m model) proxyBorderLabel() string {
	px, ok := m.currentProxy()
	if !ok {
		return ""
	}
	name := px.Name
	if m.painel.proxyIdx > 0 {
		name = "◂ " + name
	}
	if m.painel.proxyIdx < len(m.painel.proxies)-1 {
		name += " ▸"
	}
	s := colorS(colLabel, name)
	if px.Estado == "sem chave" {
		s = colorS(colWarn, "sem chave") + dimS("─") + s
	}
	return s
}

func fmtSeconds(ms *float64) string {
	if v, ok := fv(ms); ok {
		return fmt.Sprintf("%.1fs", v/1000)
	}
	return "—"
}

func janelaDe(js []ProxyJanela, min int) (ProxyJanela, bool) {
	for _, j := range js {
		if j.JanelaMin == min {
			return j, true
		}
	}
	return ProxyJanela{}, false
}

func (m model) proxyLines(cw int) []string {
	p := m.painel
	if !p.proxiesLoaded {
		if p.proxiesErr != nil {
			return []string{colorS(colBad, "erro ao carregar proxies: "+p.proxiesErr.Error())}
		}
		return []string{dimS("carregando…")}
	}
	px, ok := m.currentProxy()
	if !ok {
		return []string{dimS("(nenhum proxy configurado)")}
	}
	var out []string
	c := estadoColor(px.Estado)
	out = append(out, colorS(c, proxySymbol(px.Estado))+" "+lipgloss.NewStyle().Bold(true).Render(px.Name)+"  "+colorS(c, px.Estado))
	if px.Motivo != "" {
		out = append(out, wrapLines("  ", px.Motivo, cw, dimS)...)
	}
	if px.Shim != nil {
		out = append(out, shimLine(*px.Shim, cw))
	}
	d, has := p.proxyDetail[px.Name]
	ser := p.proxySeries[px.Name]
	sw := clamp(cw-28, 8, 40)
	escala := sparkEscala(floatsOf(ser.ReqPorMin), func(v float64) string { return fmt.Sprintf("%.0f", v) })
	if escala != "" {
		sw = max(sw-lipgloss.Width(escala)-1, 4)
		escala = " " + escala
	}
	out = append(out, "  "+dimS("req/min")+fmt.Sprintf(" %6.1f ", px.ReqPorMin)+Sparkline(floatsOf(ser.ReqPorMin), sw)+escala)
	erro := dimS("—")
	if e, ok := fv(px.ErroPct); ok {
		erro = colorS(CargaColor(e/50), fmt.Sprintf("%.0f%%", e))
	}
	p95Label, p95 := "p95", px.P95Ms
	semGeracao := ""
	if has {
		if j5, ok := janelaDe(d.Janelas, 5); ok && j5.Geracao.N == 0 {
			semGeracao = "  " + dimS("sem gerações em 5 min")
			p95Label, p95 = "p95 1h", nil
			if j60, ok := janelaDe(d.Janelas, 60); ok {
				p95 = j60.Geracao.P95
			}
		}
	}
	out = append(out, "  "+dimS(p95Label)+" "+fmt.Sprintf("%7s", fmtSeconds(p95))+"   "+dimS("erro")+" "+erro+semGeracao)
	if !has {
		if err := p.proxyErr[px.Name]; err != nil {
			out = append(out, colorS(colBad, "erro ao carregar detalhe: "+err.Error()))
		}
		return out
	}
	if len(d.ContasArquivos) > 0 {
		out = append(out, contasArquivoLines(d.ContasArquivos, cw)...)
	} else if px.Estado == "sem chave" {
		out = append(out, "  "+dimS("só o log é lido (sem contas nem modelos)"))
	}
	if len(d.Contas) > 0 {
		out = append(out, "", dimS("contas"))
		for _, ct := range d.Contas {
			if ct.LoginVencido {
				// O comando é o que importa: o nome não ocupa a coluna inteira das outras contas.
				nome := nomeConta(ct.Conta, d.Contas)
				nw := min(clamp(cw-34, 8, 26), max(lipgloss.Width(nome), 8))
				out = append(out, "  "+colorS(colBad, "✗")+" "+padRight(truncate(nome, nw), nw)+" "+
					colorS(colBad, truncate(loginVencidoTexto(ct.LoginProvedor), max(cw-nw-5, 8))))
				continue
			}
			mark, mc := "✓", colLabel
			if ct.Indisponivel || ct.Desativada {
				mark, mc = "✗", colBad
			}
			var pts []float64
			for _, s := range ct.Serie {
				pts = append(pts, float64(s.Success+s.Failed))
			}
			spark := Sparkline(pts, 8)
			name := truncate(nomeConta(ct.Conta, d.Contas), clamp(cw-34, 8, 26))
			out = append(out, "  "+colorS(mc, mark)+" "+padRight(name, clamp(cw-34, 8, 26))+" "+
				padRight(truncate(ct.Status, 10), 10)+fmt.Sprintf(" ✓%-5d ✗%-4d ", ct.Success, ct.Failed)+spark)
		}
	}
	// Login vencido visto só no log (a conta não veio da gerência): uma linha por provedor.
	for _, lv := range d.LoginsVencidos {
		if lv.Origem == "log" {
			out = append(out, "  "+colorS(colBad, "✗")+" "+colorS(colBad, truncate(loginVencidoTexto(lv.Provedor)+" (visto no log)", max(cw-4, 8))))
		}
	}
	if len(d.Modelos) > 0 {
		nameW := clamp(cw-31, 8, 40)
		out = append(out, "", "  "+dimS(padRight("modelo", nameW)+fmt.Sprintf(" %8s %9s %8s", "tok/s p50", "lat p95", "chamadas")))
		for _, md := range d.Modelos {
			tps := "—"
			if v, ok := fv(md.TokensPorSegundo.P50); ok {
				tps = fmt.Sprintf("%.1f", v)
			}
			out = append(out, "  "+padRight(truncate(md.Modelo, nameW), nameW)+fmt.Sprintf(" %9s %9s %8d", tps, fmtSeconds(md.LatenciaMs.P95), md.Chamadas))
		}
	}
	n := len(d.FalhasUpstream)
	if n == 0 {
		for _, j := range d.Janelas {
			if j.JanelaMin == 60 {
				n = j.FalhasUpstream
			}
		}
	}
	falhas := fmt.Sprintf("falhas upstream: %d", n)
	if len(d.FalhasUpstream) > 0 {
		f := d.FalhasUpstream[0]
		falhas += fmt.Sprintf(" (%s/%s: %s)", f.Provider, f.Model, f.Erro)
	}
	out = append(out, "", colorS(map[bool]lipgloss.Color{true: colWarn, false: colDim}[n > 0], falhas))
	return out
}

// shimLine: o shim do hx (ADR-0046) na porta dele; `●`/`✗` acompanham a cor (NO_COLOR legível).
func shimLine(sh ProxyShim, cw int) string {
	porta := fmt.Sprintf("%d", sh.Porta)
	if sh.Estado == "ok" {
		return "  " + dimS("shim") + " " + colorS(colLabel, "●") + " " + porta + " de pé"
	}
	l := "  " + dimS("shim") + " " + colorS(colBad, "✗") + " " + porta + " fora"
	if sh.Motivo != "" {
		if room := cw - lipgloss.Width(l) - 3; room >= 8 {
			l += dimS(" · " + truncate(sh.Motivo, room))
		}
	}
	return l
}

func loginVencidoTexto(provedor string) string {
	if provedor == "" {
		return "login vencido"
	}
	return "login vencido · hx proxy login " + provedor
}

// rótulo do provedor do `hx proxy login` (mesmos rótulos do `hx proxy status`).
func rotuloProvedorLogin(p string) string {
	switch p {
	case "openai":
		return "OpenAI"
	case "claude":
		return "Claude"
	case "gemini":
		return "Gemini"
	}
	return p
}

// contasArquivoLines: sem chave de gerência, as contas por provedor vêm dos NOMES do auth-dir;
// sem estado nem uso, e o rótulo diz isso.
func contasArquivoLines(cs []ProxyContasArquivo, cw int) []string {
	out := []string{"", dimS(truncate("contas (arquivos do auth-dir, sem estado nem uso)", max(cw, 8)))}
	for _, c := range cs {
		nome := padRight(rotuloProvedorLogin(c.Provedor), 8)
		if c.Contas > 0 {
			txt := fmt.Sprintf("%d conta", c.Contas)
			if c.Contas > 1 {
				txt += "s"
			}
			out = append(out, "  "+colorS(colLabel, "✓")+" "+nome+" "+txt)
			continue
		}
		out = append(out, "  "+dimS("—")+" "+nome+" "+dimS(truncate("sem login · hx proxy login "+c.Provedor, max(cw-13, 8))))
	}
	return out
}

// --- ³serviços e contêineres -------------------------------------------------------------

// (servicosLines/svcView em painel_servicos.go; sessoesLines/sessView em painel_sessoes.go)

func (m model) clampScroll(box, v int) int {
	n := 0
	switch box {
	case boxVms:
		n = len(m.vmsLines(80))
	case boxProxy:
		n = len(m.proxyLines(80))
	case boxServicos:
		n = len(m.servicosLines(80))
	case boxSessoes:
		n = len(m.sessoesLines(80))
	}
	if v > n-1 {
		v = n - 1
	}
	if v < 0 {
		v = 0
	}
	return v
}

// --- resumo de falhas (7 dias) na borda de baixo da primeira caixa ---------------------------

// pctBR: a fração como porcentagem com vírgula decimal ("2,1%"); casas = 0 dá "12%".
func pctBR(frac float64, casas int) string {
	return strings.Replace(fmt.Sprintf("%.*f%%", casas, frac*100), ".", ",", 1)
}

// taxaItem: "nome ✗ 2,1%" (vermelho com falha, verde em 0) ou "nome –" sem denominador.
func taxaItem(nome string, frac *float64, casas int, extra string) string {
	if frac == nil {
		return dimS(nome + " –")
	}
	sym, col := "✗", colBad
	if *frac == 0 {
		sym, col = "✓", colGood
	}
	return dimS(nome+" ") + colorS(col, sym+" "+pctBR(*frac, casas)) + dimS(extra)
}

// taxasResumo: "7d: runs ✗ 12% (3/25) · ferramentas ✗ 2,1% · LLM ✗ 0,4%" na maior forma que cabe
// no centro da borda (inner colunas, com esquerda lw e direita rw ocupadas, como em borderRow).
// Cada forma tenta primeiro ao lado da esquerda e depois sem ela (comDica=false: o chamador apaga a
// esquerda). "" sem dados ou se nem a forma mínima cabe.
func taxasResumo(t *TaxasErro, inner, lw, rw int) (resumo string, comDica bool) {
	if t == nil {
		return "", false
	}
	runs := taxaItem("runs", t.TaxaFalhaRuns, 0, "")
	runsN := runs
	if t.TaxaFalhaRuns != nil {
		runsN = taxaItem("runs", t.TaxaFalhaRuns, 0, fmt.Sprintf(" (%d/%d)", t.RunsFalhos, t.RunsEncerrados))
	}
	sep := dimS(" · ")
	pre := dimS(fmt.Sprintf("%dd: ", painelTaxasDias))
	formas := []string{
		pre + runsN + sep + taxaItem("ferramentas", t.TaxaErroFerramenta, 1, "") + sep + taxaItem("LLM", t.TaxaErroLlm, 1, ""),
		pre + runs + sep + taxaItem("ferr", t.TaxaErroFerramenta, 1, "") + sep + taxaItem("LLM", t.TaxaErroLlm, 1, ""),
		pre + runs,
	}
	for _, f := range formas {
		// com um espaço de folga de cada lado quando cabe; senão colado nos traços
		for _, g := range []string{" " + f + " ", f} {
			gw := lipgloss.Width(g)
			if midCabe(inner, lw, rw, gw) {
				return g, true
			}
			if lw > 0 && midCabe(inner, 0, rw, gw) {
				return g, false
			}
		}
	}
	return "", false
}

// midCabe: o rótulo do centro (mw colunas) sobrevive em borderRow com esquerda lw e direita rw?
// Mesma conta de borderRow: um traço de cada lado no mínimo.
func midCabe(inner, lw, rw, mw int) bool {
	tail := 0
	if rw > 0 {
		tail = 1
	}
	avail := inner - lw - rw - tail
	fill1 := max((inner-mw)/2-lw, 1)
	return avail-fill1-mw >= 1
}
