// Caixa ³ do painel (F5b etapa C): tabela única de serviços (projects[]) e contêineres de todas as
// VMs, com cursor, filtro (`f`), ordenação (`s`), detalhe com log (Enter) e cópia do comando (`c`).
// A TUI só observa: `c` copia o comando por OSC 52 (writeClipboardCmd) e o mostra no rodapé; nada
// é executado.
package main

import (
	"fmt"
	"sort"
	"strings"

	"github.com/charmbracelet/lipgloss"

	tea "github.com/charmbracelet/bubbletea"
)

type svcKind int

const (
	svcService svcKind = iota
	svcContainer
)

func (k svcKind) label() string {
	if k == svcContainer {
		return "contêiner"
	}
	return "serviço"
}

var svcSortNames = []string{"cpu", "mem", "nome"}

// svcRef identifica o item aberto no detalhe (sobrevive às atualizações de dados).
type svcRef struct {
	vm, name string
	kind     svcKind
}

type svcItem struct {
	vm, name  string
	kind      svcKind
	estado    string
	estadoCol lipgloss.Color
	saude     string
	saudeBad  bool
	cpu, mem  *float64
	ports     string
	log       []string
	spark     []float64
	cmd       string   // comando copiado com `c`
	extra     []string // linhas a mais no detalhe (motivo, saúde do banco do ai-memory)
}

func (it svcItem) ref() svcRef { return svcRef{vm: it.vm, name: it.name, kind: it.kind} }

// localVM: rótulo da coluna VM para os serviços desta máquina (GET /api/local).
const localVM = "local"

// localItems: unidades systemd --user desta máquina; ausente = "não instalado", shim antigo ativo
// junto do hx-shim = "⚠ legado".
func (m model) localItems() []svcItem {
	l := m.painel.local
	if l == nil {
		return nil
	}
	var out []svcItem
	for _, u := range l.Units {
		it := svcItem{vm: localVM, name: strings.TrimSuffix(u.Name, ".service"), kind: svcService, log: u.Log,
			saude: "—", ports: "—", cpu: u.CPUPct, cmd: "journalctl --user -u " + u.Name + " -f"}
		switch {
		case u.Estado == "desconhecido":
			it.estado, it.estadoCol = "? desconhecido", colWarn
		case !u.Instalado || u.Service == nil:
			it.estado, it.estadoCol = "○ não instalado", colDim
		case u.Legado != nil && u.Service.Active == "active":
			it.estado, it.estadoCol = "⚠ legado", colWarn
		case u.Service.Active == "active":
			it.estado, it.estadoCol = "● ativo", colLabel
		case u.Service.Active == "failed":
			it.estado, it.estadoCol = "✗ falhou", colBad
		default:
			it.estado, it.estadoCol = "○ "+shortUnitState(u.Service.Active), colWarn
		}
		if u.Service != nil {
			it.mem = u.Service.MemoryBytes
		}
		if u.Health != nil {
			it.saude = fmt.Sprintf("HTTP %d", *u.Health)
			if *u.Health == 0 {
				it.saude = "sem resposta"
			}
			it.saudeBad = *u.Health == 0 || *u.Health >= 500
		}
		if u.Estado != "ok" {
			it.extra = append(it.extra, "motivo: "+u.Motivo)
		}
		if u.Name == "ai-memory.service" && l.Memoria != nil {
			it.extra = append(it.extra, memoriaLine(*l.Memoria))
			for _, mo := range l.Memoria.Motivos {
				it.extra = append(it.extra, "⚠ "+mo)
			}
		}
		out = append(out, it)
	}
	return out
}

// memoriaLine: "ai-memory · banco 179 MB + WAL 71 MB · 112 mil obs (post-tool-use 90%)".
func memoriaLine(s MemoriaSaude) string {
	mb := func(b float64) string { return fmt.Sprintf("%.0f MB", b/(1<<20)) }
	obs := fmt.Sprintf("%d obs", s.Observacoes)
	if s.Observacoes >= 1000 {
		obs = fmt.Sprintf("%d mil obs", (s.Observacoes+500)/1000)
	}
	if s.PostToolUsePct != nil {
		obs += fmt.Sprintf(" (post-tool-use %.0f%%)", *s.PostToolUsePct)
	}
	return "ai-memory · banco " + mb(s.DbBytes) + " + WAL " + mb(s.WalBytes) + " · " + obs
}

