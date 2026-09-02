from __future__ import annotations

import json

from harness.kernel.budget import Budget, Spend
from harness.kernel.events import EventLog
from harness.kernel.llm import LLMReply, Usage
from harness.kernel.loop import AgentLoop
from harness.subagents.profiles import AgentProfile
from harness.tools import Tool, ToolRegistry


class _LLM:
    default_model = "gpt-5.5"

    def __init__(self, replies):
        self._replies = list(replies)

    def complete(self, messages, tools=None, model=None):
        return self._replies.pop(0)


def _profile():
    return AgentProfile(name="t", description="d", model=None, tools=[],
                        system_prompt="s", max_iterations=5)


def _events(run_dir):
    p = run_dir / "events.jsonl"
    return [json.loads(l) for l in p.read_text(encoding="utf-8").splitlines()]


def test_conta_cota_quando_reply_tem_provider(tmp_path):
    llm = _LLM([LLMReply("feito", [], None, Usage(100, 10, 0.0), provider="codex")])
    spend = Spend()
    loop = AgentLoop(llm, EventLog(tmp_path, echo=False), spend, Budget(), depth=0)
    loop.run(_profile(), ToolRegistry(), "faça")
    assert spend.subscription_for("codex") == 1


def test_nao_conta_cota_quando_provider_none(tmp_path):
    llm = _LLM([LLMReply("feito", [], None, Usage(100, 10, 0.0), provider=None)])
    spend = Spend()
    loop = AgentLoop(llm, EventLog(tmp_path, echo=False), spend, Budget(), depth=0)
    loop.run(_profile(), ToolRegistry(), "faça")
    assert spend.subscription_calls == {}


def test_emite_budget_warning_para_cada_limiar_cruzado(tmp_path):
    # Um único reply cujo usage já cruza os dois limiares suaves.
    llm = _LLM([LLMReply("fim", [], None, Usage(500, 0, 0.50), provider=None)])
    spend = Spend()
    loop = AgentLoop(llm, EventLog(tmp_path, echo=False), spend,
                     Budget(warn_usd=0.30, warn_tokens=200), depth=0)
    loop.run(_profile(), ToolRegistry(), "faça")
    kinds = [(e["kind"], e.get("limit")) for e in _events(tmp_path)]
    assert ("budget_warning", "warn_usd") in kinds
    assert ("budget_warning", "warn_tokens") in kinds


def test_budget_warning_nao_repete_o_mesmo_limiar(tmp_path):
    # Dois replies com tool_calls forçam 2 iterações; o aviso de warn_usd só sai 1x.
    tc = [{"id": "1", "name": "noop", "arguments": "{}"}]
    llm = _LLM([
        LLMReply(None, tc, None, Usage(400, 0, 0.40), provider=None),
        LLMReply("fim", [], None, Usage(50, 0, 0.05), provider=None),
    ])
    reg = ToolRegistry()
    reg.add(Tool("noop", "no-op", {"type": "object", "properties": {}}, lambda: "ok"))
    spend = Spend()
    loop = AgentLoop(llm, EventLog(tmp_path, echo=False), spend,
                     Budget(warn_usd=0.30), depth=0)
    loop.run(_profile(), reg, "faça")
    warns = [e for e in _events(tmp_path)
             if e["kind"] == "budget_warning" and e.get("limit") == "warn_usd"]
    assert len(warns) == 1
