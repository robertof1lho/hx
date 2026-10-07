#!/usr/bin/env bash
# Setup dos cenários de conflitos-de-merge (src/eval/skill.ts roda antes da tarefa, cwd = sala,
# HX_EVAL_CASE_DIR = pasta do caso). Na sala, main tem a árvore inicial e as sobreposições.
# Cria `feature` com `<caso>/theirs/` (mensagem em theirs.msg), volta a main, aplica
# `<caso>/ours/` (ours.msg), guarda o lado nosso em refs/hx-eval/ours e começa
# `git merge feature`, que TEM de parar em conflito.
set -euo pipefail
CASE_DIR="${HX_EVAL_CASE_DIR:?HX_EVAL_CASE_DIR ausente}"
# identidade e editor locais da sala: o agente conclui o merge sem TTY nem ~/.gitconfig
git config user.name hx-eval
git config user.email hx-eval@invalid
git config core.editor true
git checkout -q -b feature
cp -R "$CASE_DIR/theirs/." .
git add -A
git commit -q -F "$CASE_DIR/theirs.msg"
git checkout -q main
cp -R "$CASE_DIR/ours/." .
git add -A
git commit -q -F "$CASE_DIR/ours.msg"
git update-ref refs/hx-eval/ours HEAD
if git merge -q --no-ff feature -m "Merge branch 'feature'" >/dev/null 2>&1; then
  echo "setup: o merge de feature não conflitou; o cenário está errado" >&2
  exit 1
fi
if [ -z "$(git ls-files -u)" ]; then
  echo "setup: o merge parou sem conflito de conteúdo" >&2
  exit 1
fi
