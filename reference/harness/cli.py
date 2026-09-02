"""CLI: `hx` (sem args) abre a TUI interativa; `hx run`/`--headless` é o caminho
headless de sempre; `hx check`/`hx doctor` inalterados."""
from __future__ import annotations

import argparse
import json
import os
import sys

from .config import Config
from .orchestrator.machine import Orchestrator
from .validation.gates import run_gates

_TUI_HINT = ("Modo interativo precisa dos extras:\n"
             "  pip install -e \".[interactive]\"\n"
             "Ou rode headless:  hx run \"sua tarefa\"")

_SUBCOMMANDS = ("run", "check", "doctor")


def _run_tui_or_hint(cfg: Config, initial: str | None) -> int:
    try:
        from .tui.app import run_tui
    except ModuleNotFoundError:
        print(_TUI_HINT, file=sys.stderr)
        return 1
    return run_tui(cfg, initial)


def _build_sub_parser() -> argparse.ArgumentParser:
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
    return ap


def _build_top_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog="hx", description="Harness agêntico artesanal")
    ap.add_argument("prompt", nargs="?", help="tarefa inicial (abre a TUI já com ela)")
    ap.add_argument("--root", default=".")
    ap.add_argument("--headless", metavar="TAREFA",
                    help="roda uma tarefa até o fim sem TUI (igual a `hx run`)")
    ap.add_argument("--agentic", action="store_true",
                    help="com --headless: modo orquestrador-é-o-modelo (ADR-0006)")
    ap.add_argument("--yolo", action="store_true", help="desativa a allowlist de comandos")
    ap.add_argument("--no-review", action="store_true")
    ap.add_argument("--budget-usd", type=float)
    return ap


def _headless(cfg: Config, task: str, args) -> int:
    if getattr(args, "budget_usd", None):
        cfg.budget = type(cfg.budget)(**{**cfg.budget.__dict__, "max_usd": args.budget_usd})
    if getattr(args, "no_review", False):
        cfg.review_enabled = False
    orch = Orchestrator(cfg, yolo=getattr(args, "yolo", False))
    summary = orch.run_agentic(task) if getattr(args, "agentic", False) else orch.run(task)
    print("\n" + json.dumps(summary, ensure_ascii=False, indent=2))
    return 0 if summary["outcome"] == "completed" else 1


def main(argv=None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    first = next((a for a in argv if not a.startswith("-")), None)

    if first in _SUBCOMMANDS:
        args = _build_sub_parser().parse_args(argv)
    else:
        args = _build_top_parser().parse_args(argv)
        args.cmd = None

    cfg = Config.load(args.root)

    if args.cmd == "check":
        rep = run_gates(cfg.gates, cfg.project_root, stop_on_first_failure=False)
        print(rep.summary())
        return 0 if rep.passed else 1
    if args.cmd == "doctor":
        return _doctor(cfg)
    if args.cmd == "run":
        return _headless(cfg, args.task, args)
    if args.headless is not None:
        return _headless(cfg, args.headless, args)
    return _run_tui_or_hint(cfg, args.prompt)


def _doctor(cfg: Config) -> int:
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
        req = urllib.request.Request(f"{cfg.llm['base_url']}/models",
                                     headers={"Authorization": f"Bearer {key}"})
        with urllib.request.urlopen(req, timeout=2) as r:
            print(f"proxy:     OK ({r.status})")
    except Exception as e:  # noqa: BLE001 - doctor nunca falha por causa do proxy
        print(f"proxy:     inacessível — {e}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
