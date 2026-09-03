"""Ponta a ponta do modo agêntico: sem máquina de estados, o próprio 'manager'
decide pesquisar, delegar, validar e commitar. Mesmo assim, roda 100% offline."""
from __future__ import annotations

import json

import pytest

from harness.config import Config
from harness.kernel.llm import LLMReply, Usage
from harness.orchestrator.machine import Orchestrator


class FakeLLM:
    def __init__(self, script):
        self.default_model = "fake/manager"
        self.script = list(script)
        self.calls = []

    def complete(self, messages, tools=None, model=None):
        self.calls.append(model or self.default_model)
        step = self.script.pop(0)
        return LLMReply(content=step.get("content"), tool_calls=step.get("tool_calls", []),
                        raw=None, usage=Usage(500, 100, 0.0005))


def _call(cid, name, **args):
    return {"id": cid, "name": name, "arguments": json.dumps(args)}


@pytest.fixture()
def projeto(tmp_path):
    import subprocess
    subprocess.run(["git", "init", "-q"], cwd=tmp_path, check=True)
    subprocess.run(["git", "config", "user.email", "t@t.com"], cwd=tmp_path, check=True)
    subprocess.run(["git", "config", "user.name", "t"], cwd=tmp_path, check=True)

    agents = tmp_path / ".ai" / "agents"; agents.mkdir(parents=True)
    for nome, tools in [
        ("manager", "read_file, delegate, spawn_team, run_validation, commit, note_append"),
        ("implementer", "write_file"),
    ]:
        (agents / f"{nome}.md").write_text(
            f"---\nname: {nome}\ndescription: d\ntools: {tools}\n---\nprompt de {nome}\n",
            encoding="utf-8")
    (tmp_path / "config.toml").write_text(
        '[models]\nmain="fake"\n'
        '[[validation.gates]]\nname="feito"\ncmd="test -f feito.txt"\n',
        encoding="utf-8")
    return tmp_path


def test_manager_delega_valida_e_commita_sem_maquina_de_estados(projeto):
    fake = FakeLLM([
        # manager decide delegar a implementação
        {"tool_calls": [_call("1", "delegate", agent="implementer",
                              task="crie feito.txt")]},
        # implementer (chamado dentro do delegate) escreve o arquivo
        {"tool_calls": [_call("2", "write_file", path="feito.txt", content="ok")]},
        {"content": "feito.txt criado"},
        # manager confere antes de commitar
        {"tool_calls": [_call("3", "run_validation")]},
        # manager decide commitar
        {"tool_calls": [_call("4", "commit", message="feat: cria feito.txt")]},
        # manager encerra (sem tool_calls)
        {"content": "Tarefa concluída: feito.txt criado e commitado."},
    ])
    orch = Orchestrator(Config.load(projeto), echo=False)
    orch.llm = fake
    orch.registry = orch._build_registry()

    summary = orch.run_agentic("crie o arquivo feito.txt")

    assert summary["outcome"] == "completed"
    assert (projeto / "feito.txt").exists()
    import subprocess
    log = subprocess.run(["git", "log", "--oneline"], cwd=projeto,
                         capture_output=True, text=True, check=False)
    assert "cria feito.txt" in log.stdout
    assert "manager_iterations" in summary
    assert summary["spend"]["llm_calls"] == 6


def test_manager_nao_commita_se_nao_chamar_commit(projeto):
    fake = FakeLLM([
        {"tool_calls": [_call("1", "run_validation")]},
        {"content": "ainda não está pronto, vou parar por aqui"},
    ])
    orch = Orchestrator(Config.load(projeto), echo=False)
    orch.llm = fake
    orch.registry = orch._build_registry()
    orch.run_agentic("tarefa qualquer")

    import subprocess
    log = subprocess.run(["git", "log", "--oneline"], cwd=projeto,
                         capture_output=True, text=True, check=False)
    assert log.stdout.strip() == "", "sem chamar commit, nada deveria ser commitado"


def test_rede_de_seguranca_agentica_e_mais_generosa_que_o_orcamento_normal(projeto):
    cfg = Config.load(projeto)
    assert cfg.budget_agentic.max_usd > cfg.budget.max_usd
    assert cfg.budget_agentic.max_llm_calls > cfg.budget.max_llm_calls
