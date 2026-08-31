"""Hooks são módulos Python descobertos em `.ai/hooks/*.py`, cada um expondo uma
função `register(hooks, cfg)`. Diferente de skills/agentes (dados, texto), um hook
É código — executa com privilégio total do processo Python. Isso multiplica o raio
de explosão de apontar o harness para um repositório não confiável: markdown é
inerte, um hook não é. `[hooks].enabled = false` desliga o carregamento inteiro."""
from __future__ import annotations

import importlib.util
from pathlib import Path

from .registry import HookRegistry


def load_hooks(root: Path, cfg, enabled: bool = True) -> HookRegistry:
    registry = HookRegistry()
    if not enabled:
        return registry
    root = Path(root)
    if not root.is_dir():
        return registry
    for path in sorted(root.glob("*.py")):
        if path.name.startswith("_"):
            continue
        spec = importlib.util.spec_from_file_location(f"hx_hook_{path.stem}", path)
        if spec is None or spec.loader is None:
            continue
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        register = getattr(module, "register", None)
        if register is not None:
            register(registry, cfg)
    return registry
