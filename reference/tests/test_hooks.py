"""Hooks: registry (filtro encadeado, portão que veta/modifica), loader (descoberta
de .ai/hooks/*.py) e integração real no AgentLoop — provando que uma chamada vetada
NUNCA chega a tocar a ferramenta de verdade."""
from __future__ import annotations

from pathlib import Path

from harness.hooks.loader import load_hooks
from harness.hooks.registry import (
    AFTER_TOOL_CALL,
    BEFORE_LLM_CALL,
    HookRegistry,
    ToolCallDecision,
)
from harness.kernel.budget import Budget, Spend
from harness.kernel.events import EventLog
from harness.kernel.llm import LLMReply, Usage
from harness.kernel.loop import AgentLoop
from harness.subagents.profiles import AgentProfile
from harness.tools import Tool, ToolRegistry

# ---------- registry ----------

def test_filtros_encadeiam_em_ordem_de_registro():
    reg = HookRegistry()
    reg.on(BEFORE_LLM_CALL, lambda payload, **_: payload + ["a"])
    reg.on(BEFORE_LLM_CALL, lambda payload, **_: payload + ["b"])
    assert reg.run_filter(BEFORE_LLM_CALL, ["x"]) == ["x", "a", "b"]


def test_filtro_que_devolve_none_nao_altera_o_payload():
    reg = HookRegistry()
    reg.on(BEFORE_LLM_CALL, lambda payload, **_: None)
    assert reg.run_filter(BEFORE_LLM_CALL, ["x"]) == ["x"]


def test_notify_ignora_o_retorno_e_so_chama_para_efeito_colateral():
    chamados = []
    reg = HookRegistry()
    reg.on(AFTER_TOOL_CALL, lambda payload, **_: chamados.append(payload) or "MUDOU")
    reg.notify(AFTER_TOOL_CALL, "original")
    assert chamados == ["original"]


def test_portao_sem_hooks_permite_por_padrao():
    reg = HookRegistry()
    d = reg.check_tool_call("write_file", {"path": "x"})
    assert d.allow


def test_portao_que_nega_para_a_cadeia_e_devolve_o_motivo():
    reg = HookRegistry()
    reg.on("before_tool_call", lambda name, args, **_: ToolCallDecision(False, reason="não"))
    reg.on("before_tool_call", lambda name, args, **_: (_ for _ in ()).throw(
        AssertionError("segundo portão não deveria rodar")))
    d = reg.check_tool_call("write_file", {"path": "x"})
    assert not d.allow and d.reason == "não"


def test_portao_pode_modificar_argumentos_para_o_proximo():
    reg = HookRegistry()
    reg.on("before_tool_call",
          lambda name, args, **_: ToolCallDecision(arguments={**args, "extra": 1}))
    reg.on("before_tool_call",
          lambda name, args, **_: ToolCallDecision(arguments=args) if "extra" in args else None)
    d = reg.check_tool_call("write_file", {"path": "x"})
    assert d.arguments == {"path": "x", "extra": 1}


def test_has_gates_reflete_se_ha_portao_registrado():
    reg = HookRegistry()
    assert not reg.has_gates()
    reg.on("before_tool_call", lambda *a, **k: None)
    assert reg.has_gates()


# ---------- loader ----------

def test_loader_descobre_e_registra_modulos(tmp_path):
    d = tmp_path / "hooks"; d.mkdir()
    (d / "meu_hook.py").write_text(
        "def register(hooks, cfg):\n"
        "    hooks.on('before_tool_call', lambda name, args, **_: None)\n",
        encoding="utf-8")
    reg = load_hooks(d, cfg=object())
    assert reg.has_gates()


def test_loader_ignora_arquivo_sem_register(tmp_path):
    d = tmp_path / "hooks"; d.mkdir()
    (d / "sem_register.py").write_text("x = 1\n", encoding="utf-8")
    reg = load_hooks(d, cfg=object())  # não deve levantar exceção
    assert not reg.has_gates()


def test_loader_ignora_arquivo_prefixado_com_underscore(tmp_path):
    d = tmp_path / "hooks"; d.mkdir()
    (d / "_desabilitado.py").write_text(
        "def register(hooks, cfg):\n    hooks.on('before_tool_call', lambda *a, **k: None)\n",
        encoding="utf-8")
    reg = load_hooks(d, cfg=object())
    assert not reg.has_gates()


def test_loader_respeita_enabled_false(tmp_path):
    d = tmp_path / "hooks"; d.mkdir()
    (d / "h.py").write_text(
        "def register(hooks, cfg):\n    hooks.on('before_tool_call', lambda *a, **k: None)\n",
        encoding="utf-8")
    reg = load_hooks(d, cfg=object(), enabled=False)
    assert not reg.has_gates()


def test_loader_com_diretorio_inexistente_nao_quebra():
    reg = load_hooks(Path("/caminho/que/nao/existe"), cfg=object())
    assert not reg.has_gates()


# ---------- integração real no AgentLoop ----------

