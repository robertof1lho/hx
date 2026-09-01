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
