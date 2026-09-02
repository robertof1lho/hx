from __future__ import annotations

import threading

import pytest

pytest.importorskip("prompt_toolkit")

from prompt_toolkit.input import create_pipe_input
from prompt_toolkit.output import DummyOutput

from harness.orchestrator.session import Channel, SendResult
from harness.tui.app import _Repl  # classe interna testável


class _FakeSession:
    def __init__(self):
        self.sent = []
        self.cancel = threading.Event()
        import queue
        self.steering = queue.Queue()

    def send(self, text):
        self.sent.append(text)
        return SendResult("settled", None, "ok")


def test_enter_com_agente_ocioso_chama_send():
    sess = _FakeSession()
    repl = _Repl(sess, Channel())
    repl.submit("resolva X")
    repl._join_worker()
    assert sess.sent == ["resolva X"]


def test_enter_com_worker_ativo_vai_para_steering():
    sess = _FakeSession()
    repl = _Repl(sess, Channel())
    repl._busy = True
    repl.submit("na verdade, use regex")
    assert list(sess.steering.queue) == ["na verdade, use regex"]
    assert sess.sent == []


def test_interrupt_seta_o_cancel_da_sessao():
    sess = _FakeSession()
    repl = _Repl(sess, Channel())
    repl._busy = True
    repl.interrupt()
    assert sess.cancel.is_set()


def test_build_app_aceita_input_e_output_injetados():
    from harness.tui.app import build_app
    sess = _FakeSession()
    with create_pipe_input() as pipe:
        app = build_app(sess, Channel(), input=pipe, output=DummyOutput())
        assert app is not None


class _FakeConsole:
    def __init__(self):
        self.calls = []

    def print(self, *args, **kwargs):
        self.calls.append((args, kwargs))


def test_pump_drena_e_renderiza_cada_tipo_de_mensagem():
    from harness.tui.app import _drain_once

    ch = Channel()
    ch.put_event({"kind": "tool_call", "tool": "Read", "args": {"path": "x"}})
    ch.put_chunk("prosa ao vivo ")
    ch.put_result(SendResult("settled", None, "ok"))

    con = _FakeConsole()
    assert _drain_once(ch, con, timeout=0.05) is True   # event
    assert _drain_once(ch, con, timeout=0.05) is True   # chunk
    assert _drain_once(ch, con, timeout=0.05) is True   # send_result
    assert _drain_once(ch, con, timeout=0.05) is False  # fila vazia -> nada impresso

    assert len(con.calls) == 3
    assert "Read" in con.calls[0][0][0]
    assert con.calls[1][0][0] == "prosa ao vivo "
    assert con.calls[1][1].get("end") == ""
    assert "settled" in con.calls[2][0][0]


def test_run_send_nao_imprime_summary_direto(monkeypatch):
    import harness.tui.app as app_mod

    printed = []
    monkeypatch.setattr(app_mod._console, "print", lambda *a, **k: printed.append(a))

    sess = _FakeSession()
    repl = _Repl(sess, Channel())
    repl.submit("faça algo")
    repl._join_worker()

    assert sess.sent == ["faça algo"]
    assert printed == []  # o SendResult sai pelo pump (Channel), não pelo worker
