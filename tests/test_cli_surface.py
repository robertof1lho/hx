from __future__ import annotations

from harness import cli


def test_hx_run_continua_headless(monkeypatch, tmp_path, capsys):
    chamou = {}
    monkeypatch.setattr(cli, "Orchestrator",
                        lambda cfg, **kw: _FakeOrch(chamou))
    (tmp_path / "config.toml").write_text("[models]\nmain='m'\n", encoding="utf-8")
    rc = cli.main(["run", "faça algo", "--root", str(tmp_path)])
    assert chamou.get("run") == "faça algo"
    assert rc == 0


def test_hx_headless_flag_usa_o_mesmo_caminho(monkeypatch, tmp_path):
    chamou = {}
    monkeypatch.setattr(cli, "Orchestrator", lambda cfg, **kw: _FakeOrch(chamou))
    (tmp_path / "config.toml").write_text("[models]\nmain='m'\n", encoding="utf-8")
    rc = cli.main(["--headless", "faça algo", "--root", str(tmp_path)])
    assert chamou.get("run") == "faça algo"
    assert rc == 0


def test_hx_sem_args_chama_a_tui(monkeypatch, tmp_path):
    chamou = {}
    monkeypatch.setattr(cli, "_run_tui_or_hint",
                        lambda cfg, initial: chamou.setdefault("tui", initial) or 0)
    (tmp_path / "config.toml").write_text("[models]\nmain='m'\n", encoding="utf-8")
    rc = cli.main(["--root", str(tmp_path)])
    assert "tui" in chamou
    assert rc == 0


def test_hx_texto_solto_semeia_a_tui(monkeypatch, tmp_path):
    chamou = {}
    monkeypatch.setattr(cli, "_run_tui_or_hint",
                        lambda cfg, initial: chamou.setdefault("tui", initial) or 0)
    (tmp_path / "config.toml").write_text("[models]\nmain='m'\n", encoding="utf-8")
    cli.main(["resolva o bug X", "--root", str(tmp_path)])
    assert chamou["tui"] == "resolva o bug X"


class _FakeOrch:
    def __init__(self, sink):
        self._sink = sink

    def run(self, task):
        self._sink["run"] = task
        return {"outcome": "completed"}

    def run_agentic(self, task):
        self._sink["agentic"] = task
        return {"outcome": "completed"}
