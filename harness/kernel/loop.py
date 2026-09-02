"""O loop do agente. É UM só: agente principal e sub-agentes usam este código."""
from __future__ import annotations

import json
from dataclasses import dataclass

from ..hooks.registry import (
    AFTER_LLM_REPLY,
    AFTER_TOOL_CALL,
    AGENT_DONE,
    AGENT_SETTLED,
    BEFORE_LLM_CALL,
    HookRegistry,
)
from ..subagents.profiles import AgentProfile
from ..tools import ToolRegistry
from .budget import Budget, BudgetExceeded, Spend
from .compaction import CompactionConfig, compact, needs_compaction
from .events import EventLog
from .llm import LLMClient


@dataclass
class AgentResult:
    ok: bool
    output: str
    iterations: int
    reason: str = "completed"


class AgentLoop:
    def __init__(self, llm: LLMClient, log: EventLog, spend: Spend, budget: Budget,
                 depth: int = 0, compaction: CompactionConfig | None = None,
                 hooks: HookRegistry | None = None, *,
                 cancel=None, on_chunk=None, steering=None):
        self.llm, self.log, self.spend, self.budget, self.depth = llm, log, spend, budget, depth
        self.compaction = compaction or CompactionConfig()
        self.hooks = hooks or HookRegistry()
        self.cancel = cancel
        self.on_chunk = on_chunk
        self.steering = steering
        self.mutated = False
        self.messages: list[dict] = []

    def run(self, profile: AgentProfile, tools: ToolRegistry, task: str,
            extra_context: str = "", *, continue_from: list[dict] | None = None) -> AgentResult:
        if continue_from is not None:
            messages = continue_from
        else:
            messages = [
                {"role": "system", "content": profile.system_prompt},
                {"role": "user",
                 "content": (extra_context + "\n\n" if extra_context else "") + task},
            ]
        self.messages = messages
        self.mutated = False
        schemas = tools.schemas()
        self.log.emit("agent_start", agent=profile.name, depth=self.depth,
                      model=profile.model or self.llm.default_model, tools=tools.names())

        last_input_tokens = 0
        warned: set[str] = set()
        for i in range(1, profile.max_iterations + 1):
            if self.cancel is not None and self.cancel.is_set():
                self.log.emit("interrupted", agent=profile.name, iteration=i)
                result = AgentResult(False, "interrompido pelo usuário", i, "interrupted")
                self.hooks.notify(AGENT_SETTLED, result, agent=profile.name)
                return result
            try:
                self.spend.check(self.budget)
            except BudgetExceeded as exc:
                self.log.emit("budget_stop", agent=profile.name, limit=exc.limit)
                result = AgentResult(False, f"parado por orçamento: {exc}", i, "budget_exceeded")
                self.hooks.notify(AGENT_SETTLED, result, agent=profile.name)
                return result

            if needs_compaction(last_input_tokens, self.compaction):
                before = len(messages)
                messages = compact(messages, self.llm, self.spend, self.compaction,
                                   self.log, default_model=profile.model or self.llm.default_model)
                if len(messages) < before:
                    self.log.emit("context_compacted", agent=profile.name,
                                  before=before, after=len(messages))
                last_input_tokens = 0  # evita recompactar em loop se ainda ficou grande

            if self.steering is not None:
                while not self.steering.empty():
                    try:
                        m = self.steering.get_nowait()
                    except Exception:  # noqa: BLE001 - fila vazia por corrida, ignora
                        break
                    messages.append({"role": "user", "content": "[steering] " + m})
                    self.log.emit("steering_injected", agent=profile.name, text=m[:200])

            messages = self.hooks.run_filter(BEFORE_LLM_CALL, messages,
                                             agent=profile.name, depth=self.depth)
            # compact() (acima) e o filtro BEFORE_LLM_CALL podem devolver uma lista
            # NOVA; re-aponta self.messages para a lista que o loop de fato continua
            # a .append()-ar, senão o AgentSession (Task 3) resume um histórico que
            # diverge do que o modelo viu depois da 1ª compactação.
            self.messages = messages
            if self.on_chunk is not None:
                reply = self.llm.complete(messages, schemas, model=profile.model,
                                          on_chunk=self.on_chunk)
            else:
                reply = self.llm.complete(messages, schemas, model=profile.model)
            reply = self.hooks.run_filter(AFTER_LLM_REPLY, reply,
                                          agent=profile.name, depth=self.depth)
            self.spend.add_llm(reply.usage)
            last_input_tokens = reply.usage.input_tokens
            if reply.provider:
                self.spend.bump_subscription(reply.provider)
            for w in self.spend.warnings(self.budget):
                if w not in warned:
                    warned.add(w)
                    self.log.emit("budget_warning", limit=w,
                                  usd=round(self.spend.usd, 4), tokens=self.spend.tokens)
            self.log.emit("llm_call", agent=profile.name, iteration=i,
                          model=profile.model or self.llm.default_model,
                          provider=reply.provider,
                          in_tokens=reply.usage.input_tokens,
                          out_tokens=reply.usage.output_tokens,
                          usd=round(reply.usage.cost_usd, 6),
                          tool_calls=[c["name"] for c in reply.tool_calls])

            if not reply.tool_calls:
                self.log.emit("agent_done", agent=profile.name, iterations=i)
                result = AgentResult(True, reply.content or "", i)
                self.hooks.notify(AGENT_DONE, result, agent=profile.name)
                self.hooks.notify(AGENT_SETTLED, result, agent=profile.name)
                return result

            messages.append({
                "role": "assistant",
                "content": reply.content,
                "tool_calls": [{"id": c["id"], "type": "function",
                                "function": {"name": c["name"], "arguments": c["arguments"]}}
                               for c in reply.tool_calls],
            })
            for call in reply.tool_calls:
                result = self._execute_tool_call(call, tools, profile)
                self.log.emit("tool_call", agent=profile.name, tool=call["name"],
                              args=_trim(call["arguments"]), result=_trim(result))
                messages.append({"role": "tool", "tool_call_id": call["id"],
                                 "name": call["name"], "content": result})

        self.log.emit("agent_max_iterations", agent=profile.name)
        result = AgentResult(False, "limite de iterações atingido", profile.max_iterations,
                             "max_iterations")
        self.hooks.notify(AGENT_SETTLED, result, agent=profile.name)
        return result

    def _execute_tool_call(self, call: dict, tools: ToolRegistry, profile: AgentProfile) -> str:
        """Passa pelo portão (se houver) antes de tocar a ferramenta de verdade.
        Chamada vetada nunca chega a `tools.call` — o motivo vira a resposta."""
        args_dict = None
        if self.hooks.has_gates():
            try:
                raw = call["arguments"]
                args_dict = json.loads(raw) if isinstance(raw, str) else dict(raw)
            except (json.JSONDecodeError, TypeError, ValueError):
                args_dict = None  # deixa tools.call reportar o erro de JSON normalmente

        if args_dict is not None:
            decision = self.hooks.check_tool_call(call["name"], args_dict,
                                                   agent=profile.name, depth=self.depth)
            if not decision.allow:
                self.log.emit("tool_call_blocked", agent=profile.name, tool=call["name"],
                              reason=decision.reason)
                return f"BLOQUEADO por hook: {decision.reason or 'sem motivo informado'}"
            final_args = decision.arguments if decision.arguments is not None else args_dict
        else:
            final_args = call["arguments"]

        self.spend.bump("tool_calls")
        result = tools.call(call["name"], final_args)
        tool = tools.get(call["name"])
        if tool is not None and getattr(tool, "mutates", False):
            self.mutated = True
        return self.hooks.run_filter(AFTER_TOOL_CALL, result,
                                     agent=profile.name, tool=call["name"])


def _trim(value, limit: int = 300) -> str:
    s = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, default=str)
    return s if len(s) <= limit else s[:limit] + "…"


