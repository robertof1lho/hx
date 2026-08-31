"""spawn_team: o primitivo de map-reduce-and-manage. Dá ao gerente um jeito
estrutural de despachar trabalho genuinamente paralelo — em vez de um tool de
'converse com quem quiser' (o enxame não-estruturado que a pesquisa desaconselha),
o gerente só pode fazer duas coisas: mandar uma lista de tarefas para trabalhadores
nomeados, e receber os relatórios de volta. Nada de comunicação direta entre filhos.

Rodar em paralelo de verdade (ThreadPoolExecutor) importa: é onde o ganho de
coordenação centralizada realmente aparece, em vez de fingir paralelismo com
chamadas sequenciais disfarçadas."""
from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor, as_completed


def make_tools(*, log, budget, depth, profiles, tool_registry, skills_tools,
               runner_factory, with_eager_skills):
    from . import Tool

    delegable = {n: p for n, p in profiles.items() if n != "manager"}

    def _run_one(agent: str, task: str):
        profile = delegable.get(agent)
        if profile is None:
            return agent, task, False, f"ERRO: agente '{agent}' não existe. Disponíveis: {sorted(delegable)}"
        profile = with_eager_skills(profile)
        child = runner_factory(profile, depth + 1, 0.3 / max(1, len(delegable)) or 0.3)
        if profile.runtime == "model":
            subset = tool_registry.subset(profile.tools) if profile.tools else tool_registry
            for t in skills_tools:
                subset.add(t)
        else:
            subset = tool_registry
        res = child.run(profile, subset, task)
        return agent, task, res.ok, res.output

    def spawn_team(assignments: str) -> str:
        try:
            items = json.loads(assignments)
        except json.JSONDecodeError as exc:
            return f"ERRO: 'assignments' precisa ser uma lista JSON. {exc}"
        if not isinstance(items, list) or not items:
            return "ERRO: 'assignments' vazio. Formato: [{\"agent\": \"...\", \"task\": \"...\"}]"
        if depth >= budget.max_subagent_depth:
            return f"BLOQUEADO: profundidade máxima ({budget.max_subagent_depth}) atingida."

        log.emit("spawn_team", n=len(items), agents=[i.get("agent") for i in items])
        results = []
        with ThreadPoolExecutor(max_workers=min(8, len(items))) as pool:
            futures = [pool.submit(_run_one, i.get("agent", ""), i.get("task", ""))
                      for i in items]
            for fut in as_completed(futures):
                results.append(fut.result())

        report = [f"## {agent} {'✓' if ok else '✗'}\ntarefa: {task[:150]}\n{output}"
                  for agent, task, ok, output in results]
        return "\n\n".join(report)

    listing = "\n".join(f"- {n}: {p.description}" for n, p in delegable.items()) or "(nenhum)"
    return [
        Tool("spawn_team",
             "Despacha várias tarefas independentes em paralelo para trabalhadores "
             "nomeados e devolve todos os relatórios juntos (map-reduce). Use SÓ "
             "para trabalho que não depende um do outro — arquivos ou módulos "
             "diferentes, sem edição compartilhada. Para trabalho sequencial "
             "(um passo depende do resultado do anterior), use `delegate` várias "
             "vezes em ordem, não `spawn_team`. Os trabalhadores não se comunicam "
             "entre si — cada um só vê a própria tarefa.\n"
             f"Trabalhadores disponíveis:\n{listing}",
             {"type": "object", "properties": {
                 "assignments": {"type": "string",
                                 "description": 'Lista JSON: [{"agent": "implementer", '
                                                '"task": "instrução completa e autocontida"}]'}},
              "required": ["assignments"]},
             spawn_team),
    ]
