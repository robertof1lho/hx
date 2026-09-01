from __future__ import annotations

import json
import queue
import threading

from harness.kernel.budget import Budget, Spend
from harness.kernel.events import EventLog
from harness.kernel.llm import LLMReply, Usage
from harness.kernel.loop import AgentLoop
from harness.subagents.profiles import AgentProfile
from harness.tools import Tool, ToolRegistry


class _LLM:
    default_model = "m"

    def __init__(self, replies):
        self._r = list(replies)
        self.seen: list[list[dict]] = []

    def complete(self, messages, tools=None, model=None, *, on_chunk=None):
        self.seen.append([dict(m) for m in messages])
        return self._r.pop(0)


def _profile(n=10):
    return AgentProfile(name="t", description="d", model=None, tools=[],
                        system_prompt="s", max_iterations=n)


def _events(d):
    return [json.loads(x) for x in (d / "events.jsonl").read_text(encoding="utf-8").splitlines()]


def _tc(cid, name, **args):
    return {"id": cid, "name": name, "arguments": json.dumps(args)}


def test_cancel_para_no_topo_da_iteracao_sem_reexecutar_tool(tmp_path):
    cancel = threading.Event()
    calls = {"n": 0}

    def noop():
        calls["n"] += 1
        cancel.set()          # após a 1ª tool call, pede parada
        return "ok"

    reg = ToolRegistry()
    reg.add(Tool("noop", "d", {"type": "object", "properties": {}}, noop))
    llm = _LLM([
        LLMReply(None, [{"id": "1", "name": "noop", "arguments": "{}"}], None, Usage(1, 1, 0.0)),
        LLMReply("nunca chega aqui", [], None, Usage(1, 1, 0.0)),
    ])
    loop = AgentLoop(llm, EventLog(tmp_path, echo=False), Spend(), Budget(),
                     cancel=cancel)
    res = loop.run(_profile(), reg, "faça")
    assert res.reason == "interrupted"
    assert calls["n"] == 1                       # a tool rodou uma vez, não de novo
    assert loop.messages                          # historico preservado no objeto


def test_steering_injeta_turno_de_usuario_na_fronteira(tmp_path):
    st = queue.Queue()
    st.put("na verdade, use regex")
    llm = _LLM([
        LLMReply(None, [{"id": "1", "name": "noop", "arguments": "{}"}], None, Usage(1, 1, 0.0)),
        LLMReply("feito", [], None, Usage(1, 1, 0.0)),
    ])
    reg = ToolRegistry()
    reg.add(Tool("noop", "d", {"type": "object", "properties": {}}, lambda: "ok"))
    loop = AgentLoop(llm, EventLog(tmp_path, echo=False), Spend(), Budget(), steering=st)
    loop.run(_profile(), reg, "faça")
    # a 2ª chamada ao LLM já viu o turno de steering
    conteudos = [m["content"] for m in llm.seen[1]]
    assert any(c == "[steering] na verdade, use regex" for c in conteudos)
    assert "steering_injected" in [e["kind"] for e in _events(tmp_path)]


def test_mutated_marca_true_so_com_ferramenta_que_muta(tmp_path):
    reg = ToolRegistry()
    reg.add(Tool("le", "d", {"type": "object", "properties": {}}, lambda: "x", mutates=False))
    reg.add(Tool("escreve", "d", {"type": "object", "properties": {}}, lambda: "y", mutates=True))
    llm = _LLM([
        LLMReply(None, [_tc("1", "le")], None, Usage(1, 1, 0.0)),
        LLMReply("so leu", [], None, Usage(1, 1, 0.0)),
    ])
    loop = AgentLoop(llm, EventLog(tmp_path, echo=False), Spend(), Budget())
    loop.run(_profile(), reg, "faça")
    assert loop.mutated is False

    llm2 = _LLM([
        LLMReply(None, [_tc("1", "escreve")], None, Usage(1, 1, 0.0)),
        LLMReply("escreveu", [], None, Usage(1, 1, 0.0)),
    ])
    loop2 = AgentLoop(llm2, EventLog(tmp_path / "b", echo=False), Spend(), Budget())
    loop2.run(_profile(), reg, "faça")
    assert loop2.mutated is True
