"""Registry de ferramentas. Uma ferramenta é uma função pura + schema JSON."""
from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass


@dataclass(frozen=True)
class Tool:
    name: str
    description: str
    parameters: dict
    fn: Callable[..., str]
    mutates: bool = False        # escreve no repositório?
    dangerous: bool = False      # exige confirmação humana quando não-yolo

    def schema(self) -> dict:
        return {
            "type": "function",
            "function": {
                "name": self.name,
                "description": self.description,
                "parameters": self.parameters,
            },
        }


class ToolRegistry:
    def __init__(self, tools: list[Tool] | None = None):
        self._tools: dict[str, Tool] = {t.name: t for t in (tools or [])}

    def add(self, tool: Tool) -> None:
        self._tools[tool.name] = tool

    def get(self, name: str) -> Tool | None:
        return self._tools.get(name)

    def subset(self, names: list[str]) -> ToolRegistry:
        """Perfis de agente recebem apenas as ferramentas que precisam.
        Least privilege é o que separa um sub-agente leitor de um escritor."""
        missing = [n for n in names if n not in self._tools]
        if missing:
            raise KeyError(f"ferramentas inexistentes: {missing}")
        return ToolRegistry([self._tools[n] for n in names])

    def names(self) -> list[str]:
        return sorted(self._tools)

    def schemas(self) -> list[dict]:
        return [self._tools[n].schema() for n in sorted(self._tools)]

    def call(self, name: str, arguments: str | dict) -> str:
        tool = self._tools.get(name)
        if tool is None:
            return f"ERRO: ferramenta desconhecida '{name}'. Disponíveis: {self.names()}"
        try:
            args = json.loads(arguments) if isinstance(arguments, str) else dict(arguments)
        except json.JSONDecodeError as exc:
            return f"ERRO: argumentos não são JSON válido ({exc})"
        try:
            return str(tool.fn(**args))
        except TypeError as exc:
            return f"ERRO: argumentos inválidos para '{name}': {exc}"
        except Exception as exc:  # noqa: BLE001 - a falha vira observação, não derruba o loop
            return f"ERRO ao executar '{name}': {type(exc).__name__}: {exc}"
