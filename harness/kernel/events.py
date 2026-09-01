"""Observabilidade: um arquivo JSONL por run, mais assinantes opcionais.
Zero dependências no núcleo. Um assinante (ex.: exportador Langfuse) recebe cada
registro; falha de assinante nunca derruba a execução nem re-emite evento.

Todo registro carrega `run_id` (derivado do nome do diretório da run), para que um
assinante consiga correlacionar eventos emitidos de dentro do AgentLoop — que não
conhece o run_id — com a run que os originou."""
from __future__ import annotations

import json
import sys
import time
from collections.abc import Callable
from pathlib import Path


class EventLog:
    def __init__(self, run_dir: Path, echo: bool = True,
                 subscribers: list[Callable[[dict], None]] | None = None):
        self.run_dir = Path(run_dir)
        self.run_dir.mkdir(parents=True, exist_ok=True)
        self.run_id = self.run_dir.name
        self.path = self.run_dir / "events.jsonl"
        self.echo = echo
        self.subscribers = list(subscribers or [])

    def emit(self, kind: str, **fields) -> None:
        rec = {"ts": round(time.time(), 3), "run_id": self.run_id, "kind": kind, **fields}
        with self.path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(rec, ensure_ascii=False, default=str) + "\n")
        if self.echo:
            print(f"  · {kind}: {self._short(fields)}", flush=True)
        for sub in self.subscribers:
            try:
                sub(rec)
            except Exception as e:  # noqa: BLE001 - observabilidade nunca derruba trabalho
                print(f"[observability] assinante falhou em '{kind}': {e!r}",
                      file=sys.stderr, flush=True)

    @staticmethod
    def _short(fields: dict, limit: int = 160) -> str:
        s = json.dumps(fields, ensure_ascii=False, default=str)
        return s if len(s) <= limit else s[: limit - 1] + "…"
