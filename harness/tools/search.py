"""Busca no repositório — o principal mecanismo de recuperação just-in-time.
Backend-agnóstico via `ops.run()`: a listagem de arquivos e o grep de conteúdo
rodam como comando no backend certo (local/SSH/container), em vez de Python
percorrendo o filesystem local diretamente. Isso é o que torna estas ferramentas
utilizáveis contra um projeto remoto sem reescrever nada."""
from __future__ import annotations

import fnmatch
import re
import shlex

MAX_HITS = 60
LIST_TIMEOUT = 30

_EXCLUDE_DIRS = {".git", "__pycache__", ".venv", "node_modules"}


def _list_all_files(ops) -> list[str]:
    exclude = " ".join(f"-not -path './{d}/*'" for d in _EXCLUDE_DIRS)
    cmd = f"find . -type f {exclude} 2>/dev/null | sed 's|^\\./||'"
    r = ops.run(cmd, LIST_TIMEOUT)
    return [line for line in r.stdout.splitlines() if line]


def make_tools(sandbox):
    from . import Tool
    ops = sandbox.ops

    def grep(pattern: str, glob: str = "*") -> str:
        # -E: regex POSIX estendida do sistema (delega ao `grep` do backend — é o
        # que torna isto backend-agnóstico sem uma ida-e-volta por arquivo).
        exclude = " ".join(f"--exclude-dir={d}" for d in _EXCLUDE_DIRS)
        cmd = (f"grep -rnE {exclude} --include={shlex.quote(glob)} "
              f"-e {shlex.quote(pattern)} . 2>/dev/null | head -n {MAX_HITS}")
        r = ops.run(cmd, LIST_TIMEOUT)
        if r.exit_code not in (0, 1):  # grep: 1 = nenhuma ocorrência, não é erro
            return f"ERRO: {r.stderr.strip() or 'grep falhou'}"
        out = r.stdout.strip()
        return (out.replace("./", "", 1) if out else "") or "(nenhuma ocorrência)"

    def find_files(glob: str) -> str:
        # a listagem cruza o backend (find); o CASAMENTO do glob fica em Python
        # (fnmatch), preservando o comportamento de sempre (inclusive '**/*.py').
        pattern = fnmatch.translate(glob.replace("**/", "").replace("**", "*"))
        try:
            rx = re.compile(pattern)
        except re.error as exc:
            return f"ERRO: glob inválido: {exc}"
        out = [f for f in _list_all_files(ops) if rx.match(f)]
        return "\n".join(sorted(out)[:200]) or "(nenhum arquivo)"

    return [
        Tool("grep", "Busca por regex POSIX estendida (grep -E) no conteúdo dos "
             "arquivos do projeto.",
             {"type": "object", "properties": {
                 "pattern": {"type": "string"}, "glob": {"type": "string"}},
              "required": ["pattern"]},
             grep),
        Tool("find_files", "Lista arquivos do projeto que casam com um glob (ex.: '**/*.py').",
             {"type": "object", "properties": {"glob": {"type": "string"}}, "required": ["glob"]},
             find_files),
    ]
