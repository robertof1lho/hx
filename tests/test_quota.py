from __future__ import annotations

from harness.kernel.quota import provider_for

QMAP = {"gpt-*": "codex", "claude-*": "claude", "gemini-*": "gemini"}


def test_glob_casa_prefixo():
    assert provider_for("gpt-5.5", QMAP) == "codex"
    assert provider_for("claude-sonnet-5", QMAP) == "claude"
    assert provider_for("gemini-2.5-flash", QMAP) == "gemini"


def test_sem_match_devolve_none():
    assert provider_for("mistral-large", QMAP) is None


def test_mapa_vazio_devolve_none():
    assert provider_for("gpt-5.5", {}) is None


def test_primeiro_match_vence_na_ordem_do_dict():
    ordered = {"gpt-5.5": "exato", "gpt-*": "curinga"}
    assert provider_for("gpt-5.5", ordered) == "exato"
