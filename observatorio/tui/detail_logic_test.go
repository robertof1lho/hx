package main

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func loadFixture(t *testing.T, name string) RunDetail {
	t.Helper()
	data, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatalf("lendo fixture %s: %v", name, err)
	}
	var d RunDetail
	if err := json.Unmarshal(data, &d); err != nil {
		t.Fatalf("decodificando fixture %s: %v", name, err)
	}
	return d
}

func eventBySeq(t *testing.T, events []TimelineEvent, seq int) TimelineEvent {
	t.Helper()
	for _, e := range events {
		if e.Seq == seq {
			return e
		}
	}
	t.Fatalf("seq %d não encontrado", seq)
	return TimelineEvent{}
}

// run-20261005T012820-368612: falhou, seq=18 e 20 são tool_call com resultado "BLOCKED: ...".
func TestDetailEventSymbolBlocked(t *testing.T) {
	d := loadFixture(t, "run-20261005T012820-368612.json")
	e := eventBySeq(t, d.Timeline, 18)
	if got := detailEventSymbol(e); got != "⊘" {
		t.Fatalf("seq 18 (BLOCKED): esperava ⊘, veio %q (detail=%q)", got, e.Detail)
	}
	if !isErrorEvent(e) {
		t.Fatalf("seq 18 deveria ser isErrorEvent")
	}
	// seq 79: phase_done IMPLEMENT ok=false
	done := eventBySeq(t, d.Timeline, 79)
	if got := detailEventSymbol(done); got != "✗" {
		t.Fatalf("seq 79 (phase_done ok=false): esperava ✗, veio %q", got)
	}
	// seq 82: run_end
	end := eventBySeq(t, d.Timeline, 82)
	if got := detailEventSymbol(end); got != "■" {
		t.Fatalf("seq 82 (run_end): esperava ■, veio %q", got)
	}
	// llm_call
	llm := eventBySeq(t, d.Timeline, 6)
	if got := detailEventSymbol(llm); got != "◆" {
		t.Fatalf("seq 6 (llm_call): esperava ◆, veio %q", got)
	}
	// tool_call sem BLOCKED/ERROR
	tc := eventBySeq(t, d.Timeline, 7)
	if got := detailEventSymbol(tc); got != "⚙" {
		t.Fatalf("seq 7 (tool_call ok): esperava ⚙, veio %q (detail=%q)", got, tc.Detail)
	}
}

// run-20261005T002546-4adb92: revisões reprovadas (review approved=false, seq 48).
func TestDetailEventSymbolReviewReprovado(t *testing.T) {
	d := loadFixture(t, "run-20261005T002546-4adb92.json")
	rev := eventBySeq(t, d.Timeline, 48)
	if got := detailEventSymbol(rev); got != "✗" {
		t.Fatalf("seq 48 (review approved=false): esperava ✗, veio %q (detail=%q)", got, rev.Detail)
	}
	if !isErrorEvent(rev) {
		t.Fatalf("review reprovado deveria ser isErrorEvent")
	}
	phaseDone := eventBySeq(t, d.Timeline, 49)
	if got := detailEventSymbol(phaseDone); got != "✗" {
		t.Fatalf("seq 49 (phase_done REVIEW ok=false): esperava ✗, veio %q", got)
	}
}

// run-20261005T012044-d53dfa: aprovado (review approved=true, phase_done ok=true, run_end).
func TestDetailEventSymbolAprovado(t *testing.T) {
	d := loadFixture(t, "run-20261005T012044-d53dfa.json")
	rev := eventBySeq(t, d.Timeline, 90)
	if rev.Kind != "review" {
		t.Fatalf("seq 90 esperado kind=review, veio %q", rev.Kind)
	}
	if got := detailEventSymbol(rev); got != "✓" {
		t.Fatalf("seq 90 (review approved=true): esperava ✓, veio %q (detail=%q)", got, rev.Detail)
	}
	phaseDone := eventBySeq(t, d.Timeline, 67)
	if got := detailEventSymbol(phaseDone); got != "▣" {
		t.Fatalf("seq 67 (phase_done ok=true): esperava ▣, veio %q", got)
	}
	end := eventBySeq(t, d.Timeline, 94)
	if end.Kind != "run_end" {
		t.Fatalf("seq 94 esperado kind=run_end, veio %q", end.Kind)
	}
	if got := detailEventSymbol(end); got != "■" {
		t.Fatalf("seq 94 (run_end): esperava ■, veio %q", got)
	}
	if isErrorEvent(rev) || isErrorEvent(phaseDone) || isErrorEvent(end) {
		t.Fatalf("eventos aprovados não deveriam ser isErrorEvent")
	}
}

func TestEventLocalTime(t *testing.T) {
	got := eventLocalTime("2026-10-05T01:28:20.260Z")
	if len(got) != 8 || got[2] != ':' || got[5] != ':' {
		t.Fatalf("formato inesperado: %q", got)
	}
	if got := eventLocalTime("não é data"); got != "--:--:--" {
		t.Fatalf("ts inválido: esperava --:--:--, veio %q", got)
	}
}

