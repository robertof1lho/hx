from __future__ import annotations

import sys

from harness.observability.langfuse import LangfuseExporter


class _FakeGen:
    def __init__(self):
        self.updated = None

    def end(self, **kw):
        self.updated = kw


class _FakeTrace:
    def __init__(self):
        self.generations = []
        self.updated = None

    def generation(self, **kw):
        g = _FakeGen()
        g.kw = kw
        self.generations.append(g)
        return g

    def update(self, **kw):
        self.updated = kw


class _FakeClient:
    def __init__(self):
        self.traces = []
        self.flushed = False

    def trace(self, **kw):
        t = _FakeTrace()
        t.kw = kw
        self.traces.append(t)
        return t

    def flush(self):
        self.flushed = True


def test_desligado_nao_importa_langfuse():
    # o SDK langfuse não está instalado no ambiente de teste; basta garantir que
    # criar o exportador com client injetado NÃO tenta importar nada.
    LangfuseExporter(client=_FakeClient())
    assert "langfuse" not in sys.modules


def test_mapeia_run_e_llm_call_para_trace_e_generation():
    c = _FakeClient()
    exp = LangfuseExporter(client=c)
    exp({"kind": "run_start", "run_id": "r1", "task": "fazer X"})
    exp({"kind": "llm_call", "run_id": "r1", "agent": "main", "iteration": 1,
         "model": "gpt-5.5", "in_tokens": 100, "out_tokens": 20, "usd": 0.001})
    exp({"kind": "run_end", "run_id": "r1", "outcome": "completed",
         "spend": {"usd": 0.001, "tokens": 120}})

    assert len(c.traces) == 1
    t = c.traces[0]
    assert t.kw["name"] == "hx" and "fazer X" in str(t.kw.get("input"))
    assert len(t.generations) == 1
    g = t.generations[0]
    assert g.kw["model"] == "gpt-5.5"
    assert g.kw["usage"] == {"input": 100, "output": 20}
    assert t.updated is not None and c.flushed is True


def test_evento_desconhecido_e_ignorado():
    c = _FakeClient()
    exp = LangfuseExporter(client=c)
    exp({"kind": "tool_call", "tool": "grep"})  # não quebra, não cria trace
    assert c.traces == []