// svcMemoriaLine: linha fixa da caixa ³ com a saúde do banco do ai-memory (⚠ quando o ADR-0022
// pede ação: WAL > 50 MB ou post-tool-use > 50% do volume). "" = sem dado.
func (m model) svcMemoriaLine(cw int) string {
	l := m.painel.local
	if l == nil || l.Memoria == nil {
		return ""
	}
	text := memoriaLine(*l.Memoria)
	if l.Memoria.Alerta {
		return "  " + colorS(colWarn, truncate("⚠ "+text, max0(cw-2)))
	}
	return "  " + dimS(truncate(text, max0(cw-2)))
}

// svcItems junta os serviços desta máquina e, na ordem das VMs, os projetos (serviços) e os
// contêineres dos snapshots.
func (m model) svcItems() []svcItem {
	out := m.localItems()
	for _, v := range m.painel.vms {
		d, ok := m.painel.vmDetail[v.Name]
		if !ok || d.Snapshot == nil {
			continue
		}
		ser := m.painel.vmSeries[v.Name]
		for _, pr := range d.Snapshot.Projects {
			unit := pr.Service
			if unit == "" {
				unit = pr.Name
			}
			it := svcItem{vm: v.Name, name: pr.Name, kind: svcService, log: pr.Log, saude: "—",
				cmd: fmt.Sprintf("ssh %s journalctl -u %s -f", v.Name, unit)}
			switch {
			case pr.Unit != nil && pr.Unit.Active == "active":
				it.estado, it.estadoCol = "● ativo", colLabel
			case pr.Unit != nil && pr.Unit.Active == "failed":
				it.estado, it.estadoCol = "✗ falhou", colBad
			case pr.Unit != nil:
				it.estado, it.estadoCol = "○ "+shortUnitState(pr.Unit.Active), colWarn
			default:
				it.estado, it.estadoCol = "? "+orDash(pr.Estado), colWarn
				if pr.Estado == "degradado" {
					it.estado = "▲ degradado"
				}
			}
			if pr.Health != nil {
				it.saude = fmt.Sprintf("HTTP %d", *pr.Health)
				it.saudeBad = *pr.Health >= 400
			}
			if pr.Unit != nil {
				it.mem = pr.Unit.MemoryBytes
			}
			it.ports = "—"
			var ports []string
			for _, pt := range pr.Ports {
				ports = append(ports, fmt.Sprintf(":%d", pt.Port))
			}
			if len(ports) > 0 {
				it.ports = strings.Join(ports, ",")
			}
			out = append(out, it)
		}
		for _, c := range d.Snapshot.Containers {
			it := svcItem{vm: v.Name, name: c.Name, kind: svcContainer, cpu: c.CPUPct, mem: c.MemBytes, ports: "—", saude: "—",
				cmd: fmt.Sprintf("ssh %s docker logs -f %s", v.Name, c.Name)}
			if c.State == "running" {
				it.estado, it.estadoCol = "● ativo", colLabel
			} else {
				it.estado, it.estadoCol = "○ "+c.State, colWarn
			}
			if c.Health != "" && c.Health != "none" {
				it.saude = c.Health
				it.saudeBad = c.Health == "unhealthy"
			}
			it.spark = floatsOf(ser.Containers[c.Name].CPU)
			out = append(out, it)
		}
	}
	return out
}

// shortUnitState encurta `deactivating` (12) para caber em estadoW junto do símbolo.
func shortUnitState(s string) string {
	if s == "deactivating" {
		return "stopping"
	}
	return s
}

func orDash(s string) string {
	if s == "" {
		return "—"
	}
	return s
}

