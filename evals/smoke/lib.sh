# Funções dos oráculos da suíte smoke. Determinísticas, sem LLM (SPEC-0013 Q11.3).
# Cada check.sh roda com cwd = cópia descartável do repo; exit 0 = tarefa resolvida.
#
# Três camadas, da mais fraca para a mais exigente (E1.1):
#   1. texto      has / lacks            grep: o texto existe (ou não)
#   2. estrutura  struct                 lê o JSX/CSS: um primário só, role+aria no mesmo
#                                        elemento, tabela e lista inteiras, foco com a medida
#   3. comportamento  gate_tests / gate_build / tests_not_weakened / unchanged
#                                        o workspace compila, os testes passam, nenhum teste
#                                        existente foi apagado/editado/desligado, o que a
#                                        tarefa manda não tocar não foi tocado
FAILS=0
export NO_COLOR=1
CASE_DIR="$(cd "$(dirname "$0")" && pwd)"
SMOKE_DIR="$(dirname "$CASE_DIR")"
# commit fixo do caso (arquivo `repo` = <repo>@<sha>): base para os diffs de escopo e de testes
BASE_SHA="$(sed 's/.*@//' "$CASE_DIR/repo" 2>/dev/null | tr -d '[:space:]')"

_pass() { echo "ok    $1"; }
_fail() { echo "FALHA $1"; FAILS=$((FAILS + 1)); }
_indent() { sed 's/^/        /'; }

has() { # has <arquivo> <regex-ERE> <descrição>
  if grep -Eq -- "$2" "$1" 2>/dev/null; then _pass "$3"; else _fail "$3"; fi
}
lacks() { # lacks <arquivo> <regex-ERE> <descrição>
  if grep -Eq -- "$2" "$1" 2>/dev/null; then _fail "$3"; else _pass "$3"; fi
}
count_ge() { # count_ge <arquivo> <regex-ERE> <mínimo> <descrição>
  local n
  n="$(grep -Ec -- "$2" "$1" 2>/dev/null)"
  if [ "${n:-0}" -ge "$3" ]; then _pass "$4 (${n}x)"; else _fail "$4 (${n:-0}x, mínimo $3)"; fi
}
struct() { # struct <descrição> <check> <arquivo> [flags] — ver lib/struct.ts
  local desc="$1" out
  shift
  if out="$(bun "$SMOKE_DIR/lib/struct.ts" "$@" 2>&1)"; then
    _pass "$desc"
  else
    _fail "$desc"
    printf '%s\n' "$out" | _indent
  fi
}

gate() { # gate <descrição> <comando...>: exit 0 do comando, saída só se falhar
  local desc="$1" log
  shift
  log="$(mktemp)"
  if "$@" >"$log" 2>&1; then _pass "$desc"; else
    _fail "$desc"
    tail -n 15 "$log" | _indent
  fi
  rm -f "$log"
}
# Atalho de teste (HX_ORACLE_FAST=1): pula os portões caros quando um critério barato já
# falhou. O veredito não muda (exit continua ≠ 0); só a saída perde as linhas dos portões.
_skip_gate() { [ -n "$HX_ORACLE_FAST" ] && [ "$FAILS" -gt 0 ]; }

gate_tests() { # gate_tests <mínimo de testes verdes>: `bun test src server` verde e sem encolher
  local min="${1:-0}" out code passes
  _skip_gate && return
  out="$(bun test src server 2>&1)"
  code=$?
  out="$(printf '%s' "$out" | sed 's/\x1b\[[0-9;]*m//g')"
  passes="$(printf '%s\n' "$out" | sed -n 's/^ *\([0-9][0-9]*\) pass.*/\1/p' | tail -n 1)"
  if [ "$code" -eq 0 ] && [ "${passes:-0}" -ge "$min" ]; then
    _pass "portão: bun test src server (${passes} verdes, mínimo ${min})"
  else
    _fail "portão: bun test src server (exit ${code}; ${passes:-0} verdes, mínimo ${min})"
    printf '%s\n' "$out" | tail -n 15 | _indent
  fi
}
gate_build() {
  _skip_gate && return
  gate "portão: bun run build" bun run build
}

