"""O REPL interativo. Thread principal: prompt_toolkit (input sempre vivo).
Thread worker: AgentSession.send(). Comunicação pelo Channel. Ctrl+C interrompe
no início da próxima iteração do loop; digitar com o worker vivo enfileira
steering. patch_stdout mantém o input fixado embaixo enquanto o worker imprime."""
from __future__ import annotations

import queue
import threading
import time

from prompt_toolkit import PromptSession
from prompt_toolkit.application import Application
from prompt_toolkit.key_binding import KeyBindings
from prompt_toolkit.patch_stdout import patch_stdout
from rich.console import Console

from .render import event_to_text, result_summary

_console = Console()
_DOUBLE_CTRLC_WINDOW = 1.0


def _drain_once(channel, console, *, timeout: float = 0.2) -> bool:
    """Consome UMA mensagem do Channel e a renderiza no console.

    Devolve ``False`` quando a fila estava vazia (nada foi impresso);
    ``True`` depois de tratar uma mensagem. É o corpo do pump de streaming,
    extraído para poder ser testado sem terminal."""
    try:
        kind, payload = channel.get(timeout=timeout)
    except queue.Empty:
        return False
    if kind == "event":
        line = event_to_text(payload)
        if line:
            console.print(line)
    elif kind == "chunk":
        console.print(payload, end="")
    elif kind == "send_result":
        console.print(result_summary(payload))
    return True


class _Repl:
    def __init__(self, session, channel) -> None:
        self.session = session
        self.channel = channel
        self._busy = False
        self._worker: threading.Thread | None = None
        self._last_ctrlc = 0.0

    def submit(self, text: str) -> None:
        text = text.strip()
        if not text:
            return
        if self._busy:
            self.session.steering.put(text)
            _console.print(f"[magenta]⏳ na fila:[/magenta] {text}")
            return
        self._busy = True
        self._worker = threading.Thread(target=self._run_send, args=(text,), daemon=True)
        self._worker.start()

    def _run_send(self, text: str) -> None:
        try:
            self.session.send(text)  # o pump imprime o SendResult via Channel
        finally:
            self._busy = False

    def _join_worker(self) -> None:
        if self._worker:
            self._worker.join()

    def interrupt(self) -> bool:
        """True se deve SAIR (2º Ctrl+C dentro da janela ou ocioso)."""
        now = time.monotonic()
        if not self._busy or (now - self._last_ctrlc) < _DOUBLE_CTRLC_WINDOW:
            return True
        self._last_ctrlc = now
        self.session.cancel.set()
        _console.print("[yellow]⏸ interrompendo… (Ctrl+C de novo para sair)[/yellow]")
        return False


def build_app(session, channel, *, input=None, output=None) -> Application:
    kb = KeyBindings()
    repl = _Repl(session, channel)

    @kb.add("c-c")
    def _(event):
        if repl.interrupt():
            event.app.exit()

    @kb.add("c-d")
    def _(event):
        event.app.exit()

    ps = PromptSession(key_bindings=kb, input=input, output=output)
    ps._hx_repl = repl  # exposto para o loop de run_tui
    app = ps.app
    app._hx_repl = repl
    return app


def run_tui(cfg, initial: str | None = None) -> int:
    from ..orchestrator.machine import Orchestrator

    orch = Orchestrator(cfg, echo=False)
    session, channel = orch.open_session()
    repl = _Repl(session, channel)
    _console.print("[bold]hx[/bold] — modo interativo. Ctrl+C interrompe, Ctrl+D sai.")

    stop = threading.Event()

    def _pump() -> None:
        # ÚNICO dono da saída do console: eventos, chunks de token e o SendResult.
        # Roda concorrente com ps.prompt() (que bloqueia a thread principal o turno
        # inteiro), então a prosa e as tool calls aparecem ao vivo.
        while not stop.is_set():
            _drain_once(channel, _console)

    pump = threading.Thread(target=_pump, daemon=True)
    ps = PromptSession()
    with patch_stdout():
        pump.start()
        if initial:
            repl.submit(initial)
        while True:
            try:
                text = ps.prompt("hx› ")
            except EOFError:  # Ctrl+D — sai sempre
                break
            except KeyboardInterrupt:  # Ctrl+C — interrompe; 2º dentro da janela sai
                if repl.interrupt():
                    break
                continue
            repl.submit(text)
    stop.set()
    session.cancel.set()
    repl._join_worker()
    pump.join(timeout=1.0)
    return 0
