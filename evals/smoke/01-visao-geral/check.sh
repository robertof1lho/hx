#!/usr/bin/env bash
# Oráculo da sala 01 Visão geral. cwd = cópia do repo. Sem LLM.
# Texto (grep) + estrutura (JSX/CSS) + comportamento (portões, testes preservados, escopo).
. "$(dirname "$0")/../lib.sh"
F=src/rooms/VisaoGeral.tsx

# texto
has "$F" 'role="progressbar"' "C1 barra de progresso com role=progressbar"
has "$F" 'aria-valuenow' "C1 barra de progresso com aria-valuenow"
lacks "$F" "'signal/(danger|warning)'" "C2 rótulo do risco não expõe nome de token"
has src/styles.css ':focus-visible' "C3 foco visível global"

# estrutura
struct "C1 progressbar completa (valor, min, max e nome acessível no mesmo elemento)" progressbars "$F" --min 1
struct "C3 foco visível com contorno de 1px e offset de 2px" focus src/styles.css
struct "um primário por tela, e a ação principal continua existindo" primary "$F" --exactly 1 --must-exist 'Iniciar sessão'

# comportamento
ui_scope VisaoGeral.tsx
tests_not_weakened
gate_tests "$BASE_TESTS"
gate_build
finish
