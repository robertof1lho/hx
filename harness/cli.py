"""CLI mínima: hx run "tarefa"."""
from __future__ import annotations

import argparse
import json
import os
import sys

from .config import Config
from .orchestrator.machine import Orchestrator
from .validation.gates import run_gates


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="hx", description="Harness agêntico artesanal")
    sub = ap.add_subparsers(dest="cmd", required=True)

    run = sub.add_parser("run", help="executa uma tarefa de desenvolvimento")
    run.add_argument("task")
    run.add_argument("--root", default=".")
    run.add_argument("--budget-usd", type=float)
    run.add_argument("--no-review", action="store_true")
    run.add_argument("--yolo", action="store_true", help="desativa a allowlist de comandos")
    run.add_argument("--agentic", action="store_true",
                     help="modo orquestrador-é-o-modelo: o perfil 'manager' decide o "
                          "fluxo sozinho. Ver ADR-0006. Sem máquina de estados.")

    check = sub.add_parser("check", help="roda apenas os portões determinísticos")
    check.add_argument("--root", default=".")

    doctor = sub.add_parser("doctor", help="mostra a fiação carregada")
    doctor.add_argument("--root", default=".")

    args = ap.parse_args(argv)
    cfg = Config.load(args.root)

    if args.cmd == "check":
        rep = run_gates(cfg.gates, cfg.project_root, stop_on_first_failure=False)
        print(rep.summary())
        return 0 if rep.passed else 1

    if args.cmd == "doctor":
        orch = Orchestrator(cfg, echo=False)
        print(f"projeto:   {cfg.project_root}")
        print(f"modelos:   {cfg.models}")
        print(f"orçamento: {cfg.budget}")
        print(f"agentes:   {sorted(orch.profiles)}")
        print(f"skills:    {sorted(orch.skills)}")
        print(f"tools:     {orch.registry.names()}")
        print(f"gates:     {[g['name'] for g in cfg.gates]}")
        print(f"llm:       {cfg.llm['base_url']}  (chave via ${cfg.llm['api_key_env']})")
        print(f"quota:     {cfg.quota or '(sem mapa de cota)'}")
        print(f"obs:       langfuse={'on' if cfg.observability.get('enabled') else 'off'}")
        try:
            import urllib.request
            key = os.environ.get(cfg.llm["api_key_env"], "")
            req = urllib.request.Request(
                f"{cfg.llm['base_url']}/models",
                headers={"Authorization": f"Bearer {key}"})
            with urllib.request.urlopen(req, timeout=2) as r:
                print(f"proxy:     OK ({r.status})")
        except Exception as e:  # noqa: BLE001 - doctor nunca falha por causa do proxy
            print(f"proxy:     inacessível — {e}")
        return 0

    if args.budget_usd:
        cfg.budget = type(cfg.budget)(**{**cfg.budget.__dict__, "max_usd": args.budget_usd})
    if args.no_review:
        cfg.review_enabled = False

    orch = Orchestrator(cfg, yolo=args.yolo)
    summary = orch.run_agentic(args.task) if args.agentic else orch.run(args.task)
    print("\n" + json.dumps(summary, ensure_ascii=False, indent=2))
    return 0 if summary["outcome"] == "completed" else 1


if __name__ == "__main__":
    sys.exit(main())
