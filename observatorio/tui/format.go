// Funções puras de formatação da TUI: datas locais, US$, tokens, duração, cache % e
// truncamento por largura visível (lipgloss.Width, seguro para multibyte/wide runes).
package main

import (
	"fmt"
	"strings"
	"time"

	"github.com/charmbracelet/lipgloss"
)

func formatUSD(v float64) string {
	return fmt.Sprintf("US$%.2f", v)
}

func formatTokens(n int) string {
	switch {
	case n >= 1_000_000:
		return fmt.Sprintf("%.1fM", float64(n)/1_000_000)
	case n >= 1000:
		return fmt.Sprintf("%.1fk", float64(n)/1000)
	default:
		return fmt.Sprintf("%d", n)
	}
}

func formatCachePct(v float64) string {
	return fmt.Sprintf("%.0f%%", v*100)
}

func formatDuration(seconds float64) string {
	d := time.Duration(seconds * float64(time.Second))
	h := int(d.Hours())
	m := int(d.Minutes()) % 60
	s := int(d.Seconds()) % 60
	if h > 0 {
		return fmt.Sprintf("%dh%dm", h, m)
	}
	if m > 0 {
		return fmt.Sprintf("%dm%ds", m, s)
	}
	return fmt.Sprintf("%ds", s)
}

// formatLocal converte um ISO 8601 (UTC, como vem da API) para data e hora locais
// "02/01 15:04"; devolve "—" para nil ou texto inválido.
func formatLocal(iso *string) string {
	if iso == nil {
		return "—"
	}
	t, err := time.Parse(time.RFC3339, *iso)
	if err != nil {
		return "—"
	}
	return t.Local().Format("02/01 15:04")
}

// truncate corta `s` em até `max` colunas visíveis, com "…" no fim quando corta.
func truncate(s string, max int) string {
	if max <= 0 {
		return ""
	}
	if lipgloss.Width(s) <= max {
		return s
	}
	runes := []rune(s)
	for i := len(runes); i > 0; i-- {
		cut := string(runes[:i]) + "…"
		if lipgloss.Width(cut) <= max {
			return cut
		}
	}
	return "…"
}

// padRight preenche `s` com espaços até `width` colunas visíveis (sem cortar se já maior).
func padRight(s string, width int) string {
	w := lipgloss.Width(s)
	if w >= width {
		return s
	}
	return s + strings.Repeat(" ", width-w)
}

// outcomeSymbol devolve o símbolo do desfecho (sempre acompanhado de texto em algum lugar
// da interface, nunca só cor): ✓ concluído, ✗ falhou, ● em andamento, ○ vazio, ◌ parado,
// ⊘ sem autoridade (`halted_needs_authority`: a correção depende de um caminho bloqueado).
func outcomeSymbol(outcome string, stalled bool) string {
	switch outcome {
	case "completed":
		return "✓"
	case "halted_needs_authority":
		return "⊘"
	case "empty":
		return "○"
	case "running":
		if stalled {
			return "◌"
		}
		return "●"
	default:
		return "✗"
	}
}

func outcomeLabel(outcome string, stalled bool) string {
	switch outcome {
	case "completed":
		return "concluído"
	case "halted_needs_authority":
		return "sem autoridade"
	case "empty":
		return "vazio"
	case "running":
		if stalled {
			return "parado"
		}
		return "andamento"
	default:
		return "falhou"
	}
}

// runSymbol / runLabel: como outcomeSymbol/outcomeLabel, com o run pausado pelo hx (‖ pausado)
// na frente de tudo — pausado não é parado nem abandonado.
func runSymbol(r RunSummary, stalled bool) string {
	if r.Paused {
		return "‖"
	}
	return outcomeSymbol(r.Outcome, stalled)
}

func runLabel(r RunSummary, stalled bool) string {
	if r.Paused {
		return "pausado"
	}
	return outcomeLabel(r.Outcome, stalled)
}

// eventSymbol devolve um símbolo pt-BR para um evento da linha do tempo (critério 3 e 8).
func eventSymbol(e TimelineEvent) string {
	switch e.Kind {
	case "run_start":
		return "▶"
	case "run_end":
		return "■"
	case "phase_done":
		if strings.Contains(e.Detail, "ok=true") {
			return "✓"
		}
		return "✗"
	case "validation":
		if strings.Contains(e.Detail, "passed=true") {
			return "✓"
		}
		return "✗"
	case "review":
		if strings.Contains(e.Detail, "approved=true") {
			return "✓"
		}
		return "✗"
	case "review_ledger", "review_panel":
		return reviewVerdictSymbol(e)
	case "tool_call":
		return "→"
	case "llm_call":
		return "·"
	default:
		return "•"
	}
}

// phaseOutcomes extrai, em ordem, cada evento `phase_done` da linha do tempo como
// "<fase><✓|✗>" (ex.: "IMPLEMENT✓"), usando o `detail` montado por src/sources/timeline.ts
// ("<fase> ok=<bool>").
func phaseOutcomes(timeline []TimelineEvent) []string {
	out := make([]string, 0, len(timeline))
	for _, e := range timeline {
		if e.Kind != "phase_done" {
			continue
		}
		fields := strings.Fields(e.Detail)
		if len(fields) == 0 {
			continue
		}
		phase := fields[0]
		ok := strings.Contains(e.Detail, "ok=true")
		sym := "✗"
		if ok {
			sym = "✓"
		}
		out = append(out, phase+sym)
	}
	return out
}

// lastEvents devolve os últimos `n` eventos da linha do tempo, na ordem em que ocorreram.
func lastEvents(timeline []TimelineEvent, n int) []TimelineEvent {
	if len(timeline) <= n {
		return timeline
	}
	return timeline[len(timeline)-n:]
}

// lipglossWidth: largura visível (sem códigos ANSI), usada em testes de layout.
func lipglossWidth(s string) int { return lipgloss.Width(s) }

// runName: rótulo principal de um run — o nome curto que o hx grava (ou o derivado da tarefa,
// para run antigo); com API antiga, sem nome, a tarefa. O prefixo "Tarefa " das tarefas no formato
// TAREFA.md não informa nada numa lista.
func runName(r RunSummary) string {
	name := r.Name
	if strings.TrimSpace(name) == "" {
		name = r.Task
	}
	return strings.TrimPrefix(name, "Tarefa ")
}
