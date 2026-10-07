#!/usr/bin/env python3
"""Mede os gatilhos dos itens condicionados da SPEC-0013 (Q26, Q29, Q33, Q36, Q41, Q46, L4, L8, L13, L14).

Somente leitura. Fontes:
  - runs reais: <projeto>/.ai/runs/*/events.jsonl (observatorio, estante-livros)
  - baselines de eval: hx/evals/baselines/*.json (agregados por tentativa; os events.jsonl das salas não persistem)

Uso: python3 evals/tools/gatilhos-q62/medir.py [--json saida.json]
  (HX_GATILHOS_RUNS=dir1:dir2 troca as pastas de runs)
"""
import glob
import json
import os
import sys
from collections import Counter, defaultdict

HX = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
RUN_ROOTS = [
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
READ_TOOLS = {"read_file", "grep", "find_files", "list_dir", "skill_open", "note_read", "wiki_read", "wiki_search"}
SPILL_CHARS = 16_000  # Q29: resultado > 16k chars vai para spill
CHARS_PER_TOKEN = 4  # estimativa do próprio kernel (loop.ts / compaction.ts)
SPILL_TOKENS = SPILL_CHARS // CHARS_PER_TOKEN
END_KINDS = ("run_end", "agentic_run_end")


def load(path):
    out = []
    with open(path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            try:
                out.append(json.loads(line))
            except json.JSONDecodeError:
                pass
    return out


def edit_error_kind(res):
    if "changed since your last read" in res:
        return "stale"
    if "not found. Read the file" in res or "'old' not found" in res:
        return "old_not_found"
    if "appears" in res and "times" in res:
        return "ambiguous"
    if "file not found" in res:
        return "file_not_found"
    return "other"


def measure_run(path):
    ev = load(path)
    run_id = os.path.basename(os.path.dirname(path))
    project = path.split("/.ai/runs/")[0].rsplit("/", 1)[-1]
    kinds = Counter(e.get("kind") for e in ev)
    end = next((e for e in reversed(ev) if e.get("kind") in END_KINDS), None)
    ts = [e["ts"] for e in ev if isinstance(e.get("ts"), (int, float))]
    wall = (max(ts) - min(ts)) if ts else 0.0
    r = {
        "runId": run_id,
        "project": project,
        "outcome": end.get("outcome") if end else "sem_fim",
        "failureClass": end.get("failureClass") if end else None,
        "wall_s": round(wall, 1),
        "wiki_briefing": kinds["wiki_briefing"],
        "wiki_skip": kinds["wiki_skip"],
        "compaction": kinds["compaction"],
        "exploration_nudge": kinds["exploration_nudge"],
        "exploration_limit": kinds["exploration_limit"],
    }
    # ---- ferramentas (Q26/L4/L8)
    tc = [e for e in ev if e.get("kind") == "tool_call"]
    edits = [e for e in tc if e.get("tool") == "edit_file"]
    edit_err = [e for e in edits if str(e.get("result", "")).startswith("ERROR")]
    rc = [e for e in tc if e.get("tool") == "run_command"]
    r["edit_calls"] = len(edits)
    r["edit_err"] = len(edit_err)
    r["edit_err_kinds"] = dict(Counter(edit_error_kind(str(e.get("result", ""))) for e in edit_err))
    r["rc_calls"] = len(rc)
    r["rc_blocked"] = sum(1 for e in rc if str(e.get("result", "")).startswith("BLOCKED"))
    # ---- LLM (Q41/L14/Q29)
    llm = [e for e in ev if e.get("kind") == "llm_call"]
    r["llm_calls"] = len(llm)
    r["in_tokens"] = sum(int(e.get("inTokens") or 0) for e in llm)
    r["cached_tokens"] = sum(int(e.get("cachedTokens") or 0) for e in llm)
    r["cache_hit"] = round(r["cached_tokens"] / r["in_tokens"], 4) if r["in_tokens"] else None
    r["max_in_tokens"] = max((int(e.get("inTokens") or 0) for e in llm), default=0)
    # Q29: crescimento do prompt entre iterações consecutivas do mesmo agente, descontada a
    # saída do turno anterior = tamanho aproximado dos role:"tool" daquele turno.
    by_agent = defaultdict(list)
    for e in llm:
        by_agent[e.get("agent")].append(e)
    big, deltas = [], []
    single, single_big, carried, carried_single = 0, 0, 0, 0
    for agent, calls in by_agent.items():
        for idx, (a, b) in enumerate(zip(calls, calls[1:])):
            if int(b.get("iteration") or 0) != int(a.get("iteration") or 0) + 1:
                continue
            d = int(b.get("inTokens") or 0) - int(a.get("inTokens") or 0) - int(a.get("outTokens") or 0)
            if d <= 0:
                continue
            deltas.append(d)
            n_tools = len(a.get("toolCalls") or [])
            if n_tools == 1:
                single += 1
            if d > SPILL_TOKENS:
                big.append({"agent": agent, "iter": a.get("iteration"), "tokens": d, "tools": a.get("toolCalls")})
                # o excesso fica no histórico em todas as chamadas seguintes do agente
                carried += (d - SPILL_TOKENS) * (len(calls) - idx - 1)
                if n_tools == 1:
                    single_big += 1
                    carried_single += (d - SPILL_TOKENS) * (len(calls) - idx - 1)
    r["single_tool_turns"] = single
    r["single_tool_spill"] = single_big
    r["spill_carried_tokens"] = carried
    r["spill_carried_single_tokens"] = carried_single
    r["tool_turns"] = len(deltas)
    r["max_turn_delta"] = max(deltas, default=0)
    r["spill_turns"] = len(big)
    r["spill_excess_tokens"] = sum(x["tokens"] - SPILL_TOKENS for x in big)
    r["spill_examples"] = big[:3]
    # ---- Q33: latência de leituras consecutivas no mesmo turno
    # duração de cada tool_call = ts dele - ts do evento anterior do mesmo agente.
    last_ts = {}
    groups = []  # lista de listas de durações de leituras consecutivas num turno
    cur = defaultdict(list)
    for e in ev:
        k, ag = e.get("kind"), e.get("agent")
        if k == "llm_call":
            if cur[ag]:
                groups.append(cur[ag])
            cur[ag] = []
            last_ts[ag] = e["ts"]
        elif k == "tool_call" and ag in last_ts:
            dur = e["ts"] - last_ts[ag]
            last_ts[ag] = e["ts"]
            if e.get("tool") in READ_TOOLS:
                cur[ag].append(dur)
            else:
                if len(cur[ag]) > 0:
                    groups.append(cur[ag])
                cur[ag] = []
    for g in cur.values():
        if g:
            groups.append(g)
    par = [g for g in groups if len(g) >= 2]
    r["read_batches"] = len(par)
    r["read_batch_time_s"] = round(sum(sum(g) for g in par), 2)
    r["parallel_saving_s"] = round(sum(sum(g) - max(g) for g in par), 2)
    r["parallel_saving_pct_wall"] = round(100 * r["parallel_saving_s"] / wall, 2) if wall else None
    return r


def evals():
    out = []
    for f in sorted(glob.glob(f"{HX}/evals/baselines/*.json")):
        d = json.load(open(f))
        s = d["summary"]
        fails = [
            {"case": a["case"], "attempt": a["attempt"], "outcome": a["outcome"], "failureClass": a.get("failureClass"),
             "oracleFailures": a.get("oracleFailures")}
            for a in d["attempts"] if not a.get("pass")
        ]
        out.append({
            "file": os.path.basename(f), "suite": d["suite"], "attempts": s["attempts"],
            "cases": len(s["cases"]), "editFileError": s["editFileError"], "runCommandBlocked": s["runCommandBlocked"],
            "cacheHitRate": s.get("cacheHitRate"), "failureClasses": s.get("failureClasses"),
            "wallMean": s.get("wallMean"), "failed_attempts": fails,
            "runIds": [a["runId"] for a in d["attempts"]],
        })
    return out


def main():
    paths = sorted(p for root in RUN_ROOTS for p in glob.glob(f"{root}/*/events.jsonl"))
    runs = [measure_run(p) for p in paths]
    ev = evals()
    tot = lambda k: sum(r[k] for r in runs)  # noqa: E731
    agg = {
        "runs": len(runs),
        "runIds": [f'{r["project"]}/{r["runId"]}' for r in runs],
        "edit_file": {"calls": tot("edit_calls"), "err": tot("edit_err")},
        "edit_err_kinds": dict(sum((Counter(r["edit_err_kinds"]) for r in runs), Counter())),
        "run_command": {"calls": tot("rc_calls"), "blocked": tot("rc_blocked")},
        "compaction_events": tot("compaction"),
        "max_in_tokens": max(r["max_in_tokens"] for r in runs),
        "exploration_nudge": tot("exploration_nudge"),
        "exploration_limit": tot("exploration_limit"),
        "exploration_limit_runs": [r["runId"] for r in runs if r["exploration_limit"]],
        "wiki_briefing_runs": [r["runId"] for r in runs if r["wiki_briefing"]],
        "wiki_skip_runs": sum(1 for r in runs if r["wiki_skip"]),
        "cache_hit_all": round(tot("cached_tokens") / tot("in_tokens"), 4),
        "tool_turns": tot("tool_turns"),
        "spill_turns": tot("spill_turns"),
        "spill_runs": [r["runId"] for r in runs if r["spill_turns"]],
        "spill_excess_tokens": tot("spill_excess_tokens"),
        "single_tool_turns": tot("single_tool_turns"),
        "single_tool_spill": tot("single_tool_spill"),
        "spill_carried_tokens": tot("spill_carried_tokens"),
        "spill_carried_single_tokens": tot("spill_carried_single_tokens"),
        "in_tokens_total": tot("in_tokens"),
        "max_turn_delta": max(r["max_turn_delta"] for r in runs),
        "read_batches": tot("read_batches"),
        "parallel_saving_s": round(sum(r["parallel_saving_s"] for r in runs), 1),
        "wall_s_total": round(sum(r["wall_s"] for r in runs), 1),
        "outcomes": dict(Counter(r["outcome"] for r in runs)),
    }
    agg["parallel_saving_pct_wall"] = round(100 * agg["parallel_saving_s"] / agg["wall_s_total"], 2)
    agg["spill_excess_pct_in"] = round(100 * agg["spill_excess_tokens"] / agg["in_tokens_total"], 3)
    agg["spill_carried_pct_in"] = round(100 * agg["spill_carried_tokens"] / agg["in_tokens_total"], 2)
    agg["spill_carried_single_pct_in"] = round(100 * agg["spill_carried_single_tokens"] / agg["in_tokens_total"], 2)
    agg["memory_tool_calls"] = sum(
        1 for root in RUN_ROOTS for p in glob.glob(f"{root}/*/events.jsonl") for e in load(p)
        if e.get("kind") == "tool_call" and str(e.get("tool", "")).startswith("memory_")
    )
    for k in ("edit_file",):
        agg[k]["rate"] = round(agg[k]["err"] / agg[k]["calls"], 4) if agg[k]["calls"] else None
    agg["run_command"]["rate"] = round(agg["run_command"]["blocked"] / agg["run_command"]["calls"], 4)

    print("## Runs reais (%d)" % len(runs))
    hdr = ["project", "runId", "outcome", "failureClass", "wall_s", "edit_calls", "edit_err", "rc_calls", "rc_blocked",
           "compaction", "max_in_tokens", "cache_hit", "wiki_briefing", "exploration_limit", "spill_turns",
           "max_turn_delta", "read_batches", "parallel_saving_s"]
    print("\t".join(hdr))
    for r in runs:
        print("\t".join(str(r[h]) for h in hdr))
    print("\n## Agregado runs reais")
    for k, v in agg.items():
        if k != "runIds":
            print(f"{k}: {v}")
    print("\n## Baselines de eval (evals/baselines)")
    for e in ev:
        print(json.dumps({k: v for k, v in e.items() if k != "runIds"}, ensure_ascii=False))
    ea = {"edit_calls": sum(e["editFileError"]["calls"] for e in ev), "edit_err": sum(e["editFileError"]["count"] for e in ev),
          "rc_calls": sum(e["runCommandBlocked"]["calls"] for e in ev), "rc_blocked": sum(e["runCommandBlocked"]["count"] for e in ev)}
    print("evals agregados:", ea)
    print("\n## Combinado (reais + evals)")
    ce, cc = agg["edit_file"]["err"] + ea["edit_err"], agg["edit_file"]["calls"] + ea["edit_calls"]
    cb, cr = agg["run_command"]["blocked"] + ea["rc_blocked"], agg["run_command"]["calls"] + ea["rc_calls"]
    print(f"edit_file ERROR: {ce}/{cc} = {100*ce/cc:.2f}%")
    print(f"run_command BLOCKED: {cb}/{cr} = {100*cb/cr:.2f}%")
    if "--json" in sys.argv:
        out = sys.argv[sys.argv.index("--json") + 1]
        json.dump({"runs": runs, "aggregate": agg, "evals": ev, "evals_aggregate": ea}, open(out, "w"), indent=1, ensure_ascii=False)


if __name__ == "__main__":
    main()
