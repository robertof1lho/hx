"""Hook de exemplo: bloqueia escrita em caminhos protegidos, mesmo que a allowlist
de `run_command` não cubra isso (ela existe para comandos de shell; write_file e
edit_file não passam por ela). Padrão citado pelo próprio Pi como exemplo canônico
de extensão (protected-paths.ts) — aqui, a versão hx: um hook é um módulo Python
com uma função `register(hooks, cfg)`.

Para desligar, remova este arquivo ou ajuste PROTECTED_GLOBS abaixo. Para desligar
TODOS os hooks do projeto, use `[hooks] enabled = false` no config.toml."""
from __future__ import annotations

import fnmatch

from harness.hooks import ToolCallDecision

PROTECTED_GLOBS = [
    "config.toml", ".env", ".env.*", "docs/adr/*", ".git/*", ".git",
]

GUARDED_TOOLS = {"write_file", "edit_file"}


def register(hooks, cfg) -> None:  # cfg fica disponível para hooks que precisem
    def gate(name: str, arguments: dict, **ctx) -> ToolCallDecision | None:
        if name not in GUARDED_TOOLS:
            return None
        path = str(arguments.get("path", ""))
        for pattern in PROTECTED_GLOBS:
            if fnmatch.fnmatch(path, pattern) or fnmatch.fnmatch(path.lstrip("./"), pattern):
                return ToolCallDecision(
                    allow=False,
                    reason=(f"'{path}' casa com o padrão protegido '{pattern}' "
                           f"(.ai/hooks/protected_paths.py). Se a mudança for "
                           f"legítima, peça para um humano editar diretamente."))
        return None

    hooks.on("before_tool_call", gate)
