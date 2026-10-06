# Funções dos oráculos da suíte observatorio (SPEC-0013 Q59). Determinísticas, sem LLM.
# Cada check.sh roda com cwd = sala (cópia da árvore inicial do caso, commit raiz = base);
# exit 0 = tarefa resolvida. Casos reais do observatório: a árvore inicial é o pai do commit
# da tarefa, os testes ocultos (`<caso>/oracle/*.test.ts`) vêm dos testes desse commit,
# reescritos para usar só o contrato público da tarefa.
FAILS=0
export NO_COLOR=1
CASE_DIR="$(cd "$(dirname "$0")" && pwd)"
# commit raiz da sala = árvore inicial empacotada (as sobreposições vêm num commit depois dele)
BASE_SHA="$(git rev-list --max-parents=0 HEAD 2>/dev/null | tail -n 1)"

_pass() { echo "ok    $1"; }
_fail() { echo "FALHA $1"; FAILS=$((FAILS + 1)); }
_indent() { sed 's/^/        /'; }
_strip() { sed 's/\x1b\[[0-9;]*m//g'; }

hidden_tests() { # hidden_tests <descrição>: roda $CASE_DIR/oracle/*.test.ts copiados para hx-oracle/
  local desc="$1" log
  rm -rf hx-oracle && mkdir -p hx-oracle && cp "$CASE_DIR"/oracle/*.test.ts hx-oracle/
  log="$(mktemp)"
  if bun test ./hx-oracle/ >"$log" 2>&1; then _pass "$desc"; else
    _fail "$desc"
    _strip <"$log" | grep -E '^\(fail\)|error:|Expected|Received' | head -n 25 | _indent
  fi
  rm -rf hx-oracle "$log"
}

gate_tests() { # gate_tests <mínimo de testes verdes>: `bun test` (testes do projeto) verde e sem encolher
  local min="${1:-0}" out code passes
  # O exit sai da substituição direto: `${PIPESTATUS[0]}` depois de `$(… | _strip)` é sempre 0
  # (o pipe roda num subshell), e teste vermelho do agente passava pelo portão (Q61).
  out="$(bun test test 2>&1)"
  code=$?
  out="$(printf '%s\n' "$out" | _strip)"
  passes="$(printf '%s\n' "$out" | sed -n 's/^ *\([0-9][0-9]*\) pass.*/\1/p' | tail -n 1)"
  if [ "$code" -eq 0 ] && [ "${passes:-0}" -ge "$min" ]; then
    _pass "portão: bun test (${passes} verdes, mínimo ${min})"
  else
    _fail "portão: bun test (exit ${code}; ${passes:-0} verdes, mínimo ${min})"
    printf '%s\n' "$out" | grep -E '^\(fail\)|error:' | head -n 15 | _indent
  fi
}

gate_typecheck() {
  local log
  log="$(mktemp)"
  if bun run typecheck >"$log" 2>&1; then _pass "portão: bun run typecheck"; else
    _fail "portão: bun run typecheck"
    tail -n 15 "$log" | _indent
  fi
  rm -f "$log"
}

# Nomes de teste (o 1º argumento string de test/it) de um texto TS, um por linha.
_test_names() { grep -oE "^[[:space:]]*(test|it)\(\s*[\"'\`][^\"'\`]+" | sed -E "s/^[[:space:]]*(test|it)\(\s*[\"'\`]//" | sort; }

tests_not_weakened() { # nenhum teste da árvore inicial sumiu (pelo nome) ou foi desligado
  local f bad=0 missing
  while IFS= read -r f; do
    if [ ! -f "$f" ]; then
      echo "        teste removido: $f"
      bad=1
      continue
    fi
    # Editar um teste existente é permitido (a referência da F3d-3 ajusta tipos); sumir não.
    missing="$(comm -23 <(git show "$BASE_SHA:$f" | _test_names) <(_test_names <"$f"))"
    if [ -n "$missing" ]; then
      printf '%s\n' "$missing" | sed "s|^|        teste sumiu de $f: |"
      bad=1
    fi
  done < <(git ls-tree -r --name-only "$BASE_SHA" -- test | grep -E '\.test\.tsx?$')
  if git diff "$BASE_SHA" -- 'test/*.test.ts' | grep -Eq '^\+.*\b(test|it|describe)\.(skip|only|todo)\('; then
    echo "        teste desligado com skip/only/todo"
    bad=1
  fi
  if [ "$bad" -eq 0 ]; then _pass "testes existentes preservados (nenhum removido ou desligado)"; else _fail "testes existentes preservados"; fi
}

tests_added() { # tests_added <mínimo> <descrição>: testes (test/it) acrescentados em test/ desde a base
  local min="$1" desc="$2" base=0 now=0 f n
  while IFS= read -r f; do
    n="$(git show "$BASE_SHA:$f" | grep -Ec '^[[:space:]]*(test|it)(\.each)?\(')"
    base=$((base + ${n:-0}))
  done < <(git ls-tree -r --name-only "$BASE_SHA" -- test | grep -E '\.test\.tsx?$')
  while IFS= read -r f; do
    n="$(grep -Ec '^[[:space:]]*(test|it)(\.each)?\(' "$f")"
    now=$((now + ${n:-0}))
  done < <(find test -name '*.test.ts' -o -name '*.test.tsx' 2>/dev/null)
  if [ $((now - base)) -ge "$min" ]; then _pass "$desc ($((now - base)) novos)"; else _fail "$desc ($((now - base)) novos, mínimo $min)"; fi
}

unchanged() { # unchanged <descrição> <pathspec...>: nada nesses caminhos mudou desde a base
  local desc="$1" d u
  shift
  d="$(git diff --name-only "$BASE_SHA" -- "$@" 2>&1)"
  u="$(git ls-files --others --exclude-standard -- "$@" 2>&1)"
  if [ -z "$d$u" ]; then _pass "$desc"; else
    _fail "$desc"
    printf '%s\n%s\n' "$d" "$u" | sed '/^$/d' | _indent
  fi
}

no_new_deps() { # package.json sem dependência nova (o projeto é Bun puro)
  if git diff "$BASE_SHA" -- package.json | grep -Eq '^\+\s*"[^"]+":\s*"[~^0-9*]'; then
    _fail "sem dependência nova em package.json"
  else
    _pass "sem dependência nova em package.json"
  fi
}

finish() {
  if [ "$FAILS" -eq 0 ]; then exit 0; fi
  echo "$FAILS critério(s) falharam"
  exit 1
}
