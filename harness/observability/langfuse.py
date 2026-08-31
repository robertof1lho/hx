"""Exportador Langfuse: assinante do EventLog que espelha run/llm_call para o
Langfuse self-hosted. O SDK só é importado em from_config() — com [observability]
desligado (padrão), este módulo nunca toca `langfuse`.

Nunca testado contra um Langfuse real neste ambiente (sem servidor). O contrato
com o SDK é a API v2: client.trace(...).generation(...), trace.update(...),
client.flush(). Validar manualmente antes de confiar em produção."""
from __future__ import annotations

import os
from typing import Any


class LangfuseExporter:
    def __init__(self, client: Any, run_name: str = "hx"):
        self._client = client
        self._run_name = run_name
        self._traces: dict[str, Any] = {}

    @classmethod
    def from_config(cls, cfg) -> LangfuseExporter:
        from langfuse import Langfuse  # só aqui — mantém o núcleo offline
        obs = cfg.observability
        client = Langfuse(
            host=os.environ.get(obs["host_env"], ""),
            public_key=os.environ.get(obs["public_key_env"], ""),
            secret_key=os.environ.get(obs["secret_key_env"], ""),
        )
        return cls(client)

    def __call__(self, rec: dict) -> None:
        kind = rec.get("kind")
        if kind == "run_start":
            self._traces[rec.get("run_id")] = self._client.trace(
                name=self._run_name, input=rec.get("task"),
                metadata={"run_id": rec.get("run_id")})
        elif kind == "llm_call":
            trace = self._traces.get(rec.get("run_id"))
            if trace is None:
                return
            trace.generation(
                name=f"{rec.get('agent')}#{rec.get('iteration')}",
                model=rec.get("model"),
                usage={"input": rec.get("in_tokens", 0),
                       "output": rec.get("out_tokens", 0)},
                metadata={"usd_estimado": rec.get("usd", 0.0)})
        elif kind == "run_end":
            trace = self._traces.pop(rec.get("run_id"), None)
            if trace is not None:
                trace.update(output=rec.get("outcome"), metadata=rec.get("spend"))
            self._client.flush()
