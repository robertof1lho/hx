from __future__ import annotations

import pytest

pytest.importorskip("rich")

from harness.orchestrator.session import SendResult
from harness.tui.render import event_to_text, result_summary


def _plain(s: str) -> str:
    from rich.text import Text
    return Text.from_markup(s).plain if s else ""


def test_tool_call_vira_linha_curta():
    out = event_to_text({"kind": "tool_call", "tool": "grep",
                         "args": '{"pattern":"def foo"}', "result": "..."})
    assert "grep" in _plain(out)


def test_llm_call_e_agent_start_de_subagente_aparecem():
    assert event_to_text({"kind": "agent_start", "agent": "researcher", "depth": 1,
                          "model": "gpt-5.5", "tools": []}) is not None
    assert event_to_text({"kind": "llm_call", "agent": "manager", "iteration": 3,
                          "model": "gpt-5.5"}) is not None


def test_eventos_ruidosos_sao_ocultados():
    assert event_to_text({"kind": "run_start", "task": "x"}) is None
    assert event_to_text({"kind": "session_open"}) is None


def test_budget_warning_e_validation_aparecem():
    assert "warn_usd" in _plain(event_to_text(
        {"kind": "budget_warning", "limit": "warn_usd", "usd": 0.31, "tokens": 1}))
    assert "test" in _plain(event_to_text(
        {"kind": "validation", "summary": "sintaxe=ok | testes=FALHOU", "passed": False}))


def test_steering_injected_confirma_na_tela():
    out = _plain(event_to_text({"kind": "steering_injected", "text": "use regex"}))
    assert "use regex" in out


def test_result_summary_mostra_outcome_e_gates():
    s = _plain(result_summary(SendResult("halted_max_corrections",
                                         gate_summary="sintaxe=ok | testes=FALHOU")))
    assert "halted_max_corrections" in s and "testes=FALHOU" in s
