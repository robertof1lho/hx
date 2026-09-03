"""Onde as ferramentas de arquivo/busca/shell realmente executam. Hoje `fs.py`,
`search.py` e `shell.py` são hardcoded para o sistema de arquivos e subprocess
locais — a mesma lacuna que o Pi resolve com `ReadOperations`/`BashOperations`
plugáveis (local, SSH, container). Aqui: um Protocol pequeno, três implementações.

Least-common-denominator deliberado: só as seis operações que as ferramentas de
fato precisam. `run()` é o mais importante — grep/find/shell delegam a ele, o que
os torna backend-agnósticos de graça, sem precisar de mais nada no Protocol."""
from __future__ import annotations

import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol, runtime_checkable


@dataclass(frozen=True)
class RunResult:
    exit_code: int
    stdout: str = ""
    stderr: str = ""
    timed_out: bool = False


# Comandos de search.py e dos portões são POSIX (find, grep -E, test, `;`, pipes).
# No Windows, subprocess(shell=True) cai no cmd.exe, que não tem nada disso. Se um
# shell POSIX está no PATH (Git Bash traz `bash`), roda por ele; senão, mantém o
# shell do sistema — Linux/Mac ficam idênticos, Windows-sem-git idem ao de antes.
POSIX_SHELL = shutil.which("bash") or shutil.which("sh")


def run_shell(command: str, cwd: str | Path, timeout: int) -> RunResult:
    """Único ponto onde o processo local abre um shell. LocalOperations.run e
    validation.gates.run_gates passam por aqui, para não divergirem no Windows."""
    if POSIX_SHELL:
        argv: list[str] | str = [POSIX_SHELL, "-c", command]
        use_shell = False
    else:
        argv, use_shell = command, True
    try:
        r = subprocess.run(argv, shell=use_shell, cwd=str(cwd), timeout=timeout,
                           capture_output=True, text=True, check=False)
        return RunResult(r.returncode, r.stdout or "", r.stderr or "")
    except subprocess.TimeoutExpired:
        return RunResult(-1, "", f"timeout de {timeout}s excedido", timed_out=True)


@runtime_checkable
class Operations(Protocol):
    root: str

    def read_text(self, path: str) -> str: ...
    def write_text(self, path: str, content: str) -> None: ...
    def exists(self, path: str) -> bool: ...
    def is_dir(self, path: str) -> bool: ...
    def list_entries(self, path: str) -> list[tuple[str, bool]]:
        """Lista (nome, é_diretório) dos filhos diretos de `path`."""
        ...
    def run(self, command: str, timeout: int) -> RunResult:
        """Executa `command` com cwd implícito = `self.root`."""
        ...
