#!/bin/sh
# Ativa os hooks versionados em scripts/git-hooks (hoje: post-merge → install-local) só neste
# clone: `git config --local core.hooksPath scripts/git-hooks`. Recusa sobrescrever um
# core.hooksPath já configurado com outro valor.
set -eu

want="scripts/git-hooks"
git rev-parse --git-dir >/dev/null 2>&1 || { echo "install.sh: rode dentro do clone do hx" >&2; exit 1; }

current=$(git config --local --get core.hooksPath 2>/dev/null || true)
if [ "$current" = "$want" ]; then
  echo "core.hooksPath já é $want; nada a fazer."
  exit 0
fi
if [ -n "$current" ]; then
  echo "install.sh: core.hooksPath já aponta para '$current'; não sobrescrevo." >&2
  echo "  Remova com 'git config --local --unset core.hooksPath' e rode de novo." >&2
  exit 1
fi
global=$(git config --global --get core.hooksPath 2>/dev/null || true)
if [ -n "$global" ]; then
  echo "aviso: core.hooksPath global ('$global') deixa de valer neste clone." >&2
fi

# hooks soltos em .git/hooks deixam de rodar quando core.hooksPath é definido: avisa
hooks_dir="$(git rev-parse --git-common-dir)/hooks"
if [ -d "$hooks_dir" ]; then
  for h in "$hooks_dir"/*; do
    [ -f "$h" ] || continue
    case "$h" in *.sample) continue ;; esac
    echo "aviso: $h deixa de rodar (core.hooksPath passa a ser $want)." >&2
  done
fi

git config --local core.hooksPath "$want"
echo "core.hooksPath = $want (só neste clone)."
