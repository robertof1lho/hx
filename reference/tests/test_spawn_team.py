"""spawn_team: map-reduce real (ThreadPoolExecutor) sobre trabalhadores nomeados,
sem comunicação direta entre eles — só o gerente vê os relatórios agregados."""
from __future__ import annotations

import json
import threading

from harness.kernel.budget import Budget
from harness.kernel.events import EventLog
from harness.kernel.loop import AgentResult
from harness.subagents.profiles import AgentProfile
from harness.tools import team


def _profiles():
    return {
        "worker_a": AgentProfile("worker_a", "d", None, [], "prompt a", runtime="model"),
        "worker_b": AgentProfile("worker_b", "d", None, [], "prompt b", runtime="model"),
    }


class FakeRunner:
    """Simula um AgentLoop.run() sem LLM nenhum: prova que spawn_team roda em
    paralelo de verdade (contador de concorrência simultânea > 1)."""
    concurrent_now = 0
    concurrent_max = 0
    _lock = threading.Lock()

    def __init__(self, profile, tools, task, extra_context=""):
        pass

    def run(self, profile, tools, task, extra_context=""):
        with FakeRunner._lock:
            FakeRunner.concurrent_now += 1
            FakeRunner.concurrent_max = max(FakeRunner.concurrent_max, FakeRunner.concurrent_now)
        import time
        time.sleep(0.05)
        with FakeRunner._lock:
            FakeRunner.concurrent_now -= 1
        return AgentResult(True, f"feito por {profile.name}: {task}", 1)


def _make_spawn_team(tmp_path, profiles):
    log = EventLog(tmp_path, echo=False)
    budget = Budget(max_subagent_depth=2)

    def runner_factory(profile, depth, fraction):
        return FakeRunner(profile, None, None)

    tool = team.make_tools(
        log=log, budget=budget, depth=0, profiles=profiles, tool_registry=None,
        skills_tools=[], runner_factory=runner_factory,
        with_eager_skills=lambda p: p,
    )[0]
    return tool


def test_spawn_team_roda_de_verdade_em_paralelo(tmp_path):
    FakeRunner.concurrent_max = 0
    tool = _make_spawn_team(tmp_path, _profiles())
    assignments = json.dumps([
        {"agent": "worker_a", "task": "parte 1"},
        {"agent": "worker_b", "task": "parte 2"},
    ])
    out = tool.fn(assignments=assignments)
    assert FakeRunner.concurrent_max >= 2, "as duas tarefas deveriam se sobrepor no tempo"
    assert "worker_a" in out and "worker_b" in out
    assert "parte 1" in out and "parte 2" in out


def test_spawn_team_agrega_todos_os_relatorios(tmp_path):
    tool = _make_spawn_team(tmp_path, _profiles())
    assignments = json.dumps([{"agent": "worker_a", "task": "x"},
                              {"agent": "worker_b", "task": "y"}])
    out = tool.fn(assignments=assignments)
    assert "feito por worker_a" in out
    assert "feito por worker_b" in out


def test_spawn_team_recusa_agente_inexistente_sem_derrubar_os_outros(tmp_path):
    tool = _make_spawn_team(tmp_path, _profiles())
    assignments = json.dumps([{"agent": "fantasma", "task": "x"},
                              {"agent": "worker_a", "task": "y"}])
    out = tool.fn(assignments=assignments)
    assert "ERRO: agente 'fantasma' não existe" in out
    assert "feito por worker_a" in out


def test_spawn_team_json_invalido_retorna_erro_legivel(tmp_path):
    tool = _make_spawn_team(tmp_path, _profiles())
    out = tool.fn(assignments="não é json")
    assert out.startswith("ERRO")


def test_spawn_team_respeita_profundidade_maxima(tmp_path):
    log = EventLog(tmp_path, echo=False)
    budget = Budget(max_subagent_depth=1)
    tool = team.make_tools(
        log=log, budget=budget, depth=1, profiles=_profiles(), tool_registry=None,
        skills_tools=[], runner_factory=lambda p, d, f: FakeRunner(p, None, None),
        with_eager_skills=lambda p: p,
    )[0]
    out = tool.fn(assignments=json.dumps([{"agent": "worker_a", "task": "x"}]))
    assert out.startswith("BLOQUEADO")
