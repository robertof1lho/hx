# Funções dos oráculos da suíte smoke. Determinísticas, sem LLM (SPEC-0013 Q11.3).
# Cada check.sh roda com cwd = cópia descartável do repo; exit 0 = tarefa resolvida.
FAILS=0
has() { # has <arquivo> <regex-ERE> <descrição>
  if grep -Eq -- "$2" "$1" 2>/dev/null; then echo "ok    $3"; else echo "FALHA $3"; FAILS=$((FAILS + 1)); fi
}
lacks() { # lacks <arquivo> <regex-ERE> <descrição>
  if grep -Eq -- "$2" "$1" 2>/dev/null; then echo "FALHA $3"; FAILS=$((FAILS + 1)); else echo "ok    $3"; fi
}
finish() {
  if [ "$FAILS" -eq 0 ]; then exit 0; fi
  echo "$FAILS critério(s) falharam"
  exit 1
}