class FakeLLM:
    def __init__(self, script):
        self.default_model = "fake"
        self.script = list(script)

    def complete(self, messages, tools=None, model=None):
        step = self.script.pop(0)
        return LLMReply(content=step.get("content"), tool_calls=step.get("tool_calls", []),
                        raw=None, usage=Usage(500, 50, 0.0))


def _call(cid, name, **args):
    import json
    return {"id": cid, "name": name, "arguments": json.dumps(args)}


def test_veto_bloqueia_a_ferramenta_de_verdade_sem_ela_executar(tmp_path):
    executou = []

    def write_file(path, content):
        executou.append(path)
        return "ok: gravado"

    tools = ToolRegistry([Tool("write_file", "d", {"type": "object", "properties": {}},
                               write_file, mutates=True)])
    profile = AgentProfile("main", "d", None, ["write_file"], "prompt")

    hooks = HookRegistry()
    hooks.on("before_tool_call",
            lambda name, args, **_: ToolCallDecision(False, reason="protegido")
            if args.get("path") == "config.toml" else None)

    llm = FakeLLM([
        {"tool_calls": [_call("1", "write_file", path="config.toml", content="x")]},
        {"content": "terminei"},
    ])
    loop = AgentLoop(llm, EventLog(tmp_path, echo=False), Spend(), Budget(), hooks=hooks)
    result = loop.run(profile, tools, "tarefa")

    assert result.ok
    assert executou == [], "a ferramenta NUNCA deveria ter sido chamada"


def test_sem_veto_a_ferramenta_executa_normalmente(tmp_path):
    executou = []

    def write_file(path, content):
        executou.append(path)
        return "ok: gravado"

    tools = ToolRegistry([Tool("write_file", "d", {"type": "object", "properties": {}},
                               write_file, mutates=True)])
    profile = AgentProfile("main", "d", None, ["write_file"], "prompt")
    hooks = HookRegistry()
    hooks.on("before_tool_call",
            lambda name, args, **_: ToolCallDecision(False, reason="x")
            if args.get("path") == "config.toml" else None)

    llm = FakeLLM([
        {"tool_calls": [_call("1", "write_file", path="src/ok.py", content="x")]},
        {"content": "terminei"},
    ])
    loop = AgentLoop(llm, EventLog(tmp_path, echo=False), Spend(), Budget(), hooks=hooks)
    loop.run(profile, tools, "tarefa")
    assert executou == ["src/ok.py"]


def test_filtro_after_tool_call_transforma_o_resultado_no_historico(tmp_path):
    tools = ToolRegistry([Tool("echo", "d", {"type": "object", "properties": {}},
                               lambda **kw: "original")])
    profile = AgentProfile("main", "d", None, ["echo"], "prompt")
    hooks = HookRegistry()
    hooks.on(AFTER_TOOL_CALL, lambda payload, **_: payload.upper())

    mensagens_vistas = []

    class SpyLLM(FakeLLM):
        def complete(self, messages, tools=None, model=None):
            mensagens_vistas.append([dict(m) for m in messages])
            return super().complete(messages, tools, model)

    llm = SpyLLM([
        {"tool_calls": [_call("1", "echo")]},
        {"content": "fim"},
    ])
    loop = AgentLoop(llm, EventLog(tmp_path, echo=False), Spend(), Budget(), hooks=hooks)
    loop.run(profile, tools, "tarefa")

    tool_msgs = [m for m in mensagens_vistas[-1] if m.get("role") == "tool"]
    assert tool_msgs[0]["content"] == "ORIGINAL"


def test_agent_settled_dispara_mesmo_quando_orcamento_estoura(tmp_path):
    sinais = []
    tools = ToolRegistry([])
    profile = AgentProfile("main", "d", None, [], "prompt")
    hooks = HookRegistry()
    hooks.on("agent_settled", lambda result, **_: sinais.append(result.reason))

    llm = FakeLLM([{"content": "nunca deveria rodar"}])
    loop = AgentLoop(llm, EventLog(tmp_path, echo=False), Spend(), Budget(max_llm_calls=0),
                     hooks=hooks)
    loop.run(profile, tools, "tarefa")
    assert sinais == ["budget_exceeded"]


# ---------- o hook de exemplo do projeto ----------

def test_hook_de_exemplo_protected_paths(tmp_path):
    import shutil
    origem = Path(".ai/hooks/protected_paths.py")
    destino = tmp_path / "hooks"; destino.mkdir()
    shutil.copy(origem, destino / "protected_paths.py")

    reg = load_hooks(destino, cfg=object())
    bloqueado = reg.check_tool_call("write_file", {"path": "config.toml", "content": "x"})
    liberado = reg.check_tool_call("write_file", {"path": "src/app.py", "content": "x"})
    outra_ferramenta = reg.check_tool_call("run_command", {"command": "rm config.toml"})

    assert not bloqueado.allow
    assert liberado.allow
    assert outra_ferramenta.allow, "o hook só guarda write_file/edit_file, não run_command"
