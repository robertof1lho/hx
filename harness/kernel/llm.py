"""Camada única de acesso a modelos. Todo token do sistema passa por aqui.

Fala HTTP com o CLIProxyAPI local (dialeto OpenAI). Sem litellm: o núcleo do
harness não tem dependência não-stdlib. O custo em dólar é ESTIMADO aqui a partir
da tabela [prices] do config — o número oficial de custo vive no Langfuse."""
from __future__ import annotations

import json
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any

from .quota import provider_for


class LLMError(RuntimeError):
    """Falha de rede ou HTTP != 2xx ao falar com o proxy. O AgentLoop já trata
    exceção de complete() como fim de iteração."""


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
    provider: str | None = None


class LLMClient:
    def __init__(self, base_url: str = "http://127.0.0.1:8317/v1", api_key: str = "",
                 default_model: str = "gpt-5.5",
                 prices: dict[str, dict[str, float]] | None = None,
                 quota_map: dict[str, str] | None = None,
                 temperature: float = 0.0, timeout: int = 180):
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.default_model = default_model
        self.prices = prices or {}
        self.quota_map = quota_map or {}
        self.temperature = temperature
        self.timeout = timeout

    def complete(self, messages: list[dict], tools: list[dict] | None = None,
                 model: str | None = None) -> LLMReply:
        model = model or self.default_model
        body: dict[str, Any] = {
            "model": model,
            "messages": messages,
            "temperature": self.temperature,
        }
        if tools:  # o proxy rejeita tools:[] em alguns upstreams
            body["tools"] = tools

        req = urllib.request.Request(
            f"{self.base_url}/chat/completions",
            data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json",
                     "Authorization": f"Bearer {self.api_key}"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", "replace")[:500]
            raise LLMError(f"HTTP {e.code} do proxy: {detail}") from e
        except urllib.error.URLError as e:
            raise LLMError(f"falha de conexão com o proxy em {self.base_url}: {e.reason}") from e

        msg = (payload.get("choices") or [{}])[0].get("message", {}) or {}
        calls = []
        for tc in (msg.get("tool_calls") or []):
            fn = tc.get("function", {})
            calls.append({"id": tc.get("id"), "name": fn.get("name"),
                          "arguments": fn.get("arguments")})

        u = payload.get("usage", {}) or {}
        in_tok = int(u.get("prompt_tokens") or 0)
        out_tok = int(u.get("completion_tokens") or 0)
        price = self.prices.get(model, {})
        cost = (in_tok * price.get("input", 0.0)
                + out_tok * price.get("output", 0.0)) / 1_000_000

        return LLMReply(
            content=msg.get("content"),
            tool_calls=calls,
            raw=payload,
            usage=Usage(input_tokens=in_tok, output_tokens=out_tok, cost_usd=cost),
            provider=provider_for(model, self.quota_map),
        )
