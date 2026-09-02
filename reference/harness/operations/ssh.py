"""Backend remoto via `ssh`/stdin — sem biblioteca nova (nada de paramiko), só
subprocess + o cliente ssh do sistema. `root` é um caminho no HOST REMOTO, não no
disco local. Escrita usa heredoc por stdin (evita limite de tamanho de argumento e
problemas de escaping que um `ssh host "echo '...' > arquivo"` teria)."""
from __future__ import annotations

import shlex
import subprocess

from . import RunResult


class SSHOperations:
    def __init__(self, root: str, host: str, ssh_opts: list[str] | None = None,
                 timeout: int = 30):
        self.root = root
        self.host = host
        self.ssh_opts = list(ssh_opts or [])
        self._timeout = timeout

    def _ssh(self, remote_command: str, timeout: int, input_text: str | None = None) -> RunResult:
        cmd = ["ssh", *self.ssh_opts, self.host, remote_command]
        try:
            r = subprocess.run(cmd, input=input_text, capture_output=True, text=True,
                               timeout=timeout, check=False)
            return RunResult(r.returncode, r.stdout or "", r.stderr or "")
        except subprocess.TimeoutExpired:
            return RunResult(-1, "", f"timeout de {timeout}s excedido", timed_out=True)
        except FileNotFoundError as exc:
            return RunResult(-1, "", f"ssh não encontrado no PATH local: {exc}")

    def read_text(self, path: str) -> str:
        r = self._ssh(f"cat {shlex.quote(path)}", self._timeout)
        if r.exit_code != 0:
            raise FileNotFoundError(r.stderr.strip() or f"falha ao ler {path} via ssh")
        return r.stdout

    def write_text(self, path: str, content: str) -> None:
        parent = path.rsplit("/", 1)[0] if "/" in path else "."
        cmd = f"mkdir -p {shlex.quote(parent)} && cat > {shlex.quote(path)}"
        r = self._ssh(cmd, self._timeout, input_text=content)
        if r.exit_code != 0:
            raise OSError(r.stderr.strip() or f"falha ao escrever {path} via ssh")

    def exists(self, path: str) -> bool:
        return self._ssh(f"test -e {shlex.quote(path)}", self._timeout).exit_code == 0

    def is_dir(self, path: str) -> bool:
        return self._ssh(f"test -d {shlex.quote(path)}", self._timeout).exit_code == 0

    def list_entries(self, path: str) -> list[tuple[str, bool]]:
        cmd = f"find {shlex.quote(path)} -mindepth 1 -maxdepth 1 -printf '%y %f\\n'"
        r = self._ssh(cmd, self._timeout)
        out = []
        for line in r.stdout.splitlines():
            kind, _, name = line.partition(" ")
            if name:
                out.append((name, kind == "d"))
        return out

    def run(self, command: str, timeout: int) -> RunResult:
        return self._ssh(f"cd {shlex.quote(self.root)} && {command}", timeout)
