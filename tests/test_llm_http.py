from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import ClassVar

import pytest

from harness.kernel.llm import LLMClient, LLMError


class _Handler(BaseHTTPRequestHandler):
    RESPONSE: ClassVar[dict] = {}
    STATUS: ClassVar[int] = 200
    last_body: ClassVar[dict] = {}

    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0))
        _Handler.last_body = json.loads(self.rfile.read(n) or b"{}")
        self.send_response(_Handler.STATUS)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(_Handler.RESPONSE).encode())

    def log_message(self, *a):  # silêncio nos testes
        pass


@pytest.fixture()
def server():
    httpd = HTTPServer(("127.0.0.1", 0), _Handler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    host, port = httpd.server_address
    yield f"http://{host}:{port}/v1", _Handler
    httpd.shutdown()


def test_tool_call_bem_formado_e_usage_preenchido(server):
    base_url, handler = server
    handler.STATUS = 200
    handler.RESPONSE = {
        "model": "gpt-5.5",
        "choices": [{"index": 0, "finish_reason": "tool_calls", "message": {
            "role": "assistant", "content": None,
            "tool_calls": [{"id": "call_1", "type": "function", "function": {
                "name": "get_weather", "arguments": '{"city":"Recife"}'}}]}}],
        "usage": {"prompt_tokens": 352, "completion_tokens": 19, "total_tokens": 371},
    }
    client = LLMClient(base_url=base_url, api_key="k", default_model="gpt-5.5",
                       prices={"gpt-5.5": {"input": 1.0, "output": 10.0}},
                       quota_map={"gpt-*": "codex"})
    reply = client.complete([{"role": "user", "content": "clima?"}],
                            tools=[{"type": "function", "function": {
                                "name": "get_weather", "description": "d",
                                "parameters": {"type": "object", "properties": {}}}}])

    assert reply.tool_calls == [{"id": "call_1", "name": "get_weather",
                                 "arguments": '{"city":"Recife"}'}]
    assert reply.usage.input_tokens == 352
    assert reply.usage.output_tokens == 19
    # custo estimado local: 352/1e6*1.0 + 19/1e6*10.0
    assert reply.usage.cost_usd == pytest.approx(352e-6 * 1.0 + 19e-6 * 10.0)
    assert reply.provider == "codex"
    # a requisição não manda tools:[] e manda o Authorization
    assert handler.last_body["model"] == "gpt-5.5"
    assert isinstance(handler.last_body["tools"], list) and handler.last_body["tools"]


def test_resposta_de_texto_sem_tool_calls(server):
    base_url, handler = server
    handler.STATUS = 200
    handler.RESPONSE = {
        "model": "gpt-5.5",
        "choices": [{"finish_reason": "stop", "message": {
            "role": "assistant", "content": "31 graus"}}],
        "usage": {"prompt_tokens": 10, "completion_tokens": 3},
    }
    client = LLMClient(base_url=base_url, api_key="k", default_model="gpt-5.5")
    reply = client.complete([{"role": "user", "content": "clima?"}])
    assert reply.content == "31 graus"
    assert reply.tool_calls == []
    assert reply.usage.cost_usd == 0.0  # modelo fora de [prices]
    assert reply.provider is None       # sem quota_map


def test_modelo_sem_tools_nao_envia_a_chave_tools(server):
    base_url, handler = server
    handler.RESPONSE = {"choices": [{"message": {"role": "assistant", "content": "ok"}}],
                        "usage": {"prompt_tokens": 1, "completion_tokens": 1}}
    LLMClient(base_url=base_url, api_key="k", default_model="m").complete(
        [{"role": "user", "content": "oi"}])
    assert "tools" not in handler.last_body


def test_http_erro_vira_LLMError(server):
    base_url, handler = server
    handler.STATUS = 500
    handler.RESPONSE = {"error": "upstream boom"}
    client = LLMClient(base_url=base_url, api_key="k", default_model="m")
    with pytest.raises(LLMError) as exc:
        client.complete([{"role": "user", "content": "oi"}])
    assert "500" in str(exc.value)


class _SSEHandler(BaseHTTPRequestHandler):
    CHUNKS: ClassVar[list[str]] = []

    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0))
        self.rfile.read(n)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for c in _SSEHandler.CHUNKS:
            self.wfile.write(f"data: {c}\n\n".encode())
        self.wfile.write(b"data: [DONE]\n\n")

    def log_message(self, *a):
        pass


@pytest.fixture()
def sse_server():
    httpd = HTTPServer(("127.0.0.1", 0), _SSEHandler)
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    host, port = httpd.server_address
    yield f"http://{host}:{port}/v1", _SSEHandler
    httpd.shutdown()


def test_on_chunk_recebe_deltas_e_reply_final_igual(sse_server):
    base_url, handler = sse_server
    handler.CHUNKS = [
        json.dumps({"choices": [{"delta": {"content": "Oi"}}]}),
        json.dumps({"choices": [{"delta": {"content": " mundo"}}]}),
        json.dumps({"choices": [{"delta": {}}], "usage": {
            "prompt_tokens": 10, "completion_tokens": 3}}),
    ]
    got = []
    client = LLMClient(base_url=base_url, api_key="k", default_model="gpt-5.5")
    reply = client.complete([{"role": "user", "content": "oi"}], on_chunk=got.append)

    assert "".join(got) == "Oi mundo"
    assert reply.content == "Oi mundo"
    assert reply.tool_calls == []
    assert reply.usage.input_tokens == 10 and reply.usage.output_tokens == 3


def test_on_chunk_monta_tool_calls_fragmentados(sse_server):
    base_url, handler = sse_server
    handler.CHUNKS = [
        json.dumps({"choices": [{"delta": {"tool_calls": [
            {"index": 0, "id": "c1", "function": {"name": "grep", "arguments": '{"pat'}}]}}]}),
        json.dumps({"choices": [{"delta": {"tool_calls": [
            {"index": 0, "function": {"arguments": 'tern":"x"}'}}]}}]}),
        json.dumps({"choices": [{"delta": {}}], "usage": {
            "prompt_tokens": 5, "completion_tokens": 4}}),
    ]
    client = LLMClient(base_url=base_url, api_key="k", default_model="m")
    reply = client.complete([{"role": "user", "content": "oi"}], on_chunk=lambda _s: None)
    assert reply.tool_calls == [{"id": "c1", "name": "grep", "arguments": '{"pattern":"x"}'}]


def test_on_chunk_sem_usage_estima_tokens(sse_server):
    base_url, handler = sse_server
    handler.CHUNKS = [json.dumps({"choices": [{"delta": {"content": "abcd" * 10}}]})]
    client = LLMClient(base_url=base_url, api_key="k", default_model="m")
    reply = client.complete([{"role": "user", "content": "oi"}], on_chunk=lambda _s: None)
    assert reply.usage.output_tokens == 10  # 40 chars // 4
    assert reply.raw.get("usage_estimated") is True