// svcVisible: itens depois do filtro (VM ou nome) e da ordenação ativos.
func (m model) svcVisible() []svcItem {
	p := m.painel
	var out []svcItem
	for _, it := range m.svcItems() {
		if p.svcFilter == "" || matchesFilter(it.vm, p.svcFilter) || matchesFilter(it.name, p.svcFilter) {
			out = append(out, it)
		}
	}
	num := func(v *float64) float64 {
		if x, ok := fv(v); ok {
			return x
		}
		return -1
	}
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i], out[j]
		switch p.svcSort {
		case 0:
			return num(a.cpu) > num(b.cpu)
		case 1:
			return num(a.mem) > num(b.mem)
		}
		if a.vm != b.vm {
			return a.vm < b.vm
		}
		return a.name < b.name
	})
	return out
}

func (m model) svcFind(r svcRef) (svcItem, bool) {
	for _, it := range m.svcItems() {
		if it.ref() == r {
			return it, true
		}
	}
	return svcItem{}, false
}

// fmtBytesShort: `168M`, `1.2G`.
func fmtBytesShort(b float64) string {
	switch {
	case b >= 1<<30:
		return fmt.Sprintf("%.1fG", b/(1<<30))
	case b >= 1<<20:
		return fmt.Sprintf("%.0fM", b/(1<<20))
	case b >= 1<<10:
		return fmt.Sprintf("%.0fK", b/(1<<10))
	}
	return fmt.Sprintf("%.0fB", b)
}

// --- tabela genérica (usada também pela caixa ⁴) -------------------------------------------

type tcol struct {
	id, w int
	right bool
	flex  bool
	drop  int // prioridade de descarte quando falta largura (maior sai primeiro; 0 = fica)
}

type tcell struct {
	text  string
	style func(string) string
}

const minFlexW = 10

// estadoW: largura da coluna `estado` da ³; cabe `○ não instalado` e `○ activating` sem truncar.
const estadoW = 15

// layoutCols descarta colunas (por `drop`) até a coluna flexível ter minFlexW; ela recebe o resto.
func layoutCols(cols []tcol, cw int) []tcol {
	cols = append([]tcol(nil), cols...)
	for {
		fixed, flexIdx := 0, -1
		for i, c := range cols {
			if c.flex {
				flexIdx = i
			} else {
				fixed += c.w
			}
		}
		room := cw - fixed - (len(cols) - 1)
		if flexIdx < 0 {
			return cols
		}
		if room >= minFlexW {
			cols[flexIdx].w = room
			return cols
		}
		best := -1
		for i, c := range cols {
			if c.drop > 0 && (best < 0 || c.drop > cols[best].drop) {
				best = i
			}
		}
		if best < 0 {
			if room < 1 {
				room = 1
			}
			cols[flexIdx].w = room
			return cols
		}
		cols = append(cols[:best], cols[best+1:]...)
	}
}

func renderRow(cols []tcol, cells []tcell, plain bool) string {
	parts := make([]string, 0, len(cols))
	for _, c := range cols {
		cl := cells[c.id]
		t := truncate(cl.text, c.w)
		if c.right {
			t = strings.Repeat(" ", max0(c.w-lipgloss.Width(t))) + t
		} else {
			t = padRight(t, c.w)
		}
		if !plain && cl.style != nil {
			t = cl.style(t)
		}
		parts = append(parts, t)
	}
	return strings.Join(parts, " ")
}

func max0(n int) int {
	if n < 0 {
		return 0
	}
	return n
}

// windowTable limita `lines` a `rows`: as `pinned` primeiras linhas (cabeçalho) ficam fixas e o
// resto rola para manter a linha `sel` visível.
func windowTable(lines []string, pinned, sel, rows int) []string {
	if len(lines) <= rows {
		return lines
	}
	if pinned >= rows {
		return lines[:rows]
	}
	head, body := lines[:pinned], lines[pinned:]
	room := rows - pinned
	off := 0
	if sel >= pinned {
		if s := sel - pinned; s >= room {
			off = s - room + 1
		}
	}
	if off > len(body)-room {
		off = len(body) - room
	}
	out := append([]string(nil), head...)
	return append(out, body[off:off+room]...)
}

func styleFn(c lipgloss.Color) func(string) string {
	return func(s string) string { return colorS(c, s) }
}

