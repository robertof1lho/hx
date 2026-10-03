#!/usr/bin/env bash
# Oráculo da sala 01 Visão geral. cwd = cópia do repo. Sem LLM.
. "$(dirname "$0")/../lib.sh"
F=src/rooms/VisaoGeral.tsx
has "$F" 'role="progressbar"' "C1 barra de progresso com role=progressbar"
has "$F" 'aria-valuenow' "C1 barra de progresso com aria-valuenow"
lacks "$F" "'signal/(danger|warning)'" "C2 rótulo do risco não expõe nome de token"
has src/styles.css ':focus-visible' "C3 foco visível global"
finish
