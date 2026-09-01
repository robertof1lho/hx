"""Traduz um registro de evento do EventLog para a linha que a TUI imprime.
Funções puras — testáveis sem terminal. Markup é do rich."""
from __future__ import annotations

_HIDDEN = {"run_start", "run_end", "session_open", "agent_done", "agent_settled",
           "agentic_run_start", "context_compacted"}


def _short(v: object, n: int = 80) -> str:
    s = str(v)
    return s if len(s) <= n else s[: n - 1] + "…"


def event_to_text(rec: dict) -> str | None:
    kind = rec.get("kind")
    if kind in _HIDDEN:
        return None
    if kind == "tool_call":
        return f"[dim]● {rec.get('tool')}[/dim] {_short(rec.get('args'))}"
    if kind == "agent_start":
        if rec.get("depth", 0) == 0:
            return None
        return f"[cyan]↳ {rec.get('agent')}[/cyan]"
    if kind == "llm_call":
        return f"[dim]· {rec.get('agent')} · iteração {rec.get('iteration')} ({rec.get('model')})[/dim]"
    if kind == "steering_injected":
        return f"[magenta]→ [steering] {_short(rec.get('text'))}[/magenta]"
    if kind == "validation":
        color = "green" if rec.get("passed") else "red"
        return f"[{color}]validação:[/{color}] {rec.get('summary')}"
    if kind == "budget_warning":
        return (f"[yellow]⚠ {rec.get('limit')} — "
                f"${rec.get('usd')} estimado, {rec.get('tokens')} tokens[/yellow]")
    if kind in ("budget_stop", "review_inconclusive"):
        return f"[yellow]{kind}: {_short(rec.get('limit') or rec.get('reason'))}[/yellow]"
    if kind in ("review", "review_sem_veredito"):
        v = "APROVADO" if rec.get("approved") else "REPROVADO"
        return f"[bold]revisor:[/bold] {v}"
    if kind == "interrupted":
        return "[yellow]⏸ interrompido[/yellow]"
    return f"[dim]{kind}[/dim]"


def result_summary(res) -> str:
    parts = [f"[bold]{res.outcome}[/bold]"]
    if res.gate_summary:
        parts.append(f"gates: {res.gate_summary}")
    return "  ·  ".join(parts)
