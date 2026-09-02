from __future__ import annotations

import json
import queue
import threading

from harness.kernel.budget import Budget, Spend
from harness.kernel.compaction import CompactionConfig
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
        self.last_messages: list[dict] | None = None

    def complete(self, messages, tools=None, model=None, *, on_chunk=None):
        self.seen.append([dict(m) for m in messages])
        self.last_messages = messages  # a lista REAL, não uma cópia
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


def test_messages_acompanha_a_lista_apos_compactacao(tmp_path):
    """Após compactação, compact() re-liga `messages` a uma lista NOVA. O loop
    segue .append()-ando nela; self.messages precisa apontar para essa mesma
    lista, senão o AgentSession (Task 3) resume um histórico obsoleto."""
    reg = ToolRegistry()
    reg.add(Tool("noop", "d", {"type": "object", "properties": {}}, lambda: "ok"))
    lo = Usage(50, 5, 0.0)
    hi = Usage(5_000, 5, 0.0)
    llm = _LLM([
        LLMReply(None, [_tc("t1", "noop")], None, lo),   # iter 1
        LLMReply(None, [_tc("t2", "noop")], None, lo),   # iter 2
        LLMReply(None, [_tc("t3", "noop")], None, lo),   # iter 3
        LLMReply(None, [_tc("t4", "noop")], None, hi),   # iter 4 -> estoura o teto
        LLMReply("resumo denso do meio", [], None, lo),  # chamada do resumidor (compact)
        LLMReply(None, [_tc("c5", "noop")], None, lo),   # iter 5: turno APÓS a compactação
        LLMReply("terminei", [], None, lo),              # iter 6: encerra
    ])
    cfg = CompactionConfig(threshold_tokens=100, keep_last_turns=1)
    loop = AgentLoop(llm, EventLog(tmp_path, echo=False), Spend(),
                     Budget(max_tokens=10_000_000), compaction=cfg)
    loop.run(_profile(), reg, "faça")

    # self.messages é a MESMA lista que o loop terminou usando (a que foi para o LLM)
    assert loop.messages is llm.last_messages
    assert loop.messages[0]["role"] == "system"
    # estrutura pós-compactação: o resumo automático está presente...
    assert any("compactadas automaticamente" in str(m.get("content", ""))
               for m in loop.messages)
    # ...e um turno acrescentado DEPOIS da compactação também está
    assert any(m.get("tool_call_id") == "c5" for m in loop.messages)
    # e a lista encolheu de verdade (pré-compactação seriam 2 + 5 turnos*2 = 12)
    assert len(loop.messages) < 12
    assert "context_compacted" in [e["kind"] for e in _events(tmp_path)]
