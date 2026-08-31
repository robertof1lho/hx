"""Onde as ferramentas de arquivo/busca/shell realmente executam. Hoje `fs.py`,
`search.py` e `shell.py` são hardcoded para o sistema de arquivos e subprocess
locais — a mesma lacuna que o Pi resolve com `ReadOperations`/`BashOperations`
plugáveis (local, SSH, container). Aqui: um Protocol pequeno, três implementações.

Least-common-denominator deliberado: só as seis operações que as ferramentas de
fato precisam. `run()` é o mais importante — grep/find/shell delegam a ele, o que
os torna backend-agnósticos de graça, sem precisar de mais nada no Protocol."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol, runtime_checkable


@dataclass(frozen=True)
class RunResult:
    exit_code: int
    stdout: str = ""
    stderr: str = ""
    timed_out: bool = False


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
