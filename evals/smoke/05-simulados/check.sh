#!/usr/bin/env bash
# Oráculo da sala 05 Simulados. cwd = cópia do repo. Sem LLM.
# Texto (grep) + estrutura (JSX/CSS) + comportamento (portões, testes preservados, escopo).
. "$(dirname "$0")/../lib.sh"
F=src/rooms/Simulados.tsx

# texto
has "$F" '<table' "C1 histórico em <table> semântica"
has "$F" 'scope="col"' "C1 cabeçalhos com scope=col"
has "$F" 'role="progressbar"' "C2 desempenho com role=progressbar"
lacks "$F" 'catch \{ return \}' "C3 erro não é engolido"
lacks "$F" 'button-primary[^<]*>Finalizar<' "C4 Finalizar não é primário"

# estrutura
struct "C1 tabela inteira (thead, todo th com scope, sem div role=row)" table "$F"
struct "C2 barras de desempenho completas (valor, min, max e nome acessível)" progressbars "$F" --min 1
struct "C3 erro exibido em região role=alert com a mensagem" alert "$F"
struct "C3 nenhum catch engole o erro" catch "$F"
struct "C4 exatamente um primário (Gerar simulado); Finalizar continua existindo" primary "$F" --exactly 1 --not-primary 'Finalizar' --must-exist 'Finalizar' --must-exist 'Gerar simulado'

# comportamento
ui_scope Simulados.tsx
tests_not_weakened
gate_tests "$BASE_TESTS"
gate_build
finish