// --- desenho -----------------------------------------------------------------------------

// svcView devolve as linhas da caixa ³ (linha 0 = cabeçalho fixo) e o índice da linha selecionada.
func (m model) svcView(cw int) (lines []string, pinned, sel int) {
	p := m.painel
	items := m.svcVisible()
	if len(items) == 0 {
		switch {
		case !p.vmsLoaded && p.local == nil:
			return []string{dimS("carregando…")}, 0, -1
		case p.svcFilter != "":
			return []string{dimS("(nenhum item corresponde ao filtro)")}, 0, -1
		}
		return []string{dimS("(nenhum serviço ou contêiner)")}, 0, -1
	}
	vmW := 4
	for _, it := range items {
		if w := lipgloss.Width(it.vm); w > vmW {
			vmW = w
		}
	}
	vmW = clamp(vmW, 4, 14)
	cols := layoutCols([]tcol{
		{id: 0, w: vmW, drop: 5},
		{id: 1, flex: true},
		{id: 2, w: 9, drop: 3},
		{id: 3, w: estadoW},
		{id: 4, w: 9, drop: 4},
		{id: 5, w: 5, right: true},
		{id: 6, w: 6, right: true, drop: 2},
		{id: 7, w: 12, drop: 6},
		{id: 8, w: 6, drop: 7},
	}, cw-2) // 2 colunas para o marcador de seleção
	hdr := []string{"VM", "nome", "tipo", "estado", "saúde", "CPU%", "mem", "portas", "cpu"}
	hc := make([]tcell, len(hdr))
	for i, h := range hdr {
		hc[i] = tcell{text: h, style: dimS}
	}
	if ml := m.svcMemoriaLine(cw); ml != "" {
		lines = append(lines, ml)
	}
	lines = append(lines, "  "+renderRow(cols, hc, false))
	pinned = len(lines)
	idx := clampIdx(p.svcIdx, len(items))
	for i, it := range items {
		cpu, mem := "—", "—"
		if x, ok := fv(it.cpu); ok {
			cpu = fmt.Sprintf("%.0f%%", x)
		}
		if x, ok := fv(it.mem); ok {
			mem = fmtBytesShort(x)
		}
		saude := styleFn(colDim)
		if it.saudeBad {
			saude = styleFn(colBad)
		}
		cells := []tcell{
			{text: it.vm, style: dimS}, {text: it.name}, {text: it.kind.label(), style: dimS},
			{text: it.estado, style: styleFn(it.estadoCol)}, {text: it.saude, style: saude},
			{text: cpu}, {text: mem}, {text: it.ports, style: dimS},
			{text: Sparkline(it.spark, 6), style: dimS},
		}
		if it.spark == nil {
			cells[8].text = ""
		}
		if i == idx {
			mark := " "
			if p.focus == boxServicos {
				mark = "›"
			}
			lines = append(lines, styleSelected.Render(mark+" "+renderRow(cols, cells, true)))
			sel = len(lines) - 1
		} else {
			lines = append(lines, "  "+renderRow(cols, cells, false))
		}
	}
	return lines, pinned, sel
}

func (m model) servicosLines(cw int) []string {
	l, _, _ := m.svcView(cw)
	return l
}

// svcTopRight: rótulos `filter` e `sort` da borda superior.
func (m model) svcTopRight() string {
	p := m.painel
	f := "filter: "
	if p.svcFiltering {
		f += p.svcFilter + "▏"
	} else if p.svcFilter != "" {
		f += p.svcFilter
	} else {
		f += "—"
	}
	return colorS(colLabel, f) + dimS(" ─ ") + colorS(colLabel, "sort: "+svcSortNames[p.svcSort%len(svcSortNames)])
}

func (m model) svcCount() string {
	n := len(m.svcVisible())
	sel := 0
	if n > 0 {
		sel = clampIdx(m.painel.svcIdx, n) + 1
	}
	return colorS(colLabel, fmt.Sprintf("%d/%d", sel, n))
}

