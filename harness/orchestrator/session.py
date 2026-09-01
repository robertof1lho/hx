"""Sessão de agente viva para o modo interativo. A lista `messages` sobrevive
entre os inputs do usuário — cada send() é mais um turno no mesmo histórico.
Execução híbrida: quando o agente assenta e alterou arquivos, roda os portões
determinísticos e realimenta a falha, até um teto (como a máquina de estados)."""
from __future__ import annotations

import queue
import threading
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from ..validation.gates import run_gates


@dataclass
class SendResult:
    outcome: str                      # settled | interrupted | halted_budget | halted_max_corrections
    gate_summary: str | None = None
    text: str = ""


class Channel:
    """Fila thread-safe única: eventos do EventLog, chunks de token, resultado do send.
    O worker põe; a TUI (thread principal) drena."""

    def __init__(self) -> None:
        self._q: queue.Queue[tuple[str, object]] = queue.Queue()

    def put_event(self, rec: dict) -> None:
        self._q.put(("event", rec))

    def put_chunk(self, text: str) -> None:
        self._q.put(("chunk", text))

    def put_result(self, res: SendResult) -> None:
        self._q.put(("send_result", res))

    def get(self, timeout: float | None = None) -> tuple[str, object]:
        return self._q.get(timeout=timeout)

    def drain(self) -> list[tuple[str, object]]:
        out: list[tuple[str, object]] = []
        try:
            while True:
                out.append(self._q.get_nowait())
        except queue.Empty:
            pass
        return out


class AgentSession:
    def __init__(self, loop_factory: Callable[..., object], gates: list[dict],
                 project_root: Path, channel: Channel, system_prompt: str = "",
                 context: str = "", max_corrections: int = 3) -> None:
        self._loop_factory = loop_factory
        self._gates = gates
        self._root = Path(project_root)
        self._channel = channel
        self._system_prompt = system_prompt
        self._context = context
        self._max_corrections = max_corrections
        self.messages: list[dict] = []
        self._had_user_turn = False
        self.cancel = threading.Event()
        self.steering: queue.Queue[str] = queue.Queue()
        # o chamador (Orchestrator.open_session) preenche estes antes do 1º send:
        self._profile = None
        self._tools = None

    def send(self, text: str) -> SendResult:
        self.cancel.clear()
        # Semeia system + bloco de contexto uma única vez, como o caminho headless
        # faz via profile.system_prompt / extra_context.
        if not self.messages and self._system_prompt:
            self.messages.append({"role": "system", "content": self._system_prompt})
        first_user = ((self._context + "\n\n" + text)
                      if (not self._had_user_turn and self._context) else text)
        self.messages.append({"role": "user", "content": first_user})
        self._had_user_turn = True

        corrections = 0
        gate_summary: str | None = None

        while True:
            loop = self._loop_factory(self.cancel, self._channel.put_chunk, self.steering)
            loop.messages = self.messages
            res = loop.run(self._profile, self._tools, "")
            # o loop trabalha sobre a MESMA lista; sincroniza a referência
            self.messages = loop.messages

            if res.reason == "interrupted":
                return self._emit(SendResult("interrupted", gate_summary))
            if res.reason == "budget_exceeded":
                return self._emit(SendResult("halted_budget", gate_summary))

            if not getattr(loop, "mutated", False):
                return self._emit(SendResult("settled", gate_summary, res.output))

            report = run_gates(self._gates, self._root)
            gate_summary = report.summary()
            if report.passed:
                return self._emit(SendResult("settled", gate_summary, res.output))

            if corrections >= self._max_corrections:
                return self._emit(SendResult("halted_max_corrections", gate_summary))
            corrections += 1
            self.messages.append({"role": "user",
                                  "content": "[validação falhou]\n" + report.feedback()})

    # ---- internos ----
    def _emit(self, res: SendResult) -> SendResult:
        self._channel.put_result(res)
        return res
