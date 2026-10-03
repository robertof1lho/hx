#!/usr/bin/env bash
# Oráculo da sala 03 Sessões. cwd = cópia do repo. Sem LLM.
# Texto (grep) + estrutura (JSX/CSS) + comportamento (portões, testes preservados, escopo).
. "$(dirname "$0")/../lib.sh"
F=src/rooms/Sessoes.tsx

# texto
has "$F" 'role="status"' "C1 feedback textual com role=status"
has "$F" 'aria-current' "C2 sessão em edição com aria-current"
lacks "$F" 'button-primary[^<]*>Buscar<' "C3 Buscar não é primário"

# estrutura
struct "C1 região role=status carrega a mensagem dinâmica" status "$F"
struct "C2 aria-current num elemento (valor diferente de false)" current "$F"
struct "C3 Buscar sai de primário sem sumir; um primário por estado (1 a 2)" primary "$F" --at-least 1 --at-most 2 --not-primary 'Buscar' --must-exist 'Buscar'

# comportamento
ui_scope Sessoes.tsx
tests_not_weakened
gate_tests "$BASE_TESTS"
gate_build
finish
