"""Delegação. O sub-agente roda o mesmo loop, com contexto isolado,
ferramentas reduzidas e uma fatia do orçamento. Só o texto final volta ao pai."""
from __future__ import annotations


def make_tools(*, llm, log, spend, budget, depth, profiles, tool_registry, skills_tools,
               runner_factory=None, with_eager_skills=None):
    from ..kernel.loop import AgentLoop
    from . import Tool

    delegable = {n: p for n, p in profiles.items() if n != "main"}

    def delegate(agent: str, task: str) -> str:
        if depth >= budget.max_subagent_depth:
            return (f"BLOQUEADO: profundidade máxima de sub-agentes ({budget.max_subagent_depth}) "
                    "atingida. Resolva a tarefa você mesmo.")
        profile = delegable.get(agent)
        if profile is None:
            return f"ERRO: agente '{agent}' não existe. Disponíveis: {sorted(delegable)}"
        if with_eager_skills is not None:
            profile = with_eager_skills(profile)
        child_budget = budget.child()
        if runner_factory is not None:
            child = runner_factory(profile, depth + 1, 0.3)
        else:
            child = AgentLoop(llm, log, spend, child_budget, depth=depth + 1)
        if profile.runtime == "model":
            subset = tool_registry.subset(profile.tools) if profile.tools else tool_registry
            for t in skills_tools:
                subset.add(t)
        else:
            subset = tool_registry   # o claude -p traz as próprias ferramentas
        log.emit("delegate", parent_depth=depth, agent=agent, task=task[:200],
                 child_budget_usd=child_budget.max_usd)
        result = child.run(profile, subset, task)
        return (f"[relatório de {agent} | ok={result.ok} | iterações={result.iterations}]\n"
                f"{result.output}")

    listing = "\n".join(f"- {n}: {p.description}" for n, p in delegable.items()) or "(nenhum)"
    return [
        Tool("delegate",
             "Delega uma subtarefa a um agente especializado com contexto isolado. "
             "Use para exploração ampla (pesquisa) ou revisão independente. "
             f"Agentes disponíveis:\n{listing}",
             {"type": "object", "properties": {
                 "agent": {"type": "string"},
                 "task": {"type": "string",
                          "description": "Instrução completa e autocontida: o sub-agente "
                                         "não vê o seu histórico."}},
              "required": ["agent", "task"]},
             delegate),
    ]
