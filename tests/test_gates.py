from __future__ import annotations

from harness.validation.gates import run_gates


def test_para_no_primeiro_portao_que_falha(tmp_path):
    gates = [
        {"name": "ok", "cmd": "true"},
        {"name": "falha", "cmd": "echo boom >&2; false"},
        {"name": "nunca_roda", "cmd": "true"},
    ]
    rep = run_gates(gates, tmp_path)
    assert not rep.passed
    assert [r.name for r in rep.results] == ["ok", "falha"]
    assert "boom" in rep.feedback()


def test_portao_desabilitado_conta_como_skip(tmp_path):
    rep = run_gates([{"name": "tipos", "cmd": "false", "enabled": False}], tmp_path)
    assert rep.passed
    assert "tipos=skip" in rep.summary()
