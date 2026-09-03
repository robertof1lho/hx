"""Compactação: gatilho determinístico, corte só em fronteira de turno completo,
resumo contabilizado no Spend. A propriedade mais importante é estrutural: nunca
separar um tool_call do seu tool_result, ou a próxima chamada à API quebra."""
from __future__ import annotations

from harness.kernel.budget import Spend
from harness.kernel.compaction import CompactionConfig, compact, needs_compaction, turn_boundaries
from harness.kernel.events import EventLog
from harness.kernel.llm import LLMReply, Usage


class FakeSummarizer:
    default_model = "fake/summarizer"

    def __init__(self, summary="resumo denso"):
        self.summary = summary
        self.calls = 0

    def complete(self, messages, tools=None, model=None):
        self.calls += 1
        return LLMReply(content=self.summary, tool_calls=[], raw=None,
                        usage=Usage(1000, 50, 0.0002))


def _turn(i: int, with_tool: bool = True) -> list[dict]:
    """Um turno = 1 assistant (+ tool_calls) + 1 tool_result, como o loop real produz."""
    asst = {"role": "assistant", "content": None,
           "tool_calls": [{"id": f"c{i}", "type": "function",
                           "function": {"name": "grep", "arguments": "{}"}}]
           if with_tool else []}
    if not with_tool:
        return [{"role": "assistant", "content": f"resposta final {i}", "tool_calls": []}]
    tool = {"role": "tool", "tool_call_id": f"c{i}", "name": "grep", "content": f"resultado {i}"}
    return [asst, tool]


def _build_messages(n_turns: int) -> list[dict]:
    msgs = [{"role": "system", "content": "prompt do sistema"},
           {"role": "user", "content": "tarefa original"}]
    for i in range(n_turns):
        msgs.extend(_turn(i))
    return msgs


def _valida_pares_tool_call(messages: list[dict]) -> None:
    """Garante a propriedade estrutural: todo tool_call tem seu tool_result logo em
    seguida, e todo tool_result tem um tool_call correspondente antes dele."""
    pendentes: set[str] = set()
    for m in messages:
        if m.get("role") == "assistant" and m.get("tool_calls"):
            assert not pendentes, "novo turno começou com tool_calls pendentes do anterior"
            pendentes = {c["id"] for c in m["tool_calls"]}
        elif m.get("role") == "tool":
            assert m["tool_call_id"] in pendentes, "tool_result órfão, sem tool_call correspondente"
            pendentes.discard(m["tool_call_id"])
    assert not pendentes, "tool_call sem tool_result — a próxima chamada à API quebraria"


def test_abaixo_do_teto_nao_dispara():
    cfg = CompactionConfig(threshold_tokens=200_000)
    assert not needs_compaction(50_000, cfg)


def test_acima_do_teto_dispara():
    cfg = CompactionConfig(threshold_tokens=200_000)
    assert needs_compaction(250_000, cfg)


def test_desligado_nunca_dispara():
    cfg = CompactionConfig(enabled=False, threshold_tokens=1)
    assert not needs_compaction(999_999, cfg)


def test_turn_boundaries_aponta_para_cada_assistant():
    messages = _build_messages(3)
    b = turn_boundaries(messages[2:])  # mesma fatia que compact() usa internamente
    assert len(b) == 3


def test_compact_preserva_cabeca_system_e_tarefa(tmp_path):
    messages = _build_messages(10)
    cfg = CompactionConfig(keep_last_turns=3)
    log = EventLog(tmp_path, echo=False)
    out = compact(messages, FakeSummarizer(), Spend(), cfg, log, default_model="x")
    assert out[0] == messages[0]
    assert out[1] == messages[1]


def test_compact_preserva_os_ultimos_n_turnos_verbatim(tmp_path):
    messages = _build_messages(10)
    cfg = CompactionConfig(keep_last_turns=3)
    log = EventLog(tmp_path, echo=False)
    out = compact(messages, FakeSummarizer(), Spend(), cfg, log, default_model="x")
    # os 3 últimos turnos originais devem aparecer intactos no fim
    cauda_original = messages[-6:]  # 3 turnos * 2 mensagens cada
    assert out[-6:] == cauda_original


def test_compact_nunca_separa_tool_call_de_tool_result(tmp_path):
    messages = _build_messages(15)
    cfg = CompactionConfig(keep_last_turns=4)
    log = EventLog(tmp_path, echo=False)
    out = compact(messages, FakeSummarizer(), Spend(), cfg, log, default_model="x")
    _valida_pares_tool_call(out)


def test_compact_encolhe_a_lista_de_mensagens(tmp_path):
    messages = _build_messages(20)  # 2 (cabeça) + 40 = 42 mensagens
    cfg = CompactionConfig(keep_last_turns=5)
    log = EventLog(tmp_path, echo=False)
    out = compact(messages, FakeSummarizer(), Spend(), cfg, log, default_model="x")
    assert len(out) < len(messages)
    assert any("resumo de" in str(m.get("content", "")) for m in out)


def test_compact_contabiliza_a_chamada_de_resumo_no_spend(tmp_path):
    messages = _build_messages(10)
    cfg = CompactionConfig(keep_last_turns=2)
    spend = Spend()
    log = EventLog(tmp_path, echo=False)
    compact(messages, FakeSummarizer(), spend, cfg, log, default_model="x")
    assert spend.llm_calls == 1
    assert spend.input_tokens == 1000


def test_compact_nao_faz_nada_se_ja_esta_tudo_na_cauda(tmp_path):
    messages = _build_messages(3)
    cfg = CompactionConfig(keep_last_turns=10)
    log = EventLog(tmp_path, echo=False)
    fake = FakeSummarizer()
    out = compact(messages, fake, Spend(), cfg, log, default_model="x")
    assert out == messages
    assert fake.calls == 0, "não deveria ter chamado o resumidor à toa"


def test_loop_compacta_sozinho_quando_ultrapassa_o_teto(tmp_path):
    """Ponta a ponta: o AgentLoop detecta o teto sozinho e compacta antes da
    próxima chamada, sem que ninguém precise pedir."""
    from harness.kernel.loop import AgentLoop
    from harness.subagents.profiles import AgentProfile
    from harness.tools import Tool, ToolRegistry

    def grep(**kw):
        return "achou algo"

    tools = ToolRegistry([Tool("grep", "busca", {"type": "object", "properties": {}}, grep)])
    profile = AgentProfile("main", "d", None, ["grep"], "prompt", max_iterations=8)

    class ScriptedLLM:
        default_model = "fake"

        def __init__(self):
            self.calls = []

        def complete(self, messages, tools=None, model=None):
            self.calls.append(len(messages))
            # primeiras 3 chamadas: tokens altos (força o gatilho); resto: baixo
            n = len(self.calls)
            if n <= 3:
                return LLMReply(None, [{"id": f"c{n}", "name": "grep", "arguments": "{}"}],
                               None, Usage(300_000, 50, 0.01))
            return LLMReply("terminei", [], None, Usage(500, 50, 0.001))

    from harness.kernel.budget import Budget
    llm = ScriptedLLM()
    spend = Spend()
    log = EventLog(tmp_path, echo=False)
    cfg = CompactionConfig(threshold_tokens=200_000, keep_last_turns=1)
    loop = AgentLoop(llm, log, spend, Budget(max_tokens=10_000_000, max_usd=100),
                     compaction=cfg)
    result = loop.run(profile, tools, "tarefa")

    assert result.ok
    # a compactação de fato reduziu o tamanho enviado numa das chamadas seguintes
    assert min(llm.calls[2:]) < max(llm.calls[:3])
