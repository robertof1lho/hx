#!/usr/bin/env bash
# Oráculo do caso 06 Plano diário. cwd = cópia do repo. Sem LLM.
# Código novo com teste: testes OCULTOS (oracle.hidden.ts) exigem o comportamento; o agente
# também precisa escrever os seus; portões, testes existentes e escopo como nas salas de UI.
. "$(dirname "$0")/../lib.sh"
F=src/plan.ts

# texto
has "$F" 'export (async )?(function|const) planStudyDays' "C1 planStudyDays exportada de src/plan.ts"
lacks "$F" "from ['\"](node:|bun)|fetch\\(|Date\\.now|new Date\\(|Math\\.random|process\\.|console\\." "C2 função pura: sem E/S, relógio, aleatoriedade ou log"

# testes do próprio agente
T="$(grep -lE "from ['\"]\\./plan(\\.ts)?['\"]" src/*.test.ts 2>/dev/null | head -n 1)"
if [ -n "$T" ]; then
  count_ge "$T" '^[[:space:]]*(test|it)\(' 4 "C3 testes seus importando ./plan ($T)"
else
  _fail "C3 nenhum src/*.test.ts importa ./plan"
fi

# comportamento
hidden_tests "C1/C2 testes ocultos: ordem, first-fit, sobra, capítulo grande, RangeError, pureza"
unchanged "escopo: UI e server/ intactos" server src/rooms
tests_not_weakened
gate_tests "$BASE_TESTS"
gate_build
finish
