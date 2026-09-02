"""Prova de fiação: a máquina de estados inteira roda com um LLM falso.

Este teste é o que garante que o harness é testável sem rede, sem chave de API e
sem gastar um centavo. Se ele quebrar, a fiação quebrou."""
from __future__ import annotations

import json

import pytest

from harness.config import Config
from harness.kernel.llm import LLMReply, Usage
from harness.orchestrator.machine import Orchestrator


class FakeLLM:
    """Devolve respostas roteirizadas. Registra os modelos usados."""

    def __init__(self, script):
        self.default_model = "fake/coder"
        self.script = list(script)
        self.models_used = []

    def complete(self, messages, tools=None, model=None):
        self.models_used.append(model or self.default_model)
        step = self.script.pop(0)
        return LLMReply(content=step.get("content"),
                        tool_calls=step.get("tool_calls", []),
                        raw=None,
                        usage=Usage(1000, 200, 0.001))


class _CapturingLLM:
    """Como o FakeLLM, mas guarda o `messages` recebido em cada complete()."""

    def __init__(self, script):
        self.default_model = "fake/coder"
        self.script = list(script)
        self.seen_messages = []          # cópia do `messages` de cada complete()
        self.models_used = []

    def complete(self, messages, tools=None, model=None, *, on_chunk=None):
        self.seen_messages.append([dict(m) for m in messages])
        self.models_used.append(model or self.default_model)
        step = self.script.pop(0)
        return LLMReply(content=step.get("content"),
                        tool_calls=step.get("tool_calls", []),
                        raw=None,
                        usage=Usage(1000, 200, 0.001))


def _call(cid, name, **args):
    return {"id": cid, "name": name, "arguments": json.dumps(args)}


@pytest.fixture()
def projeto(tmp_path):
    (tmp_path / ".ai" / "agents").mkdir(parents=True)
    for nome, tools in [("main", "write_file, read_file"), ("reviewer", "read_file")]:
        (tmp_path / ".ai" / "agents" / f"{nome}.md").write_text(
            f"---\nname: {nome}\ndescription: d\ntools: {tools}\n---\nprompt de {nome}\n",
            encoding="utf-8")
    (tmp_path / "config.toml").write_text(
        '[models]\nmain="fake/coder"\nreviewer="fake/reviewer"\n'
        '[budget]\nmax_correction_loops=2\n'
        '[validation]\nreview_enabled=true\n'
        '[[validation.gates]]\nname="testes"\ncmd="test -f feito.txt"\n',
        encoding="utf-8")
    return tmp_path


def test_ciclo_completo_implementa_falha_corrige_e_e_aprovado(projeto):
    fake = FakeLLM([
        # 1ª implementação: escreve o arquivo errado -> portão falha
        {"tool_calls": [_call("1", "write_file", path="errado.txt", content="x")]},
        {"content": "implementei"},
        # correção: escreve o arquivo certo -> portão passa
        {"tool_calls": [_call("2", "write_file", path="feito.txt", content="ok")]},
        {"content": "corrigido"},
        # revisor independente aprova
        {"content": "APROVADO\nnada a apontar"},
    ])
    orch = Orchestrator(Config.load(projeto), echo=False)
    orch.llm = fake
    orch.registry = orch._build_registry()
    summary = orch.run("crie feito.txt")

    assert summary["outcome"] == "completed"
    assert summary["correction_loops"] == 1
    assert (projeto / "feito.txt").exists()
    # o revisor rodou em modelo diferente do coder
    assert "fake/reviewer" in fake.models_used and "fake/coder" in fake.models_used
    # observabilidade: eventos e relatório persistidos
    eventos = [json.loads(linha)["kind"]
               for arquivo in (projeto / ".ai" / "runs").rglob("events.jsonl")
               for linha in arquivo.read_text(encoding="utf-8").splitlines()]
    assert {"run_start", "validation", "correction_loop", "review", "run_end"} <= set(eventos)
    assert summary["spend"]["llm_calls"] == 5


