from __future__ import annotations

import pytest

from harness.tools import ToolRegistry
from harness.tools import fs as fs_tools
from harness.tools import shell as shell_tools


@pytest.fixture()
def reg(tmp_path):
    sandbox = fs_tools.Sandbox(tmp_path)
    r = ToolRegistry(fs_tools.make_tools(sandbox))
    for t in shell_tools.make_tools(sandbox, ["echo"]):
        r.add(t)
    return r


def test_sandbox_bloqueia_escape_de_caminho(tmp_path):
    sandbox = fs_tools.Sandbox(tmp_path)
    with pytest.raises(ValueError):
        sandbox.resolve("../../etc/passwd")


def test_erro_de_ferramenta_volta_como_texto_e_nao_derruba_o_loop(reg):
    out = reg.call("read_file", '{"path": "nao_existe.py"}')
    assert out.startswith("ERRO")


def test_edit_file_recusa_correspondencia_ambigua(reg):
    reg.call("write_file", '{"path": "a.py", "content": "x = 1\\nx = 1\\n"}')
    assert "2 vezes" in reg.call("edit_file", '{"path": "a.py", "old": "x = 1", "new": "x = 2"}')


def test_allowlist_bloqueia_comando_fora_da_lista(reg):
    assert "BLOQUEADO" in reg.call("run_command", '{"command": "rm -rf /"}')
    assert "exit=0" in reg.call("run_command", '{"command": "echo ok"}')


def test_subset_aplica_least_privilege(reg):
    leitor = reg.subset(["read_file", "list_dir"])
    assert leitor.names() == ["list_dir", "read_file"]
    assert "desconhecida" in leitor.call("write_file", '{"path": "x", "content": "y"}')
