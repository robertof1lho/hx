"""eager_skills é o mecanismo que faz uma skill nossa chegar ao runtime claude_agent,
que não tem acesso ao tool skill_open (as ferramentas dele são do Claude Code)."""
from __future__ import annotations

from harness.config import Config
from harness.orchestrator.machine import Orchestrator


def _projeto(tmp_path):
    d = tmp_path / "skills" / "tdd"
    d.mkdir(parents=True)
    (d / "SKILL.md").write_text(
        "---\nname: tdd\ndescription: d\n---\nCORPO DA SKILL TDD\n", encoding="utf-8")
    (tmp_path / ".ai" / "skills").mkdir(parents=True)
    (tmp_path / ".ai" / "skills" / "tdd").symlink_to(d) if False else None
    return tmp_path


def test_eager_skill_entra_no_system_prompt(tmp_path):
    skills_dir = tmp_path / ".ai" / "skills" / "tdd"
    skills_dir.mkdir(parents=True)
    (skills_dir / "SKILL.md").write_text(
        "---\nname: tdd\ndescription: d\n---\nCORPO DA SKILL TDD\n", encoding="utf-8")
    (tmp_path / ".ai" / "agents").mkdir(parents=True)
    (tmp_path / ".ai" / "agents" / "main.md").write_text(
        "---\nname: main\ndescription: d\ntools:\neager_skills: tdd\n---\nprompt base\n",
        encoding="utf-8")
    (tmp_path / "config.toml").write_text('[models]\nmain="fake"\n', encoding="utf-8")

    orch = Orchestrator(Config.load(tmp_path), echo=False)
    enriched = orch.with_eager_skills(orch.profiles["main"])
    assert "prompt base" in enriched.system_prompt
    assert "CORPO DA SKILL TDD" in enriched.system_prompt


def test_skill_eager_inexistente_apenas_loga_e_nao_quebra(tmp_path):
    (tmp_path / ".ai" / "agents").mkdir(parents=True)
    (tmp_path / ".ai" / "agents" / "main.md").write_text(
        "---\nname: main\ndescription: d\ntools:\neager_skills: nao-existe\n---\nprompt\n",
        encoding="utf-8")
    (tmp_path / "config.toml").write_text('[models]\nmain="fake"\n', encoding="utf-8")
    orch = Orchestrator(Config.load(tmp_path), echo=False)
    enriched = orch.with_eager_skills(orch.profiles["main"])
    assert enriched.system_prompt == "prompt"  # nada foi anexado


def test_perfil_sem_eager_skills_nao_e_alterado(tmp_path):
    (tmp_path / ".ai" / "agents").mkdir(parents=True)
    (tmp_path / ".ai" / "agents" / "main.md").write_text(
        "---\nname: main\ndescription: d\ntools:\n---\nprompt\n", encoding="utf-8")
    (tmp_path / "config.toml").write_text('[models]\nmain="fake"\n', encoding="utf-8")
    orch = Orchestrator(Config.load(tmp_path), echo=False)
    same = orch.with_eager_skills(orch.profiles["main"])
    assert same.system_prompt == "prompt"
