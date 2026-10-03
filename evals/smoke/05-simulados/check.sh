#!/usr/bin/env bash
# Oráculo da sala 05 Simulados. cwd = cópia do repo. Sem LLM.
. "$(dirname "$0")/../lib.sh"
F=src/rooms/Simulados.tsx
has "$F" '<table' "C1 histórico em <table> semântica"
has "$F" 'scope="col"' "C1 cabeçalhos com scope=col"
has "$F" 'role="progressbar"' "C2 desempenho com role=progressbar"
lacks "$F" 'catch \{ return \}' "C3 erro não é engolido"
lacks "$F" 'button-primary[^<]*>Finalizar<' "C4 Finalizar não é primário"
finish
