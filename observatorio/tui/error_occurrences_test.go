package main

import (
	"fmt"
	"strings"
	"testing"
)

func failEvents(n int) []TimelineEvent {
	out := make([]TimelineEvent, 0, n)
	for i := 1; i <= n; i++ {
		out = append(out, TimelineEvent{
			Seq:    i,
			Ts:     fmt.Sprintf("2026-10-08T10:%02d:00Z", i%60),
			Kind:   "phase_done",
			Detail: fmt.Sprintf("build ok=false mensagem-%d", i),
		})
	}
	return out
}

func TestGroupErrorsKeepsOccurrences(t *testing.T) {
	groups := groupErrors(failEvents(3))
	if len(groups) != 1 || groups[0].Count != 3 || len(groups[0].Occurrences) != 3 || groups[0].Extra != 0 {
		t.Fatalf("grupo: %+v", groups)
	}
	o := groups[0].Occurrences[2]
	if o.Seq != 3 || !strings.Contains(o.Message, "mensagem-3") || o.Ts == "" {
		t.Fatalf("ocorrência: %+v", o)
	}
}

func TestGroupErrorsCapsAt50WithExtra(t *testing.T) {
	g := groupErrors(failEvents(57))[0]
	if g.Count != 57 || len(g.Occurrences) != maxGroupOccurrences || g.Extra != 7 {
		t.Fatalf("count=%d occ=%d extra=%d", g.Count, len(g.Occurrences), g.Extra)
	}
	txt := groupCopyText("r1", g)
	if !strings.Contains(txt, "mensagem-50") || strings.Contains(txt, "mensagem-51") || !strings.Contains(txt, "+7 ocorrências omitidas") {
		t.Fatalf("texto copiado:\n%s", txt)
	}
}

func TestGroupCopyTextHasAllOccurrences(t *testing.T) {
	txt := groupCopyText("r1", groupErrors(failEvents(3))[0])
	for _, want := range []string{"mensagem-1", "mensagem-2", "mensagem-3", "seq 2", "ocorrências: 3"} {
		if !strings.Contains(txt, want) {
			t.Fatalf("faltou %q:\n%s", want, txt)
		}
	}
}

func TestEnterExpandsEscCollapsesYCopiesOccurrence(t *testing.T) {
	m := openDetail(t, 200, 40, runFailedBlocked)
	m, f := withFakeClip(m)
	g := groupErrors(m.detail.Timeline)[0]
	if g.Count < 2 {
		t.Fatalf("a fixture deveria ter um grupo com ≥2 ocorrências")
	}
	m = pressAll(m, "tab")
	m, _ = pressKey(m, "enter")
	if !m.detailErrExpanded || !strings.Contains(m.View(), fmt.Sprintf("#%d", g.Occurrences[0].Seq)) {
		t.Fatalf("Enter deveria abrir a lista de ocorrências:\n%s", m.View())
	}
	m = pressAll(m, "j")
	m, cmd := pressKey(m, "y")
	m = copyAndApply(t, m, cmd)
	got := f.stdin[0]
	second := g.Occurrences[1]
	if !strings.Contains(got, second.Message) || !strings.Contains(got, fmt.Sprintf("seq: %d", second.Seq)) {
		t.Fatalf("y deveria copiar só a ocorrência 2:\n%s", got)
	}
	if strings.Contains(got, g.Occurrences[0].Message) && g.Occurrences[0].Message != second.Message {
		t.Fatalf("copiou outra ocorrência junto:\n%s", got)
	}
	m, _ = pressKey(m, "esc")
	if m.detailErrExpanded || m.screen != screenDetail {
		t.Fatalf("Esc deveria só fechar o grupo (expanded=%v)", m.detailErrExpanded)
	}
	m, cmd = pressKey(m, "y")
	m = copyAndApply(t, m, cmd)
	if !strings.Contains(f.stdin[1], "ocorrências: ") {
		t.Fatalf("y no grupo fechado copia o grupo com ocorrências:\n%s", f.stdin[1])
	}
}

func TestHelpAndFooterMentionExpand(t *testing.T) {
	m := openDetail(t, 200, 40, runFailedBlocked)
	if !strings.Contains(m.View(), "Enter grupo") {
		t.Fatalf("rodapé sem Enter grupo")
	}
	m = pressAll(m, "?")
	if !strings.Contains(m.View(), "abre o grupo na lista de ocorrências") {
		t.Fatalf("ajuda sem a expansão")
	}
}
