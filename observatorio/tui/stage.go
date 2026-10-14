// Etapa atual de um run vivo (`summary.stage` da API, src/sources/stage.ts): o mesmo
// `▶ <etapa> (<agente>)` da statusline do Claude Code do operador, na lista de runs e no detalhe.
package main

// RunStage é o campo `stage` de RunSummary; a API manda null fora de run em andamento.
type RunStage struct {
	Stage string `json:"stage"`
	// Agent: nil quando a statusline não o mostra (vazio ou "main").
	Agent *string `json:"agent"`
}

// stageListWidth: largura máxima da coluna da etapa na lista; a coluna tem largura fixa enquanto o
// run está vivo, para a tarefa não pular quando a etapa muda.
const stageListWidth = 40

// stageMinTask: colunas que a coluna da etapa sempre deixa para a tarefa (quando há espaço).
const stageMinTask = 20

// stageText: "▶ etapa (agente)" ou "▶ etapa"; "" sem etapa.
func stageText(s *RunStage) string {
	if s == nil {
		return ""
	}
	if s.Agent == nil || *s.Agent == "" {
		return "▶ " + s.Stage
	}
	return "▶ " + s.Stage + " (" + *s.Agent + ")"
}

// stageColumn: a etapa em largura fixa (truncada com …, completada com espaços, mais um espaço de
// separação) para a linha da lista; "" quando o run não tem etapa. `room` é o espaço que a tarefa
// teria sem a coluna: a coluna deixa `stageMinTask` dele para a tarefa ou, em tela estreita, metade.
func stageColumn(s *RunStage, room int) string {
	text := stageText(s)
	if text == "" {
		return ""
	}
	w := stageListWidth
	if room-stageMinTask < w {
		w = room - stageMinTask
	}
	if w < 12 {
		w = room / 2
	}
	if w < 4 {
		return ""
	}
	return padRight(truncate(text, w-1), w-1) + " "
}

// stageStrip: a linha "▶ etapa (agente)" logo abaixo do cabeçalho do detalhe, no estilo das outras
// faixas; vazia fora de run em andamento ou com o detalhe ainda não carregado.
func (m model) stageStrip() []string {
	r, ok := m.currentRun()
	if !ok || m.detail == nil || m.detailFor != r.RunID || m.detailErr != nil {
		return nil
	}
	if m.detail.Summary.Outcome != "running" || m.detail.Summary.Paused {
		return nil
	}
	text := stageText(m.detail.Summary.Stage)
	if text == "" {
		return nil
	}
	return []string{styleStrip.Render(truncate(text, m.width))}
}
