"""Scratchpad fora da janela de contexto: memória de trabalho da execução."""
from __future__ import annotations

from pathlib import Path


def make_tools(run_dir: Path):
    from . import Tool

    notes = Path(run_dir) / "NOTES.md"

    def note_append(text: str) -> str:
        notes.parent.mkdir(parents=True, exist_ok=True)
        with notes.open("a", encoding="utf-8") as fh:
            fh.write(text.rstrip() + "\n")
        return f"ok: nota registrada ({len(text)} chars)"

    def note_read() -> str:
        return notes.read_text(encoding="utf-8") if notes.is_file() else "(sem notas)"

    return [
        Tool("note_append",
             "Registra uma decisão, descoberta ou pendência no scratchpad da execução. "
             "Use para não depender da janela de contexto.",
             {"type": "object", "properties": {"text": {"type": "string"}},
              "required": ["text"]},
             note_append),
        Tool("note_read", "Relê o scratchpad da execução.",
             {"type": "object", "properties": {}}, note_read),
    ]
