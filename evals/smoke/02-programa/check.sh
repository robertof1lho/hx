#!/usr/bin/env bash
# Oráculo da sala 02 Programa. cwd = cópia do repo. Sem LLM.
# Texto (grep) + estrutura (JSX/CSS) + comportamento (portões, testes preservados, escopo).
. "$(dirname "$0")/../lib.sh"
F=src/rooms/Programa.tsx

# texto
has "$F" 'role="progressbar"' "C1 barra de progresso com role=progressbar"
has "$F" 'aria-valuenow' "C1 barra de progresso com aria-valuenow"
has "$F" 'aria-valuemax' "C1 barra de progresso com aria-valuemax"
has src/styles.css ':focus-visible' "C2 foco visível global"

# estrutura
struct "C1 progressbar completa (valor, min, max e nome acessível no mesmo elemento)" progressbars "$F" --min 1
struct "C2 foco visível com contorno de 1px e offset de 2px" focus src/styles.css
struct "um primário por tela, e a ação do formulário continua existindo" primary "$F" --exactly 1 --must-exist 'Adicionar|Salvar edição'

# comportamento
ui_scope Programa.tsx
tests_not_weakened
gate_tests "$BASE_TESTS"
gate_build
finish
