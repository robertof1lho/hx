"""Operations: LocalOperations (comportamento real), Sandbox com um backend FALSO
(prova que a contenção de caminho não depende de sistema de arquivos real — logo
funciona igual para SSH/container), e construção de comando para SSH/container via
subprocess mockado (sem precisar de host remoto nem docker neste ambiente)."""
from __future__ import annotations

import subprocess

import pytest

from harness.operations import RunResult
from harness.operations.container import ContainerOperations
from harness.operations.factory import OperationsConfig, build_operations
from harness.operations.local import LocalOperations
from harness.operations.ssh import SSHOperations
from harness.tools.fs import Sandbox

# ---------- LocalOperations ----------

def test_local_operations_read_write_roundtrip(tmp_path):
    ops = LocalOperations(str(tmp_path))
    ops.write_text(str(tmp_path / "a.txt"), "conteúdo")
    assert ops.read_text(str(tmp_path / "a.txt")) == "conteúdo"


def test_local_operations_write_cria_diretorios_pai(tmp_path):
    ops = LocalOperations(str(tmp_path))
    ops.write_text(str(tmp_path / "sub" / "dir" / "a.txt"), "x")
    assert ops.exists(str(tmp_path / "sub" / "dir" / "a.txt"))


def test_local_operations_run_executa_no_root(tmp_path):
    (tmp_path / "marca.txt").write_text("x", encoding="utf-8")
    ops = LocalOperations(str(tmp_path))
    r = ops.run("ls", timeout=10)
    assert r.exit_code == 0
    assert "marca.txt" in r.stdout


def test_local_operations_run_respeita_timeout(tmp_path):
    ops = LocalOperations(str(tmp_path))
    r = ops.run("sleep 5", timeout=1)
    assert r.timed_out
    assert r.exit_code == -1


def test_local_operations_run_usa_shell_posix_quando_disponivel(tmp_path):
    """Comandos POSIX (find, grep, test, `;`) precisam de um shell POSIX. No Windows
    o `shell=True` cai no cmd.exe e nada disso existe — o backend local roda via bash
    quando ele está no PATH (Git Bash), com fallback pro shell do sistema."""
    (tmp_path / "src").mkdir()
    (tmp_path / "src" / "app.py").write_text("x", encoding="utf-8")
    ops = LocalOperations(str(tmp_path))
    r = ops.run("find . -type f -name '*.py' | sed 's|^\\./||'", timeout=10)
    assert r.exit_code == 0
    assert "src/app.py" in r.stdout


def test_local_operations_run_encadeia_com_ponto_e_virgula(tmp_path):
    ops = LocalOperations(str(tmp_path))
    r = ops.run("echo um; echo dois", timeout=10)
    assert r.stdout.split() == ["um", "dois"]


# ---------- Sandbox com backend falso (prova de agnosticismo de backend) ----------

class FakeOps:
    """Nunca toca o sistema de arquivos real — só faz a Sandbox funcionar."""
    def __init__(self, root="/remoto/projeto"):
        self.root = root

    def read_text(self, path): return ""
    def write_text(self, path, content): pass
    def exists(self, path): return True
    def is_dir(self, path): return True
    def list_entries(self, path): return []
    def run(self, command, timeout): return RunResult(0, "", "")


def test_sandbox_com_backend_falso_resolve_sem_tocar_disco():
    sb = Sandbox(FakeOps())
    assert sb.resolve("src/app.py") == "/remoto/projeto/src/app.py"


def test_sandbox_bloqueia_escape_mesmo_com_raiz_remota():
    sb = Sandbox(FakeOps())
    with pytest.raises(ValueError):
        sb.resolve("../../etc/passwd")


def test_sandbox_bloqueia_escape_por_prefixo_de_nome_parecido():
    """'/remoto/projeto-outro' não pode ser confundido com dentro de '/remoto/projeto'."""
    sb = Sandbox(FakeOps(root="/remoto/projeto"))
    with pytest.raises(ValueError):
        sb.resolve("../projeto-outro/segredo.txt")


def test_sandbox_aceita_path_local_e_auto_envolve(tmp_path):
    sb = Sandbox(tmp_path)  # pathlib.Path puro, como sempre funcionou
    assert sb.root == str(tmp_path.resolve())
    assert isinstance(sb.ops, LocalOperations)


def test_sandbox_aceita_operations_pronta():
    ops = FakeOps()
    sb = Sandbox(ops)
    assert sb.ops is ops


# ---------- SSH: construção de comando, sem host real ----------