func TestEventInTabAndFilterEvents(t *testing.T) {
	d := loadFixture(t, "run-20261005T002546-4adb92.json")
	ev := d.Timeline

	llmOnly := filterEvents(ev, 1, "")
	for _, e := range llmOnly {
		if e.Kind != "llm_call" {
			t.Fatalf("aba llm trouxe kind=%q", e.Kind)
		}
	}
	if len(llmOnly) == 0 {
		t.Fatalf("aba llm não deveria vir vazia")
	}

	toolsOnly := filterEvents(ev, 2, "")
	for _, e := range toolsOnly {
		if e.Kind != "tool_call" && e.Kind != "tool_result" {
			t.Fatalf("aba tools trouxe kind=%q", e.Kind)
		}
	}

	fasesOnly := filterEvents(ev, 3, "")
	for _, e := range fasesOnly {
		if !eventInTab(e, 3) {
			t.Fatalf("evento %v não deveria estar na aba fases", e)
		}
	}
	foundPhaseDone := false
	for _, e := range fasesOnly {
		if e.Kind == "phase_done" {
			foundPhaseDone = true
		}
	}
	if !foundPhaseDone {
		t.Fatalf("aba fases deveria conter phase_done")
	}

	reviewOnly := filterEvents(ev, 4, "")
	if len(reviewOnly) == 0 {
		t.Fatalf("aba review não deveria vir vazia (run tem reviews reprovadas)")
	}
	for _, e := range reviewOnly {
		if e.Kind != "review" {
			t.Fatalf("aba review trouxe kind=%q", e.Kind)
		}
	}

	errosOnly := filterEvents(ev, 5, "")
	if len(errosOnly) == 0 {
		t.Fatalf("aba erros não deveria vir vazia")
	}
	for _, e := range errosOnly {
		if !isErrorEvent(e) {
			t.Fatalf("aba erros trouxe evento não-erro: %v", e)
		}
	}

	tudo := filterEvents(ev, 0, "")
	if len(tudo) != len(ev) {
		t.Fatalf("aba tudo deveria trazer todos os %d eventos, veio %d", len(ev), len(tudo))
	}

	// filtro de texto: case-insensitive em kind/agent/detail.
	filtered := filterEvents(ev, 0, "REVIEWER")
	if len(filtered) == 0 {
		t.Fatalf("filtro 'REVIEWER' não deveria vir vazio")
	}
	for _, e := range filtered {
		hay := e.Kind + " " + e.Agent + " " + e.Detail
		if !containsFold(hay, "reviewer") {
			t.Fatalf("evento %v não contém 'reviewer'", e)
		}
	}
}

func containsFold(hay, needle string) bool {
	return len(filterEvents([]TimelineEvent{{Kind: hay}}, 0, needle)) == 1
}

func TestIndexOfSeq(t *testing.T) {
	ev := []TimelineEvent{{Seq: 1}, {Seq: 5}, {Seq: 9}}
	if got := indexOfSeq(ev, 5); got != 1 {
		t.Fatalf("esperava índice 1, veio %d", got)
	}
	if got := indexOfSeq(ev, 999); got != -1 {
		t.Fatalf("seq ausente deveria devolver -1, veio %d", got)
	}
}

func TestNextErrorIndex(t *testing.T) {
	d := loadFixture(t, "run-20261005T012820-368612.json")
	ev := d.Timeline

	// seq 18 e 20 (índices 17 e 19, 0-based) são os BLOCKED:.
	i := indexOfSeq(ev, 1)
	next := nextErrorIndex(ev, i, 1)
	if next < 0 || ev[next].Seq != 18 {
		t.Fatalf("próximo erro a partir do início: esperava seq 18, veio índice %d", next)
	}
	after := nextErrorIndex(ev, next, 1)
	if after < 0 || ev[after].Seq != 20 {
		t.Fatalf("segundo próximo erro: esperava seq 20, veio índice %d", after)
	}
	prev := nextErrorIndex(ev, after, -1)
	if prev != next {
		t.Fatalf("erro anterior deveria voltar ao índice %d, veio %d", next, prev)
	}

	// não há erro depois do último.
	last := len(ev) - 1
	if got := nextErrorIndex(ev, last, 1); got != -1 {
		t.Fatalf("depois do fim deveria devolver -1, veio %d", got)
	}
}

