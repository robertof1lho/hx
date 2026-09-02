from __future__ import annotations

from harness.kernel.budget import Budget, Spend
from harness.kernel.events import EventLog
from harness.kernel.llm import LLMReply, Usage
from harness.kernel.loop import AgentLoop
from harness.orchestrator.session import AgentSession, Channel, SendResult
from harness.subagents.profiles import AgentProfile
from harness.tools import Tool, ToolRegistry


class _LLM:
    default_model = "m"

    def __init__(self, script):
        self.script = list(script)
        self.calls = 0

    def complete(self, messages, tools=None, model=None, *, on_chunk=None):
        self.calls += 1
        return self.script.pop(0)


def _profile():
    return AgentProfile(name="manager", description="d", model=None, tools=[],
                        system_prompt="s", max_iterations=20)


def _make_session(tmp_path, llm, *, gates=None, mutating_tool=False, max_corrections=3,
                  system_prompt="", context=""):
    reg = ToolRegistry()
    reg.add(Tool("touch", "d", {"type": "object", "properties": {}},
                 lambda: "ok", mutates=mutating_tool))
    log = EventLog(tmp_path, echo=False)
    ch = Channel()

    def factory(cancel, on_chunk, steering):
        return AgentLoop(llm, log, Spend(), Budget(), cancel=cancel,
                         on_chunk=on_chunk, steering=steering)

    sess = AgentSession(factory, gates or [], tmp_path, ch,
                        system_prompt=system_prompt, context=context,
                        max_corrections=max_corrections)
    sess._profile, sess._tools = _profile(), reg
    return sess, ch


def test_messages_sobrevive_entre_send(tmp_path):
    llm = _LLM([LLMReply("primeiro", [], None, Usage(1, 1, 0.0)),
                LLMReply("segundo", [], None, Usage(1, 1, 0.0))])
    sess, _ = _make_session(tmp_path, llm)
    sess.send("oi")
    n_apos_1 = len(sess.messages)
    sess.send("de novo")
    assert len(sess.messages) > n_apos_1
    assert any(m["content"] == "oi" for m in sess.messages)
    assert any(m["content"] == "de novo" for m in sess.messages)


def test_send_sem_mutacao_nao_roda_gates(tmp_path):
    llm = _LLM([LLMReply("nada mudou", [], None, Usage(1, 1, 0.0))])
    gates = [{"name": "sempre_falha", "cmd": "false"}]
    sess, _ = _make_session(tmp_path, llm, gates=gates, mutating_tool=False)
    res = sess.send("oi")
    assert res.outcome == "settled"
    assert res.gate_summary is None


def test_send_com_mutacao_roda_gates_e_recorre_ate_o_teto(tmp_path):
    # cada turno: 1 tool call mutante + 1 resposta. gate sempre falha.
    tc = [{"id": "1", "name": "touch", "arguments": "{}"}]
    script = []
    for _ in range(5):
        script += [LLMReply(None, tc, None, Usage(1, 1, 0.0)),
                   LLMReply("ok", [], None, Usage(1, 1, 0.0))]
    llm = _LLM(script)
    gates = [{"name": "sempre_falha", "cmd": "false"}]
    sess, _ = _make_session(tmp_path, llm, gates=gates, mutating_tool=True,
                            max_corrections=2)
    res = sess.send("mexe em algo")
    assert res.outcome == "halted_max_corrections"
    assert "sempre_falha" in (res.gate_summary or "")
    assert any("[validação falhou]" in m["content"]
               for m in sess.messages if m["role"] == "user")


def test_seeding_system_prompt_e_context_so_no_primeiro_send(tmp_path):
    llm = _LLM([LLMReply("assentou", [], None, Usage(1, 1, 0.0)),
                LLMReply("assentou de novo", [], None, Usage(1, 1, 0.0))])
    sess, _ = _make_session(tmp_path, llm, system_prompt="s", context="ctx")

    sess.send("primeira")
    assert sess.messages[0] == {"role": "system", "content": "s"}
    assert sess.messages[1]["role"] == "user"
    assert sess.messages[1]["content"] == "ctx\n\nprimeira"

    sess.send("segunda")
    # system NÃO re-semeado, context NÃO re-prefixado:
    assert [m for m in sess.messages if m["role"] == "system"] == \
        [{"role": "system", "content": "s"}]
    assert any(m == {"role": "user", "content": "segunda"} for m in sess.messages)


def test_channel_transporta_os_tres_tipos(tmp_path):
    ch = Channel()
    ch.put_event({"kind": "x"})
    ch.put_chunk("txt")
    ch.put_result(SendResult("settled"))
    assert ch.get()[0] == "event"
    assert ch.get() == ("chunk", "txt")
    assert ch.get()[0] == "send_result"
