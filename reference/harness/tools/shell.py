"""Execução de comandos via Operations (local/SSH/container). Allowlist por
prefixo continua igual — é lógica de string pura, independe de onde o comando
realmente roda."""
from __future__ import annotations

import shlex

MAX_OUTPUT = 8_000


def make_tools(sandbox, allow_prefixes: list[str], yolo: bool = False, timeout: int = 180):
    from . import Tool
    ops = sandbox.ops

    def _allowed(cmd: str) -> bool:
        if yolo:
            return True
        try:
            head = " ".join(shlex.split(cmd)[:2])
        except ValueError:
            return False
        return any(head.startswith(p) or cmd.startswith(p) for p in allow_prefixes)

    def run_command(command: str) -> str:
        if not _allowed(command):
            return (f"BLOQUEADO: '{command}' não está na allowlist. "
                    f"Permitidos: {allow_prefixes}. Peça ao humano para autorizar.")
        r = ops.run(command, timeout)
        if r.timed_out:
            return f"ERRO: {r.stderr}"
        out = (r.stdout or "") + (("\n[stderr]\n" + r.stderr) if r.stderr else "")
        if len(out) > MAX_OUTPUT:
            out = out[:MAX_OUTPUT // 2] + "\n…[truncado]…\n" + out[-MAX_OUTPUT // 2:]
        return f"exit={r.exit_code}\n{out.strip() or '(sem saída)'}"

    return [
        Tool("run_command", "Executa um comando de shell no diretório do projeto (allowlist).",
             {"type": "object", "properties": {"command": {"type": "string"}},
              "required": ["command"]},
             run_command, mutates=True, dangerous=True),
    ]