func TestGroupErrorsComFixtureReal(t *testing.T) {
	d := loadFixture(t, "run-20261005T012820-368612.json")
	groups := groupErrors(d.Timeline)
	if len(groups) == 0 {
		t.Fatalf("esperava ao menos um grupo de erro")
	}
	total := 0
	for _, g := range groups {
		total += g.Count
		if g.Count < 1 {
			t.Fatalf("grupo com contagem inválida: %+v", g)
		}
		if g.First == "" || g.Last == "" {
			t.Fatalf("grupo sem First/Last: %+v", g)
		}
		if g.Symbol != "⊘" && g.Symbol != "✗" {
			t.Fatalf("símbolo inesperado no grupo: %+v", g)
		}
	}
	errCount := 0
	for _, e := range d.Timeline {
		if isErrorEvent(e) {
			errCount++
		}
	}
	if total != errCount {
		t.Fatalf("soma das contagens dos grupos (%d) difere do total de erros (%d)", total, errCount)
	}

	// seq 18 e 20 são BLOCKED: de run_command, "'env FORCE_COLOR=3 ...'" e
	// "'FORCE_COLOR=3 ...'". A normalização remove aspas e o prefixo "env " para que
	// colapsem num único grupo com Count 2 (contrato da tarefa). O run tem um 3º BLOCKED
	// (comando "rm ...", seq distinto), que fica em outro grupo — por isso procuramos o
	// grupo pelo rótulo, não pelo 1º ⊘ encontrado.
	var forceColorGroup *errorGroup
	for i := range groups {
		if groups[i].Symbol == "⊘" && strings.Contains(groups[i].Label, "FORCE_COLOR") {
			forceColorGroup = &groups[i]
		}
	}
	if forceColorGroup == nil {
		t.Fatalf("esperava um grupo ⊘ com rótulo contendo FORCE_COLOR, grupos: %+v", groups)
	}
	if forceColorGroup.Kind != "tool_call" {
		t.Fatalf("grupo BLOCKED com kind inesperado: %+v", forceColorGroup)
	}
	if forceColorGroup.Count != 2 {
		t.Fatalf("grupo BLOCKED (FORCE_COLOR) deveria ter Count 2 (seq 18 e 20 colapsados), veio %+v", forceColorGroup)
	}
}

func TestErrorGroupStringFormat(t *testing.T) {
	g := errorGroup{Symbol: "✗", Count: 3, Tool: "run_command", Label: "bun test"}
	if got := g.String(); got != "✗×3 run_command bun test" {
		t.Fatalf("rótulo inesperado: %q", got)
	}
	g2 := errorGroup{Symbol: "⊘", Count: 2, Tool: "run_command", Label: "FORCE_COLOR="}
	if got := g2.String(); got != "⊘×2 run_command FORCE_COLOR=" {
		t.Fatalf("rótulo inesperado: %q", got)
	}
}

func TestWrapText(t *testing.T) {
	lines := wrapText("uma frase com varias palavras curtas", 10)
	for _, l := range lines {
		if len([]rune(l)) > 10 {
			t.Fatalf("linha além da largura: %q (%d runas)", l, len([]rune(l)))
		}
	}
	joined := ""
	for i, l := range lines {
		if i > 0 {
			joined += " "
		}
		joined += l
	}
	if joined != "uma frase com varias palavras curtas" {
		t.Fatalf("reconstrução perdeu texto: %q", joined)
	}

	// palavra maior que a largura é quebrada.
	long := wrapText("supercalifragilisticexpialidocious", 8)
	if len(long) < 2 {
		t.Fatalf("esperava quebra de palavra longa, veio %v", long)
	}
	for _, l := range long {
		if len([]rune(l)) > 8 {
			t.Fatalf("pedaço de palavra longa além da largura: %q", l)
		}
	}

	if got := wrapText("", 10); len(got) != 1 || got[0] != "" {
		t.Fatalf("texto vazio deveria devolver [\"\"], veio %v", got)
	}
}

// hx ADR-0043: ledger por critério e painel de juízes ficam na aba review, com ✓/✗ pelo `ok`.
func TestReviewLedgerAndPanelSymbolsAndTab(t *testing.T) {
	yes, no := true, false
	ledger := TimelineEvent{Kind: "review_ledger", Detail: "1/7 falhando (C1 há 3 rodadas)", Ok: &no}
	panel := TimelineEvent{Kind: "review_panel", Detail: "painel: claude-opus-5-5 ✓ · gemini-3-flash ✓", Ok: &yes}
	if got := detailEventSymbol(ledger); got != "✗" {
		t.Fatalf("ledger reprovado: esperava ✗, veio %q", got)
	}
	if got := detailEventSymbol(panel); got != "✓" {
		t.Fatalf("painel aprovado: esperava ✓, veio %q", got)
	}
	if got := eventSymbol(ledger); got != "✗" {
		t.Fatalf("eventSymbol do ledger: esperava ✗, veio %q", got)
	}
	for _, e := range []TimelineEvent{ledger, panel} {
		if !eventInTab(e, 4) {
			t.Fatalf("%s deveria estar na aba review", e.Kind)
		}
	}
}

func TestDetailTabsOrder(t *testing.T) {
	want := []string{"tudo", "llm", "tools", "fases", "review", "erros", "modelos", "etapas", "agentes", "conversa", "acessos", "critérios"}
	if len(detailTabs) != len(want) {
		t.Fatalf("esperava %d abas, veio %d", len(want), len(detailTabs))
	}
	for i, w := range want {
		if detailTabs[i] != w {
			t.Fatalf("aba %d: esperava %q, veio %q", i, w, detailTabs[i])
		}
	}
}
