"""O caminho da assinatura, testado sem invocar o Claude Code de verdade."""
from __future__ import annotations

import json
import subprocess
from types import SimpleNamespace

import pytest

from harness.kernel.budget import Budget, Spend
from harness.kernel.events import EventLog
from harness.kernel.runners import ApiClaudeRunner, ClaudeAgentRunner
from harness.subagents.profiles import AgentProfile


@pytest.fixture()
def perfil():
    return AgentProfile(name="reviewer", description="d", model=None,
                        tools=["Read", "Bash(git diff *)"],
                        system_prompt="revise", runtime="claude_agent")


def _fake_run(captura, payload, returncode=0):
    def run(cmd, **kwargs):
        captura.append(cmd)
        return SimpleNamespace(returncode=returncode,
                               stdout=json.dumps(payload), stderr="")
    return run


def test_monta_o_comando_sem_bare_e_com_prompt_do_perfil(monkeypatch, tmp_path, perfil):
    cmds = []
    monkeypatch.setattr(subprocess, "run",
                        _fake_run(cmds, {"result": "APROVADO", "total_cost_usd": 0.12,
                                         "num_turns": 4, "session_id": "s1"}))
    monkeypatch.setattr("shutil.which", lambda _: "/usr/bin/claude")
    spend = Spend()
    r = ClaudeAgentRunner(EventLog(tmp_path, echo=False), spend, Budget())
    res = r.run(perfil, None, "revise o diff")

    cmd = cmds[0]
    assert res.ok and res.output == "APROVADO"
    assert "--bare" not in cmd, "bare mode ignoraria o login da assinatura"
    assert cmd[:4] == ["claude", "-p", "revise o diff", "--output-format"]
    assert "--append-system-prompt" in cmd and "revise" in cmd
    assert "Read,Bash(git diff *)" in cmd


def test_assinatura_consome_cota_e_nao_o_teto_em_dolar(monkeypatch, tmp_path, perfil):
    monkeypatch.setattr(subprocess, "run",
                        _fake_run([], {"result": "ok", "total_cost_usd": 0.90}))
    monkeypatch.setattr("shutil.which", lambda _: "/usr/bin/claude")
    spend = Spend()
    ClaudeAgentRunner(EventLog(tmp_path, echo=False), spend, Budget()).run(perfil, None, "t")

    assert spend.subscription_for("claude") == 1
    assert spend.usd == 0.0, "na assinatura não há cobrança por token"
    assert spend.usd_equivalent == pytest.approx(0.90)
    spend.check(Budget(max_usd=0.50))  # não estoura o teto em dólar


def test_cota_de_assinatura_esgotada_bloqueia_antes_de_invocar(monkeypatch, tmp_path, perfil):
    chamou = []
    monkeypatch.setattr(subprocess, "run", _fake_run(chamou, {"result": "x"}))
    spend = Spend()
    spend.subscription_calls = {"claude": 3}
    res = ClaudeAgentRunner(EventLog(tmp_path, echo=False), spend,
                            Budget(max_subscription_calls=3)).run(perfil, None, "t")
    assert not res.ok and res.reason == "subscription_quota_exceeded"
    assert chamou == [], "não pode gastar cota depois do teto"


def test_runtime_claude_api_vira_fatura_em_dolar(monkeypatch, tmp_path, perfil):
    monkeypatch.setattr(subprocess, "run",
                        _fake_run([], {"result": "ok", "total_cost_usd": 0.20}))
    monkeypatch.setattr("shutil.which", lambda _: "/usr/bin/claude")
    spend = Spend()
    ApiClaudeRunner(EventLog(tmp_path, echo=False), spend, Budget()).run(perfil, None, "t")
    assert spend.usd == pytest.approx(0.20)
    assert spend.subscription_for("claude") == 0


def test_claude_ausente_falha_de_forma_legivel(monkeypatch, tmp_path, perfil):
    monkeypatch.setattr("shutil.which", lambda _: None)
    res = ClaudeAgentRunner(EventLog(tmp_path, echo=False), Spend(), Budget()).run(
        perfil, None, "t")
    assert not res.ok and res.reason == "claude_cli_missing"
