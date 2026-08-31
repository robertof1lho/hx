"""O backend de sempre — filesystem e subprocess locais. Extraído de fs.py/shell.py
sem mudar comportamento; é o que faz `Sandbox(caminho_local)` continuar funcionando
exatamente como antes (ver o construtor inteligente de Sandbox em tools/fs.py)."""
from __future__ import annotations

import subprocess
from pathlib import Path

from . import RunResult


class LocalOperations:
    def __init__(self, root: str):
        self.root = str(Path(root).resolve())

    def read_text(self, path: str) -> str:
        return Path(path).read_text(encoding="utf-8", errors="replace")

    def write_text(self, path: str, content: str) -> None:
        p = Path(path)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content, encoding="utf-8")

    def exists(self, path: str) -> bool:
        return Path(path).exists()

    def is_dir(self, path: str) -> bool:
        return Path(path).is_dir()

    def list_entries(self, path: str) -> list[tuple[str, bool]]:
        return [(c.name, c.is_dir()) for c in Path(path).iterdir()]

    def run(self, command: str, timeout: int) -> RunResult:
        try:
            r = subprocess.run(command, shell=True, cwd=self.root, timeout=timeout,
                               capture_output=True, text=True, check=False)
            return RunResult(r.returncode, r.stdout or "", r.stderr or "")
        except subprocess.TimeoutExpired:
            return RunResult(-1, "", f"timeout de {timeout}s excedido", timed_out=True)
