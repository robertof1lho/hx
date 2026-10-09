#!/usr/bin/env sh
# Go do mise (instalado global; montado só-leitura no jail via ~/.ai-jail). Ambiente fixo para
# rodar igual dentro e fora do jail: dependências só do vendor/, cache dentro do projeto, sem
# baixar toolchain nem mandar telemetria.
GO="$HOME/.local/share/mise/installs/go/latest/bin/go"
[ -x "$GO" ] || GO="$(command -v go)"
cd "$(dirname "$0")/../tui" || exit 1
export GOFLAGS=-mod=vendor GOCACHE="$PWD/.gocache" GOTOOLCHAIN=local GOTELEMETRY=off GOPROXY=off
exec "$GO" "$@"
