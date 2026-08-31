from __future__ import annotations

from pathlib import Path

from harness.skills.loader import catalog, load_skills, make_tools


def _skill(tmp_path: Path, name: str, desc: str, body: str) -> None:
    d = tmp_path / name
    d.mkdir(parents=True)
    (d / "SKILL.md").write_text(f"---\nname: {name}\ndescription: {desc}\n---\n{body}\n",
                                encoding="utf-8")


def test_catalogo_expoe_apenas_nome_e_descricao(tmp_path):
    _skill(tmp_path, "adr", "Registrar decisão arquitetural", "CORPO SECRETO E LONGO")
    skills = load_skills([tmp_path])
    cat = catalog(skills)
    assert "adr: Registrar decisão arquitetural" in cat
    assert "CORPO SECRETO" not in cat  # divulgação progressiva


def test_skill_open_carrega_o_corpo_sob_demanda(tmp_path):
    _skill(tmp_path, "adr", "d", "PROCEDIMENTO COMPLETO")
    skills = load_skills([tmp_path])
    tool = make_tools(skills)[0]
    assert "PROCEDIMENTO COMPLETO" in tool.fn(name="adr")
    assert "não existe" in tool.fn(name="inexistente")
