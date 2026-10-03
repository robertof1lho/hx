#!/usr/bin/env bash
# Oráculo da sala 04 Revisões. cwd = cópia do repo. Sem LLM.
# Texto (grep) + estrutura (JSX/CSS) + comportamento (portões, testes preservados, escopo).
. "$(dirname "$0")/../lib.sh"
F=src/rooms/Revisoes.tsx

# texto
has "$F" '<ul' "C1 fila como lista semântica (<ul>)"
has "$F" '<li' "C1 fila como lista semântica (<li>)"
has "$F" 'aria-current' "C2 seleção com aria-current"
lacks "$F" 'button-primary[^<]*Agendar revisão' "C3 Agendar revisão não é primário"
has src/styles.css '\.button-secondary' "C4 botão secundário no CSS"

# estrutura
struct "C1/C2 lista ul/li inteira, sem role=list em div, com aria-current real" list "$F"
struct "C3 exatamente um primário (Registrar resultado); Agendar revisão continua existindo" primary "$F" --exactly 1 --not-primary 'Agendar revisão' --must-exist 'Agendar revisão' --must-exist 'Registrar resultado'
struct "C4 .button-secondary só com filete (borda, sem fundo preenchido)" secondary src/styles.css

# comportamento
ui_scope Revisoes.tsx
tests_not_weakened
gate_tests "$BASE_TESTS"
gate_build
finish
