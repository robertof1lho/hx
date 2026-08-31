"""Orçamento e circuit breaker. Determinístico, sem LLM."""
from __future__ import annotations

import threading
import time
from dataclasses import dataclass, field


class BudgetExceeded(RuntimeError):
    """Levantada quando qualquer teto do orçamento é ultrapassado."""

    def __init__(self, limit: str, spent, cap):
        self.limit, self.spent, self.cap = limit, spent, cap
        super().__init__(f"budget_exceeded: {limit} (gasto={spent} teto={cap})")


def _norm_subs(value) -> dict[str, int]:
    """Aceita int (formato antigo → {"_default": n}) ou dict já pronto."""
    if isinstance(value, dict):
        return dict(value)
    return {"_default": int(value)}


@dataclass(frozen=True)
class Budget:
    max_usd: float = 0.50
    max_tokens: int = 250_000
    max_llm_calls: int = 40
    max_wall_seconds: int = 900
    max_tool_calls: int = 120
    max_correction_loops: int = 3
    max_model_escalations: int = 1
    max_subagent_depth: int = 2
    # Cota de assinatura POR PROVEDOR. Com ChatGPT/Gemini/Claude atrás do mesmo
    # proxy, cada um tem sua janela de uso. int no construtor → {"_default": n}.
    max_subscription_calls: dict[str, int] = field(
        default_factory=lambda: {"_default": 6})
    # Limiares SUAVES: cruzar emite budget_warning e segue. 0 = desligado.
    warn_usd: float = 0.0
    warn_tokens: int = 0

    def __post_init__(self):
        object.__setattr__(self, "max_subscription_calls",
                           _norm_subs(self.max_subscription_calls))

    def cap_for(self, provider: str) -> int | None:
        m = self.max_subscription_calls
        return m.get(provider, m.get("_default"))

    def child(self, fraction: float = 0.3) -> Budget:
        """Fatia do orçamento entregue a um sub-agente. Nunca herda o teto cheio."""
        return Budget(
            max_usd=round(self.max_usd * fraction, 6),
            max_tokens=int(self.max_tokens * fraction),
            max_llm_calls=max(3, int(self.max_llm_calls * fraction)),
            max_wall_seconds=int(self.max_wall_seconds * fraction),
            max_tool_calls=max(5, int(self.max_tool_calls * fraction)),
            max_correction_loops=0,
            max_model_escalations=0,
            max_subagent_depth=max(0, self.max_subagent_depth - 1),
            max_subscription_calls={k: max(1, v // 2)
                                    for k, v in self.max_subscription_calls.items()},
            warn_usd=round(self.warn_usd * fraction, 6),
            warn_tokens=int(self.warn_tokens * fraction),
        )


@dataclass
class Spend:
    """Mutado por várias threads no modo agêntico (spawn_team paralelo); todo
    incremento passa pelo lock. O modo determinístico é single-thread e paga um
    lock sem contenção — custo desprezível."""
    usd: float = 0.0
    input_tokens: int = 0
    output_tokens: int = 0
    llm_calls: int = 0
    tool_calls: int = 0
    subscription_calls: dict[str, int] = field(default_factory=dict)
    usd_equivalent: float = 0.0   # estimativa do claude -p; não é fatura na assinatura
    correction_loops: int = 0
    escalations: int = 0
    started_at: float = field(default_factory=time.monotonic)
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False, compare=False)

    @property
    def tokens(self) -> int:
        return self.input_tokens + self.output_tokens

    @property
    def elapsed(self) -> float:
        return time.monotonic() - self.started_at

    def add_llm(self, usage) -> None:
        with self._lock:
            self.usd += usage.cost_usd
            self.input_tokens += usage.input_tokens
            self.output_tokens += usage.output_tokens
            self.llm_calls += 1

    def bump(self, field_name: str, amount: int = 1) -> None:
        """Incremento atômico de um contador simples (tool_calls, correction_loops...)."""
        with self._lock:
            setattr(self, field_name, getattr(self, field_name) + amount)

    def subscription_for(self, provider: str) -> int:
        return self.subscription_calls.get(provider, 0)

    def bump_subscription(self, provider: str, amount: int = 1) -> None:
        with self._lock:
            self.subscription_calls[provider] = (
                self.subscription_calls.get(provider, 0) + amount)

    def warnings(self, b: Budget) -> list[str]:
        """Limiares suaves já cruzados. Não levanta — quem chama emite o aviso."""
        out = []
        if b.warn_usd and self.usd >= b.warn_usd:
            out.append("warn_usd")
        if b.warn_tokens and self.tokens >= b.warn_tokens:
            out.append("warn_tokens")
        return out

    def check(self, b: Budget) -> None:
        """Circuit breaker. Chamado ANTES de cada chamada cara."""
        if self.usd >= b.max_usd:
            raise BudgetExceeded("max_usd", round(self.usd, 4), b.max_usd)
        if self.tokens >= b.max_tokens:
            raise BudgetExceeded("max_tokens", self.tokens, b.max_tokens)
        if self.llm_calls >= b.max_llm_calls:
            raise BudgetExceeded("max_llm_calls", self.llm_calls, b.max_llm_calls)
        if self.tool_calls >= b.max_tool_calls:
            raise BudgetExceeded("max_tool_calls", self.tool_calls, b.max_tool_calls)
        if self.elapsed >= b.max_wall_seconds:
            raise BudgetExceeded("max_wall_seconds", round(self.elapsed, 1), b.max_wall_seconds)
        for provider, used in self.subscription_calls.items():
            cap = b.cap_for(provider)
            if cap is not None and used >= cap:
                raise BudgetExceeded(f"max_subscription_calls[{provider}]", used, cap)

    def to_dict(self) -> dict:
        # NÃO usar dataclasses.asdict(): ele faz deepcopy de todo campo, e
        # threading.Lock não é copiável. Construímos o dict à mão.
        d = {k: v for k, v in self.__dict__.items() if k not in ("started_at", "_lock")}
        d["tokens"] = self.tokens
        d["elapsed_s"] = round(self.elapsed, 2)
        d["usd"] = round(self.usd, 6)
        d["usd_equivalent"] = round(self.usd_equivalent, 6)
        return d
