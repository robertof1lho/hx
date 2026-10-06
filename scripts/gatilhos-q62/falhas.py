#!/usr/bin/env python3
"""G1 (Q36): por run real, tarefa, desfecho, revisões reprovadas e razão do fim; e o detalhe Q29 por turno de 1 ferramenta."""
import glob
import json
import os
import re
from collections import Counter

ROOTS = [
    p
    for p in os.environ.get(
        "HX_GATILHOS_RUNS",
        ":".join(
            os.path.expanduser(x)
            for x in ("~/Documents/hrnx/observatorio/.ai/runs", "~/Documents/estante-livros/.ai/runs", "~/Documents/hrnx/hx/.ai/runs")
        ),
    ).split(":")
    if p
]


def load(p):
    out = []
    for line in open(p, encoding="utf-8", errors="replace"):
        try:
            out.append(json.loads(line))
        except json.JSONDecodeError:
            pass
    return out


single = Counter()
single_big = Counter()
for p in sorted(glob.glob(f"{ROOTS[0]}/*/events.jsonl") + glob.glob(f"{ROOTS[1]}/*/events.jsonl")):
    ev = load(p)
    rid = os.path.basename(os.path.dirname(p))
    start = next((e for e in ev if e.get("kind") in ("run_start", "agentic_run_start")), {})
    title = next((ln.lstrip("# ").strip() for ln in str(start.get("task", "")).splitlines() if ln.strip()), "?")[:70]
    end = next((e for e in reversed(ev) if e.get("kind") in ("run_end", "agentic_run_end")), {})
    reviews = [e for e in ev if e.get("kind") == "review"]
    rej = [e for e in reviews if not e.get("approved")]
    reasons = Counter(e.get("reason") for e in ev if e.get("kind") in ("delegate_done", "child_done") and e.get("ok") is False)
    lim = [e.get("kind") for e in ev if e.get("kind") in ("exploration_limit", "agent_max_iterations", "budget_stop", "correction_loop")]
    print(f"\n### {rid} | {title} | {end.get('outcome', 'sem_fim')} fc={end.get('failureClass')} | reviews={len(reviews)} rej={len(rej)} | stops={Counter(lim)} | child_fail={dict(reasons)}")
    for e in rej:
        notes = re.sub(r"\s+", " ", str(e.get("notes", "")))
        print("   REJ:", notes[:600])
    val = [e for e in ev if e.get("kind") == "validation" and not e.get("passed")]
    for e in val[:2]:
        print("   VAL_FAIL:", str(e.get("summary"))[:200])
    # Q29 por turno de uma só ferramenta
    llm = [e for e in ev if e.get("kind") == "llm_call"]
    for a, b in zip(llm, llm[1:]):
        if a.get("agent") != b.get("agent") or int(b.get("iteration") or 0) != int(a.get("iteration") or 0) + 1:
            continue
        tools = a.get("toolCalls") or []
        if len(tools) != 1:
            continue
        d = int(b.get("inTokens") or 0) - int(a.get("inTokens") or 0) - int(a.get("outTokens") or 0)
        single[tools[0]] += 1
        if d > 4000:
            single_big[tools[0]] += 1

print("\n## Q29: turnos com 1 ferramenta (total por ferramenta) e quantos cresceram > 4000 tokens (~16k chars)")
print("total:", sum(single.values()), dict(single.most_common()))
print(">4k :", sum(single_big.values()), dict(single_big.most_common()))
