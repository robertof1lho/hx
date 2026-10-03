#!/usr/bin/env bash
# Oráculo da sala 03 Sessões. cwd = cópia do repo. Sem LLM.
. "$(dirname "$0")/../lib.sh"
F=src/rooms/Sessoes.tsx
has "$F" 'role="status"' "C1 feedback textual com role=status"
has "$F" 'aria-current' "C2 sessão em edição com aria-current"
lacks "$F" 'button-primary[^<]*>Buscar<' "C3 Buscar não é primário"
finish
