"""Backend em container via `docker exec` — mesmo princípio do SSH, sem biblioteca
nova. `root` é um caminho DENTRO do container. Serve o gatilho já previsto na
SPEC-0001 §7 ('sandbox em container... quando o harness rodar código não confiável'):
esta é a peça de baixo nível; a decisão de USAR isolamento fica para quando a §7
disparar de fato — este backend só precisa existir, não precisa ser o padrão."""
from __future__ import annotations

import shlex
import subprocess

from . import RunResult


class ContainerOperations:
    def __init__(self, root: str, container: str, timeout: int = 30):
        self.root = root
        self.container = container
        self._timeout = timeout

    def _exec(self, remote_command: str, timeout: int, input_text: str | None = None) -> RunResult:
        cmd = ["docker", "exec"]
        if input_text is not None:
            cmd.append("-i")
        cmd += [self.container, "sh", "-c", remote_command]
        try:
            r = subprocess.run(cmd, input=input_text, capture_output=True, text=True,
                               timeout=timeout, check=False)
            return RunResult(r.returncode, r.stdout or "", r.stderr or "")
        except subprocess.TimeoutExpired:
            return RunResult(-1, "", f"timeout de {timeout}s excedido", timed_out=True)
        except FileNotFoundError as exc:
            return RunResult(-1, "", f"docker não encontrado no PATH local: {exc}")

    def read_text(self, path: str) -> str:
        r = self._exec(f"cat {shlex.quote(path)}", self._timeout)
        if r.exit_code != 0:
            raise FileNotFoundError(r.stderr.strip() or f"falha ao ler {path} no container")
        return r.stdout

    def write_text(self, path: str, content: str) -> None:
        parent = path.rsplit("/", 1)[0] if "/" in path else "."
        cmd = f"mkdir -p {shlex.quote(parent)} && cat > {shlex.quote(path)}"
        r = self._exec(cmd, self._timeout, input_text=content)
        if r.exit_code != 0:
            raise OSError(r.stderr.strip() or f"falha ao escrever {path} no container")

    def exists(self, path: str) -> bool:
        return self._exec(f"test -e {shlex.quote(path)}", self._timeout).exit_code == 0

    def is_dir(self, path: str) -> bool:
        return self._exec(f"test -d {shlex.quote(path)}", self._timeout).exit_code == 0

    def list_entries(self, path: str) -> list[tuple[str, bool]]:
        cmd = f"find {shlex.quote(path)} -mindepth 1 -maxdepth 1 -printf '%y %f\\n'"
        r = self._exec(cmd, self._timeout)
        out = []
        for line in r.stdout.splitlines():
            kind, _, name = line.partition(" ")
            if name:
                out.append((name, kind == "d"))
        return out

    def run(self, command: str, timeout: int) -> RunResult:
        return self._exec(f"cd {shlex.quote(self.root)} && {command}", timeout)
