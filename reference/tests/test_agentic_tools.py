"""A única garantia que o modo agêntico mantém em código: commit nunca passa sem
validação verde. Estes testes provam isso sem depender de nenhum LLM."""
from __future__ import annotations

import subprocess

import pytest

from harness.kernel.events import EventLog
from harness.tools import agentic


class FakeCfg:
    def __init__(self, project_root, gates):
        self.project_root = project_root
        self.gates = gates


@pytest.fixture()
def repo(tmp_path):
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    subprocess.run(["git", "config", "user.email", "t@t.com"], cwd=tmp_path, check=True)
    subprocess.run(["git", "config", "user.name", "t"], cwd=tmp_path, check=True)
    (tmp_path / "a.txt").write_text("x", encoding="utf-8")
    return tmp_path


def test_commit_e_recusado_se_a_validacao_falha_e_nao_faz_git_commit(repo):
    cfg = FakeCfg(repo, [{"name": "sempre_falha", "cmd": "false"}])
    tools = {t.name: t for t in agentic.make_tools(cfg, EventLog(repo, echo=False))}
    out = tools["commit"].fn(message="tentativa")
    assert out.startswith("RECUSADO")
    log = subprocess.run(["git", "log", "--oneline"], cwd=repo, capture_output=True, text=True, check=False)
    assert log.stdout.strip() == "", "nenhum commit deveria existir"


def test_commit_funciona_quando_a_validacao_passa(repo):
    cfg = FakeCfg(repo, [{"name": "ok", "cmd": "true"}])
    tools = {t.name: t for t in agentic.make_tools(cfg, EventLog(repo, echo=False))}
    out = tools["commit"].fn(message="ok: primeira entrega")
    assert out.startswith("ok:")
    log = subprocess.run(["git", "log", "--oneline"], cwd=repo, capture_output=True, text=True, check=False)
    assert "primeira entrega" in log.stdout


def test_run_validation_nunca_commita_mesmo_quando_passa(repo):
    cfg = FakeCfg(repo, [{"name": "ok", "cmd": "true"}])
    tools = {t.name: t for t in agentic.make_tools(cfg, EventLog(repo, echo=False))}
    out = tools["run_validation"].fn()
    assert out.startswith("ok:")
    log = subprocess.run(["git", "log", "--oneline"], cwd=repo, capture_output=True, text=True, check=False)
    assert log.stdout.strip() == "", "run_validation não pode commitar"


def test_commit_nao_tem_como_ser_chamado_sem_rodar_gates_primeiro(repo, monkeypatch):
    """Garante a propriedade estrutural: não existe um caminho de código dentro de
    `commit` que chegue ao `git commit` sem antes ter chamado run_gates()."""
    chamadas = []
    import harness.tools.agentic as mod
    original = mod.run_gates

    def spy(*a, **kw):
        chamadas.append(True)
        return original(*a, **kw)

    monkeypatch.setattr(mod, "run_gates", spy)
    cfg = FakeCfg(repo, [{"name": "ok", "cmd": "true"}])
    tools = {t.name: t for t in agentic.make_tools(cfg, EventLog(repo, echo=False))}
    tools["commit"].fn(message="x")
    assert chamadas, "run_gates precisa ter sido chamado antes do commit"