def test_ssh_read_monta_comando_correto(monkeypatch):
    capturado = {}

    def fake_run(cmd, **kwargs):
        capturado["cmd"] = cmd
        return subprocess.CompletedProcess(cmd, 0, stdout="conteúdo remoto", stderr="")

    monkeypatch.setattr(subprocess, "run", fake_run)
    ops = SSHOperations(root="/home/user/proj", host="meuvps")
    out = ops.read_text("/home/user/proj/a.txt")
    assert out == "conteúdo remoto"
    assert capturado["cmd"][:2] == ["ssh", "meuvps"]
    assert "cat" in capturado["cmd"][-1]


def test_ssh_write_usa_stdin_nao_argumento(monkeypatch):
    capturado = {}

    def fake_run(cmd, input=None, **kwargs):
        capturado["cmd"], capturado["input"] = cmd, input
        return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

    monkeypatch.setattr(subprocess, "run", fake_run)
    ops = SSHOperations(root="/proj", host="meuvps")
    ops.write_text("/proj/a.txt", "conteúdo com 'aspas' e \"outras\"")
    assert capturado["input"] == "conteúdo com 'aspas' e \"outras\""
    assert "mkdir -p" in capturado["cmd"][-1]


def test_ssh_read_falha_levanta_filenotfound(monkeypatch):
    monkeypatch.setattr(subprocess, "run",
                        lambda cmd, **kw: subprocess.CompletedProcess(cmd, 1, stdout="", stderr="no such file"))
    ops = SSHOperations(root="/proj", host="meuvps")
    with pytest.raises(FileNotFoundError):
        ops.read_text("/proj/nao_existe.txt")


def test_ssh_run_prefixa_cd_para_o_root(monkeypatch):
    capturado = {}

    def fake_run(cmd, **kwargs):
        capturado["cmd"] = cmd
        return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

    monkeypatch.setattr(subprocess, "run", fake_run)
    ops = SSHOperations(root="/home/user/proj", host="meuvps")
    ops.run("pytest -q", timeout=30)
    assert "cd /home/user/proj" in capturado["cmd"][-1]
    assert "pytest -q" in capturado["cmd"][-1]


# ---------- Container: construção de comando, sem docker real ----------

def test_container_exec_usa_docker_exec_com_nome_certo(monkeypatch):
    capturado = {}

    def fake_run(cmd, **kwargs):
        capturado["cmd"] = cmd
        return subprocess.CompletedProcess(cmd, 0, stdout="ok", stderr="")

    monkeypatch.setattr(subprocess, "run", fake_run)
    ops = ContainerOperations(root="/workspace", container="meu-container")
    ops.run("pytest", timeout=30)
    assert capturado["cmd"][:3] == ["docker", "exec", "meu-container"]


def test_container_write_usa_dash_i_para_stdin(monkeypatch):
    capturado = {}

    def fake_run(cmd, input=None, **kwargs):
        capturado["cmd"] = cmd
        return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

    monkeypatch.setattr(subprocess, "run", fake_run)
    ops = ContainerOperations(root="/workspace", container="c1")
    ops.write_text("/workspace/a.txt", "x")
    assert "-i" in capturado["cmd"]


# ---------- fábrica ----------

def test_factory_local_ignora_root_do_config(tmp_path):
    ops = build_operations(tmp_path, OperationsConfig(backend="local"))
    assert isinstance(ops, LocalOperations)


def test_factory_ssh_exige_host(tmp_path):
    with pytest.raises(ValueError, match="ssh_host"):
        build_operations(tmp_path, OperationsConfig(backend="ssh", root="/proj"))


def test_factory_ssh_exige_root(tmp_path):
    with pytest.raises(ValueError, match="root"):
        build_operations(tmp_path, OperationsConfig(backend="ssh", ssh_host="vps"))


def test_factory_container_exige_nome(tmp_path):
    with pytest.raises(ValueError, match="container_name"):
        build_operations(tmp_path, OperationsConfig(backend="container", root="/w"))


def test_factory_backend_desconhecido(tmp_path):
    with pytest.raises(ValueError, match="desconhecido"):
        build_operations(tmp_path, OperationsConfig(backend="quantum"))


def test_factory_ssh_completo_funciona(tmp_path):
    ops = build_operations(tmp_path, OperationsConfig(
        backend="ssh", root="/home/user/proj", ssh_host="meuvps"))
    assert isinstance(ops, SSHOperations)
    assert ops.root == "/home/user/proj" and ops.host == "meuvps"
