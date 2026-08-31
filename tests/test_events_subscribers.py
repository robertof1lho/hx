from __future__ import annotations

from harness.kernel.events import EventLog


def test_assinante_recebe_o_registro(tmp_path):
    vistos = []
    log = EventLog(tmp_path, echo=False, subscribers=[vistos.append])
    log.emit("teste", x=1)
    assert vistos and vistos[0]["kind"] == "teste" and vistos[0]["x"] == 1


def test_excecao_de_assinante_nao_derruba_emit(tmp_path, capsys):
    def explode(_rec):
        raise RuntimeError("boom")

    log = EventLog(tmp_path, echo=False, subscribers=[explode])
    log.emit("teste", x=1)  # não levanta
    assert "boom" in capsys.readouterr().err
    # o JSONL foi escrito mesmo assim
    assert (tmp_path / "events.jsonl").read_text(encoding="utf-8").strip()
