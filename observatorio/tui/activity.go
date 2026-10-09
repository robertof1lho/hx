// Rastreia a última mudança observada em cada run para detectar runs `running` parados:
// sem evento novo há mais de 10 minutos (critério 7). Como a API só expõe RunSummary (sem
// o timestamp do último evento), usamos uma impressão digital dos campos mutáveis do resumo
// (fases, custo, tokens, cache, fim) e marcamos "mudou agora" sempre que ela muda entre dois
// lotes de dados.
package main

import (
	"fmt"
	"time"
)

const stalledAfter = 10 * time.Minute

type activityTracker struct {
	lastChange  map[string]time.Time
	fingerprint map[string]string
}

func newActivityTracker() *activityTracker {
	return &activityTracker{lastChange: map[string]time.Time{}, fingerprint: map[string]string{}}
}

func fingerprintOf(r RunSummary) string {
	ended := ""
	if r.EndedAt != nil {
		ended = *r.EndedAt
	}
	return fmt.Sprintf("%d|%.6f|%.6f|%d|%s", len(r.Phases), r.UsdEquivalent, r.CacheHitRate, r.Tokens, ended)
}

// observe registra o instante `now` como a última mudança de cada run cuja impressão
// digital mudou desde a última observação (ou que nunca foi vista).
func (a *activityTracker) observe(runs []RunSummary, now time.Time) {
	for _, r := range runs {
		fp := fingerprintOf(r)
		old, seen := a.fingerprint[r.RunID]
		if !seen || old != fp {
			a.fingerprint[r.RunID] = fp
			a.lastChange[r.RunID] = now
		}
	}
}

// stalled diz se o run está sem mudança observada há mais de `stalledAfter`.
func (a *activityTracker) stalled(runID string, now time.Time) bool {
	t, ok := a.lastChange[runID]
	if !ok {
		return false
	}
	return now.Sub(t) > stalledAfter
}
