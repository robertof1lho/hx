"""Skills = pastas com SKILL.md. Divulgação progressiva: só nome + descrição
entram no system prompt; o corpo é carregado sob demanda por skill_open."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

MAX_DESCRIPTION = 400


@dataclass(frozen=True)
class Skill:
    name: str
    description: str
    path: Path
    body: str

    @property
    def dir(self) -> Path:
        return self.path.parent


def _parse_frontmatter(text: str) -> tuple[dict, str]:
    """Frontmatter mínimo `chave: valor`, sem dependência de YAML."""
    if not text.startswith("---"):
        return {}, text
    end = text.find("\n---", 3)
    if end == -1:
        return {}, text
    head, body = text[3:end], text[end + 4:]
    meta = {}
    for line in head.splitlines():
        if ":" in line and not line.strip().startswith("#"):
            k, _, v = line.partition(":")
            meta[k.strip()] = v.strip().strip('"').strip("'")
    return meta, body.lstrip("\n")


def load_skills(roots: list[Path]) -> dict[str, Skill]:
    skills: dict[str, Skill] = {}
    for root in roots:
        root = Path(root)
        if not root.is_dir():
            continue
        for skill_md in sorted(root.glob("*/SKILL.md")):
            raw = skill_md.read_text(encoding="utf-8", errors="replace")
            meta, body = _parse_frontmatter(raw)
            name = meta.get("name") or skill_md.parent.name
            desc = (meta.get("description") or body.strip().splitlines()[0] if body.strip() else "")[:MAX_DESCRIPTION]
            skills[name] = Skill(name=name, description=desc, path=skill_md, body=body)
    return skills


def catalog(skills: dict[str, Skill]) -> str:
    """O bloco barato que vai no system prompt. Custa ~15 tokens por skill."""
    if not skills:
        return "(nenhuma skill disponível)"
    return "\n".join(f"- {s.name}: {s.description}" for s in skills.values())


def make_tools(skills: dict[str, Skill]):
    from ..tools import Tool

    def skill_open(name: str) -> str:
        s = skills.get(name)
        if s is None:
            return f"ERRO: skill '{name}' não existe. Disponíveis: {sorted(skills)}"
        extras = [str(p.relative_to(s.dir)) for p in sorted(s.dir.rglob("*"))
                  if p.is_file() and p.name != "SKILL.md"]
        tail = f"\n\n[arquivos de apoio nesta skill: {extras}]" if extras else ""
        return f"# SKILL: {s.name}\n(origem: {s.path})\n\n{s.body}{tail}"

    return [
        Tool("skill_open",
             "Carrega o procedimento completo de uma skill listada no catálogo. "
             "Use antes de executar tarefas que a skill cobre.",
             {"type": "object", "properties": {"name": {"type": "string"}},
              "required": ["name"]},
             skill_open),
    ]
