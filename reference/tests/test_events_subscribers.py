from __future__ import annotations

from harness.kernel.events import EventLog


def test_assinante_recebe_o_registro(tmp_path):
    vistos = []
    log = EventLog(tmp_path, echo=False, subscribers=[vistos.append])
    log.emit("teste", x=1)
    assert vistos and vistos[0]["kind"] == "teste" and vistos[0]["x"] == 1


def test_todo_registro_carrega_run_id(tmp_path):
    # run_id vem do nome do diretório da run — é como um assinante correlaciona
    # eventos emitidos de dentro do AgentLoop (que não conhece o run_id).
    run_dir = tmp_path / "20260901T000000-abc123"
    vistos = []
    log = EventLog(run_dir, echo=False, subscribers=[vistos.append])
    log.emit("llm_call", agent="main", iteration=1)
    assert vistos[0]["run_id"] == "20260901T000000-abc123"
    assert log.run_id == "20260901T000000-abc123"


def test_excecao_de_assinante_nao_derruba_emit(tmp_path, capsys):
    def explode(_rec):
        raise RuntimeError("boom")

    log = EventLog(tmp_path, echo=False, subscribers=[explode])
    log.emit("teste", x=1)  # não levanta
    assert "boom" in capsys.readouterr().err
    # o JSONL foi escrito mesmo assim
    assert (tmp_path / "events.jsonl").read_text(encoding="utf-8").strip()