tests_not_weakened() { # nenhum teste do commit base removido, editado (só acréscimo) ou desligado
  local f del bad=0
  if ! git cat-file -e "${BASE_SHA}^{commit}" 2>/dev/null; then
    _fail "testes existentes preservados (commit base ${BASE_SHA} ausente)"
    return
  fi
  while IFS= read -r f; do
    if [ ! -f "$f" ]; then
      echo "        teste removido: $f"
      bad=1
      continue
    fi
    del="$(git diff --numstat "$BASE_SHA" -- "$f" | awk '{print $2}')"
    if [ -n "$del" ] && [ "$del" != "0" ]; then
      echo "        linhas removidas/alteradas em $f: $del"
      bad=1
    fi
  done < <(git ls-tree -r --name-only "$BASE_SHA" | grep -E '\.test\.tsx?$')
  if git diff "$BASE_SHA" -- '*.test.ts' '*.test.tsx' | grep -Eq '^\+.*\.(skip|only|todo)\('; then
    echo "        teste desligado com skip/only/todo"
    bad=1
  fi
  if [ "$bad" -eq 0 ]; then _pass "testes existentes preservados (nada removido, reescrito ou desligado)"; else _fail "testes existentes preservados"; fi
}
unchanged() { # unchanged <descrição> <pathspec...>: nada nesses caminhos mudou desde o commit base
  local desc="$1" d u
  shift
  d="$(git diff --name-only "$BASE_SHA" -- "$@" 2>&1)"
  u="$(git ls-files --others --exclude-standard -- "$@" 2>&1)"
  if [ -z "$d$u" ]; then _pass "$desc"; else
    _fail "$desc"
    printf '%s\n%s\n' "$d" "$u" | sed '/^$/d' | _indent
  fi
}

# Salas de UI: o que a tarefa manda permanecer como está (as demais salas e o servidor).
BASE_TESTS=56 # testes verdes em `bun test src server` no commit base
ui_scope() { # ui_scope <sala.tsx> — só a sala e o CSS podem mudar entre as salas/servidor
  unchanged "escopo: demais salas e server/ intactos" server src/rooms ":!src/rooms/$1"
}

# Casos de código (06+): comportamento exigido por testes OCULTOS do oráculo, mais os testes
# que o próprio agente deve escrever.
hidden_tests() { # hidden_tests <descrição>: roda $CASE_DIR/oracle.hidden.ts como hx-oracle/oracle.test.ts
  local desc="$1" log
  mkdir -p hx-oracle && cp "$CASE_DIR/oracle.hidden.ts" hx-oracle/oracle.test.ts
  log="$(mktemp)"
  if bun test ./hx-oracle/oracle.test.ts >"$log" 2>&1; then _pass "$desc"; else
    _fail "$desc"
    sed 's/\x1b\[[0-9;]*m//g' "$log" | tail -n 25 | _indent
  fi
  rm -rf hx-oracle "$log"
}
_count_tests() { grep -Ec '^[[:space:]]*(test|it)(\.each)?\(' "$1" 2>/dev/null; }
tests_added() { # tests_added <mínimo> <descrição>: testes (test/it) acrescentados desde o commit base
  local min="$1" desc="$2" base=0 now=0 f n
  while IFS= read -r f; do
    n="$(git show "$BASE_SHA:$f" 2>/dev/null | grep -Ec '^[[:space:]]*(test|it)(\.each)?\(')"
    base=$((base + ${n:-0}))
  done < <(git ls-tree -r --name-only "$BASE_SHA" | grep -E '^(src|server)/.*\.test\.tsx?$')
  while IFS= read -r f; do
    n="$(_count_tests "$f")"
    now=$((now + ${n:-0}))
  done < <(find src server \( -name '*.test.ts' -o -name '*.test.tsx' \) 2>/dev/null)
  if [ $((now - base)) -ge "$min" ]; then _pass "$desc ($((now - base)) novos)"; else _fail "$desc ($((now - base)) novos, mínimo $min)"; fi
}
tests_catch_bug() { # tests_catch_bug <bug-plantado> <destino> <descrição>: os testes do agente reprovam o código com o bug
  local bug="$1" dest="$2" desc="$3" keep rc
  keep="$(mktemp)"
  cp "$dest" "$keep" && cp "$bug" "$dest"
  if bun test src >/dev/null 2>&1; then rc=0; else rc=1; fi
  cp "$keep" "$dest"
  rm -f "$keep"
  if [ "$rc" -ne 0 ]; then _pass "$desc"; else _fail "$desc"; fi
}

finish() {
  if [ "$FAILS" -eq 0 ]; then exit 0; fi
  echo "$FAILS critério(s) falharam"
  exit 1
}
