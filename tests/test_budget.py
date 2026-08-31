from __future__ import annotations

import pytest

from harness.kernel.budget import Budget, BudgetExceeded, Spend
from harness.kernel.llm import Usage


def test_circuit_breaker_dispara_por_custo():
    b = Budget(max_usd=0.10)
    s = Spend()
    s.add_llm(Usage(100, 50, 0.09))
    s.check(b)  # ainda dentro
    s.add_llm(Usage(100, 50, 0.02))
    with pytest.raises(BudgetExceeded) as exc:
        s.check(b)
    assert exc.value.limit == "max_usd"


def test_circuit_breaker_dispara_por_chamadas():
    b = Budget(max_llm_calls=2)
    s = Spend()
    for _ in range(2):
        s.add_llm(Usage(10, 10, 0.0))
    with pytest.raises(BudgetExceeded):
        s.check(b)


def test_subagente_recebe_fatia_menor_e_nao_pode_recursar_infinito():
    parent = Budget(max_usd=1.0, max_subagent_depth=2)
    child = parent.child(0.3)
    assert child.max_usd == 0.3
    assert child.max_subagent_depth == 1
    assert child.max_correction_loops == 0
    assert child.child(0.3).max_subagent_depth == 0
