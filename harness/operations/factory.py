"""Constrói o backend certo a partir do config.toml. Um só lugar decide isso —
Sandbox e as ferramentas não sabem (nem precisam saber) qual backend estão usando."""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

from .container import ContainerOperations
from .local import LocalOperations
from .ssh import SSHOperations


@dataclass
class OperationsConfig:
    backend: str = "local"       # "local" | "ssh" | "container"
    root: str = ""               # obrigatório para ssh/container; ignorado em local
    ssh_host: str = ""
    ssh_opts: list = field(default_factory=list)
    container_name: str = ""
    timeout: int = 30


def build_operations(project_root: Path, cfg: OperationsConfig):
    if cfg.backend == "local":
        return LocalOperations(str(project_root))
    if cfg.backend == "ssh":
        if not cfg.ssh_host:
            raise ValueError("[operations] backend='ssh' exige ssh_host")
        if not cfg.root:
            raise ValueError("[operations] backend='ssh' exige root (caminho no host remoto)")
        return SSHOperations(cfg.root, cfg.ssh_host, cfg.ssh_opts, cfg.timeout)
    if cfg.backend == "container":
        if not cfg.container_name:
            raise ValueError("[operations] backend='container' exige container_name")
        if not cfg.root:
            raise ValueError("[operations] backend='container' exige root (caminho no container)")
        return ContainerOperations(cfg.root, cfg.container_name, cfg.timeout)
    raise ValueError(f"[operations] backend desconhecido: '{cfg.backend}'")
