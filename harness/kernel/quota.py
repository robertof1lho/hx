"""Resolve qual cota de assinatura um modelo consome, por glob no id do modelo.
Sem chamada de rede: é só casamento de string contra o mapa de [quota] do config."""
from __future__ import annotations

from fnmatch import fnmatchcase


def provider_for(model: str, quota_map: dict[str, str]) -> str | None:
    """Primeiro padrão que casa vence, na ordem de inserção do dict (tomllib
    preserva a ordem do arquivo). Sem match → None (não conta contra nenhuma cota)."""
    for pattern, provider in quota_map.items():
        if fnmatchcase(model, pattern):
            return provider
    return None
