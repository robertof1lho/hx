"""Hooks: o mecanismo que o Pi tem e o hx não tinha — extensões que INTERCEPTAM e
modificam comportamento, não só observam (isso já existe: EventLog). Dois tipos de
gancho, deliberadamente diferentes:

- **filtro** (`run_filter`/`notify`): recebe um payload, pode devolver uma versão
  transformada (encadeia vários hooks em sequência) ou None para não mexer.
- **portão** (`check_tool_call`): especializado no caso de maior valor — um hook
  pode NEGAR ou MODIFICAR uma chamada de ferramenta antes dela executar. É o padrão
  "permission gate" que o próprio Pi cita como exemplo de extensão (protected-paths).

Não existe um terceiro tipo genérico "hook que faz qualquer coisa" de propósito:
dois primitivos pequenos e bem definidos, não uma API genérica demais para não
precisar pensar no que cada evento realmente precisa."""
from __future__ import annotations

from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

BEFORE_LLM_CALL = "before_llm_call"
AFTER_LLM_REPLY = "after_llm_reply"
BEFORE_TOOL_CALL = "before_tool_call"
AFTER_TOOL_CALL = "after_tool_call"
AGENT_DONE = "agent_done"
AGENT_SETTLED = "agent_settled"


@dataclass
class ToolCallDecision:
    """O que um portão devolve. `allow=False` bloqueia — a ferramenta NUNCA
    executa, o motivo vira o texto que volta ao modelo (mesma filosofia de
    'erro é texto de retorno' do resto do harness). `arguments` não-None substitui
    os argumentos antes da execução (ou antes do próximo portão na cadeia)."""
    allow: bool = True
    arguments: dict | None = None
    reason: str = ""


class HookRegistry:
    def __init__(self):
        self._filters: dict[str, list[Callable]] = defaultdict(list)
        self._gates: list[Callable] = []

    def on(self, event: str, fn: Callable) -> None:
        if event == BEFORE_TOOL_CALL:
            self._gates.append(fn)
        else:
            self._filters[event].append(fn)

    def has_gates(self) -> bool:
        return bool(self._gates)

    def run_filter(self, event: str, payload: Any, **ctx) -> Any:
        for fn in self._filters.get(event, []):
            out = fn(payload, **ctx)
            if out is not None:
                payload = out
        return payload

    def notify(self, event: str, payload: Any, **ctx) -> None:
        """Como run_filter, mas o valor de retorno é ignorado — para hooks que só
        reagem (mandar uma notificação, escrever um log externo), sem mutar nada."""
        for fn in self._filters.get(event, []):
            fn(payload, **ctx)

    def check_tool_call(self, name: str, arguments: dict, **ctx) -> ToolCallDecision:
        current = arguments
        for fn in self._gates:
            out = fn(name, current, **ctx)
            if out is None:
                continue
            if not out.allow:
                return out
            if out.arguments is not None:
                current = out.arguments
        return ToolCallDecision(allow=True, arguments=current)
