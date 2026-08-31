from __future__ import annotations

import pytest

from harness.kernel.budget import Budget, BudgetExceeded, Spend
from harness.kernel.llm import Usage


def test_cota_por_provedor_e_independente():
    b = Budget(max_subscription_calls={"codex": 2, "claude": 5})
    s = Spend()
    s.bump_subscription("codex")
    s.bump_subscription("codex")
    with pytest.raises(BudgetExceeded) as exc:
        s.check(b)
    assert exc.value.limit == "max_subscription_calls[codex]"
    # claude intacto
    s2 = Spend()
    s2.bump_subscription("claude")
    s2.check(b)  # não levanta


def test_int_no_construtor_vira_default():
    b = Budget(max_subscription_calls=3)
    assert b.max_subscription_calls == {"_default": 3}
    assert b.cap_for("qualquer") == 3
    s = Spend()
    for _ in range(3):
        s.bump_subscription("gemini")
    with pytest.raises(BudgetExceeded):
        s.check(b)


def test_provedor_sem_teto_nao_bloqueia():
    b = Budget(max_subscription_calls={"codex": 1})
    s = Spend()
    for _ in range(10):
        s.bump_subscription("claude")   # sem teto para claude, sem _default
    s.check(b)  # não levanta


def test_child_fatia_a_cota_pela_metade():
    parent = Budget(max_subscription_calls={"codex": 6, "claude": 3})
    child = parent.child(0.3)
    assert child.max_subscription_calls == {"codex": 3, "claude": 1}


def test_avisos_suaves_nao_param_e_reportam_o_limiar_cruzado():
    b = Budget(max_usd=1.0, warn_usd=0.30, max_tokens=1000, warn_tokens=400)
    s = Spend()
    s.add_llm(Usage(200, 100, 0.10))
    assert s.warnings(b) == []
    s.add_llm(Usage(300, 200, 0.25))   # usd=0.35 > 0.30 ; tokens=800 > 400
    assert set(s.warnings(b)) == {"warn_usd", "warn_tokens"}
    s.check(b)  # nenhum teto RÍGIDO cruzado → não levanta


def test_warn_zero_desliga_o_aviso():
    b = Budget(warn_usd=0.0, warn_tokens=0)
    s = Spend()
    s.add_llm(Usage(10_000, 10_000, 5.0))
    assert s.warnings(b) == []
