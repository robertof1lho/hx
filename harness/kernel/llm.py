"""Camada única de acesso a modelos. Todo token do sistema passa por aqui."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class Usage:
    input_tokens: int = 0
    output_tokens: int = 0
    cost_usd: float = 0.0


@dataclass
class LLMReply:
    content: str | None
    tool_calls: list[dict]
    raw: Any
    usage: Usage


class LLMClient:
    """Wrapper fino sobre LiteLLM. Importado de forma preguiçosa de propósito:
    o núcleo do harness precisa ser testável sem rede e sem chave de API."""

    def __init__(self, default_model: str, temperature: float = 0.0, timeout: int = 180):
        self.default_model = default_model
        self.temperature = temperature
        self.timeout = timeout

    def complete(self, messages: list[dict], tools: list[dict] | None = None,
                 model: str | None = None) -> LLMReply:
        import litellm  # lazy

        resp = litellm.completion(
            model=model or self.default_model,
            messages=messages,
            tools=tools or None,
            temperature=self.temperature,
            timeout=self.timeout,
        )
        msg = resp.choices[0].message
        calls = []
        for tc in (getattr(msg, "tool_calls", None) or []):
            calls.append({
                "id": tc.id,
                "name": tc.function.name,
                "arguments": tc.function.arguments,
            })
        try:
            cost = float(litellm.completion_cost(completion_response=resp) or 0.0)
        except Exception:  # noqa: BLE001 - preço desconhecido não pode parar a execução
            cost = 0.0
        u = resp.usage
        return LLMReply(
            content=getattr(msg, "content", None),
            tool_calls=calls,
            raw=msg,
            usage=Usage(
                input_tokens=getattr(u, "prompt_tokens", 0) or 0,
                output_tokens=getattr(u, "completion_tokens", 0) or 0,
                cost_usd=cost,
            ),
        )