def test_correct_recebe_o_feedback_dos_portoes_nas_mensagens(projeto):
    """Regressão: a fase CORRECT precisa começar uma conversa NOVA cujo turno de
    usuário é o feedback do portão. Se o loop reaproveitar o histórico do IMPLEMENT
    (SPEC-0003 Task 2), o feedback some e o agente só revê a própria resposta."""
    fake = _CapturingLLM([
        # IMPLEMENT: escreve o arquivo errado -> portão falha
        {"tool_calls": [_call("1", "write_file", path="errado.txt", content="x")]},
        {"content": "implementei"},
        # CORRECT: escreve o arquivo certo -> portão passa
        {"tool_calls": [_call("2", "write_file", path="feito.txt", content="ok")]},
        {"content": "corrigido"},
        # revisor aprova
        {"content": "APROVADO\nnada a apontar"},
    ])
    orch = Orchestrator(Config.load(projeto), echo=False)
    orch.llm = fake
    orch.registry = orch._build_registry()
    summary = orch.run("crie feito.txt")

    assert summary["outcome"] == "completed"
    # alguma chamada ao LLM (a da fase CORRECT) viu o feedback do portão
    achou = any(
        "falhou na validação determinística" in (m.get("content") or "")
        for msgs in fake.seen_messages
        for m in msgs
    )
    assert achou, "o feedback dos portões não chegou às mensagens da fase CORRECT"


def test_reprovacao_do_revisor_reabre_o_loop_de_correcao(projeto):
    (projeto / "feito.txt").write_text("ja existe", encoding="utf-8")
    fake = FakeLLM([
        {"content": "implementei"},              # IMPLEMENT (portão já passa)
        {"content": "REPROVADO\nfalta teste"},   # REVIEW reprova
        {"content": "adicionei o teste"},        # CORRECT
        {"content": "APROVADO"},                 # REVIEW aprova
    ])
    orch = Orchestrator(Config.load(projeto), echo=False)
    orch.llm = fake
    orch.registry = orch._build_registry()
    summary = orch.run("qualquer coisa")
    assert summary["outcome"] == "completed"
    assert summary["correction_loops"] == 1


def test_revisor_que_estoura_o_proprio_orcamento_nao_vira_reprovacao_falsa(projeto):
    """Um revisor que não terminou (estourou orçamento/iterações) NÃO reprovou.
    A máquina não pode alimentar o erro de orçamento ao coder como 'corrija os
    pontos apontados' — isso faz o coder caçar um problema que não existe."""
    (projeto / "feito.txt").write_text("já existe", encoding="utf-8")
    # implementação passa direto; o revisor só emite tool calls e nunca um veredito,
    # então bate no max_llm_calls do próprio orçamento-filho.
    fake = FakeLLM(
        [{"content": "implementei"}]
        + [{"tool_calls": [_call(str(i), "read_file", path="feito.txt")]} for i in range(30)]
    )
    orch = Orchestrator(Config.load(projeto), echo=False)
    orch.llm = fake
    orch.registry = orch._build_registry()
    summary = orch.run("qualquer coisa")

    assert summary["outcome"] == "completed"        # não travou num loop de correção
    assert summary["correction_loops"] == 0          # revisão inconclusiva não abre CORRECT
    eventos = [json.loads(l)["kind"]
               for a in (projeto / ".ai" / "runs").rglob("events.jsonl")
               for l in a.read_text(encoding="utf-8").splitlines()]
    assert "review_inconclusive" in eventos


def test_orcamento_estoura_e_a_execucao_para_sem_gastar_mais(projeto):
    fake = FakeLLM([{"tool_calls": [_call(str(i), "read_file", path="config.toml")]}
                    for i in range(50)])
    cfg = Config.load(projeto)
    cfg.budget = type(cfg.budget)(**{**cfg.budget.__dict__, "max_usd": 0.0035})
    orch = Orchestrator(cfg, echo=False)
    orch.llm = fake
    orch.registry = orch._build_registry()
    summary = orch.run("loop infinito")
    assert summary["outcome"] == "halted_budget"
    assert summary["spend"]["llm_calls"] <= 5   # o breaker cortou cedo
