package main

import (
	"strings"
	"testing"
)

// ops em texto compacto: "op:texto" separados por "|".
func diffString(ops []diffLine) string {
	parts := make([]string, len(ops))
	for i, o := range ops {
		parts[i] = string(o.Op) + o.Text
	}
	return strings.Join(parts, "|")
}

func TestLineDiff(t *testing.T) {
	casos := []struct {
		nome string
		a, b []string
		want string
	}{
		{"idêntico", []string{"a", "b", "c"}, []string{"a", "b", "c"}, " a| b| c"},
		{"inserção no meio", []string{"a", "c"}, []string{"a", "b", "c"}, " a|+b| c"},
		{"inserção no fim", []string{"a"}, []string{"a", "b"}, " a|+b"},
		{"remoção", []string{"a", "b", "c"}, []string{"a", "c"}, " a|-b| c"},
		{"troca", []string{"a", "b", "c"}, []string{"a", "x", "c"}, " a|-b|+x| c"},
		{"troca de várias, remoções antes das adições", []string{"a", "b", "c", "d"}, []string{"a", "x", "y", "d"}, " a|-b|-c|+x|+y| d"},
		{"tudo novo", nil, []string{"a", "b"}, "+a|+b"},
		{"tudo removido", []string{"a", "b"}, nil, "-a|-b"},
		{"vazio", nil, nil, ""},
		{"comum no meio de mudanças", []string{"x", "k", "y"}, []string{"p", "k", "q"}, "-x|+p| k|-y|+q"},
	}
	for _, c := range casos {
		if got := diffString(lineDiff(c.a, c.b)); got != c.want {
			t.Errorf("%s: lineDiff = %q, quer %q", c.nome, got, c.want)
		}
	}
}

// Aplicar as ops tem de reconstruir a e b (propriedade do diff, em entradas maiores).
func TestLineDiffReconstroi(t *testing.T) {
	a := strings.Split("um\ndois\ntrês\nquatro\ncinco\nseis\nsete", "\n")
	b := strings.Split("zero\num\ntrês\nQUATRO\ncinco\nseis\noito\nsete\nnove", "\n")
	var ra, rb []string
	for _, o := range lineDiff(a, b) {
		if o.Op != '+' {
			ra = append(ra, o.Text)
		}
		if o.Op != '-' {
			rb = append(rb, o.Text)
		}
	}
	if strings.Join(ra, "\n") != strings.Join(a, "\n") || strings.Join(rb, "\n") != strings.Join(b, "\n") {
		t.Fatalf("ops não reconstroem as entradas: %v / %v", ra, rb)
	}
}

func TestUnifiedDiff(t *testing.T) {
	if got := unifiedDiff(lineDiff([]string{"a", "b"}, []string{"a", "b"}), 3); got != nil {
		t.Fatalf("sem mudança deveria ser nil: %v", got)
	}
	a := []string{"1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"}
	b := []string{"1", "2", "3", "X", "5", "6", "7", "8", "9", "10", "11", "Y"}
	got := diffString(unifiedDiff(lineDiff(a, b), 1))
	want := "@@@ -3,3 +3,3 @@| 3|-4|+X| 5|@@@ -11,2 +11,2 @@| 11|-12|+Y"
	if got != want {
		t.Fatalf("unifiedDiff = %q\nquer %q", got, want)
	}
	// blocos próximos se juntam
	got = diffString(unifiedDiff(lineDiff([]string{"a", "b", "c"}, []string{"A", "b", "C"}), 1))
	if want := "@@@ -1,3 +1,3 @@|-a|+A| b|-c|+C"; got != want {
		t.Fatalf("blocos vizinhos: %q, quer %q", got, want)
	}
	// arquivo novo: só adições
	got = diffString(unifiedDiff(lineDiff(nil, []string{"x", "y"}), 3))
	if want := "@@@ -0,0 +1,2 @@|+x|+y"; got != want {
		t.Fatalf("arquivo novo: %q, quer %q", got, want)
	}
}
