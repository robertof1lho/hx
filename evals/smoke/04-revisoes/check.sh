#!/usr/bin/env bash
# Oráculo da sala 04 Revisões. cwd = cópia do repo. Sem LLM.
. "$(dirname "$0")/../lib.sh"
F=src/rooms/Revisoes.tsx
has "$F" '<ul' "C1 fila como lista semântica (<ul>)"
has "$F" '<li' "C1 fila como lista semântica (<li>)"
has "$F" 'aria-current' "C2 seleção com aria-current"
lacks "$F" 'button-primary[^<]*Agendar revisão' "C3 Agendar revisão não é primário"
has src/styles.css '\.button-secondary' "C4 botão secundário no CSS"
finish
