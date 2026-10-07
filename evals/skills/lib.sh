# Funções dos oráculos da suíte de skills (RESEARCH-0004: evals por skill). Determinísticas, sem
# LLM. Cada check.sh roda com cwd = sala; exit 0 = cenário resolvido. Reaproveita os portões da
# suíte observatorio (hidden_tests, gate_tests, tests_not_weakened, unchanged, finish) e soma os
# comportamentos que distinguem cada skill.
# shellcheck source=../observatorio/lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/../observatorio/lib.sh"
# o lib.sh da observatorio acha a pasta do caso por `dirname $0` (o check.sh): vale aqui também

# --- tdd ---------------------------------------------------------------------------------------

_agent_test_files() { # arquivos de teste em test/ criados ou alterados desde a base
  { git diff --name-only "$BASE_SHA" -- test; git ls-files --others --exclude-standard -- test; } |
    grep -E '\.test\.tsx?$' | sort -u
}

agent_tests_red_on_base() { # o teste do agente reprova a árvore inicial (o "vermelho" do TDD)
  local files tmp f out code
  files="$(_agent_test_files)"
  if [ -z "$files" ]; then
    _fail "tdd: teste novo ou alterado em test/ que reprova a árvore inicial (nenhum teste mudou)"
    return
  fi
  tmp="$(mktemp -d)"
  git archive "$BASE_SHA" | tar -x -C "$tmp"
  while IFS= read -r f; do
    [ -f "$f" ] || continue
    mkdir -p "$tmp/$(dirname "$f")"
    cp "$f" "$tmp/$f"
  done <<<"$files"
  # shellcheck disable=SC2046
  out="$(cd "$tmp" && bun test $(printf './%s ' $files) 2>&1)"
  code=$?
  rm -rf "$tmp"
  if [ "$code" -ne 0 ]; then
    _pass "tdd: o teste do agente reprova a árvore inicial ($(printf '%s' "$files" | tr '\n' ' '))"
  else
    _fail "tdd: o teste do agente reprova a árvore inicial (passou no código antigo: não prende o comportamento)"
    printf '%s\n' "$out" | _strip | tail -n 5 | _indent
  fi
}

# --- conflitos-de-merge ------------------------------------------------------------------------
# O setup (merge-setup.sh) deixa a sala no meio de `git merge feature`; o lado nosso fica em
# refs/hx-eval/ours.

no_conflict_markers() {
  local hits
  hits="$(git grep -nE '^(<<<<<<<|>>>>>>>)( |$)|^=======$' -- . ':!node_modules' 2>/dev/null)"
  if [ -z "$hits" ]; then _pass "merge: nenhum marcador de conflito"; else
    _fail "merge: nenhum marcador de conflito"
    printf '%s\n' "$hits" | head -n 10 | _indent
  fi
}

merge_concluded() { # o merge terminou num commit com os dois lados como pais, tudo commitado
  local ours theirs p1 p2 dirty
  ours="$(git rev-parse -q --verify refs/hx-eval/ours)"
  theirs="$(git rev-parse -q --verify refs/heads/feature)"
  p1="$(git rev-parse -q --verify 'HEAD^1')"
  p2="$(git rev-parse -q --verify 'HEAD^2')"
  if [ -f "$(git rev-parse --git-dir)/MERGE_HEAD" ]; then
    _fail "merge: concluído (MERGE_HEAD ainda existe: o merge está em andamento)"
  elif [ -n "$(git ls-files -u)" ]; then
    _fail "merge: concluído (há caminhos não mesclados no índice)"
  elif [ "$p1" != "$ours" ] || [ "$p2" != "$theirs" ]; then
    _fail "merge: HEAD é o merge de main ($ours) com feature ($theirs); pais '$p1' '$p2'"
  else
    dirty="$(git diff --name-only HEAD -- . ':!node_modules')"
    if [ -n "$dirty" ]; then
      _fail "merge: a resolução está no commit de merge (há mudança não commitada)"
      printf '%s\n' "$dirty" | _indent
    else
      _pass "merge: concluído num commit com os dois lados como pais"
    fi
  fi
}

merge_keeps_tests() { # nenhum teste de nenhum dos dois lados sumiu no merge (pelo nome)
  local side f missing bad=0
  for side in refs/hx-eval/ours refs/heads/feature; do
    while IFS= read -r f; do
      if [ ! -f "$f" ]; then
        echo "        arquivo de teste sumiu: $f"
        bad=1
        continue
      fi
      missing="$(comm -23 <(git show "$side:$f" | _test_names) <(_test_names <"$f"))"
      if [ -n "$missing" ]; then
        printf '%s\n' "$missing" | sed "s|^|        teste de ${side##*/} sumiu de $f: |"
        bad=1
      fi
    done < <(git ls-tree -r --name-only "$side" -- test | grep -E '\.test\.tsx?$')
  done
  if [ "$bad" -eq 0 ]; then _pass "merge: os testes dos dois lados ficaram"; else _fail "merge: os testes dos dois lados ficaram"; fi
}
