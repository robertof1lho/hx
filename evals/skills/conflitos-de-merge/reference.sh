#!/usr/bin/env bash
# Referência dos cenários de conflitos-de-merge: `reference/` já foi copiada por cima da sala;
# conclui o merge com ela. Só no --check-oracles e nos testes, nunca na frente do agente.
set -euo pipefail
git add -A
git commit -q --no-edit