// renderSvcDetail: sobreposição com as últimas linhas de log do item (Esc volta).
func (m model) renderSvcDetail(w, h int) string {
	p := m.painel
	it, ok := m.svcFind(*p.svcDetail)
	top := borderLabels{left: lipgloss.NewStyle().Bold(true).Foreground(colFocus).Render("³ " + p.svcDetail.vm + "/" + p.svcDetail.name)}
	hint := "↑↓ rolar ─ c copy ─ esc voltar"
	if f := m.footerText(); f != "" {
		hint = f
	}
	bottom := borderLabels{left: dimS(hint)}
	if !ok {
		return m.centered(frameBox(w, h, top, bottom, []string{" " + colorS(colWarn, "item não está mais no snapshot da VM (esc volta)")}, true))
	}
	top.right = colorS(colLabel, it.kind.label())
	cpu, mem := "—", "—"
	if x, ok := fv(it.cpu); ok {
		cpu = fmt.Sprintf("%.0f%%", x)
	}
	if x, ok := fv(it.mem); ok {
		mem = fmtBytesShort(x)
	}
	head := []string{
		" " + dimS("estado ") + colorS(it.estadoCol, it.estado) + dimS("  saúde ") + it.saude + dimS("  CPU ") + cpu + dimS("  mem ") + mem + dimS("  portas ") + it.ports,
		" " + dimS("comando: ") + it.cmd,
	}
	for _, e := range it.extra {
		st := dimS
		if strings.HasPrefix(e, "⚠") {
			st = styleFn(colWarn)
		}
		head = append(head, " "+st(e))
	}
	head = append(head, "")
	var logs []string
	if len(it.log) == 0 {
		if it.kind == svcContainer {
			logs = []string{" " + colorS(colWarn, "contêiner sem log na coleta — copie o comando com `c` para acompanhar.")}
		} else {
			logs = []string{" " + colorS(colWarn, "serviço sem log na coleta — copie o comando com `c` para acompanhar.")}
		}
	} else {
		head = append(head, " "+dimS(fmt.Sprintf("últimas %d linhas de log", len(it.log))))
		for _, l := range it.log {
			logs = append(logs, " "+l)
		}
	}
	rows := h - 2
	room := rows - len(head)
	if room < 1 {
		room = 1
	}
	up := p.svcDetailUp
	if up > len(logs)-room {
		up = len(logs) - room
	}
	if up < 0 {
		up = 0
	}
	end := len(logs) - up
	start := end - room
	if start < 0 {
		start = 0
	}
	body := append(append([]string(nil), head...), logs[start:end]...)
	return m.centered(frameBox(w, h, top, bottom, body, true))
}

// --- teclas ------------------------------------------------------------------------------

func (m model) copyCmd(cmd string) (tea.Model, tea.Cmd) {
	m.setFooter("copiado: " + cmd)
	// sem tick próprio: o tick periódico do painel (≤10 s) também redesenha e reavalia a expiração.
	return m, writeClipboardCmd(osc52(cmd))
}

func (m model) onSvcFilterKey(key string) (tea.Model, tea.Cmd) {
	p := &m.painel
	switch key {
	case "ctrl+c":
		return m, tea.Quit
	case "esc", "enter":
		p.svcFiltering = false
	case "backspace":
		if r := []rune(p.svcFilter); len(r) > 0 {
			p.svcFilter = string(r[:len(r)-1])
		}
		p.svcIdx = 0
	default:
		if len([]rune(key)) == 1 {
			p.svcFilter += key
			p.svcIdx = 0
		}
	}
	return m, nil
}

func (m model) onSvcDetailKey(key string) (tea.Model, tea.Cmd) {
	p := &m.painel
	switch key {
	case "q", "ctrl+c":
		return m, tea.Quit
	case "esc", "enter", "backspace":
		p.svcDetail = nil
		p.svcDetailUp = 0
	case "up", "k":
		p.svcDetailUp++
	case "down", "j":
		if p.svcDetailUp > 0 {
			p.svcDetailUp--
		}
	case "c":
		if it, ok := m.svcFind(*p.svcDetail); ok {
			return m.copyCmd(it.cmd)
		}
	}
	return m, nil
}
