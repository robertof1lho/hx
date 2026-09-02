from __future__ import annotations

from harness.config import Config


def _write(tmp_path, body: str):
    (tmp_path / "config.toml").write_text(body, encoding="utf-8")
    return Config.load(tmp_path)


def test_secoes_novas_com_defaults(tmp_path):
    cfg = _write(tmp_path, "[models]\nmain='gpt-5.5'\n")
    assert cfg.llm["base_url"].startswith("http://127.0.0.1:8317")
    assert cfg.llm["api_key_env"] == "HX_PROXY_KEY"
    assert cfg.prices == {}
    assert cfg.quota == {}
    assert cfg.observability["enabled"] is False


def test_le_prices_quota_e_observability(tmp_path):
    cfg = _write(tmp_path, """
[llm]
base_url = "http://localhost:9999/v1"
api_key_env = "MINHA_CHAVE"

[prices]
"gpt-5.5" = { input = 1.25, output = 10.0 }

[quota]
"gpt-*" = "codex"

[observability]
enabled = true
host_env = "LANGFUSE_HOST"
""")
    assert cfg.llm["base_url"] == "http://localhost:9999/v1"
    assert cfg.prices["gpt-5.5"] == {"input": 1.25, "output": 10.0}
    assert cfg.quota == {"gpt-*": "codex"}
    assert cfg.observability["enabled"] is True


def test_budget_aceita_tabela_inline_de_cota(tmp_path):
    cfg = _write(tmp_path, """
[budget]
max_subscription_calls = { codex = 3, claude = 3, gemini = 3 }
warn_usd = 0.30
""")
    assert cfg.budget.max_subscription_calls == {"codex": 3, "claude": 3, "gemini": 3}
    assert cfg.budget.warn_usd == 0.30
