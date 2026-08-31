"""Configuração única, lida uma vez no startup. tomllib é stdlib no 3.11+."""
from __future__ import annotations

import tomllib
from dataclasses import dataclass, field
from pathlib import Path

from .kernel.budget import Budget
from .kernel.compaction import CompactionConfig
from .operations.factory import OperationsConfig

DEFAULT_ALLOW = ["pytest", "python -m pytest", "ruff", "mypy", "git status",
                 "git diff", "git add", "git commit", "ls", "cat", "npm test"]

DEFAULT_LLM = {"base_url": "http://127.0.0.1:8317/v1", "api_key_env": "HX_PROXY_KEY"}
DEFAULT_OBSERVABILITY = {"enabled": False, "provider": "langfuse",
                         "host_env": "LANGFUSE_HOST",
                         "public_key_env": "LANGFUSE_PUBLIC_KEY",
                         "secret_key_env": "LANGFUSE_SECRET_KEY"}

# Rede de segurança do modo agêntico — não é governança de fluxo (o gerente decide
# a ordem sozinho), é o único limite que impede runaway literal. Deliberadamente
# mais generoso que o orçamento do modo determinístico. Ver ADR-0006.
DEFAULT_BUDGET_AGENTIC = {
    "max_usd": 5.0, "max_tokens": 2_000_000, "max_llm_calls": 150,
    "max_wall_seconds": 3600, "max_tool_calls": 400, "max_subagent_depth": 3,
    "max_subscription_calls": 20,
}


def _budget_from_toml(table: dict, defaults: dict | None = None) -> Budget:
    merged = {**(defaults or {}), **table}
    return Budget(**{k: v for k, v in merged.items() if k in Budget.__annotations__})


@dataclass
class Config:
    project_root: Path
    models: dict = field(default_factory=dict)
    budget: Budget = field(default_factory=Budget)
    budget_agentic: Budget = field(default_factory=lambda: Budget(**DEFAULT_BUDGET_AGENTIC))
    gates: list[dict] = field(default_factory=list)
    allow_commands: list[str] = field(default_factory=lambda: list(DEFAULT_ALLOW))
    agents_dir: Path = Path(".ai/agents")
    skills_dirs: list[Path] = field(default_factory=lambda: [Path(".ai/skills")])
    runs_dir: Path = Path(".ai/runs")
    project_instructions: Path = Path(".ai/AGENTS.md")
    review_enabled: bool = True
    compaction: CompactionConfig = field(default_factory=CompactionConfig)
    hooks_dir: Path = Path(".ai/hooks")
    hooks_enabled: bool = True
    operations: OperationsConfig = field(default_factory=OperationsConfig)
    llm: dict = field(default_factory=lambda: dict(DEFAULT_LLM))
    prices: dict = field(default_factory=dict)
    quota: dict = field(default_factory=dict)
    observability: dict = field(default_factory=lambda: dict(DEFAULT_OBSERVABILITY))

    @classmethod
    def load(cls, root: Path | str = ".") -> Config:
        root = Path(root).resolve()
        path = root / "config.toml"
        raw = tomllib.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
        return cls(
            project_root=root,
            models=raw.get("models", {"main": "gpt-4o-mini", "reviewer": "gpt-4o-mini"}),
            budget=_budget_from_toml(raw.get("budget", {})),
            budget_agentic=_budget_from_toml(raw.get("budget_agentic", {}), DEFAULT_BUDGET_AGENTIC),
            gates=raw.get("validation", {}).get("gates", []),
            allow_commands=raw.get("tools", {}).get("allow_commands", list(DEFAULT_ALLOW)),
            review_enabled=raw.get("validation", {}).get("review_enabled", True),
            compaction=CompactionConfig(**{k: v for k, v in raw.get("context", {}).items()
                                           if k in CompactionConfig.__annotations__}),
            hooks_enabled=raw.get("hooks", {}).get("enabled", True),
            operations=OperationsConfig(**{k: v for k, v in raw.get("operations", {}).items()
                                          if k in OperationsConfig.__annotations__}),
            llm={**DEFAULT_LLM, **raw.get("llm", {})},
            prices=raw.get("prices", {}),
            quota=raw.get("quota", {}),
            observability={**DEFAULT_OBSERVABILITY, **raw.get("observability", {})},
        )

    def path(self, rel: Path | str) -> Path:
        return self.project_root / rel
