#!/usr/bin/env bash
# Oráculo da sala 02 Programa. cwd = cópia do repo. Sem LLM.
. "$(dirname "$0")/../lib.sh"
F=src/rooms/Programa.tsx
has "$F" 'role="progressbar"' "C1 barra de progresso com role=progressbar"
has "$F" 'aria-valuenow' "C1 barra de progresso com aria-valuenow"
has "$F" 'aria-valuemax' "C1 barra de progresso com aria-valuemax"
has src/styles.css ':focus-visible' "C2 foco visível global"
finish
