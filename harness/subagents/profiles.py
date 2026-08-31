"""Perfis de agente. Um perfil é dados, não código: modelo + ferramentas + prompt.
Um sub-agente é o MESMO loop rodando com outro perfil e um orçamento menor."""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

from ..skills.loader import _parse_frontmatter


@dataclass(frozen=True)
class AgentProfile:
    name: str
    description: str
    model: str | None            # None = usa o modelo default do config
    tools: list[str]
    system_prompt: str
    max_iterations: int = 25
    runtime: str = "model"        # "model" (nosso loop) | "claude_agent" | "claude_api"
    eager_skills: list = field(default_factory=list)  # contraste com catálogo lazy
    returns: str = "text"        # o que volta ao pai: só o texto final

    @classmethod
    def from_file(cls, path: Path) -> AgentProfile:
        meta, body = _parse_frontmatter(Path(path).read_text(encoding="utf-8"))
        tools = [t.strip() for t in meta.get("tools", "").split(",") if t.strip()]
        eager = [t.strip() for t in meta.get("eager_skills", "").split(",") if t.strip()]
        return cls(
            name=meta.get("name") or Path(path).stem,
            description=meta.get("description", ""),
            model=meta.get("model") or None,
            tools=tools,
            system_prompt=body.strip(),
            max_iterations=int(meta.get("max_iterations", 25)),
            runtime=meta.get("runtime", "model"),
            eager_skills=eager,
        )


def load_profiles(root: Path) -> dict[str, AgentProfile]:
    root = Path(root)
    if not root.is_dir():
        return {}
    return {p.stem: AgentProfile.from_file(p) for p in sorted(root.glob("*.md"))}
