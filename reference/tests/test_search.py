"""search.py delega ao backend via ops.run() — grep e find_files precisam
funcionar contra o backend local (o único testável sem infraestrutura externa
neste ambiente) exatamente como antes da refatoração para Operations."""
from __future__ import annotations

import pytest

from harness.tools import ToolRegistry
from harness.tools import fs as fs_tools
from harness.tools import search as search_tools


@pytest.fixture()
def projeto(tmp_path):
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "app.py").write_text("def handler():\n    return 42\n", encoding="utf-8")
    (tmp_path / "src" / "util.py").write_text("CONST = 1\n", encoding="utf-8")
    (tmp_path / "tests").mkdir()
    (tmp_path / "tests" / "test_app.py").write_text("def test_handler(): pass\n", encoding="utf-8")
    (tmp_path / ".git").mkdir()
    (tmp_path / ".git" / "config").write_text("não deve aparecer", encoding="utf-8")
    sandbox = fs_tools.Sandbox(tmp_path)
    return ToolRegistry(search_tools.make_tools(sandbox))


def test_grep_encontra_ocorrencia_com_arquivo_e_linha(projeto):
    out = projeto.call("grep", {"pattern": "def handler"})
    assert "src/app.py" in out
    assert "def handler" in out


def test_grep_sem_ocorrencia_reporta_texto_claro(projeto):
    out = projeto.call("grep", {"pattern": "não_existe_isso_em_lugar_nenhum"})
    assert out == "(nenhuma ocorrência)"


def test_grep_nunca_vaza_conteudo_de_git(projeto):
    out = projeto.call("grep", {"pattern": "não deve aparecer"})
    assert ".git" not in out


def test_grep_regex_estendida_funciona(projeto):
    out = projeto.call("grep", {"pattern": "return (42|43)"})
    assert "src/app.py" in out


def test_find_files_com_glob_simples(projeto):
    out = projeto.call("find_files", {"glob": "*.py"})
    assert "src/app.py" in out
    assert "src/util.py" in out
    assert "tests/test_app.py" in out


def test_find_files_com_glob_de_diretorio(projeto):
    out = projeto.call("find_files", {"glob": "src/*.py"})
    assert "src/app.py" in out
    assert "tests/test_app.py" not in out


def test_find_files_sem_correspondencia(projeto):
    out = projeto.call("find_files", {"glob": "*.rb"})
    assert out == "(nenhum arquivo)"


def test_find_files_nunca_lista_git(projeto):
    out = projeto.call("find_files", {"glob": "*"})
    assert ".git" not in out
